// generation.js - Generation workflow and sibling creation

let activeGenerations = new Map(); // nodeId -> AbortController
let lastRenderTime = 0;
const RENDER_THROTTLE_MS = 80;

// Mobile completions preview
const isMobileView = () => window.matchMedia('(max-width: 768px), (pointer: coarse) and (max-height: 500px)').matches;

function initMobileCompletions() {
    document.getElementById('editor').addEventListener('click', clearMobileCompletions);
    document.getElementById('dismiss-completions').addEventListener('click', clearMobileCompletions);
}

function addMobileCompletion(nodeId) {
    if (!isMobileView()) return;
    const container = document.getElementById('mobile-completions');
    if (!container) return;

    const node = appState.tree.nodes[nodeId];
    const item = document.createElement('button');
    item.className = 'mobile-completion-item loading';
    item.disabled = true;
    item.dataset.nodeId = nodeId;
    item.textContent = 'Generating...';

    // Set border color from model
    if (node && node.model) {
        item.style.borderColor = getModelColor(node.model);
    }

    item.addEventListener('click', () => {
        selectNode(nodeId);
        clearMobileCompletions();
        const editor = document.getElementById('editor');
        editor.scrollTop = editor.scrollHeight;
    });

    container.appendChild(item);
    container.classList.add('has-completions');
}

function updateMobileCompletion(nodeId, text) {
    if (!isMobileView()) return;
    const container = document.getElementById('mobile-completions');
    if (!container) return;

    const item = container.querySelector(`[data-node-id="${nodeId}"]`);
    if (item) {
        item.textContent = text.trimStart() || 'Generating…';
    }
}

function finishMobileCompletion(nodeId) {
    if (!isMobileView()) return;
    const container = document.getElementById('mobile-completions');
    if (!container) return;

    const item = container.querySelector(`[data-node-id="${nodeId}"]`);
    if (item) {
        item.classList.remove('loading');
        item.disabled = false;
    }
}

function removeMobileCompletion(nodeId) {
    const container = document.getElementById('mobile-completions');
    if (!container) return;
    const item = container.querySelector(`[data-node-id="${nodeId}"]`);
    if (item) item.remove();
    // If no items left, clear container
    if (!container.children.length) clearMobileCompletions();
}

function clearMobileCompletions() {
    const container = document.getElementById('mobile-completions');
    if (!container) return;
    container.innerHTML = '';
    container.classList.remove('has-completions');
}

// Get current settings from UI
function getCurrentSettings() {
    const local = appState.settings.local;
    const field = id => document.getElementById(id).value.trim();
    return {
        local,
        model: local ? `http://localhost:${appState.settings.local_port}/v1` : field('model-input'),
        api_key: local ? '' : field('api-key-input'),
        oai_api_key: field(local ? 'local-token' : 'oai-api-key-input'),
        oai_model: field(local ? 'local-model' : 'oai-model-input'),
        temperature: parseFloat(document.getElementById('temp-slider').value),
        min_p: parseFloat(document.getElementById('minp-slider').value),
        max_tokens: integerSetting('max-tokens-input'),
        n_siblings: integerSetting('siblings-input'),
        untitled_trick: !local && document.getElementById('untitled-toggle').checked
    };
}

