// app.js - Main application initialization and state management

const DEFAULT_PORT = 1234;

// Global app state
let appState = {
    tree: {
        nodes: {},
        selected_node_id: null,
        selected_path: []  // DAG: array of node IDs from root to selected, determines which parent path to follow
    },
    settings: {
        local: true,
        local_port: DEFAULT_PORT,
        local_model: '',
        model: '',
        api_key: '',
        temperature: 0.9,
        min_p: 0.01,
        max_tokens: 32,
        n_siblings: 3,
        untitled_trick: false
    },
    ui: {
        sidebar_collapsed: false,
        left_panel_width: 50, // percentage
        canvas: {
            zoom: 1,
            pan: { x: 0, y: 0 }
        }
    }
};

// LocalStorage keys
const STORAGE_KEY_TREE = 'webloom-tree';
const STORAGE_KEY_SETTINGS = 'webloom-settings';
const STORAGE_KEY_UI = 'webloom-ui';

// Initialize application
function init() {
    // Load persisted state
    loadSettings();
    loadTree();
    loadUIState();

    // Apply settings to UI
    applySettingsToUI();

    // Initialize components
    initTreeCanvas();
    initEditor();
    initSidebar();
    initPanelResizer();
    initPanelDrag();
    initBottomBar();
    initToast();
    initPopups();
    initMobile();
    initMobileCompletions();

    // Restore panel order if swapped
    restorePanelOrder();

    // Initial render
    renderTree();
    updateEditor();

    // Set up auto-save
    setupAutoSave();
}

// Restore panel order from saved state (default is Editor-left, Tree-right)
function restorePanelOrder() {
    if (appState.ui.panels_swapped) {
        const mainContent = document.querySelector('.main-content');
        const treePanel = document.getElementById('tree-panel');
        const editorPanel = document.getElementById('editor-panel');
        const resizer = document.getElementById('panel-resizer');

        // Swap to Tree-left, Editor-right
        mainContent.insertBefore(treePanel, editorPanel);
        mainContent.insertBefore(resizer, editorPanel);
    }

    // Apply saved panel width to left panel (after order is set)
    if (appState.ui.left_panel_width) {
        const container = document.querySelector('.main-content');
        const leftPanel = container?.querySelector('.panel');
        if (leftPanel) {
            leftPanel.style.flex = `0 0 ${appState.ui.left_panel_width}%`;
        }
    }
}

// ============================================
// SETTINGS
// ============================================

function loadSettings() {
    try {
        const saved = localStorage.getItem(STORAGE_KEY_SETTINGS);
        if (saved) {
            const settings = JSON.parse(saved);
            if (settings.local === undefined) {
                const endpoint = settings.model?.trim();
                settings.local = !endpoint || /^http:\/\/(localhost|127\.0\.0\.1):1234\/v1\/?$/i.test(endpoint);
                if (settings.local) {
                    settings.local_model = settings.oai_model || '';
                    settings.model = settings.oai_model = '';
                }
            }
            Object.assign(appState.settings, settings);
        }
    } catch (e) {
        console.error('Failed to load settings:', e);
    }
}

function saveSettings() {
    try {
        localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(appState.settings));
    } catch (e) {
        console.error('Failed to save settings:', e);
    }
}

function applySettingsToUI() {
    document.getElementById('local-port').value = appState.settings.local_port;
    document.getElementById('model-input').value = appState.settings.model;
    document.getElementById('oai-model-input').value = appState.settings.oai_model || '';
    document.getElementById('api-key-input').value = appState.settings.api_key || '';
    document.getElementById('temp-slider').value = appState.settings.temperature ?? 0.9;
    document.getElementById('temp-value').value = appState.settings.temperature ?? 0.9;
    document.getElementById('minp-slider').value = appState.settings.min_p ?? 0.01;
    document.getElementById('minp-value').value = appState.settings.min_p ?? 0.01;
    document.getElementById('max-tokens-input').value = appState.settings.max_tokens || 32;
    document.getElementById('siblings-input').value = appState.settings.n_siblings || 3;
    document.getElementById('untitled-toggle').checked = appState.settings.untitled_trick || false;

    showConnection(appState.settings.local);
}

function integerSetting(id) {
    const input = document.getElementById(id);
    const value = Math.round(input.value === '' ? Number(input.defaultValue) : input.valueAsNumber);
    return Math.min(Number(input.max), Math.max(Number(input.min), value));
}

