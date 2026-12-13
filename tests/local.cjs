// Run with node tests/local.cjs and Playwright available to Node.
const { chromium, webkit } = require('playwright');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');

async function run(engine) {
    const browser = await engine.launch();
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(5000);
        const errors = [], requests = [];
        page.on('pageerror', error => errors.push(error.message));
        const catalog = { models: [
            {type: 'llm', key: 'downloaded'},
            {type: 'embedding', key: 'embedding'},
            {type: 'llm', key: 'active', loaded_instances: [{id: 'loaded-id'}]}
        ] };
        let discovery = {json: catalog};
        await page.route(/^https?:/, route => {
            const request = route.request();
            const url = new URL(request.url());
            if (!['localhost', 'openrouter.ai', 'example.test'].includes(url.hostname)) return route.abort();
            requests.push({url: url.href, auth: request.headers().authorization, body: request.postDataJSON()});
            if (url.pathname === '/api/v1/models') return discovery ? route.fulfill(discovery) : route.abort();
            if (url.pathname === '/v1/models') return route.fulfill({json: {data: [{id: 'legacy'}]}});
            return route.fulfill({contentType: 'text/event-stream', body: 'data: {"choices":[{"text":" done"}]}\n\ndata: [DONE]\n\n'});
        });
        await page.goto(pathToFileURL(resolve(__dirname, '../index.html')).href, {waitUntil: 'domcontentloaded'});
        const connect = async () => {
            await page.click('#local-connect');
            await page.waitForSelector('#local-connect:enabled');
        };
        const generate = async () => {
            await page.click('#continue-btn');
            await page.waitForFunction(() => editorState.segments.at(-1)?.text === ' done');
        };

        assert.equal(requests.length, 0);
        assert.equal(await page.isVisible('#local-options'), false);
        await page.keyboard.type('before after');
        await page.evaluate(() => placeCursorAtPosition(6));
        await generate();
        assert.equal(requests[0].url, 'http://localhost:1234/api/v1/models');
        assert.equal(requests[1].url, 'http://localhost:1234/v1/completions');
        assert.equal(requests[1].body.prompt, 'before');
        assert.equal(requests[1].body.model, 'loaded-id');
        assert.equal(await page.locator('#local-model option').count(), 2);
        // A guessed model follows the running instance until the user explicitly picks one.
        assert.equal(await page.evaluate(() => appState.settings.local_model), '');
        await page.selectOption('#local-model', 'downloaded');
        await page.reload({waitUntil: 'domcontentloaded'});
        assert.equal(requests.length, 2);
        await connect();
        assert.equal(await page.inputValue('#local-model'), 'downloaded');

        await page.click('#local-settings');
        await page.fill('#local-port', '4321');
        discovery = {status: 401, json: {}};
        await connect();
        assert.equal(requests.at(-1).url, 'http://localhost:4321/api/v1/models');
        assert.equal(await page.isVisible('#local-token'), true);
        assert.match(await page.textContent('#local-status'), /token/);
        await page.fill('#local-token', 'session-only');
        discovery = {json: {models: [{type: 'llm', key: 'first'}, {type: 'llm', key: 'second'}]}};
        await connect();
        assert.equal(requests.at(-1).auth, 'Bearer session-only');
        assert.equal(await page.inputValue('#local-model'), '');
        await page.selectOption('#local-model', 'second');
        await page.evaluate(() => generateFromCursor(1));
        assert.equal(requests.at(-1).body.model, 'second');
        assert.equal(requests.at(-1).auth, 'Bearer session-only');
        assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('session-only')), false);

        await page.click('#other-tab');
        await page.fill('#model-input', 'provider/model::backend');
        await page.fill('#api-key-input', 'router');
        await page.evaluate(() => generateFromCursor(1));
        assert.equal(requests.at(-1).auth, 'Bearer router');
        assert.deepEqual(requests.at(-1).body.provider.order, ['backend']);
        await page.fill('#model-input', 'https://example.test/v1');
        await page.fill('#oai-model-input', 'custom');
        await page.evaluate(() => generateFromCursor(1));
        assert.equal(requests.at(-1).auth, undefined);
        assert.equal(requests.at(-1).body.model, 'custom');
        await page.reload({waitUntil: 'domcontentloaded'});
        assert.equal(await page.inputValue('#model-input'), 'https://example.test/v1');
        assert.equal(await page.isVisible('#other-controls'), true);
        await page.click('#local-tab');
        assert.equal(await page.inputValue('#local-token'), '');
        discovery = {status: 404, json: {}};
        await connect();
        assert.equal(await page.inputValue('#local-model'), 'legacy');
        assert.equal(requests.at(-1).auth, undefined);
        discovery = {json: {models: []}};
        await connect();
        assert.match(await page.textContent('#local-status'), /No language models/);

        await page.setViewportSize({width: 390, height: 750});
        discovery = null;
        await page.evaluate(() => placeCursorAtPosition(3));
        const before = await page.evaluate(() => exportTree(appState.tree));
        await page.click('#generate-btn');
        await page.waitForSelector('#sidebar.mobile-open');
        assert.match(await page.textContent('#local-status'), /Enable CORS/);
        assert.equal(await page.evaluate(() => exportTree(appState.tree)), before);
        discovery = {json: catalog};
        await connect();
        assert.equal(await page.inputValue('#local-model'), 'loaded-id');
        for (const [model, local] of [['provider/old', false], ['http://localhost:1234/v1', true]]) {
            await page.evaluate(model => localStorage.setItem('webloom-settings',
                JSON.stringify({model, oai_model: 'downloaded'})), model);
            await page.reload({waitUntil: 'domcontentloaded'});
            assert.equal(await page.evaluate(() => appState.settings.local), local);
            if (local) {
                await page.click('#sidebar-expand-btn');
                await connect();
                assert.equal(await page.inputValue('#local-model'), 'downloaded');
            } else {
                assert.equal(await page.inputValue('#model-input'), model);
            }
        }
        assert.deepEqual(errors, []);
        console.log(engine.name(), 'local discovery, generation, settings and retry checks passed');
    } finally {
        await browser.close();
    }
}

Promise.all([run(chromium), run(webkit)]).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