// Generate completions for a parent node
async function generateCompletions(parentNodeId, overrideCount = null, { reroll = false, fromCursor = false } = {}) {
    const tree = appState.tree;
    if (localRequest) return;
    if (appState.settings.local && !document.getElementById('local-model').value) {
        const before = tree.selected_node_id;
        const original = getFullText(tree.nodes, before, tree.selected_path);
        const cursor = getCursorPosition(document.getElementById('editor'));
        const ready = document.getElementById('local-picker').hidden && await connectLocal();
        if (!appState.settings.local || tree !== appState.tree) return;
        if (!ready) {
            const sidebar = document.getElementById('sidebar');
            if (sidebar.classList.contains('collapsed') || isMobileView()) {
                document.getElementById('sidebar-expand-btn').click();
            }
            sidebar.querySelector('.sidebar-content').scrollTop = 0;
            return;
        }
        if (before !== tree.selected_node_id || original !== getFullText(tree.nodes, before, tree.selected_path) ||
            (fromCursor && cursor !== getCursorPosition(document.getElementById('editor')))) return;
    }

    if (fromCursor) {
        splitAtCursor();
        parentNodeId = tree.selected_node_id;
    }
    const settings = getCurrentSettings();
    const n = overrideCount ?? settings.n_siblings;
    const parent = tree.nodes[parentNodeId];

    if (!parent) {
        showError('Parent node not found');
        return;
    }

    // Get full prompt from root to parent
    const prompt = getFullText(tree.nodes, parentNodeId, tree.selected_path);

    if (!prompt.trim()) {
        showError('Cannot generate from empty prompt');
        return;
    }

    if (!settings.model) {
        showError('Enter a model or endpoint');
        return;
    }

    pushUndoState();
    const previous = reroll ? getChildren(tree.nodes, parentNodeId).filter(node =>
        node.type === 'ai' && !node.loading && !isConvergence(node) && isLeaf(tree.nodes, node.id)) : [];
    const startSelection = tree.selected_node_id;
    const { x, y } = treeCanvas.pan;
    const zoom = treeCanvas.zoom;
    const model = detectProvider(settings.model).provider === 'openai' && settings.oai_model || settings.model;
    const placeholders = Array.from({ length: n }, (_, i) => {
        const node = createNode(parentNodeId, '', 'ai', model,
            { x: parent.position.x + 320, y: parent.position.y + i * 80 }, settings);
        node.loading = true;
        tree.nodes[node.id] = node;
        activeGenerations.set(node.id, new AbortController());
        return node;
    });

    layoutTree(tree.nodes);
    renderTree();
    showGeneratingUI(true);
    if (activeGenerations.size === n) clearMobileCompletions();
    placeholders.forEach(node => addMobileCompletion(node.id));

    let firstError;
    const results = await Promise.all(placeholders.map(async node => {
        const { signal } = activeGenerations.get(node.id);
        try {
            const text = await streamCompletion(settings, prompt, fullText => {
                if (signal.aborted || tree.nodes[node.id] !== node) return;
                node.text = fullText;
                updateMobileCompletion(node.id, fullText);
                const now = Date.now();
                if (now - lastRenderTime >= RENDER_THROTTLE_MS) {
                    lastRenderTime = now;
                    updateLoadingNodes();
                }
            }, signal);
            if (signal.aborted || tree.nodes[node.id] !== node) return;
            if (!text) throw new Error('The model returned an empty completion');
            node.text = text;
            node.loading = false;
            finishMobileCompletion(node.id);
            return node;
        } catch (error) {
            if (!signal.aborted) {
                const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/i.test(settings.model);
                firstError ??= local && error instanceof TypeError
                    ? `${error.message}. Check that the local server is running and allows CORS from this page.`
                    : error.message;
            }
        } finally {
            activeGenerations.delete(node.id);
            if (!signal.aborted && appState.tree === tree) {
                if (node.loading) {
                    delete tree.nodes[node.id];
                    removeMobileCompletion(node.id);
                }
                renderTree();
            }
        }
    }));

    if (appState.tree !== tree) return;
    showGeneratingUI(activeGenerations.size > 0);
    if (firstError) showError(firstError);
    const completed = results.filter(node => node && tree.nodes[node.id] === node);
    if (tree.nodes[parentNodeId] !== parent) return;
    if (!completed.length) {
        layoutTree(tree.nodes);
        renderTree();
        return;
    }

    if (reroll && completed.length === n) {
        for (const node of previous) {
            if (isLeaf(tree.nodes, node.id) && !isConvergence(node)) delete tree.nodes[node.id];
        }
        if (!tree.nodes[tree.selected_node_id] || tree.selected_node_id === startSelection) {
            selectNode(parentNodeId);
        }
    }
    layoutTree(tree.nodes);
    saveTree();
    renderTree();
    if (tree.selected_node_id === parentNodeId && zoom === treeCanvas.zoom &&
        x === treeCanvas.pan.x && y === treeCanvas.pan.y) {
        fitTree(isMobileView() ? completed : [parent, ...completed], treeCanvas.zoom);
    }
    if (fromCursor && n === 1 && tree.selected_node_id === parentNodeId) {
        selectNode(completed[0].id);
        clearMobileCompletions();
        const editor = document.getElementById('editor');
        if (document.activeElement === editor) placeCursorAtPosition(editorState.segments.at(-1)?.end ?? 0);
        editor.scrollTop = editor.scrollHeight;
    }
    return completed[0].id;
}

function cancelAllGenerations() {
    for (const [id, controller] of activeGenerations) {
        controller.abort();
        delete appState.tree.nodes[id];
    }
    activeGenerations.clear();
    layoutTree(appState.tree.nodes);
    showGeneratingUI(false);
    clearMobileCompletions();
    saveTree();
    renderTree();
}

function rerollSiblings() {
    const parentId = appState.tree.selected_path.at(-2);
    if (!parentId) return showError('Select a branch to reroll');
    return generateCompletions(parentId, null, { reroll: true });
}

// Show/hide generating UI state
function showGeneratingUI(isGenerating) {
    const generateBtn = document.getElementById('generate-btn');
    const cancelBtn = document.getElementById('cancel-btn');

    document.getElementById('tree-cancel-btn').hidden = !isGenerating;
    if (isGenerating) {
        generateBtn.style.display = 'none';
        cancelBtn.style.display = 'flex';
    } else {
        generateBtn.style.display = 'flex';
        cancelBtn.style.display = 'none';
    }
}