function updateSettingsFromUI() {
    appState.settings.model = document.getElementById('model-input').value;
    appState.settings.oai_model = document.getElementById('oai-model-input').value.trim();
    appState.settings.api_key = document.getElementById('api-key-input').value;
    appState.settings.temperature = parseFloat(document.getElementById('temp-slider').value);
    appState.settings.min_p = parseFloat(document.getElementById('minp-slider').value);
    appState.settings.max_tokens = integerSetting('max-tokens-input');
    appState.settings.n_siblings = integerSetting('siblings-input');
    appState.settings.untitled_trick = document.getElementById('untitled-toggle').checked;

    updateModelDisplay();

    saveSettings();
}

function setupSettingsListeners() {
    document.getElementById('local-tab').addEventListener('click', () => showConnection(true));
    document.getElementById('other-tab').addEventListener('click', () => showConnection(false));
    document.getElementById('local-connect').addEventListener('click', connectLocal);
    document.getElementById('local-settings').addEventListener('click', () => {
        showLocalOptions(document.getElementById('local-options').hidden);
    });
    document.getElementById('local-model').addEventListener('change', event => {
        appState.settings.local_model = event.target.value;
        saveSettings();
        updateLocalSelection();
    });
    for (const id of ['local-port', 'local-token']) {
        const input = document.getElementById(id);
        input.addEventListener('input', () => {
            resetLocalConnection();
            if (id === 'local-port') {
                appState.settings.local_model = '';
                if (input.value && input.validity.valid) {
                    appState.settings.local_port = input.valueAsNumber;
                    saveSettings();
                }
            }
        });
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') connectLocal();
        });
    }

    const siblings = document.getElementById('siblings-input');
    for (const [id, delta] of [['siblings-less', -1], ['siblings-more', 1]]) {
        document.getElementById(id).addEventListener('click', () => {
            siblings.stepUp(delta);
            updateSettingsFromUI();
        });
    }

    document.getElementById('reset-sampling').addEventListener('click', () => {
        for (const id of ['siblings-input', 'max-tokens-input', 'temp-slider', 'minp-slider']) {
            const input = document.getElementById(id);
            input.value = input.defaultValue;
            input.dispatchEvent(new Event('input'));
        }
        updateSettingsFromUI();
    });

    const model = document.getElementById('model-input');
    model.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            model.blur();
        }
    });
    model.addEventListener('input', () => {
        if (model.value.includes('\n')) model.value = model.value.replace(/\n/g, '');
    });

    // Slider sync
    const sliderPairs = [
        { slider: 'temp-slider', value: 'temp-value' },
        { slider: 'minp-slider', value: 'minp-value' }
    ];

    sliderPairs.forEach(({ slider, value }) => {
        const sliderEl = document.getElementById(slider);
        const valueEl = document.getElementById(value);

        function syncSlider() {
            valueEl.value = sliderEl.value;
            sliderEl.style.setProperty('--progress', 100 * sliderEl.valueAsNumber / sliderEl.max + '%');
        }
        syncSlider();
        sliderEl.addEventListener('input', () => {
            syncSlider();
            updateSettingsFromUI();
        });

        valueEl.addEventListener('change', () => {
            if (valueEl.value !== '') sliderEl.value = valueEl.value;
            syncSlider();
            updateSettingsFromUI();
        });
    });

    // Other inputs
    ['model-input', 'oai-model-input', 'api-key-input', 'max-tokens-input', 'siblings-input', 'untitled-toggle'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', () => {
                if (el.type === 'number') el.value = integerSetting(id);
                updateSettingsFromUI();
                if (id === 'model-input') {
                    updateProviderDetection(true);
                }
            });

            // Also on input for text fields
            if (el.type === 'text' || el.type === 'password' || el === model) {
                el.addEventListener('input', () => {
                    updateSettingsFromUI();
                    if (id === 'model-input') {
                        updateProviderDetection(true);
                    }
                });
            }
        }
    });
}

