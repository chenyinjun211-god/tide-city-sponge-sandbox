// 仅用于本地生成验收关键帧：通过 Chrome DevTools Protocol 驱动本机 Chrome。
// 不下载浏览器、不引入第三方依赖，也不属于应用运行时。
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const outDir = resolve(root, 'screenshots');
mkdirSync(outDir, { recursive: true });

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.DEMO_URL || 'http://127.0.0.1:5173/';
const PORT = Number(process.env.CDP_PORT || 9333);
const shots = [
  ['01-城市全景', 'panorama'],
  ['02-降雨状态', 'rain'],
  ['03-积水状态', 'flood'],
  ['04-干预后状态', 'intervention'],
  ['05-干预前后分屏对比', 'compare']
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitDevTools() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) return await res.json();
    } catch {}
    await sleep(250);
  }
  throw new Error('Chrome DevTools 端口未就绪');
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(this));
      this.ws.addEventListener('error', reject);
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description || ''));
    }
    return r.result.value;
  }

  async screenshot(path) {
    const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    writeFileSync(path, Buffer.from(r.data, 'base64'));
  }

  close() {
    this.ws.close();
  }
}

const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader',
  '--hide-scrollbars',
  '--force-color-profile=srgb',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${resolve(process.env.TEMP || '.', 'tide-city-cdp-profile')}`,
  '--window-size=1600,1000',
  'about:blank'
], { stdio: 'ignore' });

try {
  await waitDevTools();
  const targetRes = await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' });
  const target = await targetRes.json();
  const cdp = await new CDP(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false
  });

  for (const [name, shot] of shots) {
    const url = `${BASE}?shot=${shot}`;
    console.log(`[shot] ${name} ${url}`);
    await cdp.send('Page.navigate', { url });
    await sleep(1200);

    for (let i = 0; i < 80; i++) {
      const ready = await cdp.evaluate('Boolean(window.__SHOT_READY__)').catch(() => false);
      if (ready) break;
      await sleep(250);
    }
    await sleep(1800);

    const metrics = await cdp.evaluate(`
      (() => {
        const cards = Array.from(document.querySelectorAll('.metric-card')).map(c => ({
          label: c.querySelector('.metric-label span')?.textContent,
          value: c.querySelector('.metric-value')?.textContent?.trim()
        }));
        return {
          clock: document.getElementById('simClock')?.textContent,
          compareVisible: !document.getElementById('compareOverlay')?.classList.contains('hidden'),
          cards,
          canvas: (() => { const c=document.querySelector('#viewport canvas'); return c ? [c.width,c.height] : null; })()
        };
      })()
    `);
    console.log(JSON.stringify(metrics));

    const file = resolve(outDir, `${name}.png`);
    await cdp.screenshot(file);
    console.log(`[saved] ${file}`);
  }

  const errors = cdp.events
    .filter((e) => e.method === 'Runtime.exceptionThrown' || e.method === 'Log.entryAdded')
    .map((e) => {
      if (e.method === 'Runtime.exceptionThrown') return e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text;
      return e.params.entry?.level === 'error' ? e.params.entry.text : null;
    })
    .filter(Boolean);
  if (errors.length) {
    console.error('[browser errors]');
    for (const e of errors) console.error(e);
    process.exitCode = 2;
  }
  cdp.close();
} finally {
  chrome.kill();
}
