// GrinWatt · importación en Garmin Connect (en pruebas)
// Si hay una actividad recién guardada esperando, la pone en la página de importación
// de Garmin Connect usando tu propia sesión, como si la arrastraras tú.
(() => {
  const KEY = 'ro_garmin_pending';
  const MAX_AGE = 15 * 60 * 1000;
  const setResult = (state) => chrome.storage.local.set({ ro_garmin_result: { state, at: Date.now() } });

  let banner = null;
  function say(text, kind) {
    if (!banner) {
      banner = document.createElement('div');
      banner.style.cssText = 'position:fixed;z-index:2147483647;left:50%;top:16px;transform:translateX(-50%);max-width:560px;padding:12px 18px;border-radius:14px;color:#fff;text-align:center;font:600 14px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.35)';
      document.documentElement.appendChild(banner);
    }
    banner.style.background = kind === 'err' ? '#b3261e' : kind === 'ok' ? '#1e7a4f' : '#1a1c21';
    banner.textContent = `GrinWatt: ${text}`;
  }

  const waitFor = (fn, ms) => new Promise((resolve) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      let v = null;
      try { v = fn(); } catch { v = null; }
      if (v || Date.now() - t0 > ms) { clearInterval(iv); resolve(v || null); }
    }, 300);
  });

  async function run() {
    const d = await chrome.storage.local.get(KEY);
    const p = d[KEY];
    if (!p || Date.now() - p.at > MAX_AGE) return;
    if (!/import-data/i.test(location.pathname)) return;   // p. ej. tras iniciar sesión, Garmin vuelve aquí
    say('preparando la importación…');
    const input = await waitFor(() => document.querySelector('input[type="file"]'), 25000);
    if (!input) {
      await setResult('fail');
      say(`no encuentro dónde soltar el archivo. Arrástralo tú desde Descargas: ${p.fileName}`, 'err');
      return;
    }
    const bytes = Uint8Array.from(atob(p.fitB64 || ''), (c) => c.charCodeAt(0));
    const file = new File([bytes], p.fileName, { type: 'application/vnd.ant.fit' });
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const zone = input.closest('[class*="drop" i]') || input.parentElement;
    if (zone) for (const type of ['dragenter', 'dragover', 'drop']) zone.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    await chrome.storage.local.remove(KEY);
    const btn = await waitFor(() => [...document.querySelectorAll('button, [role="button"], input[type="submit"]')]
      .find((b) => /^(import data|import|importar datos|importar)$/i.test((b.textContent || b.value || '').trim()) && !b.disabled), 12000);
    if (btn) {
      btn.click();
      await setResult('sent');
      say('archivo enviado. Comprueba aquí que Garmin lo ha importado.', 'ok');
    } else {
      await setResult('ready');
      say('archivo preparado. Pulsa «Importar» para terminar.');
    }
  }
  run();
})();