function updateProviderDetection(modelChanged = false) {
    const modelInput = document.getElementById('model-input');
    const detectedSpan = document.getElementById('provider-detected');
    const detection = detectProvider(modelInput.value);

    detectedSpan.textContent = detection.provider === 'openrouter' ? 'OpenRouter' : 'OpenAI-Compatible';

    document.getElementById('router-key-group').hidden = detection.provider === 'openai';
    document.getElementById('oai-key-group').hidden = detection.provider !== 'openai';
    document.getElementById('oai-model-group').hidden = detection.provider !== 'openai';
    document.getElementById('untitled-toggle').closest('.control-group').hidden =
        appState.settings.local || !needsUntitledTrick(detection.model);

    // Auto-enable untitled.txt trick for Anthropic models
    const untitledToggle = document.getElementById('untitled-toggle');
    if (modelChanged && needsUntitledTrick(detection.model)) {
        untitledToggle.checked = true;
        appState.settings.untitled_trick = true;
        saveSettings();
    }
}

// LM Studio discovery runs only in response to Connect or a generation action.
let localRequest = null;

function updateModelDisplay() {
    const settings = appState.settings;
    document.getElementById('model-display').textContent = settings.local
        ? document.getElementById('local-model').value || 'LM Studio'
        : settings.model || 'No model';
}

function showConnection(local) {
    if (appState.settings.local !== local) {
        if (localRequest) resetLocalConnection();
        appState.settings.local = local;
        saveSettings();
    }
    document.getElementById('local-tab').setAttribute('aria-pressed', local);
    document.getElementById('other-tab').setAttribute('aria-pressed', !local);
    document.getElementById('local-controls').hidden = !local;
    document.getElementById('other-controls').hidden = local;
    updateProviderDetection();
    updateModelDisplay();
}

function showLocalOptions(open) {
    document.getElementById('local-options').hidden = !open;
    document.getElementById('local-settings').setAttribute('aria-expanded', open);
}

function localStatus(message, state = '') {
    const status = document.getElementById('local-status');
    status.textContent = message;
    status.dataset.state = state;
}

function resetLocalConnection() {
    localRequest?.abort();
    localRequest = null;
    const button = document.getElementById('local-connect');
    button.disabled = false;
    button.textContent = 'Connect';
    document.getElementById('local-picker').hidden = true;
    document.getElementById('local-model').replaceChildren();
    localStatus('Uses LM Studio on this device.');
    updateModelDisplay();
}

function updateLocalSelection() {
    const picker = document.getElementById('local-model');
    picker.title = picker.value;
    updateModelDisplay();
    localStatus(picker.value ? 'Connected' : 'Connected. Choose a model.', 'ready');
}

async function connectLocal() {
    if (localRequest) return false;
    const port = document.getElementById('local-port');
    if (!port.value || !port.validity.valid) {
        showLocalOptions(true);
        localStatus('Enter a port between 1 and 65535.', 'error');
        return false;
    }
    const button = document.getElementById('local-connect');
    const picker = document.getElementById('local-model');
    const token = document.getElementById('local-token').value.trim();
    const request = localRequest = new AbortController();
    const timer = setTimeout(() => request.abort(), 15000);
    button.disabled = true;
    button.textContent = 'Connecting…';
    localStatus('Allow access to this device if prompted.');
    try {
        const result = await listLocalModels(`http://localhost:${port.valueAsNumber}`, token, request.signal);
        if (localRequest !== request) return false;
        if (result.authRequired) {
            showLocalOptions(true);
            localStatus(token ? 'LM Studio rejected this token. Check it and retry.' : 'Enter your LM Studio API token and retry.', 'error');
            return false;
        }
        const { loaded, available } = result;
        const ids = [...loaded, ...available];
        if (!ids.length) {
            localStatus('No language models found. Download a model in LM Studio, then retry.', 'error');
            return false;
        }
        const saved = appState.settings.local_model;
        const selected = ids.includes(saved) ? saved :
            loaded.length === 1 ? loaded[0] : ids.length === 1 ? ids[0] : '';
        picker.replaceChildren();
        if (!selected) {
            const placeholder = new Option('Choose a model…', '');
            placeholder.disabled = true;
            picker.append(placeholder);
        }
        for (const [label, models] of [['Loaded', loaded], ['Available', available]]) {
            if (!models.length) continue;
            const group = document.createElement('optgroup');
            group.label = label;
            for (const id of models) group.append(new Option(id, id));
            picker.append(group);
        }
        picker.value = selected;
        document.getElementById('local-picker').hidden = false;
        showLocalOptions(false);
        updateLocalSelection();
        return Boolean(selected);
    } catch (error) {
        if (localRequest !== request) return false;
        if (error.name === 'AbortError' || error instanceof TypeError) {
            localStatus('Can’t reach LM Studio on this device.\n1. In Developer, start the server.\n2. Server Settings → Enable CORS.\n3. Allow browser access and retry.', 'error');
        } else {
            localStatus(error instanceof SyntaxError ? 'Unexpected server response. Check the port in server settings.' : error.message, 'error');
        }
        return false;
    } finally {
        clearTimeout(timer);
        if (localRequest === request) {
            localRequest = null;
            button.disabled = false;
            const failed = document.getElementById('local-status').dataset.state === 'error';
            if (failed) {
                document.getElementById('local-picker').hidden = true;
                picker.replaceChildren();
                updateModelDisplay();
            }
            button.textContent = failed ? 'Retry' : 'Refresh models';
        }
    }
}

