// Captura las pantallas actuales de GrinWatt (la demo de docs/demo, que usa el mismo content.js y overlay.css)
// en un Chrome sin ventana y guarda, por pantalla, un JSON para construir.js y un PNG de referencia.
// La tipografía de cada texto se toma de la que Chrome usa de verdad (CSS.getPlatformFontsForNode),
// así que en el Mac sale la misma que en el navegador de Sergio.
//
// Uso:
//   (cd docs && python3 -m http.server 8765)        # en otra terminal
//   node tools/figma/capturar.mjs <carpeta de salida> [ruta de Chrome]
import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = process.argv[2] || 'figma-captura';
const CHROME = process.argv[3] || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = 'http://localhost:8765/demo/index.html';
const PORT = 9339;
mkdirSync(OUT, { recursive: true });
const EXTRAER = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'extraer.js'), 'utf8');

// [archivo, nombre en Figma, ?shot=, espera ms, acciones]
const PANTALLAS = [
  ['01-barra-con-ruta', 'Barra · con ruta (con ratón)', 'bar', 5500, []],
  ['02-barra-sin-raton', 'Barra · sin ratón (una línea)', 'calm', 9500, []],
  ['03-barra-libre', 'Barra · libre, sin ruta', 'bar', 5500, [['click', 'Quitar'], ['click', '¿Quitar?'], ['js', "document.querySelector('grin-watt').shadowRoot.querySelector('.status').replaceChildren()"]]],
  ['03a-barra-sin-conectar', 'Barra · sin conectar', 'bar', 5500, [['click', 'Quitar'], ['click', '¿Quitar?'], ['js', "(() => { const I = window.__rodilloOverlay._internals; I.onIndoorBikeData = () => {}; I.onHeartRate = () => {}; for (const d of [I.T, I.H]) { d.state = 'off'; d.device = null; d.lastData = 0; } const S = I.S; S.rec = 'idle'; S.samples = []; S.laps = []; S.distance = 0; S.sumPower = 0; I.render(); })()"], ['wait', 2500], ['js', "document.querySelector('grin-watt').shadowRoot.querySelector('.status').replaceChildren()"]]],
  ['03b-barra-con-entreno', 'Barra · con entreno (ERG)', 'bar', 5500, [['click', 'Quitar'], ['click', '¿Quitar?'], ['js', "(() => { const I = window.__rodilloOverlay._internals; const p = globalThis.RO_PRESETS.find((x) => x.id === 'cl-ss3x12'); I.useWorkout(p.name, I.presetSegs(p.segs)); I.WO.elapsed = 1500; I.render(); })()"], ['wait', 1500], ['js', "document.querySelector('grin-watt').shadowRoot.querySelector('.status').replaceChildren()"]]],
  ['03c-barra-entreno-y-ruta', 'Barra · entreno y ruta a la vez', 'bar', 5500, [['js', "(() => { const I = window.__rodilloOverlay._internals; const p = globalThis.RO_PRESETS.find((x) => x.id === 'cl-ss3x12'); I.useWorkout(p.name, I.presetSegs(p.segs)); I.WO.elapsed = 1500; I.render(); })()"], ['wait', 1500], ['js', "document.querySelector('grin-watt').shadowRoot.querySelector('.status').replaceChildren()"]]],
  ['03d-barra-libre-1280', 'Barra · libre en pantalla de 1280 px', 'bar', 5500, [['click', 'Quitar'], ['click', '¿Quitar?'], ['js', "document.querySelector('grin-watt').shadowRoot.querySelector('.status').replaceChildren()"]], { ancho: 1280, alto: 800 }],
  ['03e-barra-libre-1728', 'Barra · libre en pantalla de 1728 px', 'bar', 5500, [['click', 'Quitar'], ['click', '¿Quitar?'], ['js', "document.querySelector('grin-watt').shadowRoot.querySelector('.status').replaceChildren()"]], { ancho: 1728, alto: 1117 }],
  ['04-ajustes', 'Ajustes', 'bar', 5500, [['click', 'Ajustes']]],
  ['04b-ajustes-sesion', 'Ajustes · Sesión', 'bar', 5500, [['click', 'Ajustes'], ['click', 'Sesión']]],
  ['05-menu-mas', 'Menú «Más»', 'bar', 5500, [['click', 'Más opciones']]],
  ['05b-aviso-al-cerrar', 'Aviso al cerrar con la X', 'bar', 5500, [['click', 'Cerrar GrinWatt']], { host: 'grin-watt-note' }],
  ['06-entrenos', 'Biblioteca de entrenos', 'workouts', 5500, []],
  ['07-rutas', 'Biblioteca de rutas', 'lib', 5500, []],
  ['08-resumen', 'Resumen de la sesión', 'summary', 5500, []],
  ['09-guia-bienvenida', 'Guía · bienvenida', 'guide-welcome', 3000, []],
  ['10-guia-perfil', 'Guía · tu perfil', 'guide-profile', 3000, []],
  ['11-guia-cuentas', 'Guía · cuentas', 'guide-accounts', 3000, []],
  ['12-guia-conectar', 'Guía · conectar', 'guide-connect', 3000, []],
  ['13-guia-modo', 'Guía · elegir modo', 'guide-mode', 3000, []],
  ['14-guia-entreno', 'Guía · elegir entreno', 'guide-workout', 3500, []],
  ['15-guia-ruta', 'Guía · elegir ruta', 'guide-route', 3500, []]
];
const solo = process.env.SOLO ? process.env.SOLO.split(',') : null;

