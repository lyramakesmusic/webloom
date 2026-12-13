// editor.js - Text editor with tree synchronization

// Editor state
let editorState = {
    nodeId: null,          // Currently displayed node path endpoint
    segments: [],          // Array of { nodeId, start, end, text } for tracking
    isUpdating: false,     // Prevent recursive updates
    structureChanged: false, // Track if tree structure changed (needs full re-render)
    selectionStart: 0,     // Selection start before input (for replace detection)
    selectionEnd: 0,       // Selection end before input
    // Live-split mode state
    liveSplitMode: false,  // Whether we're in live-split mode
    liveSplitNodeId: null, // The visible node being edited in live-split
    liveSplitHiddenId: null, // The hidden child accumulating deleted chars
    inlineEditNodeId: null // Node in inline edit mode (append instead of branch)
};

// Debounced save/render for performance
let saveDebounceTimer = null;
let renderDebounceTimer = null;
const SAVE_DEBOUNCE_MS = 300;
const RENDER_DEBOUNCE_MS = 100;

// Helper: update selected node and path together (for editor operations)
// Uses current path as hint to preserve DAG branch context
function updateSelectedNode(nodeId) {
    if (!nodeId || !appState.tree.nodes[nodeId]) {
        appState.tree.selected_node_id = null;
        appState.tree.selected_path = [];
        return;
    }
    const oldPath = appState.tree.selected_path || [];
    const newPath = getPathToNode(appState.tree.nodes, nodeId, oldPath);
    appState.tree.selected_path = newPath.map(n => n.id);
    appState.tree.selected_node_id = nodeId;
}

// Undo/redo state (tree snapshots)
let undoStack = [];
let redoStack = [];
const MAX_UNDO_STATES = 50;

function debouncedSave() {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(() => saveTree(), SAVE_DEBOUNCE_MS);
}

function historyEntry(cursor = getCursorPosition(document.getElementById('editor'))) {
    return { tree: JSON.stringify(treeSnapshot(appState.tree)), cursor };
}

function pushUndoState(cursor) {
    const entry = historyEntry(cursor);
    if (undoStack.at(-1)?.tree === entry.tree) return;
    undoStack.push(entry);
    if (undoStack.length > MAX_UNDO_STATES) undoStack.shift();
    redoStack = [];
}

function restoreHistory(from, to) {
    if (!from.length) return;
    to.push(historyEntry());
    if (activeGenerations.size) cancelAllGenerations();
    exitLiveSplitMode();
    editorState.inlineEditNodeId = null;
    clearMobileCompletions();
    const entry = from.pop();
    appState.tree = JSON.parse(entry.tree);
    renderTree();
    updateEditor(true);
    if (document.activeElement === document.getElementById('editor')) placeCursorAtPosition(entry.cursor);
    saveTree();
}

function undo() { restoreHistory(undoStack, redoStack); }
function redo() { restoreHistory(redoStack, undoStack); }

// Keep the original suffix and its descendants on a separate branch.
function splitAtCursor() {
    const position = getCursorPosition(document.getElementById('editor'));
    const segment = editorState.segments.find(s => s.start < position && position <= s.end);
    if (!segment || position >= editorState.segments.at(-1).end) return;
    pushUndoState();
    exitLiveSplitMode();
    editorState.inlineEditNodeId = null;
    const nodes = appState.tree.nodes;
    const node = nodes[segment.nodeId];
    if (position < segment.end) {
        splitSegment(segment, position);
        layoutTree(nodes);
    }
    updateSelectedNode(node.id);
    saveTree();
    renderTree();
    updateEditor(true);
    if (document.activeElement === document.getElementById('editor')) placeCursorAtPosition(position);
}

async function generateFromCursor(count = integerSetting('siblings-input')) {
    if (!appState.tree.selected_node_id) return showError('Type a seed in the editor first');
    splitAtCursor();
    const parentId = appState.tree.selected_node_id;
    const resultId = await generateCompletions(parentId, count);
    if (count === 1 && resultId && appState.tree.selected_node_id === parentId) {
        selectNode(resultId);
        clearMobileCompletions();
        const editor = document.getElementById('editor');
        if (document.activeElement === editor) placeCursorAtPosition(editorState.segments.at(-1)?.end ?? 0);
        editor.scrollTop = editor.scrollHeight;
    }
}