// ============================================
// TREE PERSISTENCE
// ============================================

function loadTree() {
    try {
        const saved = localStorage.getItem(STORAGE_KEY_TREE);
        if (saved) appState.tree = importTree(saved);
    } catch (e) {
        console.error('Failed to load tree:', e);
        showError('Could not load the saved tree. ' + e.message);
    }
}

function saveTree() {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
    try {
        localStorage.setItem(STORAGE_KEY_TREE, JSON.stringify(treeSnapshot(appState.tree)));
    } catch (e) {
        console.error('Failed to save tree:', e);
        showError('Could not save locally. Export the tree to keep your changes.');
    }
}

function setupAutoSave() {
    function flushChanges() {
        if (saveDebounceTimer !== null || activeGenerations.size) saveTree();
    }
    window.addEventListener('pagehide', flushChanges);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) flushChanges();
    });
}

// ============================================
// UI STATE
// ============================================

function loadUIState() {
    try {
        const saved = localStorage.getItem(STORAGE_KEY_UI);
        if (saved) {
            const ui = JSON.parse(saved);
            appState.ui = { ...appState.ui, ...ui };

            // Apply canvas state
            if (ui.canvas) {
                treeCanvas.zoom = ui.canvas.zoom || 1;
                treeCanvas.pan = ui.canvas.pan || { x: 0, y: 0 };
                updateTreeViewport();
            }

            // Store panel width (applied later after panel order is restored)
            const width = ui.left_panel_width || ui.tree_panel_width; // fallback for old saves
            if (width) {
                appState.ui.left_panel_width = width;
            }
        }
    } catch (e) {
        console.error('Failed to load UI state:', e);
    }
}

function saveUIState() {
    try {
        appState.ui.canvas = {
            zoom: treeCanvas.zoom,
            pan: treeCanvas.pan
        };

        localStorage.setItem(STORAGE_KEY_UI, JSON.stringify(appState.ui));
    } catch (e) {
        console.error('Failed to save UI state:', e);
    }
}

// ============================================
// SIDEBAR
// ============================================

function initSidebar() {
    const sidebar = document.getElementById('sidebar');
    const collapseBtn = document.getElementById('sidebar-collapse-btn');
    const expandBtn = document.getElementById('sidebar-expand-btn');
    const overlay = document.getElementById('sidebar-overlay');


    function closeMobileSidebar() {
        sidebar.classList.remove('mobile-open');
        overlay.classList.remove('show');
    }

    function openMobileSidebar() {
        sidebar.classList.add('mobile-open');
        overlay.classList.add('show');
    }

    collapseBtn.addEventListener('click', (e) => {
        if (isMobileView()) {
            closeMobileSidebar();
        } else {
            sidebar.classList.add('collapsed');
            expandBtn.style.display = 'flex';
            appState.ui.sidebar_collapsed = true;
            saveUIState();
        }
    });

    expandBtn.addEventListener('click', (e) => {
        if (isMobileView()) {
            openMobileSidebar();
        } else {
            sidebar.classList.remove('collapsed');
            expandBtn.style.display = 'none';
            appState.ui.sidebar_collapsed = false;
            saveUIState();
        }
    });

    // Click overlay to close (only if clicking directly on overlay, not bubbled)
    overlay?.addEventListener('click', (e) => {
        if (e.target === overlay) {
            closeMobileSidebar();
        }
    });

    // Prevent sidebar clicks from accidentally closing (touch event weirdness)
    sidebar?.addEventListener('click', (e) => {
        e.stopPropagation();
    });

    // Apply saved state (desktop only)
    if (appState.ui.sidebar_collapsed && !isMobileView()) {
        sidebar.classList.add('collapsed');
        expandBtn.style.display = 'flex';
    }

    // Export/Import
    document.getElementById('export-tree-btn').addEventListener('click', exportTreeToFile);
    document.getElementById('import-tree-btn').addEventListener('click', () => {
        document.getElementById('import-tree-input').click();
    });
    document.getElementById('import-tree-input').addEventListener('change', handleTreeImport);

    // Settings listeners
    setupSettingsListeners();
}