const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${OUT}/.perfil`, '--hide-scrollbars', '--no-first-run', '--no-sandbox', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let list;
for (let i = 0; i < 60; i++) { try { list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); if (list.length) break; } catch {} await sleep(250); }
const page = list.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500));
  return r.result.result.value;
}
await send('Page.enable'); await send('DOM.enable'); await send('CSS.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });

function collect(node, out) {
  if (node.attributes) {
    for (let i = 0; i < node.attributes.length; i += 2) if (node.attributes[i] === 'data-gwt') out.push([node.attributes[i + 1], node.nodeId]);
  }
  for (const k of node.children || []) collect(k, out);
  for (const k of node.shadowRoots || []) collect(k, out);
  if (node.contentDocument) collect(node.contentDocument, out);
}

const resumenFuentes = {};
for (const [file, nombre, shot, wait, actions, tam] of PANTALLAS) {
  if (solo && !solo.includes(file)) continue;
  await send('Emulation.setDeviceMetricsOverride', { width: (tam && tam.ancho) || 1440, height: (tam && tam.alto) || 900, deviceScaleFactor: 2, mobile: false });
  await send('Page.navigate', { url: `${BASE}?shot=${shot}` });
  await sleep(wait);
  for (let i = 0; i < 40; i++) { if (await evaluate("!!(window.__rodilloOverlay && document.querySelector('grin-watt'))")) break; await sleep(250); }
  for (const [kind, arg] of actions) {
    if (kind === 'wait') { await sleep(arg); continue; }
    if (kind === 'js') { await evaluate(arg); await sleep(600); continue; }
    if (kind === 'click') {
      await evaluate(`(() => { const r = document.querySelector('grin-watt').shadowRoot;
        const b = [...r.querySelectorAll('button')].find((x) => x.offsetParent && (x.textContent.trim() === ${JSON.stringify(arg)} || ((x.getAttribute('aria-label') || '').startsWith(${JSON.stringify(arg)}) || (x.getAttribute('title') || '').startsWith(${JSON.stringify(arg)}))));
        if (!b) throw new Error('No encuentro el botón ' + ${JSON.stringify(arg)}); b.click(); return true; })()`);
      await sleep(900);
    }
  }
  // Recolocar la barra (fila única, compacta o dos filas) con las fuentes ya cargadas
  await evaluate("(() => { const o = window.__rodilloOverlay; if (o && o._internals.applyPrefs && document.querySelector('grin-watt').style.display !== 'none') { o._internals.applyPrefs(); o._internals.render(); } window.dispatchEvent(new Event('resize')); })()");
  await sleep(800);
  await evaluate(EXTRAER);
  const spec = await evaluate(`window.GW_EXTRAER({ nombre: ${JSON.stringify(nombre)}, host: ${JSON.stringify((tam && tam.host) || 'grin-watt')} })`);
  // Tipografía real de cada texto
  const doc = await send('DOM.getDocument', { depth: -1, pierce: true });
  const ids = []; collect(doc.result.root, ids);
  const fuentes = {};
  for (const [gwt, nodeId] of ids) {
    const f = await send('CSS.getPlatformFontsForNode', { nodeId });
    const fonts = (f.result && f.result.fonts) || [];
    // El texto propio del elemento (sin hijos) puede no tener glifos: se queda con la que más usa
    fonts.sort((a, b) => b.glyphCount - a.glyphCount);
    if (fonts[0]) fuentes[gwt] = { family: fonts[0].familyName, ps: fonts[0].postScriptName };
    for (const x of fonts) resumenFuentes[x.familyName] = (resumenFuentes[x.familyName] || 0) + x.glyphCount;
  }
  spec.fuentes = fuentes;
  spec.archivo = file;
  writeFileSync(join(OUT, file + '.json'), JSON.stringify(spec));
  const shotPng = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, file + '.png'), Buffer.from(shotPng.result.data, 'base64'));
  console.log(file, '·', spec.nodos.length, 'bloques ·', Object.keys(fuentes).length, 'textos ·', spec.imagenes.length, 'imágenes ·', spec.svgs.length, 'iconos');
}
writeFileSync(join(OUT, 'indice.json'), JSON.stringify(PANTALLAS.filter((p) => !solo || solo.includes(p[0])).map((p) => ({ archivo: p[0], nombre: p[1] }))));
console.log('Tipografías que usa Chrome (glifos):', JSON.stringify(resumenFuentes));
ws.close(); chrome.kill();