function debouncedRenderTree() {
    clearTimeout(renderDebounceTimer);
    renderDebounceTimer = setTimeout(() => renderTree(), RENDER_DEBOUNCE_MS);
}

// Exit live-split mode (called on type, paste, click elsewhere)
function exitLiveSplitMode() {
    if (editorState.liveSplitMode) {
        editorState.liveSplitMode = false;
        editorState.liveSplitNodeId = null;
        editorState.liveSplitHiddenId = null;
    }
}

// Handle live-split backspace: remove char from visible, prepend to hidden child
// Returns true if handled (in live-split mode), false otherwise
function handleLiveSplitBackspace(position) {
    const nodes = appState.tree.nodes;
    const segment = findSegmentAtPosition(position - 1);
    if (!segment) return false;

    const node = nodes[segment.nodeId];
    if (!node) return false;

    // Check if we should use live-split (AI node, or human with children)
    const children = getChildren(nodes, node.id);
    const shouldLiveSplit = node.type === 'ai' || (node.type === 'human' && children.length > 0);
    if (!shouldLiveSplit) return false;

    const offsetInNode = position - segment.start;
    if (offsetInNode <= 0) return false; // Can't backspace at start of node

    // Normalize node text
    node.text = (node.text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    // Get the character being deleted
    const deletedChar = node.text[offsetInNode - 1];
    const newText = node.text.slice(0, offsetInNode - 1);

    // SPEC 2.2b: If this backspace would EMPTY a human node with children,
    // use destructive behavior (children reparent to grandparent, node deleted)
    // The char is lost, NOT preserved in hidden child
    if (node.type === 'human' && children.length > 0 && !newText) {
        editorState.structureChanged = true;
        exitLiveSplitMode();

        const nodeParentIds = getParentIds(node);

        const parentId = appState.tree.selected_path.at(-2) ?? nodeParentIds[0];
        if (parentId) {
            deleteNodePreserveChildren(nodes, node.id);
            updateSelectedNode(parentId);
        } else {
            node.text = '';
            updateSelectedNode(node.id);
        }
        return true;
    }

    // Check if we're continuing in live-split mode on the same node
    if (editorState.liveSplitMode && editorState.liveSplitNodeId === node.id && editorState.liveSplitHiddenId) {
        const hiddenNode = nodes[editorState.liveSplitHiddenId];
        if (hiddenNode) {
            // Prepend deleted char to hidden child
            hiddenNode.text = deletedChar + (hiddenNode.text || '');
            node.text = newText;

            // If AI node empties, handle specially
            if (!node.text && node.type === 'ai') {
                handleEmptyLiveSplitNode(node, hiddenNode);
            }

            editorState.structureChanged = true;
            return true;
        }
    }

    // Entering live-split mode: create hidden child with deleted char
    editorState.structureChanged = true;

    // Remove char from visible
    node.text = newText;

    // Create hidden child with the deleted char
    const hiddenChild = createNode(node.id, deletedChar, node.type, node.model, {
        x: node.position.x + 320,
        y: node.position.y
    }, {
        temperature: node.temperature,
        min_p: node.min_p,
        max_tokens: node.max_tokens
    });
    nodes[hiddenChild.id] = hiddenChild;

    for (const child of children) replaceParent(child, node.id, hiddenChild.id);

    // Enter live-split mode
    editorState.liveSplitMode = true;
    editorState.liveSplitNodeId = node.id;
    editorState.liveSplitHiddenId = hiddenChild.id;

    // If AI node empties after first backspace, handle specially
    if (!node.text && node.type === 'ai') {
        handleEmptyLiveSplitNode(node, hiddenChild);
    }

    return true;
}

// A backspace crossing a model boundary starts a fresh live split.
function handleEmptyLiveSplitNode(emptyNode, hiddenNode) {
    const nodes = appState.tree.nodes;
    const emptyNodeParentIds = getParentIds(emptyNode);

    if (emptyNodeParentIds.length > 0) {
        // Reparent hidden child to grandparent
        hiddenNode.parent_ids = [...emptyNodeParentIds];

        // The next backspace starts a separate hidden span with its own model.
        updateSelectedNode(appState.tree.selected_path.at(-2) ?? emptyNodeParentIds[0]);
        exitLiveSplitMode();

        // Delete the empty node
        delete nodes[emptyNode.id];
    } else {
        // Keep the model text available when the last character is removed.
        const root = humanChild(null, '');
        hiddenNode.parent_ids = [root.id];
        updateSelectedNode(root.id);

        exitLiveSplitMode();

        // Delete the empty root
        delete nodes[emptyNode.id];
    }
}

// Initialize editor
function initEditor() {
    const editor = document.getElementById('editor');
    if (!editor) return;

    // Capture selection BEFORE input (for detecting replace operations)
    editor.addEventListener('beforeinput', handleEditorBeforeInput);

    // Input handler for user edits
    editor.addEventListener('input', handleEditorInput);

    // Paste/drop handlers - plain text only
    editor.addEventListener('cut', handleEditorCut);
    editor.addEventListener('paste', handleEditorPaste);
    editor.addEventListener('dragover', handleEditorDragover);
    editor.addEventListener('drop', handleEditorDrop);

    // Keyboard shortcuts
    editor.addEventListener('keydown', handleEditorKeydown);

    // Click anywhere in container to focus editor (mobile fix)
    const container = document.querySelector('.editor-container');
    if (container) {
        container.addEventListener('click', (e) => {
            if (e.target === container) {
                editor.focus();
            }
        });
    }
}

// Capture selection before input for accurate replace detection
function handleEditorBeforeInput(e) {
    const editor = e.target;
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        e.preventDefault();
        if (e.inputType === 'historyUndo') undo();
        else redo();
        return;
    }
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
        e.preventDefault();
        insertTextAtCursor('\n');
        return;
    }
    const range = editorRange(editor);
    editorState.selectionStart = range?.start ?? 0;
    editorState.selectionEnd = range?.end ?? 0;
    if (range && range.start !== range.end && e.cancelable && !e.isComposing &&
        (e.inputType?.startsWith('delete') || (e.inputType === 'insertText' && e.data != null))) {
        e.preventDefault();
        applyEditorEdit(range.start, range.end, e.inputType === 'insertText' ? e.data : '');
    }
}