function exportTreeToFile() {
    const treeJson = exportTree(appState.tree);
    const blob = new Blob([treeJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;

    // Generate filename with datetime
    const now = new Date();
    const datetime = now.toISOString().slice(0, 19).replace(/[T:]/g, '-');
    a.download = `webloom-tree-${datetime}.json`;

    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

function handleTreeImport(e) {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
        try {
            const tree = importTree(event.target.result);

            if (!confirm('This will replace your current tree. Continue?')) {
                return;
            }

            if (activeGenerations.size) cancelAllGenerations();
            clearMobileCompletions();
            pushUndoState();
            exitLiveSplitMode();
            editorState.inlineEditNodeId = null;
            appState.tree = tree;

            saveTree();
            renderTree();
            updateEditor();

            // Pan to selected node
            if (appState.tree.selected_node_id) {
                panToNode(appState.tree.selected_node_id);
            }
        } catch (err) {
            showError('Failed to import tree: ' + err.message);
        }
    };

    reader.readAsText(file);
    e.target.value = ''; // Reset input
}

// ============================================
// PANEL RESIZER
// ============================================

function initPanelResizer() {
    const resizer = document.getElementById('panel-resizer');
    let isResizing = false;

    resizer.addEventListener('mousedown', (e) => {
        isResizing = true;
        document.body.style.cursor = 'ew-resize';
        document.body.style.userSelect = 'none';
    });

    document.addEventListener('mousemove', (e) => {
        if (!isResizing) return;

        const container = document.querySelector('.main-content');
        const containerRect = container.getBoundingClientRect();
        const newWidth = ((e.clientX - containerRect.left) / containerRect.width) * 100;

        // Clamp between 20% and 80%
        const clampedWidth = Math.max(20, Math.min(80, newWidth));

        // Always resize the LEFT panel (first child panel in DOM)
        const leftPanel = container.querySelector('.panel');
        leftPanel.style.flex = `0 0 ${clampedWidth}%`;

        appState.ui.left_panel_width = clampedWidth;
    });

    document.addEventListener('mouseup', () => {
        if (isResizing) {
            isResizing = false;
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            saveUIState();
        }
    });
}

// Setup panel tab drag-and-drop for reordering
function initPanelDrag() {
    const tabs = document.querySelectorAll('.panel-title[draggable="true"]');
    const headers = document.querySelectorAll('.panel-header');
    let draggedTab = null;
    let draggedPanel = null;

    tabs.forEach(tab => {
        tab.addEventListener('dragstart', (e) => {
            draggedTab = tab;
            draggedPanel = tab.dataset.panel;
            tab.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', tab.dataset.panel);
        });

        tab.addEventListener('dragend', () => {
            tab.classList.remove('dragging');
            headers.forEach(h => h.classList.remove('drag-over'));
            draggedTab = null;
            draggedPanel = null;
        });
    });

    // Make entire header a valid drop zone
    headers.forEach(header => {
        const panel = header.closest('.panel');
        const panelId = panel?.dataset.panel;

        header.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (draggedPanel && draggedPanel !== panelId) {
                header.classList.add('drag-over');
            }
        });

        header.addEventListener('dragleave', (e) => {
            // Only remove if actually leaving the header (not entering a child)
            if (!header.contains(e.relatedTarget)) {
                header.classList.remove('drag-over');
            }
        });

        header.addEventListener('drop', (e) => {
            e.preventDefault();
            header.classList.remove('drag-over');

            if (!draggedPanel || draggedPanel === panelId) return;

            // Swap panels
            const mainContent = document.querySelector('.main-content');
            const treePanel = document.getElementById('tree-panel');
            const editorPanel = document.getElementById('editor-panel');
            const resizer = document.getElementById('panel-resizer');

            // Determine current order and swap
            const treePanelFirst = treePanel.compareDocumentPosition(editorPanel) & Node.DOCUMENT_POSITION_FOLLOWING;

            if (treePanelFirst) {
                // Tree is first, swap to Editor first
                mainContent.insertBefore(editorPanel, treePanel);
                mainContent.insertBefore(resizer, treePanel);
            } else {
                // Editor is first, swap to Tree first
                mainContent.insertBefore(treePanel, editorPanel);
                mainContent.insertBefore(resizer, editorPanel);
            }

            const [left, right] = mainContent.querySelectorAll('.panel');
            left.style.flex = `0 0 ${appState.ui.left_panel_width}%`;
            right.style.flex = '';
            // Save the order
            appState.ui.panels_swapped = !treePanelFirst;
            saveUIState();
        });
    });
}

