// tree.js - DAG data structure and operations (supports path convergence)

// Node structure:
// {
//   id: string (uuid),
//   parent_ids: string[] (empty=root, multiple=convergence point),
//   text: string,
//   type: 'human' | 'ai',
//   model: string | null,
//   position: { x: number, y: number },
//   loading: boolean,
//   error: string | null
// }
// Legacy: parent_id string is auto-converted to parent_ids array

// Helper: get parent_ids array (handles legacy parent_id)
function getParentIds(node) {
    if (!node) return [];
    if (Array.isArray(node.parent_ids)) return node.parent_ids;
    if (node.parent_id) return [node.parent_id];
    return [];
}

// Helper: check if node is a root (no parents)
function isRoot(node) {
    return getParentIds(node).length === 0;
}

// Helper: check if node is a convergence point (multiple parents)
function isConvergence(node) {
    return getParentIds(node).length > 1;
}

function generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = Math.random() * 16 | 0;
        const v = c === 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

// Get array of nodes from root to given node
// For DAG: follows first parent when multiple exist, unless pathHint provided
// pathHint: array of node IDs specifying exact path to follow
function getPathToNode(nodes, nodeId, pathHint = null) {
    const path = [];
    let current = nodes[nodeId];

    while (current) {
        path.unshift(current);
        const parentIds = getParentIds(current);
        if (parentIds.length === 0) break;

        // Choose which parent to follow
        let nextParentId;
        if (pathHint) {
            // Find the parent that's in the path hint
            nextParentId = pathHint.findLast(id => parentIds.includes(id)) || parentIds[0];
        } else {
            nextParentId = parentIds[0];
        }
        current = nodes[nextParentId];
    }

    return path;
}

// Get concatenated text from root to node
function getFullText(nodes, nodeId, pathHint = null) {
    const path = getPathToNode(nodes, nodeId, pathHint);
    return path.map(n => n.text || '').join('');
}

// Get all children of a node (nodes that have this node as any parent)
function getChildren(nodes, nodeId) {
    return Object.values(nodes).filter(n => getParentIds(n).includes(nodeId));
}

function getDescendants(nodes, nodeId) {
    const descendants = new Set();
    function visit(id) {
        for (const child of getChildren(nodes, id)) {
            if (descendants.has(child)) continue;
            descendants.add(child);
            visit(child.id);
        }
    }
    visit(nodeId);
    return [...descendants];
}

// Check if node is a leaf (has no children)
function isLeaf(nodes, nodeId) {
    return getChildren(nodes, nodeId).length === 0;
}

// Find root node(s) - in DAG there can be multiple roots
function findRoot(nodes) {
    return Object.values(nodes).find(n => isRoot(n));
}

// Find all root nodes
function findRoots(nodes) {
    return Object.values(nodes).filter(n => isRoot(n));
}

// Create a new node
// parentId can be: null (root), string (single parent), or string[] (multiple parents for convergence)
function createNode(parentId, text, type = 'human', model = null, position = null, params = {}) {
    const p = params || {};
    // Normalize parent_ids to array
    let parentIds;
    if (parentId === null || parentId === undefined) {
        parentIds = [];
    } else if (Array.isArray(parentId)) {
        parentIds = parentId;
    } else {
        parentIds = [parentId];
    }

    return {
        id: generateUUID(),
        parent_ids: parentIds,
        text: text,
        type: type,
        model: model,
        temperature: p.temperature,
        min_p: p.min_p,
        max_tokens: p.max_tokens,
        position: position || { x: 0, y: 0 },
        loading: false,
        error: null
    };
}

// Add node to tree and return the new node
function addNode(nodes, parentId, text, type = 'human', model = null) {
    const parent = nodes[parentId];
    if (!parent) return null;

    // Calculate position based on parent
    const siblings = getChildren(nodes, parentId);
    const position = {
        x: parent.position.x + 320,
        y: parent.position.y + (siblings.length * 80)
    };

    const node = createNode(parentId, text, type, model, position);
    nodes[node.id] = node;

    return node;
}

// A merged continuation survives as long as another parent reaches it.
function deleteNode(nodes, nodeId) {
    delete nodes[nodeId];
    for (const child of getChildren(nodes, nodeId)) {
        removeParentFromNode(child, nodeId);
        if (isRoot(child)) deleteNode(nodes, child.id);
    }
}

// Add a parent to a node (for creating convergence points)
function addParentToNode(node, newParentId) {
    const parentIds = getParentIds(node);
    if (!parentIds.includes(newParentId)) {
        node.parent_ids = [...parentIds, newParentId];
    }
}

