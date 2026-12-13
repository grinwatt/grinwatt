// GrinWatt solo aparece cuando se pulsa su icono (desde la v1.1 ya no se abre solo al entrar en YouTube).
// En YouTube, el icono muestra u oculta el panel; la primera vez en cada pestaña lo pone.
// Fuera de YouTube, abre YouTube con el panel ya puesto.
const GW_FILES = ['logo.js', 'presets.js', 'routes.js', 'parsers.js', 'stats.js', 'content.js'];
const isYouTube = (url) => /^https:\/\/www\.youtube\.com\//.test(url || '');

async function showPanel(tabId) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const ro = window.__rodilloOverlay;
      if (ro && ro.alive()) { ro.toggle(); return true; }
      return false;
    }
  });
  if (!res || !res.result) await chrome.scripting.executeScript({ target: { tabId }, files: GW_FILES });
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.id) return;
  try {
    if (isYouTube(tab.url)) { await showPanel(tab.id); return; }
    const created = await chrome.tabs.create({ url: 'https://www.youtube.com/' });
    const onUpdated = (id, info, t) => {
      if (id !== created.id || info.status !== 'complete' || !isYouTube(t.url)) return;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.scripting.executeScript({ target: { tabId: id }, files: GW_FILES }).catch((err) => console.warn('[GrinWatt]', err));
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
  } catch (err) {
    console.warn('[GrinWatt]', err);
  }
});

// El panel pide aquí su hoja de estilos y su tipografía para no cargarlas desde la página.
async function fontBase64() {
  const bytes = new Uint8Array(await (await fetch(chrome.runtime.getURL('fonts/archivo.woff2'))).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ---------------------------------------------------------------------------
// Strava: conexión (OAuth) y subida directa de actividades
// La clave de la aplicación de Strava y los tokens se guardan solo en este navegador.
// ---------------------------------------------------------------------------
const STRAVA = 'https://www.strava.com';
const getStrava = async () => (await chrome.storage.local.get('ro_strava')).ro_strava || {};
const setStrava = async (patch) => {
  const cur = await getStrava();
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ ro_strava: next });
  return next;
};