// ============================================
// BOTTOM BAR
// ============================================

function initBottomBar() {
    // Keep the editor selection when a toolbar button is pressed.
    document.querySelector('.editor-bottom-bar').addEventListener('mousedown', e => {
        if (e.target.closest('button')) e.preventDefault();
    });
    // Generate button - splits at cursor if not at end, then generates
    document.getElementById('generate-btn').addEventListener('click', () => {
        generateFromCursor();
    });

    // Cancel button
    document.getElementById('cancel-btn').addEventListener('click', cancelAllGenerations);
    document.getElementById('tree-cancel-btn').addEventListener('click', cancelAllGenerations);

    // Tree panel autoformat button (mobile)
    document.getElementById('tree-autoformat-btn')?.addEventListener('click', () => {
        pushUndoState();
        autoformatTree(appState.tree.nodes);
        fitTree();
        renderTree();
        saveTree();
    });

    document.getElementById('tree-delete-btn').addEventListener('click', () => {
        const selected = appState.tree.nodes[appState.tree.selected_node_id];
        if (selected) deleteNodeWithConfirm(selected);
    });

    // Continue button - splits at cursor if not at end, generates single child and selects it
    document.getElementById('continue-btn').addEventListener('click', () => {
        generateFromCursor(1);
    });

    // Reroll button
    document.getElementById('reroll-btn').addEventListener('click', () => {
        rerollSiblings();
    });

    // Copy button
    document.getElementById('copy-text-btn').addEventListener('click', () => {
        const selectedId = appState.tree.selected_node_id;
        if (selectedId) {
            const text = getFullText(appState.tree.nodes, selectedId, appState.tree.selected_path);
            navigator.clipboard.writeText(text).then(() => {
                // Brief visual feedback
                const btn = document.getElementById('copy-text-btn');
                btn.innerHTML = '<i class="bi bi-check"></i>';
                setTimeout(() => {
                    btn.innerHTML = '<i class="bi bi-clipboard"></i>';
                }, 1000);
            });
        }
    });

    // Split button - split node at cursor position
    document.getElementById('split-btn').addEventListener('click', () => {
        splitAtCursor();
    });

    // Undo/Redo buttons
    document.getElementById('undo-btn').addEventListener('click', () => {
        undo();
    });
    document.getElementById('redo-btn').addEventListener('click', () => {
        redo();
    });
}

// Update stats display
function updateStats() {
    const selectedId = appState.tree.selected_node_id;

    if (selectedId) {
        const text = getFullText(appState.tree.nodes, selectedId, appState.tree.selected_path);
        const charCount = text.length;
        const tokenCount = Math.ceil(charCount / 4); // Rough estimate

        document.getElementById('char-count').textContent = `${charCount} chars`;
        document.getElementById('token-count').textContent = `~${tokenCount} tokens`;
    } else {
        document.getElementById('char-count').textContent = '0 chars';
        document.getElementById('token-count').textContent = '~0 tokens';
    }

    const n = Object.keys(appState.tree.nodes).length;
    document.getElementById('node-count').textContent = `${n} node${n === 1 ? '' : 's'}`;
    document.getElementById('tree-empty').hidden = n > 0;
}

// ============================================
// TOAST NOTIFICATIONS
// ============================================

function initToast() {
    const toast = document.getElementById('error-toast');
    const closeBtn = toast.querySelector('.toast-close');

    closeBtn.addEventListener('click', () => {
        toast.classList.remove('show');
    });
}

function showError(message) {
    const toast = document.getElementById('error-toast');
    const body = document.getElementById('error-toast-body');

    // Parse status code if present
    const statusCode = parseErrorStatus(message);
    let displayMessage = message;

    if (statusCode) {
        displayMessage = `Error ${statusCode}: ${getErrorDescription(statusCode)}`;
    }

    body.textContent = displayMessage;
    toast.classList.add('show');

    clearTimeout(toast.hideTimer);
    toast.hideTimer = setTimeout(() => {
        toast.classList.remove('show');
    }, 8000);
}