function editorRange(editor) {
    const selection = window.getSelection();
    if (!selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return null;
    // The trailing caret placeholder is outside the document text.
    const length = editorState.segments.at(-1)?.end ?? 0;
    return {
        start: Math.min(length, getAbsoluteOffset(editor, range.startContainer, range.startOffset)),
        end: Math.min(length, getAbsoluteOffset(editor, range.endContainer, range.endOffset))
    };
}

// Update editor to show text for selected node
function updateEditor(skipCursorRestore = false) {
    if (editorState.isUpdating) return;
    editorState.isUpdating = true;
    editorState.skipCursorRestore = skipCursorRestore;

    const editor = document.getElementById('editor');
    if (!editor) {
        editorState.isUpdating = false;
        return;
    }

    const selectedId = appState.tree.selected_node_id;

    if (!selectedId || !appState.tree.nodes[selectedId]) {
        editor.innerHTML = '';
        editorState.nodeId = null;
        editorState.segments = [];
        editorState.isUpdating = false;
        // Keep focus so user can type to create new root
        if (!isMobileView()) editor.focus();
        return;
    }

    editorState.nodeId = selectedId;

    refreshSegments();
    // Render with color-coded spans
    renderEditorContent(editor, editorState.segments);

    editorState.isUpdating = false;
}

// Render editor content with color-coded spans
function renderEditorContent(editor, segments) {
    // Save cursor position
    const selection = window.getSelection();
    let cursorOffset = 0;

    if (!editorState.skipCursorRestore && selection.rangeCount > 0) cursorOffset = getCursorPosition(editor);

    editor.replaceChildren();
    for (const segment of segments) {
        const span = document.createElement('span');
        span.dataset.nodeId = segment.nodeId;
        span.style.color = segment.type === 'human' ? 'var(--color-human)' : getModelColor(segment.model);
        span.title = segment.type === 'human' ? 'human'
            : `${segment.model || 'unknown'}\ntemp: ${segment.temperature ?? '?'}, min_p: ${segment.min_p ?? '?'}, max: ${segment.max_tokens ?? '?'}`;
        span.textContent = segment.text;
        editor.appendChild(span);
    }
    if (segments.at(-1)?.text.endsWith('\n')) editor.append('\u200B');

    // Restore cursor position (unless skipped due to tree structure change)
    if (!editorState.skipCursorRestore && cursorOffset > 0 && document.activeElement === editor) {
        restoreCursorPosition(editor, cursorOffset);
    }
    editorState.skipCursorRestore = false;
}

// Handle editor input
function handleEditorInput(e) {
    if (editorState.isUpdating) return;

    const editor = e.target;

    // Capture cursor position BEFORE processing (after browser's DOM update)
    // Cursor is positioned right after any inserted text
    const selection = window.getSelection();
    let cursorAfterInput = 0;
    if (selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        cursorAfterInput = getAbsoluteOffset(editor, range.startContainer, range.startOffset);
    }

    // Enter and paste insert literal newlines. Browsers add a placeholder <br> on deletion.
    const oldText = editorState.segments.map(s => s.text).join('');
    let newText = editor.textContent.replace(/\r\n?/g, '\n');
    if (oldText.endsWith('\n') && newText.endsWith('\u200B')) newText = newText.slice(0, -1);

    const {selectionStart, selectionEnd} = editorState;
    const insertedLength = newText.length - oldText.length + selectionEnd - selectionStart;
    if (insertedLength >= 0 && newText.startsWith(oldText.slice(0, selectionStart)) &&
        newText.slice(selectionStart + insertedLength) === oldText.slice(selectionEnd)) {
        if (oldText !== newText || selectionEnd !== selectionStart) {
            applyEditorEdit(selectionStart, selectionEnd, newText.slice(selectionStart, selectionStart + insertedLength), true);
        }
        return;
    }

    // A collapsed backspace/delete can remove a whole grapheme or word.
    const deleted = oldText.length - newText.length;
    if (deleted > 0 && oldText.slice(0, cursorAfterInput) + oldText.slice(cursorAfterInput + deleted) === newText) {
        applyEditorEdit(cursorAfterInput, cursorAfterInput + deleted, '', true);
        return;
    }

    // Autocorrect and composition can replace text outside the captured selection.
    let start = 0, end = oldText.length, after = newText.length;
    while (start < end && start < after && oldText[start] === newText[start]) start++;
    while (end > start && after > start && oldText[end - 1] === newText[after - 1]) {
        end--;
        after--;
    }
    applyEditorEdit(start, end, newText.slice(start, after), true);
}

// All offsets refer to the selected path before the edit, in UTF-16 code units.
function applyEditorEdit(start, end, text, fromDOM = false) {
    if (start === end && !text) return;
    const {nodes, selected_node_id: selectedId} = appState.tree;
    const segments = editorState.segments;
    const length = segments.at(-1)?.end ?? 0;
    pushUndoState(fromDOM ? editorState.selectionStart : start);
    editorState.structureChanged = false;
    const backspace = fromDOM && !text && start === end - 1 &&
        editorState.selectionStart === end && editorState.selectionEnd === end;

    if (backspace && end === length && handleLiveSplitBackspace(end)) {
        editorState.structureChanged = true;
    } else {
        exitLiveSplitMode();
        if (start !== end) editorState.inlineEditNodeId = null;
        if (start === 0 && end === length && (length || !selectedId)) {
            // Select-all replaces the entire tree, including unselected branches (spec 6).
            appState.tree.nodes = {};
            editorState.inlineEditNodeId = null;
            const root = text ? createNode(null, text, 'human', null, { x: 100, y: 200 }) : null;
            if (root) appState.tree.nodes[root.id] = root;
            updateSelectedNode(root?.id);
            editorState.structureChanged = true;
            if (root) panToNode(root.id);
        } else if (start === end) {
            insertIntoPath(start, text);
        } else {
            const first = findSegmentAtPosition(start);
            const node = nodes[first.nodeId];
            const whole = start === first.start && end === first.end;
            if (backspace && node.type === 'ai' && start === first.start && !whole && /^\s/.test(first.text)) {
                // A single backspace can trim leading model whitespace without forking.
                node.text = first.text.slice(1);
                editorState.structureChanged = true;
            } else if (node.type === 'human' && end <= first.end && !whole && !isConvergence(node)) {
                node.text = first.text.slice(0, start - first.start) + text + first.text.slice(end - first.start);
            } else if (node.type === 'human' && whole && !text && removeHumanBridge(node)) {
                editorState.structureChanged = true;
            } else {
                branchSelection(start, end, text);
            }
        }
    }

    refreshSegments();
    if (editorState.structureChanged) layoutTree(appState.tree.nodes);
    if (!fromDOM || editorState.structureChanged || segments.some(s => s.end === start) || text.includes('\n') ||
        segments.at(-1)?.text.endsWith('\n') || editorState.segments.at(-1)?.text.endsWith('\n')) {
        updateEditor(true);
        placeCursorAtPosition(start + text.length);
    }
    debouncedSave();
    debouncedRenderTree();
}

function replaceParent(child, oldId, newId) {
    child.parent_ids = getParentIds(child).map(id => id === oldId ? newId : id);
}

// Keep the original ID on the left. Only edges from this node move to the right.
function splitSegment(segment, position) {
    const nodes = appState.tree.nodes;
    const node = nodes[segment.nodeId];
    const offset = position - segment.start;
    node.text = node.text.replace(/\r\n?/g, '\n');
    const tail = createNode(node.id, node.text.slice(offset), node.type, node.model,
        { x: node.position.x + 320, y: node.position.y }, node);
    node.text = node.text.slice(0, offset);
    for (const child of getChildren(nodes, node.id)) replaceParent(child, node.id, tail.id);
    nodes[tail.id] = tail;
    return tail;
}

function humanChild(parent, text) {
    const node = createNode(parent?.id, text, 'human', null,
        { x: parent ? parent.position.x + 320 : 100, y: parent?.position.y ?? 200 });
    appState.tree.nodes[node.id] = node;
    return node;
}

function insertIntoPath(position, text) {
    const {nodes, selected_path: path, selected_node_id: selected} = appState.tree;
    const segment = findSegmentAtPosition(position);
    const current = nodes[segment?.nodeId ?? selected];
    const offset = position - (segment?.start ?? 0);
    const index = path.indexOf(current.id);
    const prev = nodes[path[index - 1]];
    const atEnd = position === (editorState.segments.at(-1)?.end ?? 0);
    const shared = !isLeaf(nodes, selected) || path.some(id => isConvergence(nodes[id])) ||
        getChildren(nodes, current.id).length > 1;
    const inline = editorState.inlineEditNodeId;
    if (!atEnd && offset === 0 && prev?.type === 'human' && getChildren(nodes, prev.id).length === 1 &&
        (!shared || prev.id === inline)) {
        prev.text += text;
        return;
    }
    if (current.type === 'human' && (!shared || current.id === inline) && (!atEnd || isLeaf(nodes, current.id))) {
        const value = segment?.text || '';
        current.text = value.slice(0, offset) + text + value.slice(offset);
        return;
    }

    editorState.structureChanged = true;
    if (atEnd) {
        const human = humanChild(nodes[selected], text);
        editorState.inlineEditNodeId = human.id;
        updateSelectedNode(human.id);
        return;
    }

    let left = offset ? current : prev;
    const right = offset ? splitSegment(segment, position) : current;
    const prefix = path.slice(0, index);
    if (offset) prefix.push(current.id);
    if (shared && !left) {
        left = humanChild(null, '');
        right.parent_ids = [left.id];
        prefix.push(left.id);
    }
    const human = humanChild(left, text);
    // In a shared continuation, keeping the direct edge preserves the other reading.
    if (shared) addParentToNode(right, human.id);
    else if (left) replaceParent(right, left.id, human.id);
    else right.parent_ids = [human.id];
    if (offset && !shared) right.splitFrom = current.id;
    editorState.inlineEditNodeId = human.id;
    appState.tree.selected_path = [...prefix, human.id, right.id, ...path.slice(index + 1)];
    updateSelectedNode(selected === current.id ? right.id : selected);
}

// Split the end first so both boundaries still refer to the original offsets.
// Original and edited paths converge at the first untouched character.
function branchSelection(start, end, text) {
    const {nodes, selected_path: path} = appState.tree;
    const first = findSegmentAtPosition(start);
    const last = findSegmentAtPosition(end - 1);
    const firstIndex = path.indexOf(first.nodeId);
    const lastIndex = path.indexOf(last.nodeId);
    const prefix = path.slice(0, firstIndex);
    const suffix = path.slice(lastIndex + 1);
    if (end < last.end) suffix.unshift(splitSegment(last, end).id);
    if (start > first.start) {
        splitSegment(first, start);
        prefix.push(first.nodeId);
    }
    if (!prefix.length) {
        const root = humanChild(null, '');
        nodes[first.nodeId].parent_ids = [root.id];
        prefix.push(root.id);
    }
    let parent = nodes[prefix.at(-1)];
    if (text) {
        parent = humanChild(parent, text);
        editorState.inlineEditNodeId = parent.id;
        prefix.push(parent.id);
    }
    if (suffix.length) {
        const next = nodes[suffix[0]];
        addParentToNode(next, parent.id);
    }
    appState.tree.selected_path = [...prefix, ...suffix];
    updateSelectedNode(suffix.at(-1) ?? parent.id);
    editorState.structureChanged = true;
}

// Removing text inserted into a model span rejoins its two original halves.
function removeHumanBridge(node) {
    const {nodes, selected_node_id: selected} = appState.tree;
    const parent = nodes[getParentIds(node)[0]];
    const children = getChildren(nodes, node.id);
    if (parent?.type !== 'ai' || isConvergence(node) || !children.some(child => child.type === 'ai')) return false;
    const tail = children[0];
    if (children.length === 1 && tail.splitFrom === parent.id && !isConvergence(tail) &&
        getChildren(nodes, parent.id).length === 1) {
        parent.text += tail.text;
        for (const child of getChildren(nodes, tail.id)) replaceParent(child, tail.id, parent.id);
        delete nodes[tail.id];
        delete nodes[node.id];
        updateSelectedNode(selected === node.id || selected === tail.id ? parent.id : selected);
    } else {
        deleteNodePreserveChildren(nodes, node.id);
        updateSelectedNode(selected === node.id ? parent.id : selected);
    }
    return true;
}

// Find segment at a text position
function findSegmentAtPosition(position) {
    for (const segment of editorState.segments) {
        // Use < for end because end is exclusive (position after last char)
        if (position >= segment.start && position < segment.end) {
            return segment;
        }
    }
    // Position is at or after the end - return last segment for appending
    return editorState.segments[editorState.segments.length - 1] || null;
}

// Refresh segments after tree modification
function refreshSegments() {
    const selectedId = appState.tree.selected_node_id;
    if (!selectedId) {
        editorState.segments = [];
        return;
    }

    // Use stored path as hint for DAG navigation
    const pathHint = appState.tree.selected_path || [];
    const path = getPathToNode(appState.tree.nodes, selectedId, pathHint);
    appState.tree.selected_path = path.map(n => n.id);
    editorState.segments = [];
    let position = 0;

    path.forEach(node => {
        // Normalize text to ensure consistent positions (handles imported \r\n)
        const text = (node.text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        if (text) {
            editorState.segments.push({
                nodeId: node.id,
                start: position,
                end: position + text.length,
                text: text,
                type: node.type,
                model: node.model,
                temperature: node.temperature,
                min_p: node.min_p,
                max_tokens: node.max_tokens
            });
            position += text.length;
        }
    });
}

function insertTextAtCursor(text) {
    const range = editorRange(document.getElementById('editor'));
    if (range) applyEditorEdit(range.start, range.end, text);
}

function handleEditorCut(e) {
    const range = editorRange(e.currentTarget);
    if (!range || range.start === range.end || !e.clipboardData) return;
    const value = editorState.segments.map(segment => segment.text).join('');
    e.clipboardData.setData('text/plain', value.slice(range.start, range.end));
    e.preventDefault();
    applyEditorEdit(range.start, range.end, '');
}

// Handle paste - plain text only, normalize line endings
function handleEditorPaste(e) {
    e.preventDefault();
    let text = e.clipboardData.getData('text/plain');
    if (!text) return;

    // Normalize line endings: \r\n → \n, lone \r → \n
    text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    insertTextAtCursor(text);
}

// Handle dragover - required to allow drop
function handleEditorDragover(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
}

// Handle drop - plain text only, normalize line endings
function handleEditorDrop(e) {
    e.preventDefault();
    let text = e.dataTransfer.getData('text/plain') || e.dataTransfer.getData('text');
    if (!text) return;

    // Normalize line endings
    text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    // Position cursor at drop point
    const range = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (!range) return;

    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    insertTextAtCursor(text);
}

// Handle keyboard shortcuts
function handleEditorKeydown(e) {
    if (e.isComposing) return;
    // Undo - prevent browser undo which conflicts with tree structure
    if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        e.preventDefault();
        undo();
        return;
    }

    // Redo (Ctrl+Y or Ctrl+Shift+Z)
    if ((e.key === 'y' && (e.ctrlKey || e.metaKey)) ||
        (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey) && e.shiftKey)) {
        e.preventDefault();
        redo();
        return;
    }

    // Ctrl+Enter to generate (splits at cursor if not at end)
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        generateFromCursor();
        return;
    }

    // Plain Enter - insert newline
    if (e.key === 'Enter') {
        e.preventDefault();
        insertTextAtCursor('\n');
    }

    // Escape - deselect (collapse selection to cursor)
    if (e.key === 'Escape') {
        const selection = window.getSelection();
        if (selection.rangeCount > 0) {
            const range = selection.getRangeAt(0);
            // Only act if there's an actual selection (not just a cursor)
            if (!range.collapsed) {
                e.preventDefault();
                // Collapse to the end of the selection
                range.collapse(false);
                selection.removeAllRanges();
                selection.addRange(range);
            }
        }
    }
}