async function tokenRequest(params) {
  const res = await fetch(`${STRAVA}/oauth/token`, { method: 'POST', body: new URLSearchParams(params) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(data.message || `Strava respondió ${res.status}`);
  return data;
}

async function stravaConnect() {
  const cfg = await getStrava();
  if (!cfg.clientId || !cfg.clientSecret) throw new Error('Falta el Client ID o el Client Secret');
  const redirect = chrome.identity.getRedirectURL('strava');
  const url = `${STRAVA}/oauth/authorize?${new URLSearchParams({
    client_id: cfg.clientId, redirect_uri: redirect, response_type: 'code', approval_prompt: 'auto', scope: 'read,activity:write'
  })}`;
  const back = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
  const q = new URL(back).searchParams;
  if (q.get('error')) throw new Error(q.get('error') === 'access_denied' ? 'Has cancelado el permiso en Strava' : q.get('error'));
  if (!(q.get('scope') || '').includes('activity:write')) throw new Error('Hace falta aceptar el permiso para subir actividades');
  const t = await tokenRequest({ client_id: cfg.clientId, client_secret: cfg.clientSecret, code: q.get('code'), grant_type: 'authorization_code' });
  const athlete = t.athlete ? `${t.athlete.firstname || ''} ${t.athlete.lastname || ''}`.trim() : '';
  await setStrava({ accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: t.expires_at, athlete });
  return { athlete };
}

async function stravaToken() {
  const cfg = await getStrava();
  if (!cfg.refreshToken) throw new Error('Strava no está conectado');
  if (cfg.accessToken && cfg.expiresAt * 1000 - Date.now() > 120000) return cfg.accessToken;
  const t = await tokenRequest({ client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: 'refresh_token', refresh_token: cfg.refreshToken });
  await setStrava({ accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: t.expires_at });
  return t.access_token;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const fromBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

async function stravaUpload({ fitB64, fileName, name, description, sportType }) {
  const token = await stravaToken();
  const form = new FormData();
  form.append('file', new Blob([fromBase64(fitB64)], { type: 'application/vnd.ant.fit' }), fileName);
  form.append('data_type', 'fit');
  form.append('trainer', '1');
  form.append('external_id', fileName);
  if (sportType) form.append('sport_type', sportType);
  if (name) form.append('name', name);
  if (description) form.append('description', description);
  const res = await fetch(`${STRAVA}/api/v3/uploads`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  let up = await res.json().catch(() => ({}));
  if (!res.ok && !up.id) throw new Error(up.error || up.message || `Strava respondió ${res.status}`);
  // Strava procesa el archivo en unos segundos: se consulta hasta tener la actividad.
  for (let i = 0; i < 30 && !up.activity_id && !up.error; i += 1) {
    await wait(1500);
    const r = await fetch(`${STRAVA}/api/v3/uploads/${up.id_str || up.id}`, { headers: { Authorization: `Bearer ${token}` } });
    up = await r.json().catch(() => up);
  }
  if (up.error) {
    const dup = String(up.error).match(/duplicate of.*?activities\/(\d+)|duplicate of activity (\d+)/i);
    if (dup) return { activityId: dup[1] || dup[2], duplicate: true };
    throw new Error(String(up.error).replace(/<[^>]+>/g, ''));
  }
  if (!up.activity_id) return { pending: true };
  return { activityId: String(up.activity_id) };
}

async function stravaStatus() {
  const cfg = await getStrava();
  return {
    redirectDomain: new URL(chrome.identity.getRedirectURL()).host,
    clientId: cfg.clientId || '',
    hasSecret: !!cfg.clientSecret,
    connected: !!cfg.refreshToken,
    athlete: cfg.athlete || '',
    auto: !!cfg.auto,
    sportType: cfg.sportType || 'VirtualRide'
  };
}

async function stravaDisconnect() {
  const cfg = await getStrava();
  if (cfg.accessToken) {
    try { await fetch(`${STRAVA}/oauth/deauthorize`, { method: 'POST', body: new URLSearchParams({ access_token: cfg.accessToken }) }); } catch { /* sin red */ }
  }
  await setStrava({ accessToken: null, refreshToken: null, expiresAt: 0, athlete: '' });
}

const reply = (p, sendResponse) => {
  p.then((r) => sendResponse({ ok: true, ...(r || {}) })).catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true;
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return false;
  if (msg.type === 'ro-css') {
    fetch(chrome.runtime.getURL('overlay.css'))
      .then((r) => r.text())
      .then((css) => sendResponse({ css }))
      .catch((err) => sendResponse({ error: String(err) }));
    return true; // respuesta asíncrona
  }
  if (msg.type === 'ro-font') {
    fontBase64()
      .then((b64) => sendResponse({ b64 }))
      .catch((err) => sendResponse({ error: String(err) }));
    return true;
  }
  if (msg.type === 'strava-status') return reply(stravaStatus(), sendResponse);
  if (msg.type === 'strava-config') return reply(setStrava(msg.patch || {}).then(stravaStatus), sendResponse);
  if (msg.type === 'strava-connect') return reply(stravaConnect(), sendResponse);
  if (msg.type === 'strava-disconnect') return reply(stravaDisconnect(), sendResponse);
  if (msg.type === 'strava-upload') return reply(stravaUpload(msg), sendResponse);
  if (msg.type === 'garmin-upload') {
    // El archivo queda a la espera y garmin.js lo pone en la página de importación de Garmin Connect.
    return reply((async () => {
      await chrome.storage.local.set({
        ro_garmin_pending: { fileName: msg.fileName, fitB64: msg.fitB64, at: Date.now() },
        ro_garmin_result: { state: 'opening', at: Date.now() }
      });
      await chrome.tabs.create({ url: 'https://connect.garmin.com/modern/import-data', active: false });
    })(), sendResponse);
  }
  return false;
});
