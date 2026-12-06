// Demostración de GrinWatt en la web: sustituye las APIs de la extensión de Chrome
// para que content.js funcione igual que en YouTube, con datos de ejemplo.
(function () {
  'use strict';
  // ?shot=bar|calm|lib|summary: modo para hacer las capturas de la web (sin vídeo detrás)
  var shot = new URLSearchParams(location.search).get('shot') || '';
  window.GW_DEMO_SHOT = shot;
  var mem = {
    ro_ftp: 280,
    ro_onboarded: true,
    ro_prefs: shot
      ? { layout: 'bar', size: 'm', scale: 1, voice: false, autohide: shot === 'calm', video: 'off', water: 0, alerts: 'off', metricsV: 2 }
      : { layout: 'bar', size: 's', scale: 0.72, voice: false, autohide: true, video: 'off', water: 0, alerts: 'off', metricsV: 2 }
  };
  if (shot) {
    document.addEventListener('DOMContentLoaded', function () {
      var yt = document.querySelector('.yt');
      if (yt) yt.remove();
      document.documentElement.style.background = '#0d0d0d';
      document.body.style.background = 'radial-gradient(120% 90% at 50% 0%, #2a2b2f 0%, #121215 55%, #0d0d0d 100%)';
    });
  }
  function pick(keys) {
    var out = {};
    var list = keys == null ? Object.keys(mem) : (Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(keys)));
    list.forEach(function (k) { if (k in mem) out[k] = mem[k]; });
    return out;
  }
  async function toBase64(url) {
    var bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
    var bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  async function sendMessage(msg) {
    var type = msg && msg.type;
    if (type === 'ro-css') return { css: await (await fetch('overlay.css')).text() };
    if (type === 'ro-font') return { b64: await toBase64('../archivo.woff2') };
    return { ok: false, error: 'No disponible en la demostración' };
  }
  window.chrome = {
    runtime: { id: 'grinwatt-demo', sendMessage: sendMessage, getURL: function (p) { return p; } },
    storage: {
      local: {
        get: async function (keys) { return pick(keys); },
        set: async function (obj) { Object.assign(mem, obj); },
        remove: async function (keys) { [].concat(keys).forEach(function (k) { delete mem[k]; }); }
      },
      onChanged: { addListener: function () {} }
    }
  };
  // Sin Bluetooth: los datos los pone demo-ride.js
  try { Object.defineProperty(navigator, 'bluetooth', { value: undefined, configurable: true }); } catch (e) { /* nada */ }
  // Sin voz ni pitidos en la demostración
  try { window.speechSynthesis.speak = function () {}; } catch (e) { /* nada */ }
})();