// Get absolute character offset from DOM position
// DOM offset rules: for text nodes, offset is char index; for elements, offset is child index
function getAbsoluteOffset(container, node, offset) {
    // Edge case: node is the container itself
    if (node === container) {
        return sumTextInChildren(container, offset);
    }

    // Edge case: node is not inside container
    if (!container.contains(node)) {
        console.warn('[editor] getAbsoluteOffset: node not in container');
        return 0;
    }

    let total = 0;

    // Walk all nodes in document order
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_ALL, null, false);
    let current;

    while ((current = walker.nextNode())) {
        if (current === node) {
            // Found our node - add the offset within it
            if (node.nodeType === Node.TEXT_NODE) {
                return total + offset;
            } else {
                // Element node: offset is child index, sum text in children 0..offset-1
                return total + sumTextInChildren(node, offset);
            }
        }

        // Count text/br we pass
        if (current.nodeType === Node.TEXT_NODE) {
            total += current.textContent.length;
        } else if (current.nodeName === 'BR') {
            total += 1;
        }
    }

    // Node not found in walk - shouldn't happen if contains() passed
    console.warn('[editor] getAbsoluteOffset: node not found in tree walk');
    return total;
}

// Sum text length in first N children of an element (for element offset conversion)
function sumTextInChildren(element, childCount) {
    let total = 0;
    const children = element.childNodes;
    for (let i = 0; i < childCount && i < children.length; i++) {
        const child = children[i];
        if (child.nodeType === Node.TEXT_NODE) {
            total += child.textContent.length;
        } else if (child.nodeName === 'BR') {
            total += 1;
        } else if (child.nodeType === Node.ELEMENT_NODE) {
            // Recurse into nested elements (spans, etc)
            total += getTextLength(child);
        }
    }
    return total;
}

