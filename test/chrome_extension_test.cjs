const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

function withTimeout(promise, description) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out: ${description}`)), 10000);
    })
  ]).finally(() => clearTimeout(timer));
}

async function connect(url) {
  const socket = new WebSocket(url);
  await withTimeout(new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  }), 'connecting to Chrome');

  let nextId = 0;
  const pending = new Map();
  const events = [];
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id) {
      events.push(message);
      return;
    }

    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const request of pending.values()) request.reject(new Error('Chrome connection closed'));
    pending.clear();
  });

  return {
    events,
    close: () => socket.close(),
    send: (method, params = {}) => withTimeout(new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    }), method)
  };
}

test('Chrome loads the extension and its popup', { timeout: 60000 }, async () => {
  const extension = path.resolve(__dirname, '../build/extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-extension-test-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--disable-background-networking',
    '--no-first-run',
    '--enable-unsafe-extension-debugging',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    'about:blank'
  ];
  if (process.env.CHROME_NO_SANDBOX === '1') args.unshift('--no-sandbox');
  const chrome = spawn(process.env.CHROME_BIN || 'google-chrome', args, {
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let chromeError;
  let chromeLog = '';
  chrome.on('error', error => { chromeError = error; });
  chrome.stderr.on('data', data => { chromeLog += data.toString(); });
  let browser;
  let page;
  let worker;

  try {
    const activePort = path.join(profile, 'DevToolsActivePort');
    const deadline = Date.now() + 20000;
    while (!fs.existsSync(activePort)) {
      if (chromeError) throw chromeError;
      if (chrome.exitCode !== null) throw new Error(`Chrome exited: ${chromeLog}`);
      if (Date.now() > deadline) throw new Error(`Chrome did not start: ${chromeLog}`);
      await delay(100);
    }

    const [port, browserPath] = fs.readFileSync(activePort, 'utf8').trim().split('\n');
    browser = await connect(`ws://127.0.0.1:${port}${browserPath}`);
    const { id } = await browser.send('Extensions.loadUnpacked', { path: extension });
    assert.ok(id, 'Chrome did not load the extension');

    const workerUrl = `chrome-extension://${id}/${manifest.background.service_worker}`;
    let workerTarget;
    const workerDeadline = Date.now() + 10000;
    while (!workerTarget) {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      workerTarget = targets.find(item => item.type === 'service_worker' && item.url === workerUrl);
      if (!workerTarget && Date.now() > workerDeadline) throw new Error('Extension service worker did not start');
      if (!workerTarget) await delay(50);
    }
    worker = await connect(workerTarget.webSocketDebuggerUrl);
    let workerEvaluation;
    do {
      workerEvaluation = await worker.send('Runtime.evaluate', {
        expression: 'chrome.runtime.id',
        returnByValue: true
      });
      if (workerEvaluation.result.value !== id) await delay(50);
    } while (workerEvaluation.result.value !== id && Date.now() <= workerDeadline);
    assert.equal(workerEvaluation.result.value, id, `Extension service worker failed to initialize: ${JSON.stringify(workerEvaluation)}`);

    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const target = targets.find(item => item.id === targetId);
    assert.ok(target, 'Chrome did not create a popup target');
    page = await connect(target.webSocketDebuggerUrl);
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    await page.send('Network.enable');

    const popupUrl = `chrome-extension://${id}/${manifest.action.default_popup}`;
    const navigation = await page.send('Page.navigate', { url: popupUrl });
    assert.equal(navigation.errorText, undefined, navigation.errorText);

    const loadDeadline = Date.now() + 10000;
    while (!page.events.some(event => event.method === 'Page.loadEventFired')) {
      if (Date.now() > loadDeadline) throw new Error('Popup did not finish loading');
      await delay(50);
    }
    const evaluation = await page.send('Runtime.evaluate', {
      expression: `({
        url: location.href,
        ready: document.readyState,
        extensionId: chrome.runtime.id,
        scripts: document.querySelectorAll('script[src]').length,
        stylesheets: document.styleSheets.length
      })`,
      returnByValue: true
    });
    assert.equal(evaluation.exceptionDetails, undefined, 'Could not inspect popup');
    const popup = evaluation.result.value;
    assert.equal(popup.url, popupUrl);
    assert.equal(popup.ready, 'complete');
    assert.equal(popup.extensionId, id);
    assert.ok(popup.scripts > 0, 'Popup has no scripts');
    assert.ok(popup.stylesheets > 0, 'Popup has no loaded stylesheets');

    const errors = page.events.filter(event =>
      event.method === 'Runtime.exceptionThrown' ||
      event.method === 'Network.loadingFailed' ||
      (event.method === 'Network.responseReceived' && event.params.response.status >= 400)
    );
    assert.deepEqual(errors, [], `Popup errors: ${JSON.stringify(errors)}`);
  } finally {
    if (worker) worker.close();
    if (page) page.close();
    if (browser) browser.close();
    if (!chromeError && chrome.exitCode === null && chrome.signalCode === null) {
      const exited = new Promise(resolve => chrome.once('exit', resolve));
      chrome.kill('SIGTERM');
      const killTimer = setTimeout(() => chrome.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(killTimer);
    }
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