// Remove a parent from a node
function removeParentFromNode(node, parentIdToRemove) {
    const parentIds = getParentIds(node);
    node.parent_ids = parentIds.filter(pid => pid !== parentIdToRemove);
}

// Delete node but preserve children (reparent to grandparents)
function deleteNodePreserveChildren(nodes, nodeId) {
    const node = nodes[nodeId];
    if (!node) return;

    const children = getChildren(nodes, nodeId);
    const parentIds = getParentIds(node);

    // Reparent children: replace this node's ID with its parent IDs in children's parent_ids
    children.forEach(child => {
        const childParentIds = getParentIds(child);
        const newParentIds = childParentIds.filter(pid => pid !== nodeId);
        // Add this node's parents to the child's parents
        parentIds.forEach(pid => {
            if (!newParentIds.includes(pid)) {
                newParentIds.push(pid);
            }
        });
        child.parent_ids = newParentIds;
    });

    // Delete the node
    delete nodes[nodeId];
}

// Calculate node dimensions for rendering
function calculateNodeDimensions(text, maxCharsPerLine = 36) {
    const LINE_HEIGHT = 18;
    const PADDING = 10;
    const MIN_HEIGHT = 40;
    const FIXED_WIDTH = 280;

    const lines = wrapText(text || '', maxCharsPerLine);
    const height = Math.max(MIN_HEIGHT, lines.length * LINE_HEIGHT + PADDING * 2);

    return { width: FIXED_WIDTH, height };
}

// Wrap text into lines
function wrapText(text, maxChars) {
    if (!text) return [''];

    const lines = [];
    const paragraphs = text.split(/\n/);

    paragraphs.forEach(para => {
        if (!para) {
            lines.push('');
            return;
        }

        const words = para.split(' ');
        let currentLine = '';

        words.forEach(word => {
            // Force break long words
            if (word.length > maxChars) {
                if (currentLine) {
                    lines.push(currentLine);
                    currentLine = '';
                }
                for (let i = 0; i < word.length; i += maxChars) {
                    lines.push(word.substring(i, i + maxChars));
                }
                return;
            }

            const testLine = currentLine ? currentLine + ' ' + word : word;
            if (testLine.length <= maxChars) {
                currentLine = testLine;
            } else {
                if (currentLine) lines.push(currentLine);
                currentLine = word;
            }
        });

        if (currentLine) lines.push(currentLine);
    });

    return lines.length > 0 ? lines : [''];
}

// Generate SVG path for bezier curve between nodes
function generateSpline(parentNode, childNode) {
    const parentDims = calculateNodeDimensions(parentNode.text);
    const childDims = calculateNodeDimensions(childNode.text);

    const start = {
        x: parentNode.position.x + parentDims.width,
        y: parentNode.position.y + (parentDims.height / 2)
    };

    const end = {
        x: childNode.position.x,
        y: childNode.position.y + (childDims.height / 2)
    };

    const midX = start.x + (end.x - start.x) * 0.5;

    return `M ${start.x} ${start.y} C ${midX} ${start.y}, ${midX} ${end.y}, ${end.x} ${end.y}`;
}

// Calculate visible nodes based on focused node (smart visibility)
// pathHint: array of node IDs representing the current navigation path (for DAG)
function calculateVisibleNodes(focusedNodeId, nodes, pathHint = null) {
    const visible = new Set();

    if (!focusedNodeId || !nodes[focusedNodeId]) {
        // Show all nodes if no focus
        Object.keys(nodes).forEach(id => visible.add(id));
        return visible;
    }

    visible.add(focusedNodeId);

    const focused = nodes[focusedNodeId];
    const focusedParentIds = getParentIds(focused);

    // Focused node's siblings (only from active path parent)
    if (focusedParentIds.length > 0) {
        // Use pathHint to find which parent we came from, fallback to first
        let activeParentId = focusedParentIds[0];
        if (pathHint && pathHint.length > 0) {
            const pathParent = pathHint.findLast(id => focusedParentIds.includes(id));
            if (pathParent) activeParentId = pathParent;
        }
        Object.values(nodes).forEach(node => {
            const nodeParentIds = getParentIds(node);
            if (nodeParentIds.includes(activeParentId)) {
                visible.add(node.id);
            }
        });
    }

    // Add descendants with smart branching logic
    function addDescendants(nodeId) {
        const children = getChildren(nodes, nodeId);

        if (children.length === 0) return;

        // Add all children
        children.forEach(child => visible.add(child.id));

        // If only one child, continue down
        if (children.length === 1) {
            addDescendants(children[0].id);
        } else {
            // Multiple children - check which have descendants
            const childrenWithDescendants = children.filter(child => {
                return getChildren(nodes, child.id).length > 0;
            });

            // If only one sibling has descendants, expand that path
            if (childrenWithDescendants.length === 1) {
                addDescendants(childrenWithDescendants[0].id);
            }
        }
    }

    addDescendants(focusedNodeId);

    // Walk up ancestors (use pathHint to follow correct parent at DAG merges)
    let current = focused;
    let currentParentIds = getParentIds(current);
    while (currentParentIds.length > 0) {
        // Use pathHint to find which parent to follow, fallback to first
        let parentId = currentParentIds[0];
        if (pathHint && pathHint.length > 0) {
            const pathParent = pathHint.findLast(id => currentParentIds.includes(id));
            if (pathParent) parentId = pathParent;
        }
        const parent = nodes[parentId];
        if (!parent) break;
        visible.add(parent.id);

        // Parent's siblings (only from the active grandparent)
        const parentParentIds = getParentIds(parent);
        if (parentParentIds.length > 0) {
            // Find active grandparent from path
            let activeGrandparentId = parentParentIds[0];
            if (pathHint && pathHint.length > 0) {
                const pathGrandparent = pathHint.findLast(id => parentParentIds.includes(id));
                if (pathGrandparent) activeGrandparentId = pathGrandparent;
            }
            Object.values(nodes).forEach(node => {
                const nodeParentIds = getParentIds(node);
                if (nodeParentIds.includes(activeGrandparentId)) {
                    visible.add(node.id);
                }
            });
        }

        current = parent;
        currentParentIds = getParentIds(current);
    }

    return visible;
}