// Get total text length of an element (recursive)
function getTextLength(element) {
    let total = 0;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_ALL, null, false);
    let current;
    while ((current = walker.nextNode())) {
        if (current.nodeType === Node.TEXT_NODE) {
            total += current.textContent.length;
        } else if (current.nodeName === 'BR') {
            total += 1;
        }
    }
    return total;
}

// Place cursor at specific character position
function placeCursorAtPosition(offset) {
    const editor = document.getElementById('editor');
    if (!editor) return;
    editor.focus();
    restoreCursorPosition(editor, offset);
}

// Get current cursor position as character offset (returns 0 if no selection)
function getCursorPosition(container) {
    const selection = window.getSelection();
    if (!selection.rangeCount) return 0;
    const range = selection.getRangeAt(0);
    if (!container.contains(range.startContainer)) return 0;
    return getAbsoluteOffset(container, range.startContainer, range.startOffset);
}

// Restore cursor to character offset in container
// Handles text nodes, <br> elements, and edge cases
function restoreCursorPosition(container, offset) {
    // Safety: ensure offset is a valid number
    if (typeof offset !== 'number' || isNaN(offset)) {
        console.warn('[editor] restoreCursorPosition: invalid offset', offset);
        offset = 0;
    }

    // Edge case: empty container
    if (!container.hasChildNodes()) {
        const range = document.createRange();
        range.setStart(container, 0);
        range.collapse(true);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        return;
    }

    // Edge case: offset 0 or negative - place at very start
    if (offset <= 0) {
        const firstNode = findFirstTextOrBr(container);
        const range = document.createRange();
        if (firstNode && firstNode.nodeType === Node.TEXT_NODE) {
            range.setStart(firstNode, 0);
        } else if (firstNode && firstNode.nodeName === 'BR') {
            range.setStartBefore(firstNode);
        } else {
            range.setStart(container, 0);
        }
        range.collapse(true);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        return;
    }

    let remaining = offset;
    let lastValidNode = null;  // last text node or BR we saw
    let lastValidOffset = 0;   // offset within that node (or 0 for BR)

    const walker = document.createTreeWalker(container, NodeFilter.SHOW_ALL, null, false);
    let current;

    while ((current = walker.nextNode())) {
        if (current.nodeType === Node.TEXT_NODE) {
            const len = current.textContent.length;
            if (remaining <= len) {
                // Cursor lands in this text node
                setCursor(current, remaining);
                return;
            }
            remaining -= len;
            lastValidNode = current;
            lastValidOffset = len;
        } else if (current.nodeName === 'BR') {
            if (remaining <= 1) {
                // Cursor lands at this BR (after it)
                setCursorAfter(current);
                return;
            }
            remaining -= 1;
            lastValidNode = current;
            lastValidOffset = 0; // will use setStartAfter
        }
    }

    // Offset was beyond text length - place at end
    if (lastValidNode) {
        if (lastValidNode.nodeType === Node.TEXT_NODE) {
            setCursor(lastValidNode, lastValidOffset);
        } else {
            setCursorAfter(lastValidNode);
        }
    } else {
        // No text content at all - place at container start
        const range = document.createRange();
        range.setStart(container, 0);
        range.collapse(true);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
    }
}