// ============================================
// INFO POPUPS
// ============================================

function initPopups() {
    // Endpoint info popup
    const endpointBtn = document.getElementById('endpoint-info-btn');
    const endpointPopup = document.getElementById('endpoint-info-popup');
    const endpointClose = document.getElementById('endpoint-info-close');

    endpointBtn?.addEventListener('click', (e) => {
        e.preventDefault();
        endpointPopup.classList.add('show');
    });

    endpointClose?.addEventListener('click', () => {
        endpointPopup.classList.remove('show');
    });

    // Close on overlay click
    endpointPopup?.addEventListener('click', (e) => {
        if (e.target === endpointPopup) {
            endpointPopup.classList.remove('show');
        }
    });

    // Close on Escape
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (!endpointPopup.classList.contains('show')) {
                document.getElementById('sidebar').classList.remove('mobile-open');
                document.getElementById('sidebar-overlay').classList.remove('show');
            }
            endpointPopup?.classList.remove('show');
        }
    });
}

// ============================================
// MOBILE
// ============================================

function initMobile() {
    const mobileTabs = document.getElementById('mobile-tabs');
    const editorPanel = document.getElementById('editor-panel');
    const treePanel = document.getElementById('tree-panel');
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebar-overlay');

    // Set initial mobile state
    function applyMobileState() {
        if (isMobileView()) {
            sidebar.classList.remove('collapsed');
            // Mobile: show tabs, activate current tab's panel
            const activeTab = mobileTabs.querySelector('.mobile-tab.active')?.dataset.tab || 'editor';
            setMobileTab(activeTab);
            // Don't close sidebar on resize (keyboard open/close triggers resize)
            // Sidebar is off-screen by default anyway via CSS transform
        } else {
            // Desktop: show both panels side by side
            editorPanel.classList.remove('mobile-active');
            treePanel.classList.remove('mobile-active');
            // Reset inline styles that might override CSS
            editorPanel.style.display = '';
            treePanel.style.display = '';
            // Close mobile sidebar state
            sidebar.classList.remove('mobile-open');
            overlay.classList.remove('show');
            // Restore desktop sidebar state
            const expandBtn = document.getElementById('sidebar-expand-btn');
            if (appState.ui.sidebar_collapsed) {
                sidebar.classList.add('collapsed');
                expandBtn.style.display = 'flex';
            } else {
                sidebar.classList.remove('collapsed');
                expandBtn.style.display = 'none';
            }
        }
    }

    let lastTreeSelection;
    // Switch mobile tab
    function setMobileTab(tab) {
        // Update tab buttons
        mobileTabs.querySelectorAll('.mobile-tab').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tab === tab);
        });

        // Show/hide panels
        editorPanel.classList.toggle('mobile-active', tab === 'editor');
        treePanel.classList.toggle('mobile-active', tab === 'tree');
        if (tab === 'tree' && lastTreeSelection !== appState.tree.selected_node_id) {
            lastTreeSelection = appState.tree.selected_node_id;
            if (lastTreeSelection) {
                const children = getChildren(appState.tree.nodes, lastTreeSelection);
                if (children.length) fitTree(children);
                else resetView();
            }
        }
    }

    // Tab click handlers
    mobileTabs?.querySelectorAll('.mobile-tab').forEach(tab => {
        tab.addEventListener('click', (e) => {
            if (isMobileView()) {
                setMobileTab(tab.dataset.tab);
                if (tab.dataset.tab === 'editor') {
                    const editor = document.getElementById('editor');
                    editor.scrollTop = editor.scrollHeight;
                }
            }
        });
    });

    function sizeWorkspace() {
        const viewport = window.visualViewport;
        const height = viewport?.height || window.innerHeight;
        document.documentElement.style.setProperty('--workspace-height', height + 'px');
        document.body.style.top = (viewport?.offsetTop || 0) + 'px';
        document.body.classList.toggle('compact', height < 520);
    }
    window.visualViewport?.addEventListener('resize', sizeWorkspace);
    window.visualViewport?.addEventListener('scroll', sizeWorkspace);
    window.addEventListener('resize', () => {
        sizeWorkspace();
        applyMobileState();
    });
    sizeWorkspace();


    // Initial setup
    applyMobileState();
}

// ============================================
// START APPLICATION
// ============================================

document.addEventListener('DOMContentLoaded', init);
