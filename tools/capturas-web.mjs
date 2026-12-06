import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
// Capturas de la web: sirve docs/ en http://localhost:8765 (python3 -m http.server 8765 dentro de docs)
// y ejecuta: node tools/capturas-web.mjs <carpeta de salida>. Hace PNG a 2x del panel real con datos de ejemplo.
const OUT = process.argv[2];
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=9333', '--user-data-dir=' + OUT + '/prof', '--hide-scrollbars', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ver;
for (let i = 0; i < 40; i++) { try { ver = await (await fetch('http://127.0.0.1:9333/json/list')).json(); if (ver.length) break; } catch {} await sleep(250); }
const page = ver.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
const shots = [
  // [archivo, modo de la demo (?shot=), elemento, espera ms, margen]
  ['guia', 'guide-mode', '.g-card', 5500, 32],
  ['entrenos', 'workouts', '.sm-card', 5500, 32],
  ['rutas', 'lib', '.sm-card', 5500, 32],
  ['barra', 'bar', '.ro', 5500, 24],
  ['barra-compacta', 'calm', '.ro', 9000, 24],
  ['resumen-sesion', 'summary', '.sm-card', 5500, 32]
];
for (const [name, shot, sel, wait, pad] of shots) {
  await send('Page.navigate', { url: `http://localhost:8765/demo/index.html?shot=${shot}` });
  await sleep(wait);
  const r = await send('Runtime.evaluate', { expression: `JSON.stringify((()=>{const e=document.querySelector('grin-watt').shadowRoot.querySelector('${sel}');const b=e.getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height}})())`, returnByValue: true });
  const b = JSON.parse(r.result.result.value);
  const clip = { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: b.w + pad * 2, height: b.h + pad * 2, scale: 1 };
  const s = await send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true });
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(s.result.data, 'base64'));
  console.log(name, JSON.stringify(clip));
}
ws.close(); chrome.kill();