// Helper: find first text node or BR in container
function findFirstTextOrBr(container) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_ALL, null, false);
    let current;
    while ((current = walker.nextNode())) {
        if (current.nodeType === Node.TEXT_NODE || current.nodeName === 'BR') {
            return current;
        }
    }
    return null;
}

// Helper: set cursor at position in text node
function setCursor(textNode, offset) {
    const range = document.createRange();
    // Clamp offset to valid range
    const maxOffset = textNode.textContent.length;
    range.setStart(textNode, Math.min(offset, maxOffset));
    range.collapse(true);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
}

// Helper: set cursor after a node (for BR elements)
function setCursorAfter(node) {
    const range = document.createRange();
    range.setStartAfter(node);
    range.collapse(true);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
}

function updateModelLegend() {
    const legend = document.getElementById('model-legend');
    const models = new Set(Object.values(appState.tree.nodes).filter(n => n.type === 'ai').map(n => n.model));
    legend.replaceChildren();
    for (const model of [null, ...models]) {
        const item = document.createElement('div');
        item.className = 'legend-item';
        const dot = document.createElement('span');
        dot.className = 'legend-dot';
        dot.style.background = model ? getModelColor(model) : 'var(--color-human)';
        const label = document.createElement('span');
        label.className = 'legend-name';
        label.title = label.textContent = model || 'Human';
        item.append(dot, label);
        legend.appendChild(item);
    }
}