function autoformatTree(nodes) {
    for (const node of Object.values(nodes)) delete node.manually_positioned;
    layoutTree(nodes, true);
}

// Each subtree reserves the height of its widest vertical stack of siblings.
function layoutTree(nodes, reset = false) {
    const children = new Map();
    for (const node of Object.values(nodes)) {
        const parent = getParentIds(node)[0];
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(node);
    }

    function measure(node) {
        const branches = (children.get(node.id) || []).sort((a, b) => a.position.y - b.position.y).map(measure);
        const height = calculateNodeDimensions(node.text).height;
        const stack = branches.reduce((sum, branch) => sum + branch.space + 30, 0) - 30;
        return { node, branches, height, stack, space: Math.max(height, stack) };
    }

    function place({ node, branches, height, stack }, x, center) {
        if (!node.manually_positioned) node.position = { x, y: center - height / 2 };
        let y = node.position.y + (height - stack) / 2;
        for (const branch of branches) {
            place(branch, node.position.x + 320, y + branch.space / 2);
            y += branch.space + 30;
        }
    }

    let y = 200;
    for (const root of findRoots(nodes)) {
        const tree = measure(root);
        place(tree, reset ? 100 : root.position.x, reset ? y + tree.space / 2 : root.position.y + tree.height / 2);
        y += tree.space + 30;
    }
}

// Export tree to JSON
function exportTree(tree) {
    return JSON.stringify(treeSnapshot(tree), null, 2);
}

// A stream cannot be resumed by reload, import or undo.
function treeSnapshot(tree) {
    if (!activeGenerations.size) return tree;
    const nodes = Object.fromEntries(Object.entries(tree.nodes).filter(([, node]) => !node.loading));
    return { ...tree, nodes };
}

// Import tree from JSON
function importTree(jsonString) {
    const tree = JSON.parse(jsonString);
    const nodes = tree?.nodes;
    if (!nodes || typeof nodes !== 'object' || Array.isArray(nodes)) throw new Error('Missing nodes object');

    const visited = new Set(), visiting = new Set();
    function validate(id) {
        if (visited.has(id)) return;
        if (visiting.has(id)) throw new Error('Circular parent link');
        const node = nodes[id];
        if (!node || node.id !== id || typeof node.text !== 'string' ||
            !Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)) {
            throw new Error('Invalid or missing node: ' + id);
        }
        visiting.add(id);
        for (const parent of getParentIds(node)) validate(parent);
        visiting.delete(id);
        visited.add(id);
    }
    for (const id of Object.keys(nodes)) validate(id);
    for (const node of Object.values(nodes)) {
        if (!node.loading) continue;
        if (!node.text && isLeaf(nodes, node.id)) delete nodes[node.id];
        else node.loading = false;
    }
    if (!Object.hasOwn(nodes, tree.selected_node_id)) tree.selected_node_id = findRoot(nodes)?.id ?? null;
    const hint = Array.isArray(tree.selected_path) ? tree.selected_path : [];
    tree.selected_path = getPathToNode(nodes, tree.selected_node_id, hint).map(n => n.id);
    return tree;
}
