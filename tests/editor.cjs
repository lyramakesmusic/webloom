// Run with node tests/editor.cjs and Playwright available to Node.
// Each engine uses a disposable browser context. Clipboard events use an in-memory DataTransfer.
const { chromium, webkit } = require('playwright');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');

function exerciseEditor() {
    const editor = document.getElementById('editor');
    const chain = [[null, 'ab'], ['X', 'cd'], ['Y', 'ef'], [null, 'gh'], ['Z', 'ij']];
    let checks = 0;

    function load(parts) {
        const nodes = {};
        let last = null;
        for (const [model, text] of parts) {
            const node = createNode(last, text, model ? 'ai' : 'human', model);
            nodes[node.id] = node;
            last = node.id;
        }
        appState.tree = {nodes, selected_path: [], selected_node_id: null};
        exitLiveSplitMode();
        editorState.inlineEditNodeId = null;
        undoStack = [];
        redoStack = [];
        updateSelectedNode(last);
        updateEditor(true);
        editor.focus();
    }

    function select(a, b) {
        placeCursorAtPosition(a);
        const start = getSelection().getRangeAt(0).cloneRange();
        placeCursorAtPosition(b);
        const end = getSelection().getRangeAt(0).cloneRange();
        const [anchor, focus] = checks % 2 ? [end, start] : [start, end];
        getSelection().setBaseAndExtent(anchor.startContainer, anchor.startOffset, focus.startContainer, focus.startOffset);
    }

    function clipboard(type, text) {
        const data = new DataTransfer();
        if (type === 'paste') data.setData('text/plain', text);
        const event = new Event(type, {bubbles: true, cancelable: true});
        Object.defineProperty(event, 'clipboardData', {value: data});
        editor.dispatchEvent(event);
        if (!event.defaultPrevented) throw Error('Unhandled ' + type);
        return data.getData('text/plain');
    }

    function expect(text, authors, caret) {
        const restored = importTree(exportTree(appState.tree));
        const actual = [
            editorState.segments.map(s => s.text).join(''),
            editor.textContent.replace(/\u200b/g, ''),
            getFullText(restored.nodes, restored.selected_node_id, restored.selected_path),
            editorState.segments.map(s => (s.model || '-').repeat(s.text.length)).join(''),
            getCursorPosition(editor)
        ];
        const expected = [text, text, text, authors, caret];
        if (actual.some((value, i) => value !== expected[i])) throw Error(JSON.stringify({checks, actual, expected}));
        checks++;
    }

    for (const parts of [chain, [[null, 'aa'], ['X', 'aa'], [null, 'a'], ['Y', 'aa']],
        [[null, 'h\n'], ['X', ' t'], ['Y', 't\n']], [['X', 'aa'], ['Y', 'bb'], ['Z', 'cc']]]) {
        const raw = parts.map(([, text]) => text).join('');
        const authors = parts.map(([model, text]) => (model || '-').repeat(text.length)).join('');
        for (let a = 0; a <= raw.length; a++) {
            for (let b = a; b <= raw.length; b++) {
                for (const insert of ['', 'x', 'a', 'a\n\nb\n', raw.slice(a, b) + '!']) {
                    if (a === b && !insert) continue;
                    load(parts);
                    select(a, b);
                    if (insert) clipboard('paste', insert);
                    else if (clipboard('cut') !== raw.slice(a, b)) throw Error('Wrong clipboard text');
                    expect(raw.slice(0, a) + insert + raw.slice(b),
                        authors.slice(0, a) + '-'.repeat(insert.length) + authors.slice(b), a + insert.length);
                }
            }
        }
    }

    function hasOriginal(node, text, authors) {
        if (!text.endsWith(node.text) || !authors.endsWith((node.model || '-').repeat(node.text.length))) return false;
        const end = text.length - node.text.length;
        if (isRoot(node)) return end === 0;
        return getParentIds(node).some(id => hasOriginal(appState.tree.nodes[id], text.slice(0, end), authors.slice(0, end)));
    }

    const raw = 'abcdefghij', authors = '--XXYY--ZZ';
    for (let a = 0; a < raw.length; a++) {
        for (let b = a + 1; b <= raw.length; b++) {
            const after = raw.slice(0, a) + raw.slice(b);
            const credits = authors.slice(0, a) + authors.slice(b);
            for (let i = 0; i <= after.length; i++) {
                load(chain);
                select(a, b);
                const cut = clipboard('cut');
                select(i, i);
                clipboard('paste', cut);
                const moved = after.slice(0, i) + cut + after.slice(i);
                const labels = credits.slice(0, i) + '-'.repeat(cut.length) + credits.slice(i);
                expect(moved, labels, i + cut.length);
                if (after && /[XYZ]/.test(authors.slice(a, b)) &&
                    !Object.values(appState.tree.nodes).some(n => hasOriginal(n, raw, authors))) {
                    throw Error('Original lost after moving [' + a + ', ' + b + ') to ' + i);
                }
                undo();
                expect(after, credits, i);
                undo();
                expect(raw, authors, a);
                redo();
                redo();
                expect(moved, labels, i + cut.length);
            }
        }
    }

    // The same caret can be represented by either span or their parent.
    for (const side of ['left', 'right', 'parent']) {
        load(chain);
        const [left, right] = [editor.children[1], editor.children[2]];
        if (side === 'left') getSelection().collapse(left.firstChild, 2);
        if (side === 'right') getSelection().collapse(right.firstChild, 0);
        if (side === 'parent') getSelection().collapse(editor, 2);
        clipboard('paste', '🎵\r\n');
        expect('abcd🎵\nefghij', '--XX---YY--ZZ', 7);
    }

    load(chain);
    select(3, 3);
    clipboard('paste', 'bridge');
    select(3, 9);
    clipboard('cut');
    expect(raw, authors, 3);
    if (editorState.segments.length !== chain.length) throw Error('Split AI span did not recombine');
    return checks;
}

async function run(engine) {
    const browser = await engine.launch();
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.route('https://**', route => route.abort());
        await page.goto(pathToFileURL(resolve(__dirname, '../index.html')).href, {waitUntil: 'domcontentloaded'});
        const count = await page.evaluate(exerciseEditor);
        assert.deepEqual(errors, []);
        console.log(engine.name(), count, 'clipboard and history checks passed');
    } finally {
        await browser.close();
    }
}

Promise.all([run(chromium), run(webkit)]).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
