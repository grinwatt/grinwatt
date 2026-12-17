// GrinWatt v1.2.0
// Panel sobre YouTube con los datos del Wahoo KICKR y del pulsómetro,
// ERG inteligente (<45 rpm), perfil de rutas por pendiente con aviso de rampas, W/kg,
// hidratación por esfuerzo (kJ) y subida a Strava y Garmin Connect (FIT).
// v0.18: velocidad calculada con física, avisos por voz, récords en directo, imagen para compartir,
// zonas de pulso y desacople aeróbico, y ventana flotante fuera del navegador (Alt+V).
// v0.19: nuevo nombre (GrinWatt) y diseño de Figma: solo barra horizontal, que sin ratón se
// reduce a una línea; iconos de dispositivo ocultos al conectar; sin marchas virtuales; voz más
// natural y circuito «Sonrisa».
// v1.2: potenciómetro externo opcional (pedales o biela por Bluetooth): sus vatios mandan en el panel,
//        la grabación y Strava, y en ERG el rodillo se ajusta para que el potenciómetro marque el objetivo.
//        Sin ratón (barra de una línea) no hay X: es a propósito, igual que sin Pausar ni Menú.
//        Entreno «Z2 sin fin»: un solo bloque en zona 2 que se alarga solo hasta que pulsas Finalizar.
// v1.1.1: botón X para cerrar el panel, con un aviso de cómo volver a abrirlo.
// v1.1: solo aparece al pulsar el icono de la extensión; pausa automática al dejar de pedalear
//        (y opción de pausar el vídeo); rodillo, pulso y botones en la fila de los datos; entreno
//        con − y + sin texto y flecha para volver al intervalo anterior.
// v1.0 (antes 0.23): otras plataformas (Garmin, Wahoo, TrainingPeaks, COROS u otra) con pasos para subir el .fit,
//        guía para subir a Strava gratis y 14 circuitos emoji ordenados de fácil a duro.
// v0.22: revisión antes de publicar: sin repeticiones (conectar, bibliotecas, historial), Ajustes con
//        textos de 14 px, entrenos con nombres propios, logo animado la primera vez.
// v0.21: guía de inicio (bienvenida, tu perfil, conectar, modo y entreno o ruta) y panel más fácil:
// botones con nombre, estado del rodillo y del pulso con palabra, menú «Más» y «Pausar» siempre a la vista.
//
// Reglas que no hay que romper:
// - Nada de innerHTML/outerHTML/insertAdjacentHTML: YouTube aplica Trusted Types. Todo se crea con h() y svgEl().
// - La página nunca carga archivos chrome-extension://: el CSS y la fuente se piden al service worker (ro-css, ro-font).
// - El panel vive en un Shadow DOM para que la web no toque sus estilos.
// - Prioridad del rodillo: ERG del entreno > pendiente de la ruta > llano.
// - Con potenciómetro conectado, sus vatios (y su cadencia, si la da) son los de referencia.
(() => {
  'use strict';

  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; } };
  const prev = window.__rodilloOverlay;
  if (prev && prev.alive()) return;
  // Si queda un panel de una versión anterior de la extensión, se quita.
  document.querySelectorAll('rodillo-overlay, grin-watt').forEach((n) => n.remove());

  const { parseZWO, parseErgMrc, parseGPX, buildFIT } = globalThis.RO_PARSERS;
  const { CURVE, BESTS, HR_ZONES, hrZoneIdx, computeStats, workoutTSS, fitnessSeries, weeklyLoad } = globalThis.RO_STATS;

  // ---------------------------------------------------------------------------
  // Constantes
  // ---------------------------------------------------------------------------
  const FTMS = 0x1826;              // Fitness Machine Service (KICKR con firmware actual)
  const INDOOR_BIKE_DATA = 0x2ad2;
  const FTMS_CONTROL = 0x2ad9;      // punto de control: ERG, simulación…
  const CPS = 0x1818;               // Cycling Power Service (firmware antiguo)
  const CP_MEASUREMENT = 0x2a63;
  const WHEEL_CIRC = 2.105;         // metros, rueda virtual 700x25c
  const SIZE_SCALES = { s: 0.85, m: 1.0, l: 1.18 };
  const SMART_ERG_MIN_CAD = 45;     // Umbral de cadencia para auto-pausa ERG
  const ZONES = [
    { max: 0.55, name: 'Z1', color: '#cbd5e1' },
    { max: 0.75, name: 'Z2', color: '#60b5ff' },
    { max: 0.90, name: 'Z3', color: '#34e0a1' },
    { max: 1.05, name: 'Z4', color: '#ffc145' },
    { max: 1.20, name: 'Z5', color: '#ff8547' },
    { max: 1.50, name: 'Z6', color: '#ff5c6c' },
    { max: Infinity, name: 'Z7', color: '#c994ff' }
  ];
  const HR_COLORS = ['#cbd5e1', '#60b5ff', '#34e0a1', '#ffc145', '#ff5c6c'];
  // Datos principales, en el orden en que se ven en el panel
  const METRICS = [
    { key: 'time', label: 'Tiempo', unit: '' },
    { key: 'dist', label: 'Distancia', unit: 'km' },
    { key: 'hr', label: 'Pulso', unit: 'ppm' },
    { key: 'cad', label: 'Cadencia', unit: 'rpm' },
    { key: 'avg', label: 'Potencia media', unit: 'W' },
    { key: 'speed', label: 'Velocidad', unit: 'km/h' },
    { key: 'avgspd', label: 'Velocidad media', unit: 'km/h' }
  ];
  const DEFAULT_PREFS = {
    layout: 'bar', size: 'm', scale: 1.0, tint: 0.48,
    video: 'off', autoPause: true, refSpeed: 30, alerts: 'sound', water: 20, weight: 75, speedModel: 'physics', voice: true, lthr: 0, autohide: true, garmin: false, platform: 'none', powerMatch: true,
    show: { time: true, dist: true, hr: true, cad: true, avg: true, speed: true, avgspd: true },
    metricsV: 2
  };

  // Plataformas donde guardar las salidas además de Strava. Garmin Connect se rellena sola (en pruebas);
  // en las demás, el resumen explica paso a paso cómo subir el archivo .fit que se descarga al guardar.
  // Cada paso es una lista de trozos: texto, o [texto, url] para un enlace. «{f}» es el nombre del archivo.
  const PLATFORMS = {
    none: { label: 'Ninguna, solo Strava' },
    garmin: {
      label: 'Garmin Connect', beta: true,
      blurb: 'Al guardar, abre Garmin Connect con el archivo ya puesto. Si tu Garmin está unido a TrainingPeaks, también llega allí. Está en pruebas.',
      steps: [
        ['Al guardar se abre otra pestaña con Garmin Connect y el archivo ya puesto. Si no has iniciado sesión, entra y vuelve a pulsar «Descargar otra vez».'],
        ['Si no se pone solo: abre ', ['la importación de Garmin Connect', 'https://connect.garmin.com/modern/import-data'], ', arrastra «{f}» desde Descargas y pulsa «Importar».']
      ]
    },
    wahoo: {
      label: 'Wahoo',
      blurb: 'La app de Wahoo solo importa archivos desde el móvil. Lo más cómodo: únela a Strava y cada salida que subas allí aparecerá sola en Wahoo, también con Strava gratis.',
      steps: [
        ['Lo más fácil, una sola vez: en la app de Wahoo ve a Hoy › Ajustes › Apps autorizadas › Strava y conéctala. Desde entonces, lo que subas a Strava aparece solo en tu historial de Wahoo (con el título «Uploaded File»).'],
        ['Sin Strava: pásate «{f}» al móvil (AirDrop, correo o la nube). En la app de Wahoo abre Historial, pulsa + arriba a la izquierda, «Upload» › «Upload .fit file» y elígelo.']
      ]
    },
    trainingpeaks: {
      label: 'TrainingPeaks',
      blurb: 'Al guardar, te explicamos cómo subirla: basta con arrastrar el archivo a tu calendario.',
      steps: [
        ['Abre ', ['tu calendario de TrainingPeaks', 'https://app.trainingpeaks.com/'], '.'],
        ['Arrastra «{f}» desde Descargas al día de hoy. Si tenías un entreno planificado, se emparejan solos.'],
        ['También puedes abrir el entreno del día y pulsar «Upload» › «Browse».']
      ]
    },
    coros: {
      label: 'COROS',
      blurb: 'Al guardar, te explicamos cómo subirla a COROS Training Hub desde el ordenador.',
      steps: [
        ['Entra en ', ['COROS Training Hub', 'https://t.coros.com/login'], ' con tu cuenta de COROS.'],
        ['Ve a «Activity List» y pulsa «Import Data» › «Select File».'],
        ['Elige «{f}» en Descargas y espera a que termine de subir.']
      ]
    },
    otra: {
      label: 'Otra',
      blurb: 'El archivo .fit vale para casi todas: intervals.icu, TrainerRoad, Polar, Suunto… Al guardar lo tienes en Descargas.',
      steps: [
        ['Abre tu plataforma en el ordenador y busca «Importar», «Subir archivo» o «Upload».'],
        ['Elige «{f}» en tu carpeta Descargas.'],
        ['Si solo tiene app de móvil, pásate el archivo al móvil (AirDrop, correo o la nube) e impórtalo desde allí.']
      ]
    }
  };
  const PLATFORM_ORDER = ['none', 'garmin', 'wahoo', 'trainingpeaks', 'coros', 'otra'];

  function setPlatform(v) {
    S.prefs.platform = PLATFORMS[v] ? v : 'none';
    S.prefs.garmin = S.prefs.platform === 'garmin';
    S.prefs.garminExplicit = true;
  }

  function platformSelect(after, live = true) {
    const sel = h('select', { 'aria-label': 'Tu otra plataforma de entreno' },
      PLATFORM_ORDER.map((k) => h('option', { value: k }, PLATFORMS[k].label)));
    sel.value = S.prefs.platform || 'none';
    sel.addEventListener('change', () => { setPlatform(sel.value); after(); });
    if (live) refreshers.push(() => { sel.value = S.prefs.platform || 'none'; });
    return sel;
  }

  // Pasos con enlaces, sin innerHTML
  function howtoSteps(steps, file) {
    return h('ol', { class: 'stv-steps sm-howto-steps' }, steps.map((parts) => h('li', {}, parts.map((x) => (Array.isArray(x)
      ? h('a', { href: x[1], target: '_blank', rel: 'noopener' }, x[0])
      : x.replace('{f}', file))))));
  }

  // Cómo subir la actividad: Strava gratis (sin conectar) y la otra plataforma elegida
  function uploadHowto(file) {
    const cards = [];
    if (!STV.connected) {
      cards.push(h('div', { class: 'sm-howto-card' },
        h('h4', {}, 'Strava, gratis'),
        howtoSteps([
          ['Pulsa «Subir a Strava» (abajo) o abre ', ['strava.com/upload', 'https://www.strava.com/upload/select'], ' e inicia sesión.'],
          ['Pulsa «Seleccionar archivos» y elige «{f}» en Descargas. También puedes arrastrarlo desde la barra de descargas de Chrome.'],
          ['Ponle título si quieres y pulsa «Guardar y ver». Strava tarda un minuto en procesarla.']
        ], file),
        h('p', { class: 'help' }, 'No hace falta Strava de pago: la subida a mano es gratis. Solo la subida automática necesita suscripción.')));
    }
    const p = PLATFORMS[S.prefs.platform];
    if (p && p.steps) {
      cards.push(h('div', { class: 'sm-howto-card' }, h('h4', {}, p.label), howtoSteps(p.steps, file)));
    }
    if (!cards.length) return null;
    // Desplegable cerrado al final del resumen; recuerda si lo abriste aunque el resumen se rehaga
    const box = h('details', { class: 'sm-howto', open: !!SUM.howtoOpen, ontoggle: () => { SUM.howtoOpen = box.open; } },
      h('summary', {}, '¿Cómo subo la actividad a Strava u otra plataforma?'), cards);
    return box;
  }

  // ---------------------------------------------------------------------------
  // Estado
  // ---------------------------------------------------------------------------
  const S = {
    power: 0, cadence: 0, speed: 0, hr: 0, powerBuf: [],
    rec: 'idle',          // idle | recording | paused
    samples: [],          // [tiempo ms, vatios, rpm, km/h, ppm, metros, vatios objetivo, altitud|null, posición en ruta|null]
    laps: [],             // índices de muestra donde empieza cada vuelta
    distance: 0, sumPower: 0, nextSample: 0, lastSave: 0, lastWaterKj: 0,
    ftp: 250, pos: { card: null, bar: null }, collapsed: false, hidden: false, sheet: false,
    lastFit: null, lastFitRoute: false, lastName: '',
    prefs: JSON.parse(JSON.stringify(DEFAULT_PREFS))
  };
  const T = { label: 'El rodillo', device: null, state: 'off', lastData: 0, speed: 0, manual: false, retries: 0, reconnecting: false, crank: null, wheel: null, crankSeen: 0, wheelSeen: 0, cadAt: 0 };
  const H = { label: 'El pulsómetro', device: null, state: 'off', lastData: 0, manual: false, retries: 0, reconnecting: false };
  // Potenciómetro externo (pedales o biela, Cycling Power Service). Opcional: si está conectado,
  // sus vatios son los de referencia y el rodillo solo pone la resistencia.
  const P = { label: 'El potenciómetro', device: null, state: 'off', lastData: 0, manual: false, retries: 0, reconnecting: false, crank: null, crankSeen: 0, cadAt: 0 };
  // Ajuste del ERG al potenciómetro: diferencia media entre lo que mide el rodillo y lo que mide el potenciómetro.
  const PM = { trainerBuf: [], offset: 0, known: false };
  const C = {
    cp: null, hasControl: false, mode: 'none', wanted: null, lastCmd: 0,
    releasePending: false, warned: false, grade: 0, lastSim: 0,
    lowCadSince: 0, ergPaused: false, resumeStart: 0
  };
  // Ruta. loop = circuito que se repite sin fin; lapSeen = vueltas completas ya contadas.
  const R = { name: '', step: 10, ele: null, lat: null, lon: null, grade: null, len: 0, gain: 0, progress: 0, sim: true, scale: 100, pos: 0, gradeNow: 0, eleNow: null, loop: false, lapSeen: 0, lapStart: 0 };
  const WO = { name: '', segs: null, events: [], total: 0, elapsed: 0, intensity: 100, erg: true, done: false };
  const V = { pausedByUs: false, lastPedal: 0, rate: 1, touchedRate: false };
  const PIP = { win: null, busy: false, after: null };
  const A = { ctx: null, lastIdx: -1, lastCount: '', msg: '', msgUntil: 0, flashUntil: 0, spoke: '', previewFor: -1, introKey: '', rampAt: null, routeEnd: '' };

  const store = {
    async get(keys) { try { return (await chrome.storage.local.get(keys)) || {}; } catch { return {}; } },
    async set(obj) { try { await chrome.storage.local.set(obj); } catch { /* extensión recargada */ } },
    async remove(keys) { try { await chrome.storage.local.remove(keys); } catch { /* idem */ } }
  };

  // ---------------------------------------------------------------------------
  // Utilidades
  // ---------------------------------------------------------------------------
  // Crea nodos sin innerHTML (YouTube bloquea innerHTML con Trusted Types).
  function h(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === false || v == null) continue;
      if (k === 'class') node.className = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null) node.append(c);
    return node;
  }
  const pad = (n) => String(n).padStart(2, '0');
  const fmtTime = (s) => `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  const fmtShort = (s) => { s = Math.max(0, Math.round(s)); return s >= 3600 ? fmtTime(s) : `${Math.floor(s / 60)}:${pad(s % 60)}`; };
  const fmtDurHuman = (s) => {
    s = Math.max(0, Math.round(s));
    const hrs = Math.floor(s / 3600);
    const mins = Math.round((s % 3600) / 60);
    return hrs > 0 ? `${hrs} h ${pad(mins)} min` : `${mins} min`;
  };
  const comma = (x, d) => x.toFixed(d).replace('.', ',');
  const zoneFor = (w) => ZONES.find((z) => w / S.ftp <= z.max) || ZONES[ZONES.length - 1];
  const zoneIdxFor = (w) => { const idx = ZONES.findIndex((z) => w / S.ftp <= z.max); return idx === -1 ? ZONES.length - 1 : idx; };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // ---------------------------------------------------------------------------
  // Lectura de los datos Bluetooth
  // ---------------------------------------------------------------------------
  // FTMS · Indoor Bike Data (0x2AD2)
  function parseIndoorBikeData(dv) {
    const out = {};
    const f = dv.getUint16(0, true);
    let i = 2;
    const has = (n) => i + n <= dv.byteLength;
    if (!(f & 0x0001) && has(2)) { out.speed = dv.getUint16(i, true) / 100; i += 2; } // km/h
    if (f & 0x0002) i += 2;                                                          // velocidad media
    if ((f & 0x0004) && has(2)) { out.cadence = dv.getUint16(i, true) / 2; i += 2; } // rpm
    if (f & 0x0008) i += 2;                                                          // cadencia media
    if (f & 0x0010) i += 3;                                                          // distancia total
    if (f & 0x0020) i += 2;                                                          // nivel de resistencia
    if ((f & 0x0040) && has(2)) { out.power = dv.getInt16(i, true); i += 2; }        // vatios
    return out;
  }

  // Cycling Power Measurement (0x2A63)
  function parseCyclingPower(dv) {
    const f = dv.getUint16(0, true);
    const out = { power: dv.getInt16(2, true) };
    let i = 4;
    if (f & 0x01) i += 1;   // balance de pedaleo
    if (f & 0x04) i += 2;   // par acumulado
    if ((f & 0x10) && i + 6 <= dv.byteLength) {
      out.wheelRevs = dv.getUint32(i, true); out.wheelTime = dv.getUint16(i + 4, true); i += 6;
    }
    if ((f & 0x20) && i + 4 <= dv.byteLength) {
      out.crankRevs = dv.getUint16(i, true); out.crankTime = dv.getUint16(i + 2, true); i += 4;
    }
    return out;
  }

  function pushPower(p, now) {
    S.power = Math.max(0, p);
    S.powerBuf.push([now, S.power]);
    while (S.powerBuf.length && now - S.powerBuf[0][0] > 3000) S.powerBuf.shift();
  }
  const power3s = () => (S.powerBuf.length
    ? Math.round(S.powerBuf.reduce((a, b) => a + b[1], 0) / S.powerBuf.length) : 0);

  // ¿Hay potenciómetro enviando datos? Entonces sus vatios mandan.
  const pmLive = (now) => P.state === 'on' && now - P.lastData < 3000;
  const pmCadLive = (now) => pmLive(now) && now - P.cadAt < 3000;
  // Vatios que mide el rodillo: se guardan aparte (para el ajuste del ERG) y solo se usan si no hay potenciómetro.
  function pushTrainerPower(p, now) {
    PM.trainerBuf.push([now, Math.max(0, p)]);
    while (PM.trainerBuf.length && now - PM.trainerBuf[0][0] > 3000) PM.trainerBuf.shift();
    if (!pmLive(now)) pushPower(p, now);
  }
  const trainer3s = () => (PM.trainerBuf.length
    ? Math.round(PM.trainerBuf.reduce((a, b) => a + b[1], 0) / PM.trainerBuf.length) : 0);
  // Cadencia a partir de las vueltas de biela (Cycling Power). Devuelve undefined si aún no se sabe.
  function crankCadence(dev, d, now) {
    const c = dev.crank;
    let cad;
    if (!c) dev.crankSeen = now;
    else if (d.crankTime !== c.time) {
      const revs = (d.crankRevs - c.revs + 65536) % 65536;
      const dt = ((d.crankTime - c.time + 65536) % 65536) / 1024;
      if (dt > 0 && revs < 20) cad = (revs / dt) * 60;
      dev.crankSeen = now;
    } else if (now - dev.crankSeen > 2500) cad = 0;
    dev.crank = { revs: d.crankRevs, time: d.crankTime };
    return cad;
  }

  function onIndoorBikeData(dv) {
    const d = parseIndoorBikeData(dv);
    const now = Date.now();
    if (d.power !== undefined) pushTrainerPower(d.power, now);
    if (d.cadence !== undefined) { if (!pmCadLive(now)) S.cadence = d.cadence; T.cadAt = now; }
    if (d.speed !== undefined) T.speed = d.speed;
    T.lastData = now;
    scheduleRender();
    nudgeTick(now);
  }

  function onCyclingPower(dv) {
    const d = parseCyclingPower(dv);
    const now = Date.now();
    pushTrainerPower(d.power, now);
    if (d.crankRevs !== undefined) {
      T.cadAt = now;
      const cad = crankCadence(T, d, now);
      if (cad !== undefined && !pmCadLive(now)) S.cadence = cad;
    }
    if (d.wheelRevs !== undefined) {
      const w = T.wheel;
      if (!w) T.wheelSeen = now;
      else if (d.wheelTime !== w.time) {
        const revs = d.wheelRevs - w.revs;
        const dt = ((d.wheelTime - w.time + 65536) % 65536) / 2048;
        if (dt > 0 && revs >= 0) T.speed = (revs * WHEEL_CIRC / dt) * 3.6;
        T.wheelSeen = now;
      } else if (now - T.wheelSeen > 2500) T.speed = 0;
      T.wheel = { revs: d.wheelRevs, time: d.wheelTime };
    }
    T.lastData = now;
    scheduleRender();
    nudgeTick(now);
  }

  // Potenciómetro (Cycling Power Measurement): vatios de referencia y, si la envía, cadencia.
  function onPmPower(dv) {
    const d = parseCyclingPower(dv);
    const now = Date.now();
    P.lastData = now;
    pushPower(d.power, now);
    if (d.crankRevs !== undefined) {
      P.cadAt = now;
      const cad = crankCadence(P, d, now);
      if (cad !== undefined) S.cadence = cad;
    }
    scheduleRender();
    nudgeTick(now);
  }

  // Ajuste del ERG al potenciómetro (como en otras apps de rodillo): el rodillo pide los vatios del
  // entreno más la diferencia media entre lo que mide él y lo que mide el potenciómetro, para que
  // el potenciómetro marque el objetivo. Solo aprende mientras pedaleas en ERG con los dos midiendo.
  function updatePowerMatch(now) {
    if (!pmLive(now) || now - T.lastData > 3000 || C.mode !== 'erg' || C.ergPaused || C.resumeStart) return;
    const tp = trainer3s(), pp = power3s();
    if (tp < 40 || pp < 40 || S.cadence < 50) return;
    PM.offset = clamp(PM.offset + ((tp - pp) - PM.offset) * 0.08, -80, 80);
    PM.known = true;
  }
  const pmOffset = (now) => (pmLive(now) && S.prefs.powerMatch !== false && PM.known ? Math.round(PM.offset) : 0);

  function onHeartRate(dv) {
    const flags = dv.getUint8(0);
    S.hr = (flags & 0x01) ? dv.getUint16(1, true) : dv.getUint8(1);
    H.lastData = Date.now();
    scheduleRender();
    nudgeTick(H.lastData);
  }

  // ---------------------------------------------------------------------------
  // Control del rodillo (FTMS Control Point): ERG inteligente (<45 rpm) y pendiente
  // ---------------------------------------------------------------------------
  const cpPending = new Map();
  let cpChain = Promise.resolve();

  function onCpResponse(dv) {
    if (dv.byteLength < 3 || dv.getUint8(0) !== 0x80) return;
    const op = dv.getUint8(1);
    const cb = cpPending.get(op);
    if (cb) { cpPending.delete(op); cb(dv.getUint8(2)); }
  }

  // Devuelve el código de resultado: 1 = correcto, 0 = sin respuesta, -1 = error de escritura.
  async function cpRaw(bytes) {
    const op = bytes[0];
    const reply = new Promise((resolve) => {
      const timer = setTimeout(() => { cpPending.delete(op); resolve(0); }, 3000);
      cpPending.set(op, (code) => { clearTimeout(timer); resolve(code); });
    });
    try { await C.cp.writeValueWithResponse(new Uint8Array(bytes)); } catch { cpPending.delete(op); return -1; }
    return reply;
  }

  const cpQueue = (fn) => { cpChain = cpChain.then(fn, fn); return cpChain; };
  const ok = (r) => r === 0x01 || r === 0;

  async function ensureControl() {
    if (C.hasControl) return true;
    const r = await cpRaw([0x00]);           // Request Control
    if (!ok(r)) return false;
    C.hasControl = true;
    await cpRaw([0x07]);                     // Start / Resume
    return true;
  }

  function ergSet(watts) {
    return cpQueue(async () => {
      if (!C.cp || T.state !== 'on') return;
      if (!(await ensureControl())) return;
      const w = clamp(Math.round(watts), 0, 2000);
      const cmd = [0x05, w & 0xff, (w >> 8) & 0xff]; // Set Target Power
      let r = await cpRaw(cmd);
      if (r === 0x05) { C.hasControl = false; if (await ensureControl()) r = await cpRaw(cmd); }
      if (ok(r)) C.mode = 'erg';
    });
  }

  // Simulación: viento 0, pendiente en centésimas de %, Crr 0,004, Cw 0,51 kg/m
  function simSet(grade) {
    return cpQueue(async () => {
      if (!C.cp || T.state !== 'on') return;
      if (!(await ensureControl())) return;
      const g = clamp(Math.round(grade * 100), -2000, 2000);
      const cmd = [0x11, 0, 0, g & 0xff, (g >> 8) & 0xff, 40, 51];
      let r = await cpRaw(cmd);
      if (r === 0x05) { C.hasControl = false; if (await ensureControl()) r = await cpRaw(cmd); }
      if (ok(r)) { C.mode = 'sim'; C.grade = grade; }
    });
  }

  // Deja el rodillo como un llano normal (tras ERG o tras una ruta con pendiente).
  function requestRelease() {
    if (C.releasePending || !C.cp) return;
    if (!(C.mode === 'erg' || (C.mode === 'sim' && C.grade !== 0))) return;
    C.releasePending = true;
    C.wanted = null;
    simSet(0).finally(() => { C.releasePending = false; });
  }

  // Se llama en cada tic del reloj: decide qué pedir al rodillo.
  // Prioridad: entreno en ERG; si no, la pendiente de la ruta; si no, llano.
  function updateErg(now) {
    if (!C.cp || T.state !== 'on') return;
    const running = WO.segs && WO.erg && !WO.done && S.rec === 'recording';
    const seg = running ? WO.segs[segIndex(WO.elapsed)] : null;
    if (seg && !seg.free) {
      const fullTarget = Math.round(segWatts(seg, WO.elapsed));
      // ERG inteligente: si la cadencia baja de 45 rpm durante 2 s, el rodillo suelta a 0 W y,
      // al volver a pedalear, recupera los vatios en 3 s. Solo actúa si el rodillo envía cadencia
      // (si no, se quedaría siempre a 0 W) y se adapta a los tramos de cadencia baja del entreno.
      const cadKnown = now - Math.max(T.cadAt, P.cadAt) < 5000;
      const minCad = seg.cad ? Math.min(SMART_ERG_MIN_CAD, Math.max(20, seg.cad - 20)) : SMART_ERG_MIN_CAD;
      if (!cadKnown) {
        C.lowCadSince = 0;
        C.ergPaused = false;
      } else if (S.cadence < minCad) {
        if (!C.lowCadSince) C.lowCadSince = now;
        if (now - C.lowCadSince >= 2000) C.ergPaused = true;
      } else {
        C.lowCadSince = 0;
        if (C.ergPaused) {
          C.ergPaused = false;
          C.resumeStart = now;
        }
      }

      let target = fullTarget;
      if (C.ergPaused) {
        target = 0;
      } else if (C.resumeStart && now - C.resumeStart < 3000) {
        // Reactivación progresiva en 3 segundos desde el 45% hasta el 100%
        const frac = 0.45 + 0.55 * ((now - C.resumeStart) / 3000);
        target = Math.round(fullTarget * frac);
      } else {
        C.resumeStart = 0;
      }
      // Con potenciómetro: se corrige el objetivo del rodillo para que el potenciómetro marque los vatios pedidos
      if (target > 0) target = clamp(target + pmOffset(now), 0, 2000);

      if (C.mode === 'erg' && C.wanted === target) return;
      if (now - C.lastCmd < 650) return;
      if (C.mode === 'erg' && C.wanted !== null && Math.abs(target - C.wanted) < 2 && now - C.lastCmd < 4000) return;
      C.wanted = target;
      C.lastCmd = now;
      ergSet(target);
      return;
    }

    C.lowCadSince = 0;
    C.ergPaused = false;
    C.resumeStart = 0;

    if (routeSimActive()) {
      const g = Math.round(((R.gradeNow * R.scale) / 100) * 10) / 10;
      if (C.mode === 'sim' && C.grade === g) return;
      if (now - C.lastSim < 1000) return;
      if (C.mode === 'sim' && Math.abs(g - C.grade) < 0.3 && now - C.lastSim < 4000) return;
      C.lastSim = now;
      C.wanted = null;
      simSet(g);
      return;
    }

    requestRelease();
  }

  // ---------------------------------------------------------------------------
  // Conexión Bluetooth
  // ---------------------------------------------------------------------------
  function bluetoothReady() {
    if (navigator.bluetooth) return true;
    setStatus('Este navegador no tiene Bluetooth. Usa Google Chrome actualizado.', 'error');
    return false;
  }

  function btError(err, what) {
    const msg = String((err && err.message) || err);
    if (/cancel/i.test(msg)) return setStatus('Conexión cancelada.');
    if (/adapter|not available|unavailable|globally disabled/i.test(msg)) {
      return setStatus('El Bluetooth está apagado o Chrome no tiene permiso. Revísalo en Ajustes del Sistema › Privacidad y seguridad › Bluetooth.', 'error');
    }
    if (err && err.name === 'SecurityError') return setStatus('Esta página no deja usar Bluetooth. Úsalo en YouTube.', 'error');
    return setStatus(`No he podido conectar ${what}: ${msg}`, 'error');
  }

  function onDisconnected(dev, setup) {
    if (dev === T) { C.cp = null; C.hasControl = false; C.mode = 'none'; C.wanted = null; C.grade = 0; C.ergPaused = false; }
    if (dev.manual) { dev.state = 'off'; render(); return; }
    if (dev.reconnecting) return;
    dev.reconnecting = true;
    dev.retries = 0;
    dev.state = 'busy';
    setStatus(`${dev.label} se ha desconectado. Reconectando…${dev === P ? ' Mientras, uso los vatios del rodillo.' : ''}`, 'error');
    render();
    const attempt = async () => {
      if (dev.manual || dev.state === 'on') { dev.reconnecting = false; return; }
      dev.retries += 1;
      const done = await setup(true);
      if (done) { dev.reconnecting = false; return; }
      if (dev.retries < 10) { setTimeout(attempt, 3000); return; }
      dev.reconnecting = false;
      dev.state = 'off';
      setStatus(`${dev.label} no responde. Pulsa su botón para conectarlo otra vez.`, 'error');
      render();
    };
    setTimeout(attempt, 1500);
  }

  // Chrome recuerda cada aparato por su id: así se reconectan solos la próxima vez.
  function saveBtIds() {
    const id = (dev) => (dev.device ? dev.device.id : null);
    store.set({ ro_bt_ids: { trainer: id(T), hrm: id(H), pm: id(P) } });
  }

  async function setupTrainer(isRetry = false) {
    T.state = 'busy'; render();
    C.cp = null; C.hasControl = false; C.mode = 'none'; C.wanted = null; C.grade = 0;
    try {
      const server = await T.device.gatt.connect();
      let ch;
      try {
        const svc = await server.getPrimaryService(FTMS);
        ch = await svc.getCharacteristic(INDOOR_BIKE_DATA);
        ch.oncharacteristicvaluechanged = (e) => onIndoorBikeData(e.target.value);
        try {
          const cp = await svc.getCharacteristic(FTMS_CONTROL);
          cp.oncharacteristicvaluechanged = (e) => onCpResponse(e.target.value);
          await cp.startNotifications();
          C.cp = cp;
        } catch { C.cp = null; }
      } catch {
        const svc = await server.getPrimaryService(CPS);
        ch = await svc.getCharacteristic(CP_MEASUREMENT);
        T.crank = null; T.wheel = null;
        ch.oncharacteristicvaluechanged = (e) => onCyclingPower(e.target.value);
      }
      await ch.startNotifications();
      T.state = 'on';
      T.err = '';
      saveBtIds();
      setStatus(`${T.device.name || 'Rodillo'} conectado${C.cp ? ', con control ERG' : ''}.`);
      render();
      return true;
    } catch (err) {
      if (!isRetry) {
        T.state = 'off';
        T.err = err.message || 'error';
        setStatus(`No he podido conectar con el rodillo (${err.message}). Prueba otra vez.`, 'error');
      }
      render();
      return false;
    }
  }

  async function setupHrm(isRetry = false) {
    H.state = 'busy'; render();
    try {
      const server = await H.device.gatt.connect();
      const svc = await server.getPrimaryService('heart_rate');
      const ch = await svc.getCharacteristic('heart_rate_measurement');
      ch.oncharacteristicvaluechanged = (e) => onHeartRate(e.target.value);
      await ch.startNotifications();
      H.state = 'on';
      H.err = '';
      saveBtIds();
      setStatus(`${H.device.name || 'Pulsómetro'} conectado.`);
      render();
      return true;
    } catch (err) {
      if (!isRetry) {
        H.state = 'off';
        H.err = err.message || 'error';
        setStatus(`No he podido conectar el pulsómetro (${err.message}). Prueba otra vez.`, 'error');
      }
      render();
      return false;
    }
  }

  async function setupPm(isRetry = false) {
    // Si se elige el propio rodillo en la lista, no vale como potenciómetro.
    if (T.device && P.device && P.device.id === T.device.id) {
      P.manual = true;
      P.device = null;
      P.state = 'off';
      P.err = 'es el rodillo';
      setStatus('Has elegido el rodillo. Como potenciómetro elige tus pedales o tu biela (por ejemplo, ASSIOMA).', 'error');
      render();
      return false;
    }
    P.state = 'busy'; render();
    try {
      const server = await P.device.gatt.connect();
      const svc = await server.getPrimaryService(CPS);
      const ch = await svc.getCharacteristic(CP_MEASUREMENT);
      P.crank = null;
      ch.oncharacteristicvaluechanged = (e) => onPmPower(e.target.value);
      await ch.startNotifications();
      P.state = 'on';
      P.err = '';
      PM.known = !!PM.known && isRetry;
      if (!isRetry) PM.offset = 0;
      saveBtIds();
      setStatus(`${P.device.name || 'Potenciómetro'} conectado. Sus vatios son ahora los de referencia.`);
      render();
      return true;
    } catch (err) {
      if (!isRetry) {
        P.state = 'off';
        P.err = err.message || 'error';
        setStatus(`No he podido conectar el potenciómetro (${err.message}). Pedalea para despertarlo y prueba otra vez.`, 'error');
      }
      render();
      return false;
    }
  }

  // Reconexión automática al abrir la página: si Chrome recuerda el rodillo o la banda de otra
  // vez, se conecta sin abrir el selector. Mientras se espera a que el aparato aparezca (por si
  // aún está apagado), el botón sigue en «Conectar» y se puede usar a mano. Si el intento falla,
  // se abandona en silencio y nunca deja el botón bloqueado en «Conectando…».
  function waitForAdvert(device, ms) {
    if (typeof device.watchAdvertisements !== 'function') return Promise.resolve(true);
    return new Promise((resolve) => {
      const ac = new AbortController();
      let t = 0;
      const done = (v) => {
        clearTimeout(t);
        device.removeEventListener('advertisementreceived', onAdv);
        try { ac.abort(); } catch { /* nada */ }
        resolve(v);
      };
      const onAdv = () => done(true);
      t = setTimeout(() => done(false), ms);
      device.addEventListener('advertisementreceived', onAdv);
      // Si Chrome no deja vigilar, se intenta conectar igualmente.
      device.watchAdvertisements({ signal: ac.signal }).catch(() => done(true));
    });
  }

  async function autoConnect(dev, device, setup) {
    dev.auto = true;
    render();
    try { await autoConnectInner(dev, device, setup); } finally { dev.auto = false; render(); }
  }
  async function autoConnectInner(dev, device, setup) {
    if (!(await waitForAdvert(device, 90000))) return;
    if (dev.device || dev.state !== 'off') return;      // ya se ha conectado a mano
    dev.device = device;
    dev.manual = false;
    let finished = false;
    const giveUp = () => {
      if (finished) return;
      finished = true;
      if (dev.state === 'on' || dev.device !== device) return;
      dev.manual = true;
      try { device.gatt.disconnect(); } catch { /* nada */ }
      dev.device = null;
      dev.state = 'off';
      dev.manual = false;
      render();
    };
    const timer = setTimeout(giveUp, 12000);
    let ok = false;
    try { ok = await setup(true); } catch { ok = false; }
    clearTimeout(timer);
    if (ok && dev.device === device) {
      finished = true;
      device.ongattserverdisconnected = () => onDisconnected(dev, setup);
      return;
    }
    giveUp();
  }

  async function tryAutoReconnect() {
    if (!navigator.bluetooth || typeof navigator.bluetooth.getDevices !== 'function') return;
    try {
      const savedIds = (await store.get('ro_bt_ids')).ro_bt_ids || {};
      if (savedIds.pm) { S.hasPm = true; render(); }
      const devices = await navigator.bluetooth.getDevices();
      for (const dev of devices) {
        if (savedIds.trainer && dev.id === savedIds.trainer) autoConnect(T, dev, setupTrainer);
        else if (savedIds.hrm && dev.id === savedIds.hrm) autoConnect(H, dev, setupHrm);
        else if (savedIds.pm && dev.id === savedIds.pm) autoConnect(P, dev, setupPm);
      }
    } catch { /* sin permisos previos */ }
  }

  async function connect(dev, options, setup, what, force = false) {
    if (dev.state !== 'off' || dev.choosing) return;
    if (!bluetoothReady()) { dev.err = 'sin Bluetooth'; render(); return; }
    dev.auto = false;
    dev.err = '';
    // Si ya lo conocemos, se intenta reconectar sin volver a abrir el selector.
    if (dev.device && !force) {
      dev.manual = false;
      if (await setup()) return;
    }
    let device;
    dev.choosing = true;
    render();
    try {
      device = await navigator.bluetooth.requestDevice(options);
    } catch (err) {
      dev.choosing = false;
      const msg = String((err && err.message) || err);
      if (!/cancel/i.test(msg)) dev.err = msg;
      btError(err, what);
      render();
      return;
    }
    dev.choosing = false;
    if (dev.device && dev.device !== device) {
      dev.manual = true;
      try { dev.device.gatt.disconnect(); } catch { /* nada */ }
    }
    dev.device = device;
    dev.manual = false;
    device.ongattserverdisconnected = () => onDisconnected(dev, setup);
    await setup();
  }

  const connectTrainer = (force) => connect(T, {
    filters: [{ services: [FTMS] }, { services: [CPS] }, { namePrefix: 'KICKR' }],
    optionalServices: [FTMS, CPS]
  }, setupTrainer, 'el rodillo', force === true);

  const connectHrm = (force) => connect(H, {
    filters: [{ services: ['heart_rate'] }]
  }, setupHrm, 'el pulsómetro', force === true);

  // Potenciómetro: cualquier aparato con Cycling Power (pedales Favero Assioma, Garmin Rally,
  // bielas Stages, 4iiii…). El rodillo también sale en la lista: setupPm lo rechaza.
  const connectPm = (force) => { S.hasPm = true; return connect(P, {
    filters: [{ services: [CPS] }],
    optionalServices: [CPS]
  }, setupPm, 'el potenciómetro', force === true); };

  function disconnectDevice(dev) {
    dev.manual = true;
    try { if (dev.device && dev.device.gatt.connected) dev.device.gatt.disconnect(); } catch { /* nada */ }
    dev.state = 'off';
    if (dev === T) { C.cp = null; C.hasControl = false; C.mode = 'none'; C.wanted = null; C.grade = 0; C.ergPaused = false; }
    render();
  }

  // ---------------------------------------------------------------------------
  // Entrenamientos (.zwo, .erg, .mrc)
  // ---------------------------------------------------------------------------
  function setWorkout(w) {
    WO.name = w.name; WO.segs = w.segs; WO.elapsed = w.elapsed || 0;
    WO.intensity = w.intensity || 100; WO.erg = w.erg !== false; WO.done = !!w.done;
    let t = 0;
    for (const s of WO.segs) { s.start = t; t += s.dur; }
    WO.total = t;
    WO.events = (w.events || [])
      .map((e) => (e.t !== undefined ? e : { t: Math.round((WO.segs[e.seg] ? WO.segs[e.seg].start : 0) + e.off), msg: e.msg }))
      .sort((x, y) => x.t - y.t);
    A.lastIdx = -1;
    C.wanted = null;
    C.ergPaused = false;
    renderProfile();
    applyPrefs();
    render();
  }

  function saveWorkout() {
    if (!WO.segs) return store.remove('ro_workout');
    return store.set({ ro_workout: { name: WO.name, segs: WO.segs, events: WO.events, elapsed: WO.elapsed, intensity: WO.intensity, erg: WO.erg, done: WO.done } });
  }

  function loadWorkoutText(text, fileName) {
    const ext = (fileName.split('.').pop() || '').toLowerCase();
    let w;
    if (ext === 'zwo' || /<workout_file/i.test(text)) w = parseZWO(text);
    else if (ext === 'erg' || ext === 'mrc' || /\[COURSE DATA\]/i.test(text)) w = parseErgMrc(text);
    else throw new Error('formato no reconocido (usa .zwo, .erg o .mrc)');
    if (!w.segs.length) throw new Error('el archivo no tiene intervalos de potencia');
    setWorkout({ name: w.name || fileName.replace(/\.[^.]+$/, ''), segs: w.segs, events: w.events });
    rememberWorkout(WO.name, WO.segs.map(({ start, ...rest }) => rest), WO.events);
    if (!summary.hidden && summary.getAttribute('aria-label') === 'Biblioteca de entrenos') closeSummary();
    ensureAudio();
    saveWorkout();
    S.sheet = false;
    applyPrefs();
    const msg = [`Entreno cargado (${fmtShort(WO.total)}).`];
    if (w.ftp && w.ftp !== S.ftp) {
      const use = h('button', { class: 'link-btn' }, `Usar FTP ${w.ftp} W`);
      use.addEventListener('click', () => { setFtp(w.ftp); setStatus(`FTP actualizado a ${w.ftp} W.`); });
      msg.push(` El archivo usa FTP ${w.ftp} W y el panel ${S.ftp} W.`, use);
    }
    if (T.state === 'on' && !C.cp) msg.push(' Tu KICKR no acepta ERG por Bluetooth estándar: verás el objetivo, pero tendrás que seguirlo tú.');
    setStatus(msg);
    return w;
  }

  async function loadWorkoutFile(file) {
    if (!file) return;
    const text = await file.text();
    const isRoute = /\.gpx$/i.test(file.name) || /<gpx[\s>]/i.test(text.slice(0, 2000));
    try {
      if (isRoute) loadRouteText(text, file.name);
      else loadWorkoutText(text, file.name);
    } catch (err) {
      setStatus(`No he podido leer ${isRoute ? 'la ruta' : 'el entreno'}: ${err.message}`, 'error');
    }
  }

  function removeWorkout() {
    WO.segs = null; WO.name = ''; WO.total = 0; WO.elapsed = 0; WO.done = false;
    C.ergPaused = false;
    requestRelease();
    saveWorkout();
    applyPrefs();
    render();
    setStatus('Entreno quitado.');
  }

  function segIndex(t) {
    const segs = WO.segs;
    for (let i = 0; i < segs.length; i += 1) if (t < segs[i].start + segs[i].dur) return i;
    return segs.length - 1;
  }
  const wattsOf = (seg, v) => (seg.abs ? v : v * S.ftp) * (WO.intensity / 100);
  function segWatts(seg, t) {
    if (seg.free) return null;
    const f = seg.dur ? clamp((t - seg.start) / seg.dur, 0, 1) : 0;
    return wattsOf(seg, seg.from + (seg.to - seg.from) * f);
  }
  function describe(seg) {
    if (seg.free) return 'rodaje libre';
    const a = Math.round(wattsOf(seg, seg.from)), b = Math.round(wattsOf(seg, seg.to));
    return a === b ? `${a} W` : `de ${a} a ${b} W`;
  }

  function skipInterval() {
    if (!WO.segs || WO.done) return;
    const s = WO.segs[segIndex(WO.elapsed)];
    WO.elapsed = Math.min(WO.total, s.start + s.dur);
    if (S.rec === 'recording') markLap();
    if (WO.elapsed >= WO.total) workoutDone();
    C.wanted = null;
    saveWorkout();
    render();
  }

  // Vuelve al principio del intervalo; si ya se lleva menos de 3 s en él, al anterior.
  function prevInterval() {
    if (!WO.segs) return;
    let i = segIndex(Math.min(WO.elapsed, WO.total - 1));
    if (WO.elapsed - WO.segs[i].start < 3 && i > 0 && !WO.done) i -= 1;
    WO.elapsed = WO.segs[i].start;
    WO.done = false;
    A.lastIdx = -1;
    if (S.rec === 'recording') markLap();
    C.wanted = null;
    saveWorkout();
    render();
  }

  function workoutDone() {
    WO.done = true;
    C.ergPaused = false;
    beep(1318, 180, 0.22);
    setTimeout(() => beep(1760, 320, 0.22), 220);
    requestRelease();
    saveWorkout();
    speak(pick('done', ['¡Entreno completado! Muy bien hecho.', '¡Y ya está! Entreno terminado. Te lo has ganado.', 'Entreno completado. Buen trabajo, de verdad.']), true);
    setStatus('Entreno completado. Sigue grabando hasta que pulses Finalizar.');
  }

  function changeIntensity(delta) {
    WO.intensity = clamp(WO.intensity + delta, 50, 150);
    C.wanted = null;
    renderProfile();
    saveWorkout();
    render();
  }

  function toggleErg() {
    WO.erg = !WO.erg;
    if (!WO.erg) { C.ergPaused = false; requestRelease(); }
    else if (T.state === 'on' && !C.cp) setStatus('Tu KICKR no acepta ERG por Bluetooth estándar. Actualiza su firmware desde la app de Wahoo.', 'error');
    C.wanted = null;
    saveWorkout();
    render();
  }

  // ---------------------------------------------------------------------------
  // Grabación, vueltas (laps) y exportación FIT
  // ---------------------------------------------------------------------------
  function markLap(silent = false) {
    if (S.rec !== 'recording' || !S.samples.length) return;
    const idx = S.samples.length;
    if (S.laps[S.laps.length - 1] !== idx) {
      S.laps.push(idx);
      if (!silent) {
        beep(1046, 90, 0.14);
        speak(pick('lap', [`Vuelta ${S.laps.length}.`, `Marcada la vuelta ${S.laps.length}.`, `Vuelta ${S.laps.length}, apuntada.`]));
        setStatus(`Vuelta ${S.laps.length} marcada (${fmtTime(idx)}).`);
      }
    }
  }

  function saveSession() {
    S.lastSave = Date.now();
    saveWorkout();
    if (!S.samples.length) return store.remove('ro_session');
    return store.set({ ro_session: { samples: S.samples, laps: S.laps, savedAt: S.lastSave } });
  }

  function resetSession() {
    S.rec = 'idle'; S.autoPaused = false; S.samples = []; S.laps = []; S.distance = 0; S.sumPower = 0; S.lastWaterKj = 0;
    resetLive();
  }

  // Pausa y sigue. auto = la pone GrinWatt al dejar de pedalear (y la quita al volver a pedalear).
  function pauseRec(auto) {
    S.rec = 'paused';
    S.autoPaused = !!auto;
    C.ergPaused = false;
    requestRelease();
    saveSession();
    if (auto) showPausedStatus('Pausa automática: sigue sola al volver a pedalear.');
    else showPausedStatus('En pausa.');
  }
  function startRec(now) {
    if (S.rec === 'idle') resetSession();
    ensureAudio();
    const v = findVideo();
    if (v && v.paused && S.prefs.video !== 'off') V.pausedByUs = true;   // el vídeo arranca al pedalear
    V.lastPedal = now;
    S.rec = 'recording';
    S.autoPaused = false;
    S.nextSample = now;
    S.lastSave = now;
    C.wanted = null;
    if (T.state !== 'on') setStatus('Grabando, pero el rodillo no está conectado.', 'error');
    else setStatus('');
  }
  function onRecClick() {
    const now = Date.now();
    if (S.rec === 'recording') pauseRec(false);
    else startRec(now);
    render();
  }
  // Pausa automática: a los 3 s sin pedalear la sesión se pausa; al volver a pedalear, sigue.
  // Solo con el rodillo ya visto en esta pestaña (sin datos no se sabe si pedaleas).
  function autoPause(now) {
    const pedaling = (T.state === 'on' || P.state === 'on') && (S.cadence > 10 || S.power > 20);
    if (pedaling) V.lastPedal = now;
    if (S.prefs.autoPause === false || (!T.lastData && !P.lastData)) { S.autoPaused = false; return; }
    if (S.rec === 'recording' && now - V.lastPedal >= 3000) { pauseRec(true); render(); }
    else if (S.rec === 'paused' && S.autoPaused && pedaling) { startRec(now); render(); }
  }

  async function discardSession() {
    resetSession();
    if (WO.segs) { WO.elapsed = 0; WO.done = false; }
    if (R.ele) { R.progress = 0; saveRoute(); }
    C.ergPaused = false;
    requestRelease();
    await store.remove('ro_session');
    saveWorkout();
    setStatus('Sesión descartada.');
    render();
  }

  function onDiscard(btn) {
    armed(btn, '¿Seguro? Pulsa otra vez', 'Descartar', discardSession);
  }

  function showPausedStatus(text) {
    const discard = h('button', { class: 'link-btn' }, 'Descartar');
    discard.addEventListener('click', () => onDiscard(discard));
    setStatus([text, discard]);
  }

  function onFinish() {
    openSummary();
  }

  // Botones que piden una segunda pulsación para confirmar.
  function armed(btn, armedText, normalText, action) {
    if (btn.dataset.armed) {
      delete btn.dataset.armed;
      clearTimeout(btn._roTimer);
      btn.textContent = normalText;
      action();
      return;
    }
    btn.dataset.armed = '1';
    btn.textContent = armedText;
    btn._roTimer = setTimeout(() => { delete btn.dataset.armed; btn.textContent = normalText; }, 3500);
  }

  function fileName(ms) {
    const d = new Date(ms);
    return `grin-watt-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.fit`;
  }

  // Los archivos FIT son binarios: para mandarlos al service worker (Strava, Garmin) van en base64.
  function toBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  function download(data, name, type = 'application/vnd.ant.fit') {
    const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
    const a = h('a', { href: url, download: name, style: 'display:none' });
    root.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  // ---------------------------------------------------------------------------
  // Interfaz
  // ---------------------------------------------------------------------------
  const host = document.createElement('grin-watt');
  host.style.cssText = 'position:fixed;z-index:2147483647;top:80px;left:0;display:block;visibility:hidden;';
  const root = host.attachShadow({ mode: 'open' });

  // Que YouTube no reciba las teclas que se escriben en el panel.
  ['keydown', 'keyup', 'keypress'].forEach((t) => host.addEventListener(t, (e) => {
    e.stopPropagation();
    if (t === 'keydown' && e.key === 'Escape') {
      if (S.menu) closeMenu();
      else if (!guide.hidden) { if (G.splash) endSplash(); else closeGuide(false); }
      else if (!summary.hidden) closeSummary();
      else if (S.sheet) toggleSheet(false);
    }
  }));

  const el = { v: {} };
  const refreshers = [];

  // Iconos en SVG (sin innerHTML)
  const SVGNS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    sliders: [['path', { d: 'M4 7h9M17 7h3M4 17h3M11 17h9' }], ['circle', { cx: 15, cy: 7, r: 2 }], ['circle', { cx: 9, cy: 17, r: 2 }]],
    minus: [['path', { d: 'M6 12h12' }]],
    plus: [['path', { d: 'M6 12h12M12 6v12' }]],
    close: [['path', { d: 'M7 7l10 10M17 7L7 17' }]],
    skip: [['path', { d: 'M6 6.5l8 5.5-8 5.5z', fill: 'currentColor' }], ['path', { d: 'M17.5 6v12' }]],
    lap: [['path', { d: 'M5 4v16M5 5h11l-2 4 2 4H5' }]],
    heart: [['path', { d: 'M12 20.2s-7.2-4.4-7.2-10.1A4.1 4.1 0 0 1 12 7.4a4.1 4.1 0 0 1 7.2 2.7c0 5.7-7.2 10.1-7.2 10.1z', fill: 'currentColor', stroke: 'none' }]],
    drop: [['path', { d: 'M12 3.2s6.2 6.8 6.2 11.3a6.2 6.2 0 0 1-12.4 0C5.8 10 12 3.2 12 3.2z', fill: 'currentColor', stroke: 'none' }]],
    bike: [['circle', { cx: 5.8, cy: 16, r: 3.6 }], ['circle', { cx: 18.2, cy: 16, r: 3.6 }], ['path', { d: 'M5.8 16l3.7-7.5h6l2.7 7.5M9.5 8.5L12 16H5.8M15.5 8.5l-1.2-2.8h-2.2' }]],
    heartO: [['path', { d: 'M12 19.6s-6.8-4.2-6.8-9.6A3.9 3.9 0 0 1 12 7.4a3.9 3.9 0 0 1 6.8 2.6c0 5.4-6.8 9.6-6.8 9.6z' }]],
    list: [['path', { d: 'M9 7h10M9 12h10M9 17h10' }], ['circle', { cx: 5, cy: 7, r: 0.9, fill: 'currentColor' }], ['circle', { cx: 5, cy: 12, r: 0.9, fill: 'currentColor' }], ['circle', { cx: 5, cy: 17, r: 0.9, fill: 'currentColor' }]],
    mountain: [['path', { d: 'M3 19l6.2-10 3.6 5.6 2.4-3.4L21 19z' }]],
    // Entreno: perfil de intervalos en escalones. Ruta: camino con salida y llegada.
    workout: [['path', { d: 'M3.5 19.5V13h4V8.5h4.5V15H16V5.5h4.5v14' }], ['path', { d: 'M3 19.5h18' }]],
    route: [['circle', { cx: 5.5, cy: 18.5, r: 2.2 }], ['circle', { cx: 18.5, cy: 5.5, r: 2.2 }], ['path', { d: 'M7.7 18.5h8.8a3.25 3.25 0 0 0 0-6.5h-9a3.25 3.25 0 0 1 0-6.5h8.8' }]],
    up: [['path', { d: 'M6.5 14.5L12 9l5.5 5.5' }]],
    back: [['path', { d: 'M19 12H5.5M11 6l-6 6 6 6' }]],
    down: [['path', { d: 'M6.5 9.5L12 15l5.5-5.5' }]],
    check: [['path', { d: 'M5.5 12.5l4 4 9-9.5', 'stroke-width': 2.4 }]],
    bolt: [['path', { d: 'M13.2 2.8L5.6 13.4h5.6l-1 7.8 7.6-10.6h-5.6z', fill: 'currentColor', stroke: 'none' }]],
    arrowUL: [['path', { d: 'M17.5 17.5L6.5 6.5M6.5 15V6.5H15' }]],
    pip: [['rect', { x: 3.5, y: 5, width: 17, height: 13, rx: 2 }], ['rect', { x: 11.5, y: 11, width: 7, height: 5, rx: 1, fill: 'currentColor', stroke: 'none' }]]
  };
  function icon(name, cls = 'ic') {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('class', cls);
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '1.8');
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
    for (const [tag, attrs] of ICONS[name]) {
      const n = document.createElementNS(SVGNS, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
      s.append(n);
    }
    return s;
  }
  // Logotipo: solo la cara (isotipo) o la cara con las letras GRINWATT (completo).
  function logoSvg(full = false, cls = 'gw-logo') {
    const L = globalThis.GW_LOGO;
    if (!L) return h('span', { class: cls });
    const s = svgEl('svg', { viewBox: full ? `0 0 ${L.w} ${L.h}` : `0 0 72 ${L.h}`, class: cls, role: 'img', 'aria-label': 'GrinWatt' });
    s.append(svgEl('path', { d: L.circle, fill: L.yellow }));
    for (const d of L.face) s.append(svgEl('path', { d, fill: '#000' }));
    if (full) for (const d of L.word) s.append(svgEl('path', { d, fill: 'currentColor' }));
    return s;
  }
  // Nombres largos (entreno y ruta): se recortan a su caja y, si no caben, se desplazan
  // despacio para leerlos enteros: pausa, ida, pausa y vuelta. Con «reducir movimiento»
  // se quedan quietos con un fundido al final.
  const marqueeRO = window.ResizeObserver ? new ResizeObserver((entries) => entries.forEach((e) => measureMarquee(e.target))) : null;
  function marquee(box) {
    box._mq = h('span', { class: 'mq' });
    box._text = '';
    box.replaceChildren(box._mq);
    if (marqueeRO) marqueeRO.observe(box);
    return box;
  }
  function setMarqueeText(box, text) {
    if (box._text === text) return;
    box._text = text;
    box._mq.textContent = text;
    box.title = text;
    measureMarquee(box);
  }
  function measureMarquee(box) {
    if (!box._mq) return;
    const over = box._mq.offsetWidth - box.clientWidth;
    const on = box.clientWidth > 0 && over > 1;
    box.classList.toggle('marquee', on);
    if (!on) return;
    const d = over + 8;
    box.style.setProperty('--mq-d', `${-d}px`);
    box.style.setProperty('--mq-t', `${Math.max(7, (2 * d) / 26 / 0.64).toFixed(1)}s`);   // unos 26 px/s
  }

  const iconBtn = (name, title, onclick, cls = 'icon-btn') => h('button', { class: cls, title, 'aria-label': title, onclick }, icon(name));

  // Estado de los dispositivos: icono con punto de color. Si está desconectado, conecta;
  // si está conectado, abre la pestaña Dispositivos de Ajustes.
  el.devBtns = [];
  function devButtons() {
    const mk = (dev, ic, connectFn) => {
      const b = h('button', { type: 'button', class: 'dev', 'data-kind': dev === T ? 'trainer' : 'hr' }, icon(ic));
      b.addEventListener('click', () => (dev.state === 'off' ? connectFn() : toggleSheet(true, 'dev')));
      el.devBtns.push([b, dev]);
      return b;
    };
    return h('div', { class: 'devs' }, mk(T, 'bike', connectTrainer), mk(H, 'heartO', connectHrm));
  }

  // Cabecera (vista tarjeta): grabación, tiempo y botones
  el.mini = h('span', { class: 'mini' });
  el.time = h('span', { class: 'time' }, '0:00:00');
  el.lapBtn = iconBtn('lap', 'Marcar vuelta (Alt+L)', () => markLap());
  el.fold = iconBtn('minus', 'Plegar', toggleCollapsed);
  const PIP_TITLE = 'Ventana flotante, encima de cualquier app (Alt+V)';
  el.pipBtn = iconBtn('pip', PIP_TITLE, () => togglePip());
  el.pipBarBtn = iconBtn('pip', PIP_TITLE, () => togglePip(), 'icon-btn gear-bar pip-bar');
  el.pipBtn.hidden = el.pipBarBtn.hidden = !pipSupported();
  el.head = h('div', { class: 'head' },
    h('span', { class: 'recdot' }),
    el.time,
    el.mini,
    h('span', { class: 'spacer' }),
    devButtons(),
    el.lapBtn,
    el.pipBtn,
    iconBtn('sliders', 'Ajustes', () => toggleSheet()),
    el.fold
  );

  // Potencia: la "lente" de cristal que se tiñe con el color de la zona
  el.glow = h('i', { class: 'glow' });
  el.power = h('span', { class: 'pw' }, '—');
  el.zoneName = h('span', { class: 'zn-z' });
  el.zoneCalm = h('span', { class: 'zn-calm' });
  el.zonePct = h('span', { class: 'zp' });
  el.powerSub = h('span', { class: 'psub' });
  const powerBox = h('div', { class: 'lens', title: 'Potencia, media de 3 s' },
    el.glow,
    h('div', { class: 'pv' }, el.power, h('span', { class: 'unit-w' }, 'W')),
    h('div', { class: 'zone' }, h('span', { class: 'zn' }, el.zoneName, el.zoneCalm), el.zonePct),
    el.powerSub
  );

  // Métricas: el número y su unidad. Sin ratón (barra de una línea) llevan además su etiqueta encima.
  const SHORT = { time: 'Tiempo', dist: 'Distancia', hr: 'Pulso', cad: 'Cadencia', avg: 'Pot. media', speed: 'Velocidad', avgspd: 'Vel. media' };
  const cellEls = {};
  for (const m of METRICS) {
    const num = h('span', { class: 'num' }, '--');
    el.v[m.key] = num;
    let unit = m.unit ? h('span', { class: 'unit' }, m.unit) : null;
    if (m.key === 'hr') unit = [icon('heart', 'ic heart'), h('span', { class: 'unit calm-only' }, 'ppm')];
    // Las medias llevan «media» debajo de la unidad: se distinguen de los valores del momento sin ocupar más ancho
    if (m.key === 'avg') unit = h('span', { class: 'unit unit-stack' }, h('span', {}, 'W'), h('span', { class: 'unit-sub' }, 'media'));
    if (m.key === 'avgspd') unit = h('span', { class: 'unit unit-stack' }, h('span', {}, 'km/h'), h('span', { class: 'unit-sub' }, 'media'));
    cellEls[m.key] = h('div', { class: `cell m-${m.key}`, title: m.label },
      h('span', { class: 'lbl' }, SHORT[m.key] || m.label),
      m.key === 'time' ? h('span', { class: 'recdot' }) : null, num, ...[].concat(unit || []));
  }
  const cellsBox = h('div', { class: 'cells' });

  // Barra de una línea: objetivo y tiempo del intervalo, y pendiente y kilómetros de la ruta.
  const calmCell = (cls) => {
    const lbl = h('span', { class: 'lbl' });
    const num = h('span', { class: 'num' });
    const unit = h('span', { class: 'unit' });
    return { box: h('div', { class: `cell ${cls}` }, lbl, num, unit), lbl, num, unit };
  };
  el.cWoT = calmCell('c-wo');
  el.cWoL = calmCell('c-wo');
  el.cRtG = calmCell('c-rt');
  el.cRtL = calmCell('c-rt');
  el.cWoL.lbl.textContent = 'Queda';
  el.cRtL.lbl.textContent = 'Quedan';
  const calmBox = h('div', { class: 'calm-extra' },
    h('div', { class: 'calm-group g-wo' }, el.cWoT.box, el.cWoL.box),
    h('div', { class: 'calm-group g-rt' }, el.cRtG.box, el.cRtL.box));

  // Entreno, ruta y acciones (los dispositivos van en la cabecera)
  el.file = h('input', { type: 'file', accept: '.zwo,.erg,.mrc,.gpx', hidden: true });
  el.file.addEventListener('change', async () => { const f = el.file.files[0]; el.file.value = ''; await loadWorkoutFile(f); guideAfterFile(); });
  el.woChipLabel = h('span', {}, 'Entreno');
  // Entreno y Ruta: botones de icono como los del rodillo y la banda, con su punto de estado
  // (gris sin cargar, azul con algo cargado). El nombre va en el título y para lectores de pantalla.
  el.woChip = h('button', { type: 'button', class: 'dev ld wo-chip', title: 'Elegir un entreno', 'aria-label': 'Entreno', onclick: () => openLibrary() }, icon('workout'));
  el.rtChip = h('button', { type: 'button', class: 'dev ld rt-chip', title: 'Elegir una ruta o cargar GPX', 'aria-label': 'Ruta', onclick: () => openRouteLibrary() }, icon('route'));

  el.recBtn = h('button', { class: 'btn rec', onclick: onRecClick }, 'Grabar');
  el.finishBtn = h('button', { class: 'btn secondary', onclick: onFinish, hidden: true }, 'Finalizar');
  el.lapBarBtn = iconBtn('lap', 'Marcar vuelta (Alt+L)', () => markLap(), 'icon-btn gear-bar');
  // v0.21: botones con icono y nombre, más grandes. Vuelta, ventana flotante, entreno y ruta van
  // en el menú «Más». El estado del rodillo y del pulso se lee con palabra y color.
  const lbtn = (ic, label, title, onclick, cls = 'lbtn') => h('button', { type: 'button', class: cls, title: title || label, onclick }, icon(ic), h('span', {}, label));
  // v1.1: rodillo y pulso como iconos redondos con punto de estado, junto a «Grabar».
  // El estado va en el título y para lectores de pantalla. Sin conectar, pulsar conecta.
  el.stChips = [];
  function statusChip(dev, label, ic, connectFn) {
    const b = h('button', { type: 'button', class: 'st-dev', 'data-state': 'off', 'data-kind': dev === T ? 'trainer' : dev === H ? 'hr' : 'pm', 'aria-label': label }, icon(ic), h('span', { class: 'st-dot' }));
    b.addEventListener('click', () => (dev.state === 'off' && !dev.choosing ? connectFn() : toggleSheet(true, 'dev')));
    el.stChips.push({ b, dev, label });
    return b;
  }
  // v1.1: Ajustes y Más, redondos y sin texto (como el rodillo y el pulso) para que todo quepa en una fila.
  const rbtn = (ic, title, onclick) => h('button', { type: 'button', class: 'st-dev rbtn', title, 'aria-label': title, onclick }, icon(ic));
  el.menuBtn = rbtn('list', 'Más opciones: vuelta, ventana flotante, entreno, ruta…', () => toggleMenu(el.menuBtn));
  // v1.1: todo en la fila de los datos (si no cabe, baja entero a una segunda fila).
  const controls = h('div', { class: 'controls' },
    h('div', { class: 'actions' }, statusChip(T, 'Rodillo', 'bike', connectTrainer), statusChip(H, 'Pulso', 'heartO', connectHrm), statusChip(P, 'Potenciómetro', 'bolt', connectPm), el.recBtn, el.finishBtn, rbtn('sliders', 'Ajustes', () => toggleSheet()), el.menuBtn,
      (el.closeBtn = rbtn('close', 'Cerrar GrinWatt (vuelve con su icono, arriba a la derecha)', () => closePanel()))),
    el.file
  );
  // Sin ratón (barra de una línea) siguen a la vista «Grabar/Pausar» y «Menú»
  el.calmRec = h('button', { class: 'btn rec', onclick: onRecClick }, 'Grabar');
  el.calmMenu = lbtn('list', 'Menú', 'Abrir el menú', () => { onMouseMove(); requestAnimationFrame(() => toggleMenu(el.menuBtn)); });
  const calmActs = h('div', { class: 'calm-actions' }, el.calmRec, el.calmMenu);

  // Bloque del entreno
  el.woName = marquee(h('span', { class: 'wo-name' }));
  el.woCount = h('span', { class: 'wo-count' });
  el.woTarget = h('span', { class: 'wo-target' });
  el.woSmartBadge = h('span', { class: 'wo-smart-badge', hidden: true });
  el.woMeta = h('span', { class: 'wo-meta' });
  el.woRemain = h('span', { class: 'wo-remain', title: 'Tiempo que queda de este intervalo' });
  el.woBlocks = h('div', { class: 'wo-blocks' });
  el.woCursor = h('div', { class: 'wo-cursor' });
  el.woNext = h('span', { class: 'wo-next' });
  el.woLeft = h('span', { class: 'wo-left' });
  el.woInt = h('span', { class: 'wo-int', title: 'Intensidad del entreno' }, '100 %');
  el.woErg = h('button', { class: 'mini-btn', title: 'Modo ERG inteligente: suelta resistencia si bajas de 45 rpm', onclick: toggleErg }, 'ERG');
  const quitar = () => [icon('close'), h('span', {}, 'Quitar')];
  el.woRemove = h('button', { class: 'mini-btn lbl', title: 'Quitar el entreno', 'aria-label': 'Quitar el entreno' }, ...quitar());
  el.woRemove.addEventListener('click', () => {
    if (el.woRemove.dataset.armed) { delete el.woRemove.dataset.armed; clearTimeout(el.woRemove._roTimer); el.woRemove.replaceChildren(...quitar()); removeWorkout(); return; }
    el.woRemove.dataset.armed = '1';
    el.woRemove.textContent = '¿Quitar?';
    el.woRemove._roTimer = setTimeout(() => { delete el.woRemove.dataset.armed; el.woRemove.replaceChildren(...quitar()); }, 3500);
  });
  const workoutBox = h('div', { class: 'workout' },
    h('div', { class: 'wo-info' },
      h('div', { class: 'wo-title' }, el.woName, el.woCount),
      h('div', { class: 'wo-top' }, el.woTarget, el.woSmartBadge, el.woMeta, el.woRemain),
      (el.woMsg = h('div', { class: 'wo-msg', role: 'status' }))),
    h('div', { class: 'wo-profile' }, el.woBlocks, el.woCursor),
    h('div', { class: 'wo-foot' }, el.woNext, el.woLeft),
    h('div', { class: 'wo-ctrl' },
      h('button', { class: 'mini-btn ico', title: 'Más fácil: bajar intensidad 5 % (Alt+↓)', 'aria-label': 'Más fácil: bajar intensidad 5 %', onclick: () => changeIntensity(-5) }, icon('minus')),
      el.woInt,
      h('button', { class: 'mini-btn ico', title: 'Más duro: subir intensidad 5 % (Alt+↑)', 'aria-label': 'Más duro: subir intensidad 5 %', onclick: () => changeIntensity(5) }, icon('plus')),
      h('span', { class: 'grow' }),
      el.woErg,
      h('button', { class: 'mini-btn ico', title: 'Volver al intervalo anterior (Alt+A)', 'aria-label': 'Volver al intervalo anterior', onclick: prevInterval }, icon('back')),
      h('button', { class: 'mini-btn lbl', title: 'Saltar al siguiente intervalo (Alt+S)', onclick: skipInterval }, icon('skip'), h('span', {}, 'Saltar intervalo')),
      el.woRemove)
  );

  // Bloque de la ruta
  el.rtName = marquee(h('span', { class: 'wo-name' }));
  el.rtKm = h('span', { class: 'wo-count' });
  el.rtGrade = h('span', { class: 'wo-target rt-grade', title: 'Pendiente actual' });
  el.rtAlt = h('span', { class: 'wo-meta', title: 'Altitud' });
  el.rtLeft = h('span', { class: 'wo-remain rt-left' });
  el.rtRamp = h('div', { class: 'rt-ramp' });
  el.rtSvg = svgEl('svg', { viewBox: '0 0 1000 100', preserveAspectRatio: 'none', class: 'rt-svg', 'aria-hidden': 'true' });
  el.rtDone = h('div', { class: 'wo-donemask' });
  el.rtCursor = h('div', { class: 'wo-cursor' });
  el.rtNote = h('span', { class: 'wo-next' });
  el.rtKmFoot = h('span', { class: 'wo-left rt-km-foot' });
  const setErgMode = (on) => { if (!on) R.sim = true; if (WO.erg !== on) toggleErg(); saveRoute(); render(); };
  el.rtModeErg = h('button', { type: 'button', title: 'El rodillo sigue los vatios del entreno', onclick: () => setErgMode(true) }, 'ERG del entreno');
  el.rtModeSim = h('button', { type: 'button', title: 'El rodillo sigue la pendiente de la ruta; el entreno solo te marca los vatios', onclick: () => setErgMode(false) }, 'Pendiente');
  el.rtMode = h('div', { class: 'seg rt-mode', role: 'group', 'aria-label': 'Qué controla el rodillo' }, el.rtModeErg, el.rtModeSim);
  el.rtSim = h('button', { class: 'mini-btn lbl rt-sim', title: 'Aplicar la pendiente de la ruta al rodillo', onclick: () => { R.sim = !R.sim; if (!R.sim) requestRelease(); saveRoute(); render(); } }, 'Pendiente');
  el.rtLoop = h('button', { class: 'mini-btn lbl rt-loop', title: 'Repetir sin fin: al acabar la ruta vuelve a empezar y se marca una vuelta', onclick: () => toggleRouteLoop() }, '∞ Repetir');
  el.rtScale = h('button', { class: 'mini-btn lbl', title: 'Dureza de la pendiente: 50, 75 o 100 % de la real', onclick: () => { R.scale = R.scale === 100 ? 50 : R.scale + 25; C.lastSim = 0; saveRoute(); render(); } }, 'Dureza 100 %');
  el.rtRemove = h('button', { class: 'mini-btn lbl', title: 'Quitar la ruta', 'aria-label': 'Quitar la ruta' }, ...quitar());
  el.rtRemove.addEventListener('click', () => {
    if (el.rtRemove.dataset.armed) { delete el.rtRemove.dataset.armed; el.rtRemove.replaceChildren(...quitar()); removeRoute(); return; }
    el.rtRemove.dataset.armed = '1';
    el.rtRemove.textContent = '¿Quitar?';
    setTimeout(() => { delete el.rtRemove.dataset.armed; el.rtRemove.replaceChildren(...quitar()); }, 3500);
  });
  const routeBox = h('div', { class: 'route' },
    h('div', { class: 'wo-info' },
      h('div', { class: 'wo-title' }, el.rtName, el.rtKm),
      h('div', { class: 'wo-top' }, el.rtGrade, el.rtAlt, el.rtLeft),
      el.rtRamp),
    h('div', { class: 'wo-profile rt-profile' }, el.rtSvg, el.rtDone, el.rtCursor),
    h('div', { class: 'wo-foot' }, el.rtNote, el.rtKmFoot),
    h('div', { class: 'wo-ctrl' }, el.rtMode, el.rtSim, el.rtLoop, el.rtScale, h('span', { class: 'grow' }), el.rtRemove));

  el.status = h('div', { class: 'status' });
  el.toast = h('div', { class: 'toast', role: 'status', hidden: true }, icon('drop', 'ic drop'), (el.toastText = h('span', {}, 'Hora de beber agua')));

  // Ajustes
  function segmented(options, get, set) {
    const wrap = h('div', { class: 'seg' });
    const btns = options.map(([value, label]) => {
      const b = h('button', { type: 'button' }, label);
      b.addEventListener('click', () => { set(value); savePrefs(); applyPrefs(); });
      wrap.append(b);
      return [value, b];
    });
    refreshers.push(() => btns.forEach(([v, b]) => b.setAttribute('aria-pressed', String(get() === v))));
    return wrap;
  }
  const row = (label, ...content) => h('div', { class: 'row' }, h('div', { class: 'row-label' }, label), ...content);

  el.ftp = h('input', { type: 'number', min: '50', max: '600', step: '1', value: String(S.ftp), 'aria-label': 'FTP en vatios' });
  el.ftp.addEventListener('change', () => {
    const v = Math.round(Number(el.ftp.value));
    if (v >= 50 && v <= 600) setFtp(v);
    el.ftp.value = String(S.ftp);
  });

  el.weight = h('input', { type: 'number', min: '35', max: '160', step: '0.5', value: String(S.prefs.weight || 75), 'aria-label': 'Peso del ciclista en kg' });
  el.weight.addEventListener('change', () => {
    const v = Math.round(Number(el.weight.value) * 10) / 10;
    if (v >= 35 && v <= 160) { S.prefs.weight = v; savePrefs(); render(); }
    el.weight.value = String(S.prefs.weight || 75);
  });

  el.lthr = h('input', { type: 'number', min: '100', max: '210', step: '1', placeholder: '—', value: S.prefs.lthr ? String(S.prefs.lthr) : '', 'aria-label': 'Pulso umbral en pulsaciones por minuto' });
  el.lthr.addEventListener('change', () => {
    const v = Math.round(Number(el.lthr.value));
    S.prefs.lthr = v >= 100 && v <= 210 ? v : 0;
    savePrefs(); render();
    el.lthr.value = S.prefs.lthr ? String(S.prefs.lthr) : '';
  });

  refreshers.push(() => {
    el.refSpeed.value = String(S.prefs.refSpeed);
    el.weight.value = String(S.prefs.weight || 75);
    el.lthr.value = S.prefs.lthr ? String(S.prefs.lthr) : '';
    el.refRow.classList.toggle('muted', S.prefs.video !== 'speed');
  });

  function applyTintVisual(val) {
    const t = clamp(Number(val), 0.1, 0.9);
    S.prefs.tint = t;
    ro.style.setProperty('--tint', String(t));
    ro.style.backgroundColor = `rgba(11, 13, 17, ${t})`;
  }

  el.tint = h('input', { type: 'range', min: '0.1', max: '0.9', step: '0.02', 'aria-label': 'Opacidad del cristal' });
  el.tint.addEventListener('input', () => applyTintVisual(el.tint.value));
  el.tint.addEventListener('change', savePrefs);

  // Datos visibles: una lista con su orden. Cada fila tiene un asa para arrastrar, la casilla
  // para mostrar u ocultar el dato y dos flechas para subirlo o bajarlo (lo más fiable: son
  // botones normales). El panel sigue el orden al momento y se guarda en prefs.order.
  const metricRows = {};
  const togs = h('div', { class: 'metric-list', role: 'list' });
  for (const m of METRICS) {
    const sw = h('button', { type: 'button', class: 'metric-sw', title: 'Mostrar u ocultar en el panel' },
      h('span', { class: 'metric-check', 'aria-hidden': 'true' }, icon('check')), h('span', {}, m.label));
    sw.addEventListener('click', () => { S.prefs.show[m.key] = !S.prefs.show[m.key]; savePrefs(); applyPrefs(); });
    const up = h('button', { type: 'button', class: 'metric-mv', title: 'Subir', 'aria-label': `Subir ${m.label}` }, icon('up'));
    const down = h('button', { type: 'button', class: 'metric-mv', title: 'Bajar', 'aria-label': `Bajar ${m.label}` }, icon('down'));
    up.addEventListener('click', () => { moveMetric(m.key, -1); (up.disabled ? down : up).focus(); });
    down.addEventListener('click', () => { moveMetric(m.key, 1); (down.disabled ? up : down).focus(); });
    const grip = h('span', { class: 'metric-grip', title: 'Arrastra para cambiar el orden' });
    const rowEl = h('div', { class: 'metric-row', role: 'listitem', 'data-key': m.key }, grip, sw, up, down);
    refreshers.push(() => sw.setAttribute('aria-pressed', String(!!S.prefs.show[m.key])));
    metricRows[m.key] = { rowEl, up, down };
  }
  refreshers.push(() => {
    if (togs._drag) return;
    const want = metricOrder();
    if (want.join() !== [...togs.children].map((c) => c.dataset.key).join()) togs.replaceChildren(...want.map((k) => metricRows[k].rowEl));
    want.forEach((k, i) => { metricRows[k].up.disabled = i === 0; metricRows[k].down.disabled = i === want.length - 1; });
  });

  function moveMetric(key, delta) {
    const order = metricOrder();
    const i = order.indexOf(key), j = clamp(i + delta, 0, order.length - 1);
    if (i === j) return;
    order.splice(i, 1);
    order.splice(j, 0, key);
    S.prefs.order = order;
    savePrefs();
    applyPrefs();
  }

  // Arrastrar desde el asa: la fila sigue al puntero y el panel cambia mientras arrastras.
  togs.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.metric-grip');
    if (!grip || e.button !== 0) return;
    e.preventDefault();
    const rowEl = grip.parentElement;
    togs._drag = rowEl;
    rowEl.classList.add('dragging-row');
    try { togs.setPointerCapture(e.pointerId); } catch { /* nada */ }
    const move = (ev) => {
      const over = [...togs.children].find((c) => {
        const r = c.getBoundingClientRect();
        return ev.clientY >= r.top && ev.clientY <= r.bottom;
      });
      if (!over || over === rowEl) return;
      const r = over.getBoundingClientRect();
      togs.insertBefore(rowEl, ev.clientY > r.top + r.height / 2 ? over.nextSibling : over);
      S.prefs.order = [...togs.children].map((c) => c.dataset.key);
      applyPrefs();
    };
    const end = () => {
      togs.removeEventListener('pointermove', move);
      togs.removeEventListener('pointerup', end);
      togs.removeEventListener('pointercancel', end);
      rowEl.classList.remove('dragging-row');
      togs._drag = null;
      savePrefs();
      applyPrefs();
    };
    togs.addEventListener('pointermove', move);
    togs.addEventListener('pointerup', end);
    togs.addEventListener('pointercancel', end);
  });
  const snaps = h('div', { class: 'snaps' }, [['top', 'Arriba'], ['bottom', 'Abajo'], ['left', 'Izquierda'], ['right', 'Derecha']]
    .map(([where, label]) => h('button', { type: 'button', class: 'tog', onclick: () => snapTo(where) }, label)));

  // Ajustes en cuatro pestañas: Dispositivos, Pantalla, Sesión y Cuentas
  const TABS = [['dev', 'Dispositivos'], ['view', 'Pantalla'], ['session', 'Sesión'], ['accounts', 'Cuentas']];
  S.tab = 'dev';
  el.devBox = h('div', { class: 'dev-list' });
  const panels = {
    dev: h('div', { class: 'tab-panel', role: 'tabpanel' },
      el.devBox,
      h('p', { class: 'help' }, 'Si el rodillo no aparece al buscar, cierra Zwift o la app de Wahoo: pueden tenerlo ocupado. Las bandas Garmin tienen que ser con Bluetooth (HRM-Dual, HRM-Pro o similares).'),
      row('Potenciómetro en modo ERG',
        segmented([[true, 'Ajustar el rodillo'], [false, 'No ajustar']], () => S.prefs.powerMatch !== false, (v) => { S.prefs.powerMatch = v; C.wanted = null; }),
        h('p', { class: 'help' }, 'Ajustar el rodillo: en los entrenos con ERG, GrinWatt corrige la resistencia para que tu potenciómetro (no el rodillo) marque los vatios del intervalo. Así entrenas con los mismos vatios que en la calle.'))),
    view: h('div', { class: 'tab-panel', role: 'tabpanel' },
      row('Tamaño', segmented([['s', 'Pequeño'], ['m', 'Mediano'], ['l', 'Grande']], () => S.prefs.size, (v) => { S.prefs.size = v; S.prefs.scale = SIZE_SCALES[v] || 1; }),
        h('p', { class: 'help' }, 'También puedes arrastrar desde la esquina inferior derecha del panel para ajustarlo a medida.')),
      row('Colocar', snaps, h('p', { class: 'help' }, 'También puedes arrastrar el panel desde cualquier zona sin botones.')),
      row('Opacidad del cristal', el.tint),
      row('Datos visibles', togs,
        h('p', { class: 'help' }, 'Marca los datos que quieres ver. Cambia su orden con las flechas o arrastrando desde los puntos de la izquierda.')),
      row('Reducir a una línea sin ratón',
        segmented([[true, 'Sí'], [false, 'No']], () => S.prefs.autohide, (v) => { S.prefs.autohide = v; }),
        h('p', { class: 'help' }, 'A los 4 segundos sin mover el ratón la barra se queda en una sola línea, solo con los datos. Al moverlo, o al pasar por encima del panel, vuelve entera con sus botones.'))),
    session: h('div', { class: 'tab-panel', role: 'tabpanel' },
      row('Tu FTP y tu peso', h('div', { class: 'inline' }, el.ftp, h('span', {}, 'W'), el.weight, h('span', {}, 'kg')),
        h('p', { class: 'help' }, 'El FTP son los vatios que aguantas durante una hora. Sirven para tus zonas, los W/kg y la velocidad en las rutas.')),
      row('Pulso umbral', h('div', { class: 'inline' }, el.lthr, h('span', {}, 'ppm')),
        h('p', { class: 'help' }, 'El pulso que aguantas durante una hora a tope. Si no lo sabes, déjalo vacío. Con él, el corazón del panel toma el color de tu zona y el resumen muestra el tiempo en cada zona.')),
      row('Avisos de intervalo',
        segmented([['sound', 'Sonido'], ['visual', 'Solo visual'], ['off', 'No']], () => S.prefs.alerts, (v) => { S.prefs.alerts = v; if (v === 'sound') { ensureAudio(); beep(880, 120); } })),
      row('Voz',
        segmented([[true, 'Sí'], [false, 'No']], () => S.prefs.voice !== false, (v) => { S.prefs.voice = v; if (v) testVoice(); }),
        (el.voiceRow = h('div', { class: 'voice-pick' },
          (el.voiceSel = h('select', { 'aria-label': 'Voz de los avisos' })),
          h('button', { type: 'button', class: 'btn secondary small', onclick: () => testVoice() }, 'Probar'))),
        h('p', { class: 'help' }, 'Con los avisos en «Sonido», una voz te dice el siguiente intervalo, los mensajes del entreno, las subidas que vienen, las vueltas y tus récords. Mientras habla, baja el volumen del vídeo.'),
        h('p', { class: 'help' }, 'Para una voz más natural en el Mac: Ajustes del Sistema › Accesibilidad › Contenido leído › Voz del sistema › Gestionar voces, y descarga «Mónica (mejorada)» o una voz «premium» en español. Luego reinicia Chrome y elígela aquí.')),
      row('Recordatorio de agua',
        segmented([[15, '15 min'], [20, '20 min'], ['kj250', '250 kJ'], [0, 'No']], () => S.prefs.water, (v) => { S.prefs.water = v; })),
      row('Velocidad',
        segmented([['physics', 'Calculada'], ['trainer', 'Del rodillo']], () => S.prefs.speedModel || 'physics', (v) => { S.prefs.speedModel = v; }),
        h('p', { class: 'help' }, 'Calculada: con tu potencia, tu peso y la pendiente de la ruta. Subiendo vas más lento y bajando ruedas sin pedalear. Del rodillo: la que mide tu rodillo.')),
      row('Pausa automática',
        segmented([[true, 'Sí'], [false, 'No']], () => S.prefs.autoPause !== false, (v) => { S.prefs.autoPause = v; }),
        h('p', { class: 'help' }, 'Si dejas de pedalear, la sesión se pone en pausa sola y sigue cuando vuelves a pedalear. El tiempo parado no cuenta.')),
      row('Vídeo al parar',
        segmented([['pause', 'Pausarlo'], ['off', 'No tocarlo']], () => S.prefs.video, (v) => { S.prefs.video = v; }),
        h('p', { class: 'help' }, 'Pausarlo: el vídeo se para cuando dejas de pedalear y sigue cuando vuelves a pedalear.')),
      ((el.refRow = row('Velocidad del vídeo a 1x', h('div', { class: 'inline' }, (el.refSpeed = h('input', { type: 'number', min: '10', max: '60', step: '1', 'aria-label': 'Velocidad de referencia del vídeo en km/h' })), h('span', {}, 'km/h')))), null),   // v0.22: sin «seguirte», no se muestra
      row('Atajos de teclado',
        h('p', { class: 'help' }, 'Alt+P pausar · Alt+L vuelta · Alt+S saltar · Alt+A intervalo anterior · Alt+↑/↓ intensidad ±5 % · Alt+V ventana flotante · Alt+H mostrar/ocultar.'))),
    accounts: h('div', { class: 'tab-panel', role: 'tabpanel' },
      row('Strava', (el.stvBox = h('div', { class: 'stv' }))),
      row('Tu otra plataforma',
        h('div', { class: 'voice-pick' }, (el.platSel = platformSelect(() => { savePrefs(); refreshers.forEach((f) => f()); }))),
        (el.platHelp = h('p', { class: 'help' }))))
  };
  const tabBtns = TABS.map(([id, label]) => {
    const b = h('button', { type: 'button', role: 'tab', id: `ro-tab-${id}` }, label);
    b.addEventListener('click', () => switchTab(id));
    return [id, b];
  });
  function switchTab(id) {
    S.tab = id;
    for (const [tid, b] of tabBtns) {
      b.setAttribute('aria-selected', String(tid === id));
      b.setAttribute('aria-pressed', String(tid === id));
      panels[tid].hidden = tid !== id;
    }
    if (id === 'dev') renderDevices();
    if (id === 'accounts') refreshStrava();
    sheet.scrollTop = 0;
    if (S.sheet) positionSheet();
  }

  // Tarjetas de dispositivo: nombre, estado, qué permite y los datos en vivo
  function renderDevices() {
    const card = (dev, ic, title, connectFn) => {
      const name = (dev.device && dev.device.name) || title;
      const state = dev.state === 'on' ? 'Conectado' : dev.state === 'busy' ? 'Conectando…' : 'Sin conectar';
      let info = '';
      let live = '';
      if (dev === T) {
        info = dev.state === 'on' ? (C.cp ? 'Lee potencia, cadencia y velocidad, y controla ERG inteligente y pendiente.' : 'Lee los datos, pero no acepta control ERG: actualiza su firmware en la app de Wahoo.') : 'Wahoo KICKR o cualquier rodillo con Bluetooth FTMS.';
        if (dev.state === 'on') live = `${pmLive(Date.now()) ? trainer3s() : power3s()} W, ${Math.round(S.cadence)} rpm, ${comma(S.speed, 1)} km/h`;
      } else if (dev === P) {
        info = dev.state === 'on'
          ? `Sus vatios son los de referencia: panel, grabación y Strava.${S.prefs.powerMatch !== false ? ' En ERG, el rodillo se ajusta para que el potenciómetro marque los vatios del entreno.' : ''}`
          : 'Opcional. Pedales o biela con Bluetooth (Favero Assioma, Garmin Rally, Stages, 4iiii…). Si lo conectas, sus vatios mandan en el panel, la grabación y Strava.';
        if (dev.state === 'on') {
          const off = pmOffset(Date.now());
          live = `${power3s()} W${Date.now() - T.lastData < 3000 ? ` · el rodillo mide ${trainer3s()} W` : ''}${off ? ` · ERG ${off > 0 ? '+' : '−'}${Math.abs(off)} W` : ''}`;
        }
      } else {
        info = dev.state === 'on' ? 'Envía tu pulso por Bluetooth.' : 'Banda de pulso con Bluetooth.';
        if (dev.state === 'on') live = S.hr ? `${S.hr} ppm` : 'Esperando pulso…';
      }
      const actions = dev.state === 'off'
        ? [h('button', { type: 'button', class: 'btn primary small', onclick: () => connectFn() }, 'Conectar'),
           dev.device ? h('button', { type: 'button', class: 'btn secondary small', onclick: () => connectFn(true) }, 'Buscar otro') : null]
        : dev.state === 'on'
          ? [h('button', { type: 'button', class: 'btn secondary small', onclick: () => disconnectDevice(dev) }, 'Desconectar'),
             h('button', { type: 'button', class: 'btn secondary small', onclick: () => { disconnectDevice(dev); connectFn(true); } }, 'Cambiar')]
          : [];
      return h('div', { class: 'dev-card', 'data-state': dev.state },
        h('div', { class: 'dev-top' }, h('span', { class: 'dev-ic' }, icon(ic)), h('div', { class: 'dev-name' }, h('b', {}, name), h('span', {}, title === name ? '' : title)), h('span', { class: 'dev-state' }, state)),
        h('p', { class: 'dev-info' }, info),
        live ? h('p', { class: 'dev-live' }, live) : null,
        actions.some(Boolean) ? h('div', { class: 'dev-actions' }, actions) : null);
    };
    el.devBox.replaceChildren(card(T, 'bike', 'Rodillo', connectTrainer), card(H, 'heartO', 'Banda de pulso', connectHrm), card(P, 'bolt', 'Potenciómetro', connectPm));
  }

  const sheet = h('div', { class: 'sheet' },
    h('div', { class: 'sheet-head' }, h('span', { class: 'sheet-title' }, 'Ajustes'),
      iconBtn('close', 'Cerrar ajustes', () => toggleSheet(false))),
    h('div', { class: 'seg sheet-tabs', role: 'tablist', 'aria-label': 'Secciones de ajustes' }, tabBtns.map(([, b]) => b)),
    panels.dev, panels.view, panels.session, panels.accounts
  );
  switchTab('dev');

  el.refSpeed.addEventListener('change', () => {
    const v = Math.round(Number(el.refSpeed.value));
    if (v >= 10 && v <= 60) { S.prefs.refSpeed = v; savePrefs(); }
    el.refSpeed.value = String(S.prefs.refSpeed);
  });

  refreshers.push(() => {
    const p = PLATFORMS[S.prefs.platform];
    el.platHelp.textContent = p && p.blurb ? p.blurb : 'Si guardas tus salidas en Garmin, Wahoo, TrainingPeaks, COROS u otra, elígela: al guardar te explicamos cómo subirla.';
  });

  function renderStravaSettings() {
    const box = el.stvBox;
    if (STV.connected) {
      const disc = h('button', { class: 'link-btn' }, 'Desconectar');
      disc.addEventListener('click', () => armed(disc, '¿Seguro? Pulsa otra vez', 'Desconectar', async () => { await stravaMsg({ type: 'strava-disconnect' }); refreshStrava(); }));
      const setCfg = async (patch) => { const r = await stravaMsg({ type: 'strava-config', patch }); if (r.ok) Object.assign(STV, r); renderStravaSettings(); };
      const seg2 = (opts, cur, key) => h('div', { class: 'seg' }, opts.map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(cur === v), onclick: () => setCfg({ [key]: v }) }, l)));
      box.replaceChildren(
        h('p', { class: 'stv-ok' }, h('span', { class: 'dot' }), `Conectada${STV.athlete ? ` como ${STV.athlete}` : ''}`, disc),
        h('div', { class: 'row-label stv-sub' }, 'Tipo de actividad'),
        seg2([['VirtualRide', 'Rodaje virtual'], ['Ride', 'Bici en rodillo']], STV.sportType, 'sportType'),
        h('div', { class: 'row-label stv-sub' }, 'Al guardar una actividad'),
        seg2([[true, 'Subir sola'], [false, 'Preguntar']], STV.auto, 'auto'));
      return;
    }
    const domain = h('code', { class: 'stv-domain' }, STV.redirectDomain || '…');
    const copy = h('button', { class: 'link-btn' }, 'Copiar');
    copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(STV.redirectDomain); copy.textContent = 'Copiado'; } catch { copy.textContent = 'Selecciónalo y cópialo'; } });
    const id = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'Client ID', value: STV.clientId, 'aria-label': 'Client ID de Strava' });
    const secret = h('input', { type: 'password', placeholder: STV.hasSecret ? 'Client Secret guardado' : 'Client Secret', 'aria-label': 'Client Secret de Strava' });
    const err = h('p', { class: 'help stv-err' }, STV.error || '');
    const go = h('button', { class: 'btn strava block' }, STV.busy ? 'Conectando…' : 'Conectar con Strava');
    go.disabled = STV.busy;
    go.addEventListener('click', async () => {
      const patch = { clientId: id.value.trim() };
      if (secret.value.trim()) patch.clientSecret = secret.value.trim();
      STV.busy = true; STV.error = ''; renderStravaSettings();
      await stravaMsg({ type: 'strava-config', patch });
      const r = await stravaMsg({ type: 'strava-connect' });
      STV.busy = false;
      STV.error = r.ok ? '' : `No se ha podido conectar: ${r.error}`;
      refreshStrava();
    });
    box.replaceChildren(
      h('p', { class: 'help stv-paid' }, h('b', {}, 'Gratis: '), 'al terminar, GrinWatt descarga el archivo .fit y lo subes en strava.com/upload con el botón «Subir a Strava» del resumen.'),
      h('p', { class: 'help stv-paid' }, h('b', {}, 'Subida automática: '), 'necesita una suscripción de pago a Strava. Desde junio de 2026 Strava la exige para conectar aplicaciones propias como esta. Si la tienes, sigue estos pasos:'),
      h('ol', { class: 'stv-steps' },
        h('li', {}, 'Entra en ', h('a', { href: 'https://www.strava.com/settings/api', target: '_blank', rel: 'noopener' }, 'strava.com/settings/api'), ' y crea una aplicación. En sitio web puedes poner http://localhost.'),
        h('li', {}, 'En «Authorization Callback Domain» escribe ', domain, copy),
        h('li', {}, 'Copia aquí los dos códigos que te da Strava: «Client ID» y «Client Secret».')),
      h('div', { class: 'stv-fields' }, id, secret),
      go,
      err);
  }

  const resizeHandle = h('div', { class: 'ro-resize', title: 'Arrastra para cambiar el tamaño' });
  const ro = h('div', { class: 'ro layout-bar' },
    el.head,
    h('div', { class: 'main' }, h('div', { class: 'brand' }, logoSvg(false)), powerBox, cellsBox, calmBox, controls),
    workoutBox,
    routeBox,
    el.status,
    resizeHandle
  );
  // Los ajustes y el resumen van fuera del cristal: superficies sólidas, más fáciles de leer.
  sheet.classList.add('solid');
  const summary = h('div', { class: 'summary', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Resumen de la sesión', hidden: true });
  summary.addEventListener('pointerdown', (e) => { if (e.target === summary) closeSummary(); });
  root.append(ro, sheet, summary, el.toast);
  // Menú «Más» (v0.21) y guía de inicio (v0.21)
  const menu = h('div', { class: 'gw-menu', role: 'menu', 'aria-label': 'Más opciones', hidden: true });
  const guide = h('div', { class: 'guide', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Guía de inicio de GrinWatt', hidden: true });
  root.append(menu, guide);
  el.stvHome = el.stvBox.parentNode;

  resizeHandle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const startScale = S.prefs.scale || SIZE_SCALES[S.prefs.size] || 1;
    const rect = ro.getBoundingClientRect();
    const baseDiag = Math.max(180, Math.hypot(rect.width, rect.height));
    ro.classList.add('dragging');
  // Arrastrar un archivo de entreno encima del panel
    const onMove = (ev) => {
      const delta = ((ev.clientX - startX) + (ev.clientY - startY)) * 0.7;
      const nextScale = clamp(Math.round((startScale + delta / baseDiag) * 100) / 100, 0.72, 1.55);
      S.prefs.scale = nextScale;
      S.prefs.size = nextScale < 0.92 ? 's' : nextScale > 1.12 ? 'l' : 'm';
      setZoom(nextScale);
      placeHost();
    };
    const onUp = () => {
      resizeHandle.removeEventListener('pointermove', onMove);
      resizeHandle.removeEventListener('pointerup', onUp);
      resizeHandle.removeEventListener('pointercancel', onUp);
      ro.classList.remove('dragging');
      savePrefs();
      refreshers.forEach((f) => f());
    };
    try { resizeHandle.setPointerCapture(e.pointerId); } catch { /* nada */ }
    resizeHandle.addEventListener('pointermove', onMove);
    resizeHandle.addEventListener('pointerup', onUp);
    resizeHandle.addEventListener('pointercancel', onUp);
  });

  // Arrastrar un .gpx (ruta) o un .zwo / .erg / .mrc (entreno) a cualquier parte de YouTube lo carga
  // directamente, sin abrir menús. Mientras arrastras se ve un aviso a pantalla completa.
  const dropHint = h('div', { class: 'drop-hint', hidden: '' },
    h('div', { class: 'drop-card' }, icon('mountain'), h('strong', {}, 'Suelta aquí la ruta o el entreno'), h('span', {}, 'Archivos .gpx, .zwo, .erg o .mrc')));
  root.append(dropHint);
  let dragDepth = 0;
  const draggingFiles = (e) => !!(e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files'));
  window.addEventListener('dragenter', (e) => {
    if (!draggingFiles(e)) return;
    dragDepth += 1;
    dropHint.hidden = false;
  }, true);
  window.addEventListener('dragleave', (e) => {
    if (!draggingFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropHint.hidden = true;
  }, true);
  window.addEventListener('dragover', (e) => { if (draggingFiles(e)) e.preventDefault(); }, true);
  window.addEventListener('drop', (e) => {
    if (!draggingFiles(e)) return;
    e.preventDefault();          // si no, Chrome abriría el archivo y saldrías de YouTube
    e.stopPropagation();
    dragDepth = 0;
    dropHint.hidden = true;
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    if (!/\.(gpx|zwo|erg|mrc)$/i.test(f.name)) { setStatus('Ese archivo no es una ruta (.gpx) ni un entreno (.zwo, .erg o .mrc).', 'error'); return; }
    loadWorkoutFile(f);
  }, true);

  function setStatus(content, kind = '') {
    el.status.replaceChildren(...[].concat(content).filter((c) => c != null && c !== ''));
    el.status.className = 'status' + (kind ? ` ${kind}` : '');
  }

  function setFtp(v) {
    S.ftp = v;
    el.ftp.value = String(v);
    store.set({ ro_ftp: v });
    C.wanted = null;
    renderProfile();
    render();
  }

  function savePrefs() { return store.set({ ro_prefs: S.prefs }); }

  function setMod(prefix, value) {
    [...ro.classList].filter((c) => c.startsWith(prefix)).forEach((c) => ro.classList.remove(c));
    ro.classList.add(prefix + value);
  }

  // Orden de los datos: el que hayas elegido en Ajustes › Pantalla; los que falten van al final.
  function metricOrder() {
    const all = METRICS.map((m) => m.key);
    const saved = Array.isArray(S.prefs.order) ? S.prefs.order.filter((k, i, a) => all.includes(k) && a.indexOf(k) === i) : [];
    return [...saved, ...all.filter((k) => !saved.includes(k))];
  }

  // Con zoom, el panel nunca puede ser más ancho que la pantalla: el ancho máximo se divide por el
  // zoom (si no, al agrandarlo se salía y los botones quedaban fuera de alcance).
  function setZoom(z) {
    ro.style.zoom = String(z);
    if (PIP.win) return;
    ro.style.maxWidth = `calc((100vw - ${2 * MARGIN}px) / ${z})`;
    // Y tampoco más alto que la pantalla: si no cabe, se reduce solo (sin cambiar el tamaño guardado)
    requestAnimationFrame(() => {
      const r = ro.getBoundingClientRect(), maxH = window.innerHeight - 2 * MARGIN;
      if (r.height > maxH && z > 0.72) {
        const z2 = Math.max(0.72, Math.floor(z * (maxH / r.height) * 100) / 100);
        ro.style.zoom = String(z2);
        ro.style.maxWidth = `calc((100vw - ${2 * MARGIN}px) / ${z2})`;
        placeHost();
      }
    });
  }
  function applyPrefs() {
    const p = S.prefs;
    p.layout = 'bar';   // desde la v0.19 solo hay barra horizontal
    if (p.video !== 'pause') p.video = 'off';   // v1.1: vuelve «Pausar el vídeo al parar» como opción (sin «seguirte»)
    if (typeof p.autoPause !== 'boolean') p.autoPause = true;
    p.tint = typeof p.tint === 'number' && !isNaN(p.tint) ? clamp(p.tint, 0.1, 0.9) : DEFAULT_PREFS.tint;
    const sc = typeof p.scale === 'number' && !isNaN(p.scale) ? clamp(p.scale, 0.72, 1.55) : (SIZE_SCALES[p.size] || 1);
    p.scale = sc;
    setMod('layout-', p.layout);
    setZoom(sc);
    ro.classList.toggle('collapsed', S.collapsed && p.layout === 'card');
    ro.classList.toggle('has-workout', !!WO.segs);
    ro.classList.toggle('has-route', !!R.ele);
    applyTintVisual(p.tint);
    el.tint.value = String(p.tint);
    const keys = metricOrder().filter((k) => p.show[k] && !(p.layout === 'card' && k === 'time'));
    cellsBox.replaceChildren(...keys.map((k) => cellEls[k]));
    refreshers.forEach((f) => f());
    placeHost();
  }

  function toggleSheet(force, tab) {
    if (force !== false && !S.sheet && pipFirst(() => toggleSheet(true, tab))) return;
    S.sheet = typeof force === 'boolean' ? force : !S.sheet;
    sheet.classList.toggle('open', S.sheet);
    if (S.sheet) {
      refreshers.forEach((f) => f());
      switchTab(tab || S.tab);
      positionSheet();
    }
  }

  // Los ajustes se abren junto al panel, donde haya sitio: debajo, encima o a un lado.
  function positionSheet() {
    const hr = host.getBoundingClientRect();
    const W = window.innerWidth, H = window.innerHeight, gap = 10, m = 16;   // 16: que no toque el borde de la pantalla
    // Al medir se quita el alto máximo: se guarda el desplazamiento para no saltar arriba
    // (si no, al reordenar los datos arrastrando, la lista se movía bajo el ratón).
    const keepScroll = sheet.scrollTop;
    sheet.style.maxHeight = 'none';
    const sw = sheet.offsetWidth, natural = sheet.scrollHeight;
    const below = H - hr.bottom - gap - m, above = hr.top - gap - m;
    let x, y, maxH;
    if (Math.max(below, above) >= Math.min(natural, 320)) {
      const useBelow = below >= natural || below >= above;
      maxH = useBelow ? below : above;
      const hgt = Math.min(natural, maxH);
      y = useBelow ? hr.bottom + gap : hr.top - gap - hgt;
      x = hr.left + hr.width / 2 > W / 2 ? hr.right - sw : hr.left;
    } else {
      maxH = H - 2 * m;
      const hgt = Math.min(natural, maxH);
      const rightRoom = W - hr.right - gap - m, leftRoom = hr.left - gap - m;
      x = rightRoom >= sw || rightRoom >= leftRoom ? hr.right + gap : hr.left - gap - sw;
      y = clamp(hr.top, m, Math.max(m, H - hgt - m));
    }
    x = clamp(x, m, Math.max(m, W - sw - m));
    sheet.style.maxHeight = `${Math.max(160, Math.floor(maxH))}px`;
    sheet.style.left = `${Math.round(x - hr.left)}px`;
    sheet.style.top = `${Math.round(y - hr.top)}px`;
    sheet.scrollTop = keepScroll;
  }
  // Un clic fuera del panel cierra los ajustes.
  document.addEventListener('pointerdown', (e) => {
    const path = e.composedPath();
    if (S.sheet && !path.includes(host)) toggleSheet(false);
    if (S.menu && !path.includes(menu) && !path.includes(el.menuBtn) && !path.includes(el.calmMenu)) closeMenu();
  }, true);

  function toggleCollapsed() {
    S.collapsed = !S.collapsed;
    el.fold.replaceChildren(icon(S.collapsed ? 'plus' : 'minus'));
    el.fold.title = S.collapsed ? 'Desplegar' : 'Plegar';
    store.set({ ro_collapsed: S.collapsed });
    applyPrefs();
  }

  // ---------------------------------------------------------------------------
  // Posición libre
  // ---------------------------------------------------------------------------
  const onYouTube = /(^|\.)youtube\.com$/.test(location.hostname);
  const MARGIN = 8;
  function space() {
    const r = host.getBoundingClientRect();
    return { sw: Math.max(1, window.innerWidth - r.width - 2 * MARGIN), sh: Math.max(1, window.innerHeight - r.height - 2 * MARGIN) };
  }
  function snapPos(where) {
    const a = space();
    const topY = onYouTube && !document.fullscreenElement ? 64 : MARGIN;
    const fyTop = clamp((topY - MARGIN) / a.sh, 0, 1);
    if (where === 'top') return { fx: 0.5, fy: fyTop };
    if (where === 'bottom') return { fx: 0.5, fy: 1 };
    if (where === 'left') return { fx: 0, fy: fyTop };
    return { fx: 1, fy: fyTop };
  }
  function placeHost() {
    if (PIP.win) { fitPip(); return; }
    const layout = S.prefs.layout;
    if (!S.pos[layout]) S.pos[layout] = snapPos(layout === 'bar' ? 'top' : 'right');
    const p = S.pos[layout];
    const a = space();
    host.style.transform = 'none';
    host.style.bottom = 'auto';
    host.style.left = `${Math.round(MARGIN + p.fx * a.sw)}px`;
    host.style.top = `${Math.round(MARGIN + p.fy * a.sh)}px`;
    if (S.sheet) positionSheet();
  }
  function setPosPx(x, y) {
    const a = space();
    S.pos[S.prefs.layout] = { fx: clamp((x - MARGIN) / a.sw, 0, 1), fy: clamp((y - MARGIN) / a.sh, 0, 1) };
    placeHost();
  }
  function snapTo(where) {
    S.pos[S.prefs.layout] = snapPos(where);
    store.set({ ro_pos2: S.pos });
    placeHost();
  }

  ro.addEventListener('pointerdown', (e) => {
    if (PIP.win || e.button !== 0 || e.target.closest('button, input, a, .wo-profile, .ro-resize')) return;
    const r = host.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY;
    let dragging = false;
    const move = (ev) => {
      if (!dragging) {
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 5) return;
        dragging = true;
        ro.classList.add('dragging');
      }
      setPosPx(r.left + ev.clientX - sx, r.top + ev.clientY - sy);
    };
    const up = () => {
      ro.removeEventListener('pointermove', move);
      ro.removeEventListener('pointerup', up);
      ro.removeEventListener('pointercancel', up);
      ro.classList.remove('dragging');
      if (dragging) store.set({ ro_pos2: S.pos });
    };
    try { ro.setPointerCapture(e.pointerId); } catch { /* nada */ }
    ro.addEventListener('pointermove', move);
    ro.addEventListener('pointerup', up);
    ro.addEventListener('pointercancel', up);
  });
  window.addEventListener('resize', () => placeHost());
  if (window.ResizeObserver) new ResizeObserver(() => placeHost()).observe(ro);

  // Vista barra: el nombre del entreno y de la ruta no pasa del borde derecho de la casilla
  // de los vatios; el resto del ancho es para el perfil. offsetWidth da px de CSS aunque el
  // panel tenga zoom, y getBoundingClientRect da px de pantalla: k convierte de unos a otros.
  function syncInfoWidth() {
    if (S.prefs.layout !== 'bar') return;
    const lr = powerBox.getBoundingClientRect();
    if (!lr.width || !powerBox.offsetWidth) return;
    const k = powerBox.offsetWidth / lr.width;
    const info = [workoutBox, routeBox].map((b) => b.querySelector('.wo-info')).find((x) => x.getBoundingClientRect().width > 0);
    const delta = info ? (info.getBoundingClientRect().left - lr.left) * k : 10;
    const w = Math.max(140, Math.round(powerBox.offsetWidth - delta));
    if (w !== S.infoW) { S.infoW = w; ro.style.setProperty('--info-w', `${w}px`); }
  }
  if (window.ResizeObserver) {
    const infoRO = new ResizeObserver(() => syncInfoWidth());
    infoRO.observe(powerBox); infoRO.observe(workoutBox); infoRO.observe(routeBox);
  }
  // v1.1: los botones van en la fila de los datos; si no caben, bajan enteros a una segunda fila.
  function placeControls() {
    if (ro.classList.contains('calm')) return;
    // Primero tal cual; si no cabe, con los datos un poco más compactos; si tampoco, en dos filas.
    const fits = () => controls.getBoundingClientRect().top < powerBox.getBoundingClientRect().bottom - 2;
    ro.classList.remove('ctrl-below', 'tight');
    if (fits()) return;
    ro.classList.add('tight');
    if (fits()) return;
    ro.classList.remove('tight');
    ro.classList.add('ctrl-below');
  }
  if (window.ResizeObserver) {
    const ctrlRO = new ResizeObserver(() => placeControls());
    ctrlRO.observe(ro); ctrlRO.observe(cellsBox); ctrlRO.observe(controls);
  }

  // En pantalla completa el panel se mete dentro del vídeo para seguir viéndose.
  function mount() {
    if (PIP.win) return;
    const fs = document.fullscreenElement;
    const parent = fs && fs.tagName !== 'VIDEO' ? fs : (document.body || document.documentElement);
    if (host.parentNode !== parent) parent.appendChild(host);
  }
  document.addEventListener('fullscreenchange', () => {
    mount();
    setTimeout(placeHost, 150);
  });

  // Perfil del entreno: un bloque por tramo, alto según los vatios y color de zona.
  function renderProfile() {
    if (!WO.segs) { el.woBlocks.replaceChildren(); return; }
    const hard = WO.segs.filter((s) => !s.free).map((s) => Math.max(wattsOf(s, s.from), wattsOf(s, s.to)));
    const maxW = Math.max(S.ftp * 1.2, ...hard);
    el.woBlockEls = WO.segs.map((s) => {
      const b = h('i');
      b.style.flex = `${s.dur} 0 0`;
      if (s.free) { b.className = 'free'; b.style.height = '32%'; return b; }
      const a = wattsOf(s, s.from), c = wattsOf(s, s.to), top = Math.max(a, c, 1);
      const col = zoneFor((a + c) / 2).color;
      b.style.height = `${Math.max(8, (top / maxW) * 100)}%`;
      b.style.background = col;
      b.style.color = col;
      if (Math.abs(a - c) > 1) b.style.clipPath = `polygon(0 ${(1 - a / top) * 100}%, 100% ${(1 - c / top) * 100}%, 100% 100%, 0 100%)`;
      return b;
    });
    el.woBlocks.replaceChildren(...el.woBlockEls);
    el.woNow = -1;
  }

  function renderWorkout() {
    if (!WO.segs) return;
    const t = Math.min(WO.elapsed, WO.total);
    const i = WO.done ? WO.segs.length : segIndex(t);
    const seg = WO.segs[Math.min(i, WO.segs.length - 1)];
    el.woCursor.style.left = `${(t / WO.total) * 100}%`;
    if (el.woBlockEls && el.woNow !== i) {
      el.woBlockEls.forEach((b, k) => { b.classList.toggle('past', k < i); b.classList.toggle('now', k === i); });
      el.woNow = i;
    }
    el.woInt.textContent = `${WO.intensity} %`;
    el.woErg.setAttribute('aria-pressed', String(WO.erg));
    setMarqueeText(el.woName, WO.name);
    el.woCount.textContent = `${Math.min(i + 1, WO.segs.length)} de ${WO.segs.length}`;
    if (WO.done) {
      el.woTarget.textContent = 'Completado';
      el.woTarget.style.color = '';
      el.woSmartBadge.hidden = true;
      el.woMeta.textContent = '';
      el.woRemain.textContent = '';
      el.woNext.textContent = 'Pulsa Finalizar cuando acabes';
      el.woLeft.textContent = '';
      return;
    }
    const target = seg.free ? null : Math.round(segWatts(seg, t));
    el.woTarget.textContent = seg.free ? 'Libre' : `${target} W`;
    el.woTarget.style.color = seg.free ? '' : zoneFor(target).color;

    if (C.ergPaused) {
      el.woSmartBadge.hidden = false;
      el.woSmartBadge.textContent = 'ERG libre (<45 rpm)';
    } else if (C.resumeStart && Date.now() - C.resumeStart < 3000) {
      el.woSmartBadge.hidden = false;
      el.woSmartBadge.textContent = 'Reactivando ERG…';
    } else {
      el.woSmartBadge.hidden = true;
    }

    const meta = [];
    if (!seg.free && seg.from !== seg.to) meta.push(`rampa hasta ${Math.round(wattsOf(seg, seg.to))} W`);
    if (seg.cad) meta.push(`a ${seg.cad} rpm`);
    el.woMeta.textContent = meta.join(', ');
    el.woRemain.textContent = seg.inf ? '∞' : fmtShort(seg.start + seg.dur - t);
    const now = Date.now();
    const next = WO.segs[i + 1];
    workoutBox.classList.toggle('soon', S.rec === 'recording' && !!next && seg.start + seg.dur - t <= 5);
    workoutBox.classList.toggle('flash', now < A.flashUntil);
    el.woMsg.textContent = A.msg && now < A.msgUntil ? A.msg : '';
    if (S.rec !== 'recording' && t === 0) {
      el.woNext.textContent = 'Pulsa Grabar para empezar';
      el.woLeft.textContent = seg.inf ? 'sin fin' : `${fmtShort(WO.total)} en total`;
    } else if (seg.inf) {
      el.woNext.textContent = 'Sin fin: para cuando quieras con Finalizar';
      el.woLeft.textContent = `llevas ${fmtShort(t)}`;
    } else {
      el.woNext.textContent = next ? `Luego ${describe(next)} durante ${fmtShort(next.dur)}` : 'Último intervalo';
      el.woLeft.textContent = `faltan ${fmtShort(WO.total - t)}`;
    }
  }

  function render() {
    // Con el potenciómetro solo (sin rodillo) también se ven los vatios
    const tOn = T.state === 'on' || P.state === 'on';
    const p3 = power3s();
    const z = zoneFor(p3);
    const hr = H.state === 'on' && S.hr > 0 ? String(S.hr) : '--';
    const cad = tOn ? String(Math.round(S.cadence)) : '--';
    const avg = S.samples.length ? Math.round(S.sumPower / S.samples.length) : null;
    const wkg = tOn && S.prefs.weight ? comma(p3 / S.prefs.weight, 2) : null;
    ro.style.setProperty('--zone', z.color);
    ro.classList.toggle('live', tOn);
    ro.classList.toggle('is-rec', S.rec === 'recording');
    ro.classList.toggle('is-paused', S.rec === 'paused');

    el.power.textContent = tOn ? String(p3) : '—';
    const lensT = pmLive(Date.now()) ? `Potencia del potenciómetro${P.device && P.device.name ? ` (${P.device.name})` : ''}, media de 3 s` : 'Potencia, media de 3 s';
    if (powerBox.title !== lensT) powerBox.title = lensT;
    ro.classList.toggle('pm-on', P.state === 'on');
    const ftpPct = Math.round((p3 / S.ftp) * 100);
    // Con el rodillo conectado pero parado no se muestra zona (si no, salía «Z1 · 0 % FTP»)
    const moving = tOn && (p3 > 0 || S.cadence > 0);
    el.zoneName.textContent = moving ? z.name : '';
    el.zoneCalm.textContent = moving ? ` · ${ftpPct} %` : '';
    el.zonePct.textContent = moving ? `${ftpPct} % FTP` : '';
    ro.classList.toggle('has-zone', moving);
    if (tOn && !moving) {
      if (el.powerSub.textContent !== 'Pedalea para empezar') el.powerSub.textContent = 'Pedalea para empezar';
    } else if (tOn) {
      el.powerSub.replaceChildren(`${wkg} W/kg`, avg !== null && !S.prefs.show.avg ? ` · media ${avg} W` : '');
    } else {
      const t = T.state === 'busy' || T.choosing || T.auto ? 'Buscando el rodillo…' : 'Sin rodillo';
      if (el.powerSub.textContent !== t) el.powerSub.textContent = t;
    }

    el.time.textContent = fmtTime(S.samples.length);
    el.mini.replaceChildren(h('span', {}, `${tOn ? p3 : '--'} W`), h('span', {}, `${cad} rpm`), h('span', {}, `${hr} ppm`));
    el.v.time.textContent = fmtTime(S.samples.length);
    el.v.cad.textContent = cad;
    el.v.hr.textContent = hr;
    cellEls.hr.classList.toggle('no-hr', H.state !== 'on');
    if (S.prefs.lthr && H.state === 'on' && S.hr > 0) {
      const zi = hrZoneIdx(S.hr, S.prefs.lthr);
      cellEls.hr.style.setProperty('--hrz', HR_COLORS[zi]);
      cellEls.hr.title = `Pulso, ${HR_ZONES[zi].name} ${HR_ZONES[zi].label.toLowerCase()} (${Math.round((S.hr / S.prefs.lthr) * 100)} % del umbral)`;
    } else {
      cellEls.hr.style.removeProperty('--hrz');
      cellEls.hr.title = 'Pulso';
    }
    el.v.speed.textContent = tOn ? comma(S.speed, 1) : '--';
    el.v.dist.textContent = comma(S.distance / 1000, 2);
    el.v.avg.textContent = avg !== null ? String(avg) : '--';
    el.v.avgspd.textContent = S.samples.length ? comma((S.distance / S.samples.length) * 3.6, 1) : '--';

    el.lapBtn.hidden = S.rec !== 'recording';
    if (pipSupported()) {
      const t = PIP.win ? 'Devolver el panel a YouTube (Alt+V)' : PIP_TITLE;
      for (const b of [el.pipBtn, el.pipBarBtn]) if (b.title !== t) { b.title = t; b.setAttribute('aria-label', t); }
    }
    el.lapBarBtn.hidden = S.rec !== 'recording';

    for (const [b, dev] of el.devBtns) {
      b.dataset.state = dev.state;
      const name = (dev.device && dev.device.name) || (dev === T ? 'Rodillo' : 'Banda de pulso');
      const t = dev.state === 'on' ? `${name}: conectado` : dev.state === 'busy' ? `${name}: conectando…` : `Conectar ${dev === T ? 'el rodillo' : 'la banda de pulso'}`;
      b.title = t;
      b.setAttribute('aria-label', t);
    }
    if (S.sheet && S.tab === 'dev') renderDevices();
    el.woChip.dataset.state = WO.segs ? 'loaded' : 'off';
    el.rtChip.dataset.state = R.ele ? 'loaded' : 'off';
    el.rtChip.title = R.ele ? `Cambiar la ruta (${R.name})` : 'Elegir una ruta o cargar GPX';
    renderRoute();
    el.woChip.title = WO.segs ? `Cambiar el entreno (${WO.name})` : 'Elegir un entreno';

    el.recBtn.textContent = S.rec === 'recording' ? 'Pausar' : S.rec === 'paused' ? 'Seguir' : 'Grabar';
    el.recBtn.className = S.rec === 'recording' ? 'btn primary' : 'btn rec';
    if (S.nudgeUntil > Date.now() && S.rec === 'idle') el.recBtn.classList.add('nudge');
    if (el.calmRec.textContent !== el.recBtn.textContent) el.calmRec.textContent = el.recBtn.textContent;
    el.calmRec.className = el.recBtn.className;
    for (const c of el.stChips) {
      const d = c.dev;
      const st = d.state === 'on' ? 'on' : (d.state === 'busy' || d.choosing || d.auto) ? 'busy' : 'off';
      c.b.dataset.state = st;
      // El potenciómetro solo sale en la barra si lo tienes (lo has conectado alguna vez)
      if (d === P) c.b.hidden = st === 'off' && !S.hasPm;
      const what = d === T ? 'rodillo' : d === H ? 'pulso' : 'potenciómetro';
      const t = st === 'on' ? `${(d.device && d.device.name) || c.label}: conectado${d === P ? ', da los vatios de referencia' : ''}. Pulsa para ver sus ajustes.` : st === 'busy' ? `Buscando ${what}…` : `Conectar ${what}`;
      if (c.b.title !== t) { c.b.title = t; c.b.setAttribute('aria-label', t); }
    }
    renderGuide();
    el.finishBtn.hidden = S.samples.length === 0;
    renderWorkout();
    renderCalm();
  }

  // Barra de una línea: el entreno y la ruta quedan en dos datos cada uno.
  function renderCalm() {
    if (WO.segs) {
      const t = Math.min(WO.elapsed, WO.total);
      const i = WO.done ? WO.segs.length - 1 : segIndex(t);
      const seg = WO.segs[i];
      el.cWoT.lbl.textContent = `${WO.name} · ${Math.min(i + 1, WO.segs.length)}/${WO.segs.length}`;
      if (WO.done) {
        el.cWoT.num.textContent = 'Hecho'; el.cWoT.num.style.color = ''; el.cWoT.unit.textContent = '';
        el.cWoL.num.textContent = '0:00';
      } else {
        const target = seg.free ? null : Math.round(segWatts(seg, t));
        el.cWoT.num.textContent = seg.free ? 'Libre' : String(target);
        el.cWoT.num.style.color = seg.free ? '' : zoneFor(target).color;
        el.cWoT.unit.textContent = seg.free ? '' : 'W';
        el.cWoL.num.textContent = seg.inf ? '∞' : fmtShort(seg.start + seg.dur - t);
      }
    }
    if (R.ele) {
      const done = R.pos >= R.len;
      el.cRtG.lbl.textContent = R.name;
      el.cRtG.num.textContent = done ? 'Meta' : comma(R.gradeNow, 1);
      el.cRtG.num.style.color = done ? '' : gradeColor(R.gradeNow);
      el.cRtG.unit.textContent = done ? '' : '%';
      el.cRtL.num.textContent = comma(Math.max(0, R.len - Math.min(R.pos, R.len)) / 1000, 1);
      el.cRtL.unit.textContent = 'km';
    }
  }

  // Con la ventana flotante se pinta con su requestAnimationFrame: el de YouTube se detiene
  // cuando su pestaña no se ve.
  let rafPending = 0;
  function scheduleRender() {
    if (rafPending && Date.now() - rafPending < 600) return;
    rafPending = Date.now();
    (PIP.win || window).requestAnimationFrame(() => { rafPending = 0; render(); });
  }

  // ---------------------------------------------------------------------------
  // Resumen de la sesión
  // ---------------------------------------------------------------------------
  const SUM = { stats: null, samples: null, laps: [], hist: null, prior: {}, saved: false, name: '', upload: null };

  function defaultSessionName() {
    if (WO.segs && R.ele && WO.name && R.name && WO.name !== R.name) return `${WO.name} · ${R.name}`;
    if (WO.segs && WO.name) return WO.name;
    if (R.ele && R.name) return R.name;
    return 'Rodaje en rodillo';
  }

  async function loadHistory() {
    const d = await store.get('ro_history');
    return d.ro_history || { totals: { dist: 0, secs: 0, kj: 0, sessions: 0 }, records: {}, sessions: [] };
  }

  async function saveToHistory(st, name) {
    const hist = await loadHistory();
    hist.totals.dist += st.dist;
    hist.totals.secs += st.n;
    hist.totals.kj += st.kj;
    hist.totals.elev = (hist.totals.elev || 0) + st.elev;
    hist.totals.sessions += 1;
    for (const w of CURVE) {
      if (st.best[w] && (!hist.records[w] || st.best[w] > hist.records[w].w)) hist.records[w] = { w: st.best[w], at: st.start };
    }
    const curve = Object.fromEntries(CURVE.filter((w) => st.best[w]).map((w) => [w, st.best[w]]));
    hist.sessions.unshift({ at: st.start, secs: st.n, dist: Math.round(st.dist), kj: Math.round(st.kj), avgP: Math.round(st.avgP), np: Math.round(st.np), tss: Math.round(st.tss), avgHr: st.avgHr ? Math.round(st.avgHr) : null, elev: Math.round(st.elev), dec: st.decoupling !== null ? Math.round(st.decoupling * 10) / 10 : null, curve, name: name || 'Rodaje en rodillo' });
    hist.sessions = hist.sessions.slice(0, 200);
    await store.set({ ro_history: hist });
    loadLivePrior();
    return hist;
  }

  async function openSummary() {
    if (!S.samples.length || pipFirst(() => openSummary())) return;
    if (S.rec === 'recording') pauseRec(false);
    S.autoPaused = false;   // con el resumen abierto no se reanuda sola
    toggleSheet(false);
    const hist = await loadHistory();
    SUM.samples = S.samples;
    SUM.laps = [...S.laps];
    SUM.stats = computeStats(S.samples, S.ftp, zoneIdxFor, S.prefs.lthr || 0);
    SUM.hist = hist;
    SUM.prior = Object.fromEntries(BESTS.map(([w]) => [w, hist.records[w] ? hist.records[w].w : null]));
    SUM.saved = false;
    SUM.upload = null;
    SUM.garmin = null;
    SUM.howtoOpen = false;
    SUM.name = defaultSessionName();
    buildSummary();
    summary.setAttribute('aria-label', 'Resumen de la sesión');
    summary.hidden = false;
    render();
  }

  function closeSummary() {
    summary.hidden = true;
  }

  function resumeFromSummary() {
    closeSummary();
    if (S.rec === 'paused') onRecClick();
  }

  async function saveActivity() {
    const st = SUM.stats;
    const finalName = SUM.name.trim() || defaultSessionName();
    SUM.name = finalName;
    requestRelease();
    // Un único archivo FIT para todo (descarga, Strava, Garmin y TrainingPeaks). Con ruta lleva el
    // recorrido y va marcado como ciclismo virtual (mapa y perfil); sin ruta, como ciclismo indoor.
    const withRoute = !!(R.ele && R.lat && S.samples.some((x) => x[8] !== null && x[8] !== undefined));
    S.lastFit = buildFIT(S.samples, { route: withRoute ? R : null, laps: SUM.laps, stats: st, ftp: S.ftp });
    S.lastFitRoute = withRoute;
    S.lastRouteName = withRoute ? R.name : '';
    S.lastName = fileName(S.samples[0][0]);
    download(S.lastFit, S.lastName);
    SUM.hist = await saveToHistory(st, finalName);
    SUM.saved = true;
    resetSession();
    if (WO.segs) { WO.elapsed = 0; WO.done = false; saveWorkout(); }
    if (R.ele) { R.progress = 0; saveRoute(); }
    await store.remove('ro_session');
    const view = h('button', { class: 'link-btn' }, 'Ver resumen');
    view.addEventListener('click', () => { buildSummary(); summary.hidden = false; });
    setStatus(['Actividad e imagen de resumen guardadas en Descargas.', view]);
    buildSummary();
    render();
    // La imagen de resumen se descarga sola junto al FIT (el botón sigue para volver a crearla).
    // La primera vez Chrome puede preguntar si YouTube puede descargar varios archivos: hay que permitirlo.
    setTimeout(() => shareImage(), 600);
    if (STV.connected && STV.auto) uploadToStrava();
    if (S.prefs.platform === 'garmin') sendToGarmin();
  }

  // ---------------------------------------------------------------------------
  // Strava
  // ---------------------------------------------------------------------------
  const STV = { connected: false, athlete: '', auto: false, sportType: 'VirtualRide', redirectDomain: '', clientId: '', hasSecret: false, busy: false, error: '' };
  async function stravaMsg(msg) {
    try { return (await chrome.runtime.sendMessage(msg)) || { ok: false, error: 'sin respuesta' }; } catch (err) { return { ok: false, error: String(err.message || err) }; }
  }
  async function refreshStrava() {
    const r = await stravaMsg({ type: 'strava-status' });
    if (r.ok) Object.assign(STV, r);
    renderStravaSettings();
  }
  async function uploadToStrava() {
    if (!S.lastFit) return;
    SUM.upload = { state: 'busy' };
    buildSummary();
    const st = SUM.stats;
    const description = `Potencia media ${Math.round(st.avgP)} W, normalizada ${Math.round(st.np)} W, TSS ${Math.round(st.tss)}, IF ${comma(st.IF, 2)}. Grabado con GrinWatt.`;
    const withRoute = S.lastFitRoute;
    // Con la ruta va como rodaje virtual: Strava enseña mapa y perfil sin confundirlo con una salida real
    const r = await stravaMsg({
      type: 'strava-upload',
      fitB64: toBase64(S.lastFit),
      fileName: S.lastName,
      name: SUM.name.trim() || (withRoute ? S.lastRouteName : '') || 'Rodaje en rodillo',
      description: withRoute ? `${description} Ruta: ${S.lastRouteName}.` : description,
      sportType: withRoute ? 'VirtualRide' : STV.sportType
    });
    SUM.upload = r.ok ? { state: 'done', id: r.activityId, duplicate: r.duplicate, pending: r.pending } : { state: 'error', error: r.error };
    if (r.ok) setStatus(['Actividad subida a Strava. ', h('a', { href: r.activityId ? `https://www.strava.com/activities/${r.activityId}` : 'https://www.strava.com/athlete/training', target: '_blank', rel: 'noopener' }, 'Ver en Strava')]);
    if (!summary.hidden) buildSummary();
  }

  function svgEl(tag, attrs = {}, ...kids) {
    const n = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    kids.forEach((k) => n.append(k));
    return n;
  }

  // Gráfica de potencia: el relleno toma el color de la zona según la altura, como en el panel.
  function powerChart(samples, ftp) {
    const n = samples.length, W = 1000, HC = 200;
    const B = Math.max(1, Math.ceil(n / 480));
    const P = [], HR = [], TG = [];
    for (let i = 0; i < n; i += B) {
      const sl = samples.slice(i, i + B);
      P.push(sl.reduce((a, s) => a + s[1], 0) / sl.length);
      const hrs = sl.filter((s) => s[4] > 0);
      HR.push(hrs.length ? hrs.reduce((a, s) => a + s[4], 0) / hrs.length : null);
      const tg = sl.filter((s) => s[6] > 0);
      TG.push(tg.length ? tg.reduce((a, s) => a + s[6], 0) / tg.length : null);
    }
    const len = P.length;
    const maxY = Math.max(ftp * 1.3, Math.max(...P) * 1.08, 100);
    const X = (i) => (len > 1 ? (i / (len - 1)) * W : 0);
    const Y = (p) => HC - (p / maxY) * HC;
    const gid = `roz${Math.random().toString(36).slice(2, 8)}`;
    const grad = svgEl('linearGradient', { id: gid, gradientUnits: 'userSpaceOnUse', x1: 0, y1: HC, x2: 0, y2: 0 });
    let lo = 0;
    for (const z of ZONES) {
      const hi = Math.min(1, z.max === Infinity ? 1 : (z.max * ftp) / maxY);
      // Z1 muy tenue: si no, su franja gris ocupaba un tercio de la gráfica
      const op = z.name === 'Z1' ? 0.28 : 1;
      grad.append(svgEl('stop', { offset: lo, 'stop-color': z.color, 'stop-opacity': op }), svgEl('stop', { offset: hi, 'stop-color': z.color, 'stop-opacity': op }));
      lo = hi;
      if (lo >= 1) break;
    }
    const line = P.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(p).toFixed(1)}`).join(' ');
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${HC}`, preserveAspectRatio: 'none', class: 'sm-chart', 'aria-hidden': 'true' },
      svgEl('defs', {}, grad),
      svgEl('path', { d: `M0 ${HC} ${line.replace(/^M/, 'L')} L${W} ${HC} Z`, fill: `url(#${gid})`, opacity: 0.88 }),
      svgEl('path', { d: line, fill: 'none', stroke: 'rgba(255,255,255,0.8)', 'stroke-width': 1.2, 'vector-effect': 'non-scaling-stroke' }),
      svgEl('line', { x1: 0, x2: W, y1: Y(ftp), y2: Y(ftp), stroke: 'rgba(255,255,255,0.4)', 'stroke-width': 1, 'stroke-dasharray': '4 5', 'vector-effect': 'non-scaling-stroke' }));
    const legend = [h('span', { class: 'lg lg-power' }, 'Potencia')];
    if (TG.some((v) => v)) {
      let d = '';
      TG.forEach((v, i) => { if (!v) return; d += `${d && TG[i - 1] ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)} `; });
      svg.append(svgEl('path', { d, fill: 'none', stroke: '#ffffff', 'stroke-width': 1.6, 'stroke-dasharray': '3 4', 'vector-effect': 'non-scaling-stroke' }));
      legend.push(h('span', { class: 'lg lg-target' }, 'Objetivo'));
    }
    const hrVals = HR.filter((v) => v);
    if (hrVals.length > 2) {
      const hmin = Math.min(...hrVals) - 8, hmax = Math.max(...hrVals) + 8;
      const YH = (v) => HC * 0.94 - ((v - hmin) / (hmax - hmin)) * HC * 0.86;
      let d = '';
      HR.forEach((v, i) => { if (!v) return; d += `${d && HR[i - 1] ? 'L' : 'M'}${X(i).toFixed(1)} ${YH(v).toFixed(1)} `; });
      svg.append(svgEl('path', { d, fill: 'none', stroke: '#ff4757', 'stroke-width': 1.6, 'vector-effect': 'non-scaling-stroke' }));
      legend.push(h('span', { class: 'lg lg-hr' }, 'Pulso'));
    }
    // Lectura al pasar el ratón
    const cursor = h('div', { class: 'sm-cursor', hidden: true });
    const tip = h('div', { class: 'sm-tip', hidden: true });
    const wrap = h('div', { class: 'sm-chartwrap' }, svg, cursor, tip);
    const ftpTag = h('span', { class: 'sm-ftp' }, `FTP ${ftp} W`);
    ftpTag.style.top = `${(Y(ftp) / HC) * 100}%`;
    wrap.append(ftpTag);
    wrap.addEventListener('pointermove', (e) => {
      const r = wrap.getBoundingClientRect();
      const f = clamp((e.clientX - r.left) / r.width, 0, 1);
      const idx = Math.min(n - 1, Math.round(f * (n - 1)));
      const s = samples[idx];
      cursor.hidden = false; tip.hidden = false;
      cursor.style.left = `${f * 100}%`;
      tip.style.left = `${f * 100}%`;
      tip.classList.toggle('flip', f > 0.75);
      tip.replaceChildren(h('b', {}, fmtShort(idx)), h('span', {}, `${s[1]} W`), s[4] ? h('span', {}, `${s[4]} ppm`) : null, s[6] ? h('span', { class: 'muted' }, `objetivo ${s[6]} W`) : null);
    });
    wrap.addEventListener('pointerleave', () => { cursor.hidden = true; tip.hidden = true; });
    const axis = h('div', { class: 'sm-axis' }, [0, 0.25, 0.5, 0.75, 1].map((f) => h('span', {}, fmtShort(f * n))));
    return h('div', { class: 'sm-chartbox' }, h('div', { class: 'sm-legend' }, legend), wrap, axis);
  }

  function buildSummary() {
    const st = SUM.stats, hist = SUM.hist;
    const d = new Date(st.start);
    const when = d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
    const hour = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    const lapCount = [...new Set(SUM.laps.filter((i) => i > 0 && i < st.n))].length + 1;
    const sub = `${when.charAt(0).toUpperCase()}${when.slice(1)}, ${hour}${lapCount > 1 ? ` · ${lapCount} vueltas` : ''}`;

    const nameInput = h('input', {
      type: 'text',
      class: 'sm-name-input',
      placeholder: 'Nombre de la sesión',
      value: SUM.name,
      disabled: SUM.saved,
      'aria-label': 'Nombre de la sesión'
    });
    nameInput.addEventListener('input', () => { SUM.name = nameInput.value; });

    const stat = (v, unit, label, extra) => h('div', { class: 'sm-stat' },
      h('div', { class: 'sm-v' }, String(v), unit ? h('span', { class: 'sm-u' }, unit) : null),
      h('div', { class: 'sm-l' }, label, extra ? h('span', { class: 'sm-x' }, extra) : null));

    const hero = h('div', { class: 'sm-hero' },
      stat(fmtTime(st.n), '', 'Tiempo'),
      stat(comma(st.dist / 1000, 1), 'km', 'Distancia'),
      stat(Math.round(st.avgP), 'W', 'Potencia media'),
      stat(Math.round(st.np), 'W', 'Potencia normalizada'),
      stat(Math.round(st.tss), '', 'Carga (TSS)', `intensidad ${comma(st.IF, 2)}`));

    // Tiempo en zonas
    const zbar = h('div', { class: 'sm-zbar' });
    const zleg = h('div', { class: 'sm-zleg' });
    ZONES.forEach((z, i) => {
      const secs = st.zoneSecs[i];
      if (!secs) return;
      const seg = h('i', { title: `${z.name}: ${fmtShort(secs)}` });
      seg.style.flex = `${secs} 0 0`;
      seg.style.background = z.color;
      zbar.append(seg);
      const nm = h('b', {}, z.name);
      nm.style.color = z.color;
      zleg.append(h('span', {}, nm, ` ${fmtShort(secs)}`));
    });

    // Tiempo en zonas de pulso (con el pulso umbral puesto en Ajustes)
    let hrZones = null;
    if (st.hrZoneSecs && st.hrZoneSecs.some((x) => x > 0)) {
      const hbar = h('div', { class: 'sm-zbar' });
      const hleg = h('div', { class: 'sm-zleg' });
      HR_ZONES.forEach((z, i) => {
        const secs = st.hrZoneSecs[i];
        if (!secs) return;
        const seg = h('i', { title: `${z.name} ${z.label}: ${fmtShort(secs)}` });
        seg.style.flex = `${secs} 0 0`;
        seg.style.background = HR_COLORS[i];
        hbar.append(seg);
        const nm = h('b', {}, z.name);
        nm.style.color = HR_COLORS[i];
        hleg.append(h('span', {}, nm, ` ${z.label.toLowerCase()} ${fmtShort(secs)}`));
      });
      hrZones = h('section', { class: 'sm-zones' }, h('h3', {}, `Tiempo en zonas de pulso (umbral ${S.prefs.lthr} ppm)`), hbar, hleg);
    }

    // Tablas: esta sesión frente al total y a tus récords
    const tot = {
      dist: hist.totals.dist + (SUM.saved ? 0 : st.dist),
      secs: hist.totals.secs + (SUM.saved ? 0 : st.n),
      kj: hist.totals.kj + (SUM.saved ? 0 : st.kj)
    };
    const table = (cols, rows) => h('table', { class: 'sm-table' },
      h('thead', {}, h('tr', {}, cols.map((c) => h('th', {}, c)))),
      h('tbody', {}, rows.map((r, i) => h('tr', { class: i === 0 ? 'now' : '' }, r.map((c, j) => (j === 0 ? h('th', { scope: 'row' }, c) : h('td', {}, c)))))));
    const totElev = (hist.totals.elev || 0) + (SUM.saved ? 0 : st.elev);
    const withElev = totElev > 0;
    // «Total» solo cuando ya hay sesiones guardadas antes (si no, repetiría las mismas cifras)
    const hasPrev = hist.totals.secs > 0;
    const left = table(['', 'Distancia', withElev ? 'Desnivel' : null, 'Tiempo'].filter((c) => c !== null), [
      ['Esta sesión', `${comma(st.dist / 1000, 1)} km`, withElev ? `${Math.round(st.elev)} m` : null, fmtTime(st.n)].filter((c) => c !== null),
      hasPrev ? ['Total', `${comma(tot.dist / 1000, 1)} km`, withElev ? `${Math.round(totElev).toLocaleString('es-ES')} m` : null, fmtTime(Math.round(tot.secs))].filter((c) => c !== null) : null
    ].filter(Boolean));
    // Récords: solo se marcan si superan uno anterior (la primera sesión no tiene con qué compararse)
    const bestRow = ['Esta sesión'], recRow = ['Tu récord'];
    const hasPrior = BESTS.some(([w]) => SUM.prior[w]);
    for (const [w] of BESTS) {
      const b = st.best[w], prior = SUM.prior[w];
      const isNew = b && prior && b > prior;
      bestRow.push(b ? h('span', { class: isNew ? 'pr' : '' }, `${b} W`, isNew ? h('em', {}, 'récord') : null) : '—');
      const rec = Math.max(b || 0, prior || 0);
      recRow.push(rec ? `${rec} W` : '—');
    }
    const right = table(['Mejor potencia', ...BESTS.map(([, l]) => l)], hasPrior ? [bestRow, recRow] : [bestRow]);

    // Otros datos
    const facts = [
      ['Potencia máxima', `${st.maxP} W`],
      st.avgHr ? ['Pulso medio', `${Math.round(st.avgHr)} ppm`] : null,
      st.maxHr ? ['Pulso máximo', `${Math.round(st.maxHr)} ppm`] : null,
      st.avgCad ? ['Cadencia media', `${Math.round(st.avgCad)} rpm`] : null,
      ['Velocidad media', `${comma(st.avgSpd, 1)} km/h`],
      ['Calorías', `${Math.round(st.kj)} kcal aprox.`],
      st.compliance !== null ? ['Dentro del objetivo', `${Math.round(st.compliance * 100)} % del tiempo`] : null,
      st.decoupling !== null ? ['Desacople aeróbico', `${comma(st.decoupling, 1)} %`, st.decoupling < 5 ? 'Menos del 5 %: buena base aeróbica.' : 'Más del 5 %: el pulso se ha disparado al final; falta base o hacía calor.'] : null
    ].filter(Boolean);
    const dl = h('dl', { class: 'sm-facts' }, facts.map(([k, v, tip]) => h('div', tip ? { title: tip } : {}, h('dt', {}, k), h('dd', {}, v))));

    // Acciones
    let actions;
    if (!SUM.saved) {
      const discard = h('button', { class: 'link-btn sm-discard' }, 'Descartar sesión');
      discard.addEventListener('click', () => armed(discard, '¿Seguro? Pulsa otra vez', 'Descartar sesión', async () => { await discardSession(); closeSummary(); }));
      actions = h('div', { class: 'sm-actions' }, discard, h('span', { class: 'grow' }),
        h('button', { class: 'btn secondary', onclick: resumeFromSummary }, 'Seguir pedaleando'),
        h('button', { class: 'btn primary', onclick: saveActivity }, 'Guardar actividad'));
    } else {
      const up = SUM.upload;
      let stravaBtn, note = `Archivo «${S.lastName}» en Descargas.`;
      if (!STV.connected) {
        stravaBtn = h('a', { class: 'btn strava', href: 'https://www.strava.com/upload/select', target: '_blank', rel: 'noopener' }, 'Subir a Strava');
      } else if (!up || up.state === 'error') {
        stravaBtn = h('button', { class: 'btn strava', onclick: uploadToStrava }, up ? 'Reintentar en Strava' : 'Subir a Strava');
        if (up) note = `No se ha podido subir: ${up.error}`;
      } else if (up.state === 'busy') {
        stravaBtn = h('button', { class: 'btn strava', disabled: true }, 'Subiendo…');
      } else {
        const url = up.id ? `https://www.strava.com/activities/${up.id}` : 'https://www.strava.com/athlete/training';
        stravaBtn = h('a', { class: 'btn strava', href: url, target: '_blank', rel: 'noopener' }, 'Ver en Strava');
        note = up.duplicate ? 'Ya estaba en Strava.' : up.pending ? 'Strava la está procesando.' : S.lastFitRoute ? 'Subida a Strava como rodaje virtual, con el mapa y el perfil de la ruta.' : 'Subida a Strava.';
      }
      actions = h('div', { class: 'sm-actions' },
        h('span', { class: `sm-saved${up && up.state === 'error' ? ' err' : ''}` }, note, SUM.garmin && GARMIN_TEXT[SUM.garmin] ? h('span', { class: 'sm-garmin' }, GARMIN_TEXT[SUM.garmin]) : null),
        h('span', { class: 'grow' }),
        h('button', { class: 'btn secondary', onclick: openHistory }, 'Ver historial'),
        h('button', { class: 'btn secondary', onclick: () => download(S.lastFit, S.lastName) }, 'Descargar otra vez'),
        (el.shareBtn = h('button', { class: 'btn secondary', onclick: () => shareImage() }, 'Imagen para compartir')),
        stravaBtn,
        h('button', { class: 'btn secondary', onclick: closeSummary }, 'Cerrar'));
    }

    // Cabecera y botones fijos; el contenido se desplaza entre ellos si no cabe.
    const card = h('div', { class: 'sm-card solid' },
      h('header', { class: 'sm-head' },
        h('div', { class: 'sm-head-main' },
          logoSvg(true, 'gw-logo-full'),
          h('h2', { class: 'sm-title' }, SUM.saved ? 'Actividad guardada' : 'Resumen de la sesión'),
          h('p', { class: 'sm-sub' }, sub),
          nameInput),
        iconBtn('close', 'Cerrar resumen', closeSummary)),
      h('div', { class: 'sm-body' },
        hero,
        powerChart(SUM.samples, S.ftp),
        h('section', { class: 'sm-zones' }, h('h3', {}, 'Tiempo en zonas'), zbar, zleg),
        hrZones,
        h('div', { class: 'sm-tables' }, left, right),
        dl,
        SUM.saved && S.lastName ? uploadHowto(S.lastName) : null),
      actions);
    summary.replaceChildren(card);
  }

  // ---------------------------------------------------------------------------
  // Imagen para compartir (diseño de Figma «GrinWatt · Resumen actividad · 1080×1350»):
  // fondo amarillo, logo y fecha arriba, el tiempo enorme, seis datos en dos columnas y abajo la
  // potencia en barras finas sobre el desnivel, con la media y el mejor minuto marcados.
  // Sin nombre de la actividad, sin hora de inicio y sin FTP.
  // ---------------------------------------------------------------------------
  async function renderShareCanvas() {
    const st = SUM.stats, samples = SUM.samples;
    const W = 1080, H = 1350, PAD = 72, INK = '#0d0d0d', BG = '#ffd500', ELEV = '#b59700';
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    const NUM = '"Graphik", "Rodillo Archivo", "SF Pro Display", system-ui, sans-serif';
    const TXT = '"Neue Haas Unica Pro", "Rodillo Archivo", "SF Pro Text", system-ui, sans-serif';
    try { await Promise.all([document.fonts.load(`400 120px ${NUM}`), document.fonts.load(`500 24px ${TXT}`)]); } catch { /* sin fuente */ }
    const font = (fam, weight, size, spacing = '0px') => {
      g.font = `${weight} ${size}px ${fam}`;
      try { g.letterSpacing = spacing; } catch { /* navegador antiguo */ }
    };
    const label = (text, x, y, align = 'left') => { font(TXT, 500, 22, '1.8px'); g.fillStyle = INK; g.textAlign = align; g.fillText(text.toUpperCase(), x, y); g.textAlign = 'left'; };
    const pill = (text, x, y, hgt, size, filled = false, align = 'left') => {
      font(TXT, 500, size, '1px');
      const tw = g.measureText(text).width, pw = tw + hgt;
      const px = align === 'right' ? x - pw : align === 'center' ? x - pw / 2 : x;
      g.beginPath();
      if (g.roundRect) g.roundRect(px, y, pw, hgt, hgt / 2); else g.rect(px, y, pw, hgt);
      if (filled) { g.fillStyle = INK; g.fill(); } else { g.lineWidth = 2; g.strokeStyle = INK; g.stroke(); }
      g.fillStyle = filled ? BG : INK;
      g.textBaseline = 'middle';
      g.fillText(text, px + hgt / 2, y + hgt / 2 + 1);
      g.textBaseline = 'alphabetic';
      return pw;
    };
    g.fillStyle = BG;
    g.fillRect(0, 0, W, H);

    // Logo: cara con su contorno y letras, en negro sobre el amarillo
    const L = globalThis.GW_LOGO;
    if (L) {
      g.save();
      g.translate(PAD, PAD);
      const k = 72 / L.h;
      g.scale(k, k);
      g.lineWidth = 3.2;
      g.strokeStyle = INK;
      g.beginPath(); g.arc(35.93, 36, 34.4, 0, Math.PI * 2); g.stroke();
      g.fillStyle = INK;
      for (const d of [...L.face, ...L.word]) g.fill(new Path2D(d));
      g.restore();
    }
    // Fecha: «MAR 01 · DIC 2026»
    const d = new Date(st.start);
    const wd = d.toLocaleDateString('es-ES', { weekday: 'short' }).replace('.', '').slice(0, 3);
    const mo = d.toLocaleDateString('es-ES', { month: 'short' }).replace('.', '').slice(0, 3);
    pill(`${wd} ${pad(d.getDate())} · ${mo} ${d.getFullYear()}`.toUpperCase(), W - PAD, PAD + 8, 56, 24, false, 'right');

    // El tiempo, tan grande como quepa
    const timeTxt = fmtTime(st.n);
    let size = 300;
    font(NUM, 400, size, '-6px');
    const tw = g.measureText(timeTxt).width;
    if (tw > W - PAD * 2) { size = Math.floor((size * (W - PAD * 2)) / tw); font(NUM, 400, size, '-6px'); }
    g.fillStyle = INK;
    g.fillText(timeTxt, PAD - 6, 420);

    // Seis datos en dos columnas, separados por líneas
    const rule = (y, w = 2, a = 1) => { g.fillStyle = a < 1 ? `rgba(13,13,13,${a})` : INK; g.fillRect(PAD, y, W - PAD * 2, w); };
    const top = 480, rowH = 146;
    rule(top);
    const cells = [
      ['Distancia', comma(st.dist / 1000, 1), 'km'],
      ['Potencia normalizada', String(Math.round(st.np)), 'W'],
      ['TSS', String(Math.round(st.tss)), '', `IF ${comma(st.IF, 2)}`],
      ['Potencia media', String(Math.round(st.avgP)), 'W'],
      st.avgHr ? ['Pulso medio', String(Math.round(st.avgHr)), 'ppm'] : ['Cadencia media', st.avgCad ? String(Math.round(st.avgCad)) : '—', 'rpm'],
      ['Energía', String(Math.round(st.kj)), 'kJ']
    ];
    const colX = [PAD, PAD + (W - PAD * 2) / 2 + 8];
    cells.forEach(([lab, v, u, extra], i) => {
      const x = colX[i % 2], y0 = top + Math.floor(i / 2) * rowH;
      label(lab, x, y0 + 44);
      font(NUM, 400, 80, '-1px');
      g.fillStyle = INK;
      g.fillText(v, x - 2, y0 + 120);
      const vw = g.measureText(v).width;
      if (u) { font(TXT, 400, 26); g.fillText(u, x + vw + 12, y0 + 120); }
      if (extra) pill(extra, x + vw + 22, y0 + 68, 50, 22);
    });
    rule(top + rowH, 1, 0.22);
    rule(top + rowH * 2, 1, 0.22);
    rule(top + rowH * 3);

    // Gráfico: desnivel relleno y potencia en barras finas
    const cTop = 1010, cBot = 1246, cH = cBot - cTop, cW = W - PAD * 2;
    const n = samples.length;
    const hasAlt = samples.some((x) => x[7] !== null && x[7] !== undefined);
    font(TXT, 500, 20);
    g.fillStyle = INK;
    g.textAlign = 'right';
    let lx = W - PAD;
    if (hasAlt) { g.fillRect(lx - 14, cTop - 34, 14, 14); g.fillStyle = ELEV; g.fillRect(lx - 12, cTop - 32, 10, 10); g.fillStyle = INK; g.fillText('Desnivel', lx - 24, cTop - 20); lx -= 140; }
    g.fillRect(lx - 3, cTop - 36, 3, 18);
    g.fillText('Potencia', lx - 14, cTop - 20);
    g.textAlign = 'left';

    const N = Math.max(1, Math.min(120, n));
    const B = n / N;
    const P = [], E = [];
    for (let k = 0; k < N; k += 1) {
      const a = Math.floor(k * B), b = Math.max(a + 1, Math.floor((k + 1) * B));
      let sum = 0, c = 0, es = 0, ec = 0;
      for (let i = a; i < Math.min(b, n); i += 1) {
        sum += samples[i][1]; c += 1;
        if (samples[i][7] !== null && samples[i][7] !== undefined) { es += samples[i][7]; ec += 1; }
      }
      P.push(c ? sum / c : 0);
      E.push(ec ? es / ec : null);
    }
    // Mejor minuto (y si es récord)
    let best = 0, bestAt = 0, run = 0;
    for (let i = 0; i < n; i += 1) {
      run += samples[i][1] - (i >= 60 ? samples[i - 60][1] : 0);
      if (i >= 59 && run / 60 > best) { best = run / 60; bestAt = i - 30; }
    }
    best = Math.round(best);
    const maxY = Math.max(...P, best, st.avgP * 1.6, 1) * 1.08;
    if (hasAlt) {
      const ev = E.filter((x) => x !== null);
      const eMin = Math.min(...ev), eMax = Math.max(...ev), eSpan = Math.max(30, eMax - eMin);
      g.fillStyle = ELEV;
      g.beginPath();
      g.moveTo(PAD, cBot);
      let last = ev[0];
      E.forEach((e, k) => { if (e !== null) last = e; g.lineTo(PAD + (k / Math.max(1, N - 1)) * cW, cBot - cH * 0.12 - ((last - eMin) / eSpan) * cH * 0.42); });
      g.lineTo(PAD + cW, cBot);
      g.closePath();
      g.fill();
    }
    g.fillStyle = INK;
    const bw = cW / N;
    P.forEach((p, k) => {
      const bh = Math.max(2, (p / maxY) * cH);
      g.fillRect(Math.round(PAD + k * bw + bw / 2 - 1.5), cBot - bh, 3, bh);
    });
    // Media
    const my = cBot - (st.avgP / maxY) * cH;
    g.fillStyle = 'rgba(13,13,13,0.55)';
    g.fillRect(PAD, Math.round(my), cW, 1.5);
    font(TXT, 500, 20);
    g.fillStyle = INK;
    const mTxt = `Media ${Math.round(st.avgP)} W`, mW = g.measureText(mTxt).width;
    g.fillStyle = BG;
    g.fillRect(W - PAD - mW - 12, my - 34, mW + 12, 28);
    g.fillStyle = INK;
    g.textAlign = 'right';
    g.fillText(mTxt, W - PAD, my - 13);
    g.textAlign = 'left';
    // Mejor minuto: línea y etiqueta
    if (best > 0 && n >= 60) {
      const isRec = SUM.prior[60] && best > SUM.prior[60];
      const bx = PAD + (bestAt / Math.max(1, n - 1)) * cW;
      const by = cBot - (best / maxY) * cH;
      g.fillStyle = INK;
      g.fillRect(Math.round(bx) - 2, by - 30, 4, cBot - by + 30);
      font(TXT, 500, 20);
      g.textAlign = 'center';
      g.fillText(isRec ? 'Récord 1′' : 'Mejor 1′', bx, by - 90);
      g.textAlign = 'left';
      pill(`${best} W`, bx, by - 76, 46, 22, true, 'center');
    }
    // Eje de tiempo
    rule(cBot, 2);
    font(TXT, 500, 20);
    g.fillStyle = INK;
    const mins = Math.round(n / 60);
    g.fillText('0′', PAD, cBot + 36);
    g.textAlign = 'center'; g.fillText(`${Math.round(mins / 2)}′`, W / 2, cBot + 36);
    g.textAlign = 'right'; g.fillText(`${mins}′`, W - PAD, cBot + 36);
    g.textAlign = 'left';
    return cv;
  }

  async function shareImage() {
    if (!SUM.stats) return;
    const btn = el.shareBtn;
    if (btn) { btn.disabled = true; btn.textContent = 'Creando imagen…'; }
    try {
      const cv = await renderShareCanvas();
      const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
      const name = (S.lastName || fileName(SUM.stats.start)).replace(/\.fit$/, '.png');
      download(blob, name, 'image/png');
      let copied = false;
      try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); copied = true; } catch { /* sin permiso */ }
      if (btn) btn.textContent = copied ? 'Guardada y copiada' : 'Imagen guardada';
    } catch (err) {
      if (btn) btn.textContent = 'No se ha podido crear';
      console.warn('[GrinWatt] imagen:', err);
    }
    setTimeout(() => { if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = 'Imagen para compartir'; } }, 4000);
  }

  // ---------------------------------------------------------------------------
  // Historial
  // ---------------------------------------------------------------------------
  const shortDate = (ms) => new Date(ms).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }).replace('.', '');
  const fmtHours = (secs) => `${Math.floor(secs / 3600)} h ${pad(Math.round((secs % 3600) / 60))} min`;

  function weeklyChart(weeks) {
    const W = 1000, HC = 150, max = Math.max(100, ...weeks.map((w) => w.tss)) * 1.1;
    const bw = W / weeks.length;
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${HC}`, preserveAspectRatio: 'none', class: 'hs-chart', 'aria-hidden': 'true' });
    weeks.forEach((w, i) => {
      const hgt = (w.tss / max) * HC;
      const r = svgEl('rect', { x: i * bw + bw * 0.18, y: HC - hgt, width: bw * 0.64, height: Math.max(hgt, w.tss ? 2 : 0), rx: 3, fill: i === weeks.length - 1 ? '#7cc4ff' : 'rgba(124,196,255,0.45)' });
      r.append(svgEl('title', {}, document.createTextNode(`${shortDate(w.from)}: ${Math.round(w.tss)} TSS, ${fmtHours(w.secs)}`)));
      svg.append(r);
    });
    const vals = h('div', { class: 'hs-cols' }, weeks.map((w) => h('span', {}, w.tss ? String(Math.round(w.tss)) : '')));
    const axis = h('div', { class: 'hs-cols hs-axis' }, weeks.map((w) => h('span', {}, shortDate(w.from))));
    return h('div', { class: 'hs-box' }, vals, h('div', { class: 'hs-plot' }, svg), axis);
  }

  function fitnessChart(series) {
    const W = 1000, HC = 150;
    const maxV = Math.max(20, ...series.map((p) => Math.max(p.ctl, p.atl))) * 1.1;
    const X = (i) => (series.length > 1 ? (i / (series.length - 1)) * W : 0);
    const Y = (v) => HC - (v / maxV) * HC;
    const path = (f) => series.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${f(p).toFixed(1)}`).join(' ');
    const ctl = path((p) => Y(p.ctl));
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${HC}`, preserveAspectRatio: 'none', class: 'hs-chart', 'aria-hidden': 'true' },
      svgEl('path', { d: `${ctl} L${W} ${HC} L0 ${HC} Z`, fill: 'rgba(79,163,255,0.16)' }),
      svgEl('path', { d: path((p) => Y(p.atl)), fill: 'none', stroke: '#ff6b9a', 'stroke-width': 1.4, 'vector-effect': 'non-scaling-stroke', opacity: 0.85 }),
      svgEl('path', { d: ctl, fill: 'none', stroke: '#4fa3ff', 'stroke-width': 2.4, 'vector-effect': 'non-scaling-stroke' }));
    const last = series[series.length - 1];
    const tsb = Math.round(last.tsb);
    const legend = h('div', { class: 'sm-legend hs-legend' },
      h('span', { class: 'lg lg-ctl' }, `Fitness ${Math.round(last.ctl)}`),
      h('span', { class: 'lg lg-atl' }, `Fatiga ${Math.round(last.atl)}`),
      h('span', { class: 'hs-form' }, `Forma ${tsb > 0 ? '+' : ''}${tsb}`));
    const axis = h('div', { class: 'sm-axis' }, [0, 0.5, 1].map((f) => h('span', {}, shortDate(series[Math.round(f * (series.length - 1))].d))));
    return h('div', { class: 'hs-box' }, legend, h('div', { class: 'hs-plot' }, svg), axis);
  }

  function curveChart(records) {
    const pts = CURVE.filter((d) => records[d]).map((d) => [d, records[d].w]);
    if (pts.length < 2) return h('p', { class: 'hs-empty' }, 'Aparecerá cuando guardes alguna sesión.');
    const W = 1000, HC = 150, lx = (d) => Math.log(d) / Math.log(3600) * W;
    const maxW = Math.max(...pts.map((p) => p[1])) * 1.1;
    const Y = (w) => HC - (w / maxW) * HC;
    const line = pts.map(([d, w], i) => `${i ? 'L' : 'M'}${lx(d).toFixed(1)} ${Y(w).toFixed(1)}`).join(' ');
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${HC}`, preserveAspectRatio: 'none', class: 'hs-chart', 'aria-hidden': 'true' },
      svgEl('line', { x1: 0, x2: W, y1: Y(S.ftp), y2: Y(S.ftp), stroke: 'rgba(255,255,255,0.35)', 'stroke-dasharray': '4 5', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }),
      svgEl('path', { d: `${line} L${lx(pts[pts.length - 1][0]).toFixed(1)} ${HC} L${lx(pts[0][0]).toFixed(1)} ${HC} Z`, fill: 'rgba(191,90,242,0.16)' }),
      svgEl('path', { d: line, fill: 'none', stroke: '#b57bff', 'stroke-width': 2.2, 'vector-effect': 'non-scaling-stroke' }));
    const marks = [[5, '5 s'], [60, '1 min'], [300, '5 min'], [1200, '20 min'], [3600, '60 min']];
    const keys = h('div', { class: 'hs-keys' }, marks.map(([d, l]) => h('div', {}, h('span', {}, l), h('b', {}, records[d] ? `${records[d].w} W` : '—'))));
    return h('div', { class: 'hs-box' }, h('div', { class: 'hs-plot' }, svg), keys);
  }

  async function deleteSession(at) {
    const hist = await loadHistory();
    const s = hist.sessions.find((x) => x.at === at);
    if (!s) return;
    hist.sessions = hist.sessions.filter((x) => x.at !== at);
    hist.totals.dist = Math.max(0, hist.totals.dist - s.dist);
    hist.totals.secs = Math.max(0, hist.totals.secs - s.secs);
    hist.totals.kj = Math.max(0, hist.totals.kj - s.kj);
    hist.totals.elev = Math.max(0, (hist.totals.elev || 0) - (s.elev || 0));
    hist.totals.sessions = Math.max(0, hist.totals.sessions - 1);
    // Récords: se recalculan con las sesiones que guardan su curva; se conservan los antiguos que no eran de esta.
    for (const d of CURVE) {
      let best = null;
      for (const x of hist.sessions) if (x.curve && x.curve[d] && (!best || x.curve[d] > best.w)) best = { w: x.curve[d], at: x.at };
      const old = hist.records[d];
      if (old && old.at !== at && (!best || old.w > best.w)) best = old;
      if (best) hist.records[d] = best; else delete hist.records[d];
    }
    await store.set({ ro_history: hist });
    loadLivePrior();
    buildHistory(hist);
  }

  async function openHistory() {
    if (pipFirst(() => openHistory())) return;
    toggleSheet(false);
    buildHistory(await loadHistory());
    summary.setAttribute('aria-label', 'Historial');
    summary.hidden = false;
  }

  function buildHistory(hist) {
    const sessions = hist.sessions;
    const t = hist.totals;
    const stat = (v, unit, label) => h('div', { class: 'sm-stat' }, h('div', { class: 'sm-v' }, String(v), unit ? h('span', { class: 'sm-u' }, unit) : null), h('div', { class: 'sm-l' }, label));
    let body;
    if (!sessions.length && !t.sessions) {
      body = h('div', { class: 'sm-body' }, h('p', { class: 'hs-empty hs-empty-big' }, 'Todavía no hay sesiones guardadas. Cuando termines una y pulses «Guardar actividad», aparecerá aquí.'));
    } else {
      const week = weeklyLoad(sessions, 1)[0];
      const hero = h('div', { class: 'sm-hero' },
        stat(t.sessions, '', 'Sesiones'),
        stat(Math.round(t.secs / 3600), 'h', 'Tiempo total'),
        stat(Math.round(t.dist / 1000).toLocaleString('es-ES'), 'km', 'Distancia total'),
        stat(week.n, '', `Esta semana, ${Math.round(week.tss)} TSS`),
        stat(Math.round(t.kj).toLocaleString('es-ES'), 'kJ', 'Energía total'));
      const series = fitnessSeries(sessions, 90);
      const rows = sessions.map((s) => {
        const del = h('button', { class: 'mini-btn hs-del', title: 'Borrar esta sesión del historial', 'aria-label': 'Borrar sesión' }, icon('close'));
        del.addEventListener('click', () => {
          if (del.dataset.armed) { deleteSession(s.at); return; }
          del.dataset.armed = '1';
          del.textContent = '¿Borrar?';
          setTimeout(() => { if (del.isConnected) { delete del.dataset.armed; del.replaceChildren(icon('close')); } }, 3500);
        });
        const d = new Date(s.at);
        return h('tr', {},
          h('th', { scope: 'row' }, `${shortDate(s.at)} ${d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`),
          h('td', { class: 'hs-name' }, s.name || 'Rodaje en rodillo'),
          h('td', {}, fmtTime(s.secs)),
          h('td', {}, `${comma(s.dist / 1000, 1)} km`),
          h('td', {}, `${s.avgP} W`),
          h('td', {}, `${s.np} W`),
          h('td', {}, String(s.tss)),
          h('td', { class: 'hs-act' }, del));
      });
      body = h('div', { class: 'sm-body' },
        hero,
        h('div', { class: 'hs-grid' },
          h('section', {}, h('h3', {}, 'Carga semanal (TSS)'), weeklyChart(weeklyLoad(sessions, 12))),
          h('section', {}, h('h3', {}, 'Forma'), series.length > 1 ? fitnessChart(series) : h('p', { class: 'hs-empty' }, 'Necesita al menos dos días con sesiones.'),
            h('p', { class: 'help' }, 'Calculada solo con las sesiones guardadas aquí; TrainingPeaks tiene en cuenta todo tu entrenamiento.')),
          h('section', { class: 'hs-wide' }, h('h3', {}, 'Curva de potencia, tus mejores marcas'), curveChart(hist.records))),
        h('section', { class: 'hs-list' }, h('h3', {}, 'Sesiones'),
          sessions.length ? h('table', { class: 'sm-table hs-table' },
            h('thead', {}, h('tr', {}, ['Fecha', 'Entreno', 'Tiempo', 'Distancia', 'Media', 'NP', 'TSS', ''].map((c) => h('th', {}, c)))),
            h('tbody', {}, rows)) : h('p', { class: 'hs-empty' }, 'No hay sesiones en la lista.')));
    }
    const card = h('div', { class: 'sm-card solid' },
      h('header', { class: 'sm-head' },
        h('div', {}, h('h2', { class: 'sm-title' }, 'Historial'), h('p', { class: 'sm-sub' }, t.sessions ? `${t.sessions} ${t.sessions === 1 ? 'sesión guardada' : 'sesiones guardadas'} en este ordenador` : 'Tus sesiones guardadas')),
        iconBtn('close', 'Cerrar historial', closeSummary)),
      body,
      h('div', { class: 'sm-actions' }, h('span', { class: 'grow' }), h('button', { class: 'btn secondary', onclick: closeSummary }, 'Cerrar')));
    summary.replaceChildren(card);
  }

  // ---------------------------------------------------------------------------
  // Ruta GPX, ClimbPro y Biblioteca de Rutas
  // ---------------------------------------------------------------------------
  function setRoute(r) {
    R.name = r.name; R.len = r.len; R.ele = r.ele;
    R.lat = r.lat && r.lat.length === r.ele.length ? r.lat : null;
    R.lon = r.lon && r.lon.length === r.ele.length ? r.lon : null;
    R.progress = r.progress || 0; R.sim = r.sim !== false; R.scale = r.scale || 100;
    // Las rutas que acaban donde empiezan (menos de 150 m) se repiten solas; se puede cambiar con «Repetir».
    R.loop = r.loop === true || (r.loop === undefined && isClosedRoute(R.lat, R.lon));
    R.lapSeen = R.loop ? Math.floor(R.progress / R.len) : 0;
    R.lapStart = S.samples.length;
    const n = R.ele.length;
    R.grade = new Float32Array(n);
    let gain = 0;
    // En un circuito, la pendiente del final se calcula con el principio de la vuelta siguiente.
    const eleW = (i) => R.ele[R.loop ? (i + n) % n : clamp(i, 0, n - 1)];
    for (let k = 0; k < n; k += 1) {
      const a = R.loop ? k - 3 : Math.max(0, k - 3), b = R.loop ? k + 3 : Math.min(n - 1, k + 3);
      R.grade[k] = b > a ? clamp(((eleW(b) - eleW(a)) / ((b - a) * R.step)) * 100, -25, 25) : 0;
      if (k && R.ele[k] > R.ele[k - 1]) gain += R.ele[k] - R.ele[k - 1];
    }
    R.gain = gain;
    updateRoute();
    renderRouteProfile();
    applyPrefs();
    render();
  }

  function saveRoute() {
    if (!R.ele) return store.remove('ro_route');
    return store.set({ ro_route: { name: R.name, ele: R.ele, lat: R.lat, lon: R.lon, len: R.len, progress: R.progress, sim: R.sim, scale: R.scale, loop: R.loop } });
  }

  function isClosedRoute(lat, lon) {
    if (!lat || !lon || lat.length < 2) return false;
    const rad = Math.PI / 180, a = [lat[0], lon[0]], b = [lat[lat.length - 1], lon[lon.length - 1]];
    const x = Math.sin(((b[0] - a[0]) * rad) / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(((b[1] - a[1]) * rad) / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(x))) < 150;
  }

  function toggleRouteLoop() {
    const loop = !R.loop;
    let progress = R.progress;
    if (loop && progress >= R.len) progress = 0;   // ruta ya terminada: empieza una vuelta nueva
    if (!loop) progress %= R.len;                  // sigue en el mismo punto de la vuelta actual
    setRoute({ name: R.name, ele: R.ele, lat: R.lat, lon: R.lon, len: R.len, progress, sim: R.sim, scale: R.scale, loop });
    saveRoute();
    setStatus(loop ? 'La ruta se repetirá sin fin y cada vuelta se marcará en Strava.' : 'La ruta acabará al llegar al final.');
  }

  // Cuenta las vueltas de un circuito mientras se graba: marca una vuelta en el archivo y lo avisa.
  function checkRouteLap() {
    const lapNow = Math.floor(R.progress / R.len);
    if (R.loop && lapNow > R.lapSeen && S.rec === 'recording') {
      const secs = S.samples.length - R.lapStart;
      R.lapStart = S.samples.length;
      markLap(true);
      if (S.prefs.alerts === 'sound') { beep(1046, 120, 0.16); setTimeout(() => beep(1318, 160, 0.16), 160); }
      speak(pick('rtlap', [`Vuelta ${lapNow}, en ${sayDur(secs)}.`, `Otra vuelta más: la ${lapNow}, en ${sayDur(secs)}.`, `Vuelta ${lapNow} completada. ${sayDur(secs)}.`]));
      A.rampAt = null;
      setStatus(`Vuelta ${lapNow} completada en ${fmtShort(secs)}. Empieza la vuelta ${lapNow + 1}.`);
    }
    R.lapSeen = lapNow;
  }

  // Categorías por tipo de perfil (metros de subida por km: llano < 5, ondulado 5–15, media 15–30,
  // puerto > 30). «Circuitos» reúne las que se repiten sin fin. Las categorías vacías no se muestran.
  // «Emojis» (categoría caras) son los circuitos que dibujan un emoji en el mapa, de más fácil a
  // más duro (rank). Dentro de cada categoría las rutas
  // van de menos a más desnivel.
  const RTLIB_CATS = [['todas', 'Todas'], ['caras', 'Emojis'], ['llano', 'Llano'], ['ondulado', 'Ondulado'], ['media', 'Media montaña'], ['puerto', 'Puertos'], ['circuitos', 'Circuitos ∞'], ['mias', 'Mis rutas']];
  const isLoopRoute = (r) => !!r.loop || isClosedRoute(r.lat, r.lon);
  const RTLIB = { cat: 'todas', mine: [] };

  async function loadMyRoutes() {
    const d = await store.get('ro_myroutes');
    RTLIB.mine = d.ro_myroutes || [];
  }

  async function rememberRoute(name, ele, lat, lon, len, gain) {
    await loadMyRoutes();
    RTLIB.mine = RTLIB.mine.filter((x) => !(x.name === name && x.len === len));
    const est200w = typeof globalThis.RO_ROUTE_ESTIMATE === 'function' ? globalThis.RO_ROUTE_ESTIMATE(ele, 10, 200, S.prefs.weight || 75) : Math.round((len / 1000 / 28) * 3600);
    RTLIB.mine.unshift({ id: `myrt-${Date.now()}`, name, ele, lat, lon, len, gain: Math.round(gain), est200w, addedAt: Date.now() });
    RTLIB.mine = RTLIB.mine.slice(0, 80);
    await store.set({ ro_myroutes: RTLIB.mine });
  }

  function loadRouteText(text, fileName) {
    const r = parseGPX(text);
    // Nombre limpio: sin el «Wikiloc - …» ni los «-...» que añaden algunas webs al exportar.
    const name = (r.name || fileName.replace(/\.[^.]+$/, ''))
      .replace(/^Wikiloc\s*-\s*/i, '').replace(/\s*-\s*Wikiloc$/i, '').replace(/\s*-?\s*(\.\.\.|…)$/, '').trim() || 'Ruta';
    setRoute({ name, ele: r.ele, lat: r.lat, lon: r.lon, len: r.len });
    rememberRoute(name, r.ele, r.lat, r.lon, r.len, R.gain);
    if (!summary.hidden && summary.getAttribute('aria-label') === 'Biblioteca de rutas') closeSummary();
    saveRoute();
    toggleSheet(false);
    const v = findVideo();
    setStatus(`Ruta cargada: ${comma(R.len / 1000, 1)} km y ${Math.round(R.gain)} m de desnivel.`);
  }

  function usePresetRoute(r) {
    setRoute({ name: r.name, ele: r.ele, lat: r.lat, lon: r.lon, len: r.len, loop: r.loop ? true : undefined });
    saveRoute();
    closeSummary();
    setStatus(`Ruta «${r.name}» cargada (${comma(r.len / 1000, 1)} km, +${r.gain} m).`);
  }

  function miniMapSvg(lat, lon) {
    if (!lat || !lon || lat.length < 2) {
      return svgEl('svg', { viewBox: '0 0 100 100', class: 'rt-map-svg', 'aria-hidden': 'true' },
        svgEl('circle', { cx: 50, cy: 50, r: 18, fill: 'none', stroke: 'rgba(255,255,255,0.2)', 'stroke-width': 2 }));
    }
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    for (let i = 0; i < lat.length; i += 1) {
      if (lat[i] < minLat) minLat = lat[i];
      if (lat[i] > maxLat) maxLat = lat[i];
      if (lon[i] < minLon) minLon = lon[i];
      if (lon[i] > maxLon) maxLon = lon[i];
    }
    const midLat = ((minLat + maxLat) / 2) * (Math.PI / 180);
    const cosLat = Math.cos(midLat) || 1;
    const spanX = Math.max(0.002, (maxLon - minLon) * cosLat);
    const spanY = Math.max(0.002, maxLat - minLat);
    const scale = 80 / Math.max(spanX, spanY);
    const offX = (100 - spanX * scale) / 2;
    const offY = (100 - spanY * scale) / 2;
    const step = Math.max(1, Math.floor(lat.length / 400));
    const pts = [];
    for (let i = 0; i < lat.length; i += step) {
      const x = offX + (lon[i] - minLon) * cosLat * scale;
      const y = 100 - (offY + (lat[i] - minLat) * scale);
      pts.push([x, y]);
    }
    const lastIdx = lat.length - 1;
    pts.push([offX + (lon[lastIdx] - minLon) * cosLat * scale, 100 - (offY + (lat[lastIdx] - minLat) * scale)]);
    const d = pts.map(([x, y], idx) => `${idx ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    return svgEl('svg', { viewBox: '0 0 100 100', class: 'rt-map-svg', 'aria-hidden': 'true' },
      svgEl('path', { d, fill: 'none', stroke: 'rgba(255,213,0,0.22)', 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      svgEl('path', { d, fill: 'none', stroke: '#ffd500', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      svgEl('circle', { cx: pts[0][0].toFixed(1), cy: pts[0][1].toFixed(1), r: 3.6, fill: '#34e0a1', stroke: '#15171c', 'stroke-width': 1.2 }),
      svgEl('circle', { cx: pts[pts.length - 1][0].toFixed(1), cy: pts[pts.length - 1][1].toFixed(1), r: 3.4, fill: '#ff5c6c', stroke: '#15171c', 'stroke-width': 1.2 })
    );
  }

  function miniEleSvg(ele) {
    const W = 200, HC = 64, n = ele.length, step = Math.max(1, Math.floor(n / 120));
    let min = Infinity, max = -Infinity;
    for (const v of ele) { if (v < min) min = v; if (v > max) max = v; }
    const span = Math.max(25, max - min);
    const pts = [];
    for (let i = 0; i < n; i += step) {
      pts.push([(i / (n - 1)) * W, HC - 4 - ((ele[i] - min) / span) * (HC - 12)]);
    }
    pts.push([W, HC - 4 - ((ele[n - 1] - min) / span) * (HC - 12)]);
    const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    // Relleno con el color de la pendiente de cada tramo (los mismos que el perfil de la barra)
    const gid = `rtm${Math.random().toString(36).slice(2, 7)}`;
    const grad = svgEl('linearGradient', { id: gid, x1: 0, y1: 0, x2: 1, y2: 0 });
    const stops = 24, win = Math.max(2, Math.round(n / stops / 2));
    for (let s = 0; s <= stops; s += 1) {
      const c = Math.round((s / stops) * (n - 1));
      const a = Math.max(0, c - win), b = Math.min(n - 1, c + win);
      const gr = b > a ? ((ele[b] - ele[a]) / ((b - a) * 10)) * 100 : 0;
      const col = gradeColor(gr);
      grad.append(svgEl('stop', { offset: `${((s / stops) * 100).toFixed(1)}%`, 'stop-color': col }));
      if (s < stops) grad.append(svgEl('stop', { offset: `${(((s + 1) / stops) * 100 - 0.01).toFixed(2)}%`, 'stop-color': col }));
    }
    return svgEl('svg', { viewBox: `0 0 ${W} ${HC}`, preserveAspectRatio: 'none', class: 'rt-prof-svg', 'aria-hidden': 'true' },
      svgEl('defs', {}, grad),
      svgEl('path', { d: `${line} L${W} ${HC} L0 ${HC} Z`, fill: `url(#${gid})` })
    );
  }

  async function openRouteLibrary() {
    if (pipFirst(() => openRouteLibrary())) return;
    toggleSheet(false);
    await loadMyRoutes();
    buildRouteLibrary();
    summary.setAttribute('aria-label', 'Biblioteca de rutas');
    summary.hidden = false;
  }

  function buildRouteLibrary() {
    const catOrder = (c) => { const i = RTLIB_CATS.findIndex(([id]) => id === c); return i < 0 ? 99 : i; };
    const presets = (globalThis.RO_ROUTES || []).slice().sort((a, b) => (catOrder(a.cat) - catOrder(b.cat)) || ((a.rank || 0) - (b.rank || 0)) || (a.gain - b.gain));
    const mine = RTLIB.mine.map((w) => ({ ...w, cat: 'mias', area: 'GPX propio', mine: true }));
    const inCat = (id) => (id === 'todas' ? [...mine, ...presets]
      : id === 'mias' ? mine
        : id === 'circuitos' ? [...mine, ...presets].filter(isLoopRoute)
          : presets.filter((p) => p.cat === id));
    const items = inCat(RTLIB.cat);

    const cats = RTLIB_CATS.filter(([id]) => id === 'todas' || id === 'mias' || id === RTLIB.cat || inCat(id).length);
    const chips = h('div', { class: 'lib-cats' }, cats.map(([id, label]) => h('button', {
      type: 'button', class: 'tog', 'aria-pressed': String(RTLIB.cat === id), onclick: () => { RTLIB.cat = id; buildRouteLibrary(); }
    }, label)));

    const riderKg = S.prefs.weight || 75;
    const cards = items.map((r) => {
      const est = typeof globalThis.RO_ROUTE_ESTIMATE === 'function' ? globalThis.RO_ROUTE_ESTIMATE(r.ele, 10, 200, riderKg) : (r.est200w || 3600);
      const card = h('button', { type: 'button', class: 'lib-card rt-lib-card', title: r.desc || r.name },
        h('span', { class: 'lib-name' }, r.name),
        h('span', { class: 'rt-area' }, [r.area, isLoopRoute(r) ? '∞ se repite' : ''].filter(Boolean).join(' · ')),
        h('div', { class: 'rt-vis' },
          h('div', { class: 'rt-map-box' }, miniMapSvg(r.lat, r.lon)),
          h('div', { class: 'rt-prof-box' }, miniEleSvg(r.ele))),
        h('span', { class: 'lib-meta' },
          h('b', {}, `${comma(r.len / 1000, 1)} km`),
          h('span', {}, `+${r.gain} m`),
          h('span', { class: 'lib-src' }, `~${fmtDurHuman(est)}${isLoopRoute(r) ? ' por vuelta' : ''} a 200 W`)));
      card.addEventListener('click', () => usePresetRoute(r));
      if (!r.mine) return card;

      const del = h('button', { type: 'button', class: 'mini-btn lib-del', title: 'Quitar de Mis rutas', 'aria-label': 'Quitar de Mis rutas' }, icon('close'));
      del.addEventListener('click', async () => {
        if (!del.dataset.armed) { del.dataset.armed = '1'; del.textContent = '¿Quitar?'; return; }
        RTLIB.mine = RTLIB.mine.filter((x) => x.id !== r.id);
        await store.set({ ro_myroutes: RTLIB.mine });
        buildRouteLibrary();
      });
      return h('div', { class: 'lib-wrap' }, card, del);
    });

    const empty = RTLIB.cat === 'mias'
      ? h('div', { class: 'hs-empty hs-empty-big' }, 'Aquí se guardan los archivos .gpx que cargues desde tu ordenador para volver a usarlos cuando quieras.')
      : h('p', { class: 'hs-empty' }, 'No hay rutas en esta categoría.');

    const card = h('div', { class: 'sm-card solid lib' },
      h('header', { class: 'sm-head' },
        h('div', {},
          h('h2', { class: 'sm-title' }, 'Rutas'),
          h('p', { class: 'sm-sub' }, `Rutas reales de Cataluña y emojis dibujados en el mapa que se repiten sin fin. Tiempo estimado a 200 W para ${riderKg} kg.`)),
        iconBtn('close', 'Cerrar', closeSummary)),
      h('div', { class: 'sm-body' }, chips, items.length ? h('div', { class: 'lib-grid' }, cards) : empty),
      h('div', { class: 'sm-actions' },
        h('button', { class: 'btn secondary', onclick: () => el.file.click() }, 'Cargar archivo .gpx'),
        h('span', { class: 'grow' }),
        R.ele ? h('span', { class: 'sm-saved' }, `Cargada ahora: ${R.name}`) : null,
        h('button', { class: 'btn secondary', onclick: closeSummary }, 'Cerrar')));
    summary.replaceChildren(card);
  }

  function removeRoute() {
    R.ele = null; R.grade = null; R.lat = null; R.lon = null; R.name = ''; R.progress = 0;
    requestRelease();
    saveRoute();
    applyPrefs();
    render();
    setStatus('Ruta quitada.');
  }

  // Posición en la ruta: si el vídeo va a la par, manda el vídeo; si no, la distancia recorrida.
  function routePos() {
    const v = findVideo();
    if (S.prefs.video === 'speed' && v && isFinite(v.duration) && v.duration > 60) return clamp(v.currentTime / v.duration, 0, 1) * R.len;
    return R.loop ? R.progress % R.len : Math.min(R.progress, R.len);
  }
  function eleAt(pos) {
    const f = pos / R.step, i = Math.min(R.ele.length - 1, Math.floor(f)), k = Math.min(R.ele.length - 1, i + 1);
    return R.ele[i] + (R.ele[k] - R.ele[i]) * (f - i);
  }
  function updateRoute() {
    if (!R.ele) return;
    R.pos = routePos();
    R.gradeNow = R.pos >= R.len ? 0 : R.grade[Math.min(R.grade.length - 1, Math.floor(R.pos / R.step))];
    R.eleNow = eleAt(Math.min(R.pos, R.len));
  }
  // Velocidad a la que el vídeo va a 1x para que dure lo mismo que la ruta
  function routeRefSpeed(v) {
    if (!R.ele || !v || !isFinite(v.duration) || v.duration < 60) return null;
    return (R.len / v.duration) * 3.6;
  }
  const routeSimActive = () => !!R.ele && R.sim && S.rec === 'recording' && R.pos < R.len;
  const gradeColor = (g) => (g < -1 ? '#60b5ff' : g < 2 ? '#34e0a1' : g < 5 ? '#ffc145' : g < 8 ? '#ff8547' : '#ff5c6c');

  function nextRampInfo() {
    if (!R.grade || R.pos >= R.len) return null;
    const G = R.grade.length;
    const gAt = (k) => R.grade[R.loop ? k % G : k];
    const lastIdx = R.loop ? Infinity : G - 1;
    const startIdx = Math.floor(R.pos / R.step);
    const maxLook = Math.min(lastIdx, startIdx + 150); // hasta 1.500 m por delante
    let climbStart = -1;
    for (let k = startIdx; k <= maxLook; k += 1) {
      if (gAt(k) >= 3.5) { climbStart = k; break; }
    }
    if (climbStart === -1) return null;
    let climbEnd = climbStart;
    let sumGrade = 0;
    while (climbEnd <= Math.min(lastIdx, startIdx + G) && gAt(climbEnd) >= 2.5) {
      sumGrade += gAt(climbEnd);
      climbEnd += 1;
    }
    const lenM = (climbEnd - climbStart) * R.step;
    if (lenM < 80) return null;
    const avgGrade = sumGrade / Math.max(1, climbEnd - climbStart);
    const distToStart = Math.max(0, (climbStart - startIdx) * R.step);
    return { inClimb: distToStart <= 20, distToStart, lenM, avgGrade, at: climbStart };
  }

  function renderRouteProfile() {
    if (!R.ele || !R.grade) { el.rtSvg.replaceChildren(); return; }
    const W = 1000, HC = 100, n = R.ele.length, B = Math.max(1, Math.ceil(n / 400));
    let min = Infinity, max = -Infinity;
    for (const e of R.ele) { if (e < min) min = e; if (e > max) max = e; }
    const span = Math.max(30, max - min);
    const pts = [];
    for (let k = 0; k < n; k += B) pts.push([(k / (n - 1)) * W, HC - 6 - ((R.ele[k] - min) / span) * (HC - 16)]);
    pts.push([W, HC - 6 - ((R.ele[n - 1] - min) / span) * (HC - 16)]);
    const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    const gid = `rtg${Math.random().toString(36).slice(2, 7)}`;

    // Degradado horizontal por color de pendiente: cada parada usa la pendiente media de su
    // tramo (no la de un punto suelto), así el perfil no sale rayado.
    const grad = svgEl('linearGradient', { id: gid, x1: 0, y1: 0, x2: 1, y2: 0 });
    const stops = 48, G = R.grade.length, half = Math.max(1, Math.round(G / stops / 2));
    for (let s = 0; s <= stops; s += 1) {
      const f = s / stops;
      const c = Math.round(f * (G - 1));
      let sum = 0, cnt = 0;
      for (let q = Math.max(0, c - half); q <= Math.min(G - 1, c + half); q += 1) { sum += R.grade[q]; cnt += 1; }
      grad.append(svgEl('stop', { offset: `${(f * 100).toFixed(1)}%`, 'stop-color': gradeColor(sum / cnt), 'stop-opacity': '0.58' }));
    }

    el.rtSvg.replaceChildren(
      svgEl('defs', {}, grad),
      svgEl('path', { d: `${line} L${W} ${HC} L0 ${HC} Z`, fill: `url(#${gid})` }),
      svgEl('path', { d: line, fill: 'none', stroke: 'rgba(255,255,255,0.9)', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }));
  }

  // 1300 → «1,3 km»; 450 → «450 m»
  function fmtDist(m) { return m >= 1000 ? `${comma(m / 1000, 1)} km` : `${Math.round(m / 10) * 10} m`; }

  function renderRoute() {
    if (!R.ele) return;
    const done = R.pos >= R.len;
    const pct = `${(Math.min(R.pos, R.len) / R.len) * 100}%`;
    el.rtCursor.style.left = pct;
    el.rtDone.style.width = pct;
    setMarqueeText(el.rtName, R.name);
    const lapTxt = R.loop ? `Vuelta ${Math.floor(R.progress / R.len) + 1} · ` : '';
    el.rtKm.textContent = `${lapTxt}${comma(Math.min(R.pos, R.len) / 1000, 1)} de ${comma(R.len / 1000, 1)} km`;
    // En la barra, «faltan» ya dice lo que queda: abajo solo la vuelta y lo que mide la ruta
    el.rtKmFoot.textContent = R.loop ? `${lapTxt}${comma(R.len / 1000, 1)} km por vuelta` : `Ruta de ${comma(R.len / 1000, 1)} km`;
    const g = R.gradeNow;
    el.rtGrade.textContent = done ? 'Meta' : `${comma(g, 1)} %`;
    el.rtGrade.style.color = done ? '' : gradeColor(g);
    el.rtAlt.textContent = R.eleNow !== null ? `${Math.round(R.eleNow)} m` : '';
    el.rtLeft.textContent = done ? 'Ruta completada' : `faltan ${comma((R.len - R.pos) / 1000, 1)} km`;

    const ramp = !done ? nextRampInfo() : null;
    if (ramp) {
      const col = gradeColor(ramp.avgGrade);
      const badge = h('b', {}, `${comma(ramp.avgGrade, 1)} %`);
      badge.style.color = col;
      el.rtRamp.replaceChildren(
        ramp.inClimb ? `Subida: quedan ${fmtDist(ramp.lenM)} al ` : `Próxima subida en ${fmtDist(ramp.distToStart)}: ${fmtDist(ramp.lenM)} al `,
        badge
      );
    } else {
      el.rtRamp.replaceChildren();
    }

    const ergOn = WO.segs && WO.erg && !WO.done && S.rec === 'recording' && !WO.segs[segIndex(WO.elapsed)].free;
    el.rtNote.textContent = WO.segs
      ? (WO.erg ? 'Manda el ERG del entreno; la pendiente vuelve en los tramos libres' : 'Manda la pendiente; el entreno solo te marca los vatios')
      : !R.sim ? 'Pendiente desactivada' : ergOn ? 'El entreno en ERG tiene prioridad' : (T.state === 'on' && !C.cp ? 'Tu KICKR no acepta pendiente por Bluetooth estándar' : `${Math.round(R.gain)} m de desnivel${R.loop ? ' por vuelta' : ''}`);
    el.rtLoop.setAttribute('aria-pressed', String(R.loop));
    el.rtModeErg.setAttribute('aria-pressed', String(!!WO.erg));
    el.rtModeSim.setAttribute('aria-pressed', String(!WO.erg));
    el.rtSim.setAttribute('aria-pressed', String(R.sim));
    el.rtScale.textContent = `Dureza ${R.scale} %`;
  }

  // ---------------------------------------------------------------------------
  // Biblioteca de entrenos
  // ---------------------------------------------------------------------------
  const LIB_CATS = [['todos', 'Todos'], ['rodaje', 'Rodaje'], ['tempo', 'Tempo'], ['umbral', 'Umbral'], ['vo2', 'VO2 máx'], ['potencia', 'Potencia'], ['carrera', 'Carrera'], ['mios', 'Mis entrenos']];
  const LIB = { cat: 'todos', mine: [] };

  // De la forma compacta de presets.js a tramos internos
  function presetSegs(list) {
    return list.map((s) => (s[1] === 'F'
      ? { dur: s[0], from: 0, to: 0, abs: false, free: true, cad: null }
      : { dur: s[0], from: s[1], to: s[2] !== undefined && s[2] !== null ? s[2] : s[1], abs: false, free: false, cad: s[3] || null, inf: s[4] === 'inf' || undefined }));
  }

  function miniProfile(segs) {
    const total = segs.reduce((a, s) => a + s.dur, 0);
    const hard = segs.filter((s) => !s.free).map((s) => Math.max(s.abs ? s.from / S.ftp : s.from, s.abs ? s.to / S.ftp : s.to));
    const max = Math.max(1.2, ...hard);
    const box = h('div', { class: 'lib-prof' });
    if (segs.length > 40) box.style.gap = '0';   // muchos tramos (30/30): sin huecos para que quepa
    for (const s of segs) {
      const b = h('i');
      b.style.flex = `${s.dur / total} 0 0`;
      if (s.free) { b.className = 'free'; b.style.height = '34%'; box.append(b); continue; }
      const a = s.abs ? s.from / S.ftp : s.from, c = s.abs ? s.to / S.ftp : s.to, top = Math.max(a, c, 0.01);
      b.style.height = `${Math.max(6, (top / max) * 100)}%`;
      b.style.background = zoneFor(((a + c) / 2) * S.ftp).color;
      if (Math.abs(a - c) > 0.01) b.style.clipPath = `polygon(0 ${(1 - a / top) * 100}%, 100% ${(1 - c / top) * 100}%, 100% 100%, 0 100%)`;
      box.append(b);
    }
    return box;
  }

  async function loadMine() {
    const d = await store.get('ro_myworkouts');
    LIB.mine = d.ro_myworkouts || [];
  }

  // Cada entreno que cargas desde archivo se guarda en «Mis entrenos»
  async function rememberWorkout(name, segs, events) {
    await loadMine();
    const total = segs.reduce((a, s) => a + s.dur, 0);
    LIB.mine = LIB.mine.filter((w) => !(w.name === name && w.total === total));
    LIB.mine.unshift({ id: `my-${Date.now()}`, name, total, segs, events: events || [], addedAt: Date.now() });
    LIB.mine = LIB.mine.slice(0, 120);
    await store.set({ ro_myworkouts: LIB.mine });
  }

  function useWorkout(name, segs, events) {
    setWorkout({ name, segs: segs.map((s) => ({ ...s })), events: events || [] });
    saveWorkout();
    ensureAudio();
    closeSummary();
    setStatus(`Entreno cargado: ${name}${WO.segs.some((x) => x.inf) ? '' : ` (${fmtShort(WO.total)})`}.`);
  }

  async function openLibrary() {
    if (pipFirst(() => openLibrary())) return;
    toggleSheet(false);
    await loadMine();
    buildLibrary();
    summary.setAttribute('aria-label', 'Biblioteca de entrenos');
    summary.hidden = false;
  }

  function buildLibrary() {
    const presets = (globalThis.RO_PRESETS || []).map((p) => ({ ...p, segs: presetSegs(p.segs) }));
    const mine = LIB.mine.map((w) => ({ id: w.id, name: w.name, cat: 'mios', src: 'Mío', desc: '', segs: w.segs, events: w.events, mine: true }));
    const items = LIB.cat === 'todos' ? [...mine, ...presets] : LIB.cat === 'mios' ? mine : presets.filter((p) => p.cat === LIB.cat);
    const chips = h('div', { class: 'lib-cats' }, LIB_CATS.map(([id, label]) => h('button', {
      type: 'button', class: 'tog', 'aria-pressed': String(LIB.cat === id), onclick: () => { LIB.cat = id; buildLibrary(); }
    }, label)));
    const cards = items.map((w) => {
      const total = w.segs.reduce((a, s) => a + s.dur, 0);
      const card = h('button', { type: 'button', class: 'lib-card', title: w.desc || w.name },
        h('span', { class: 'lib-name' }, w.name),
        miniProfile(w.segs),
        h('span', { class: 'lib-meta' }, h('b', {}, w.segs.some((x) => x.inf) ? 'Sin fin' : fmtShort(total)), h('span', {}, w.segs.every((x) => x.free) ? 'libre' : w.segs.some((x) => x.inf) ? `${workoutTSS(w.segs, S.ftp) * 2} TSS/h` : `${workoutTSS(w.segs, S.ftp)} TSS`), h('span', { class: 'lib-src' }, w.src)));
      card.addEventListener('click', () => useWorkout(w.name, w.segs, w.events));
      if (!w.mine) return card;
      const del = h('button', { type: 'button', class: 'mini-btn lib-del', title: 'Quitar de Mis entrenos', 'aria-label': 'Quitar de Mis entrenos' }, icon('close'));
      del.addEventListener('click', async () => {
        if (!del.dataset.armed) { del.dataset.armed = '1'; del.textContent = '¿Quitar?'; return; }
        LIB.mine = LIB.mine.filter((x) => x.id !== w.id);
        await store.set({ ro_myworkouts: LIB.mine });
        buildLibrary();
      });
      return h('div', { class: 'lib-wrap' }, card, del);
    });
    const empty = LIB.cat === 'mios'
      ? h('div', { class: 'hs-empty hs-empty-big' }, 'Aquí se guardan los entrenos que cargas desde archivo. En TrainingPeaks, abre un entreno del calendario o de tu biblioteca y pulsa Export › ZWO; luego cárgalo aquí y quedará guardado.')
      : h('p', { class: 'hs-empty' }, 'No hay entrenos en esta categoría.');
    const card = h('div', { class: 'sm-card solid lib' },
      h('header', { class: 'sm-head' },
        h('div', {}, h('h2', { class: 'sm-title' }, 'Entrenos'), h('p', { class: 'sm-sub' }, `TSS calculado con tu FTP de ${S.ftp} W. Pulsa uno para cargarlo.`)),
        iconBtn('close', 'Cerrar', closeSummary)),
      h('div', { class: 'sm-body' }, chips, items.length ? h('div', { class: 'lib-grid' }, cards) : empty),
      h('div', { class: 'sm-actions' },
        h('button', { class: 'btn secondary', onclick: () => el.file.click() }, 'Cargar desde archivo'),
        h('span', { class: 'grow' }),
        WO.segs ? h('span', { class: 'sm-saved' }, `Cargado ahora: ${WO.name}`) : null,
        h('button', { class: 'btn secondary', onclick: closeSummary }, 'Cerrar')));
    summary.replaceChildren(card);
  }

  // ---------------------------------------------------------------------------
  // Vídeo sincronizado con el pedaleo (YouTube)
  // ---------------------------------------------------------------------------
  function findVideo() {
    const yt = document.querySelector('#movie_player video, video.html5-main-video');
    if (yt) return yt;
    let best = null, area = 0;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      if (r.width * r.height > area) { area = r.width * r.height; best = v; }
    }
    return best;
  }
  const adShowing = () => !!document.querySelector('#movie_player.ad-showing');
  // Velocidad a la que el vídeo va a 1x: la de la ruta si hay GPX, si no la de Ajustes.
  function refSpeedKmh(v) {
    const r = typeof routeRefSpeed === 'function' ? routeRefSpeed(v) : null;
    return r || S.prefs.refSpeed || 30;
  }
  function restoreRate(v) {
    if (V.touchedRate && v) { v.playbackRate = 1; V.touchedRate = false; V.rate = 1; }
  }

  function syncVideo(now) {
    const v = findVideo();
    if (!v) return;
    const mode = S.prefs.video;
    if (mode === 'off' || S.rec === 'idle') { restoreRate(v); return; }
    const want = S.rec === 'recording' && now - V.lastPedal < 3000;
    if (!want && !v.paused) {
      v.pause();
      V.pausedByUs = true;
    } else if (want && v.paused && V.pausedByUs && !v.ended) {
      const pr = v.play();
      if (pr && pr.catch) pr.catch(() => {});
      V.pausedByUs = false;
    }
    if (mode === 'speed' && want && !adShowing()) {
      const target = clamp(S.speed / refSpeedKmh(v), 0.5, 2);
      V.rate += (target - V.rate) * 0.35;
      const r = Math.round(V.rate * 20) / 20;
      if (Math.abs(v.playbackRate - r) >= 0.05) { v.playbackRate = r; V.touchedRate = true; }
    } else if (mode !== 'speed') {
      restoreRate(v);
    }
  }

  // ---------------------------------------------------------------------------
  // Avisos de intervalo y laps automáticos al cambiar de tramo
  // ---------------------------------------------------------------------------
  function ensureAudio() {
    try {
      if (!A.ctx) A.ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (A.ctx.state === 'suspended') A.ctx.resume();
    } catch { A.ctx = null; }
  }
  function beep(freq, ms, vol = 0.16) {
    if (S.prefs.alerts !== 'sound' || !A.ctx) return;
    try {
      const t = A.ctx.currentTime;
      const o = A.ctx.createOscillator();
      const g = A.ctx.createGain();
      o.type = 'sine';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
      o.connect(g).connect(A.ctx.destination);
      o.start(t);
      o.stop(t + ms / 1000 + 0.03);
    } catch { /* sin audio */ }
  }

  // ---------------------------------------------------------------------------
  // Avisos por voz (speechSynthesis en español). Bajan el vídeo mientras hablan.
  // ---------------------------------------------------------------------------
  const VOICE = { voice: null, log: [], ducked: null, duckedTo: null, last: '', lastAt: 0 };
  const voiceOn = () => S.prefs.alerts === 'sound' && S.prefs.voice !== false && 'speechSynthesis' in window;
  // La voz más natural que haya en español. En el Mac, las versiones «mejorada» o «premium»
  // (se descargan gratis en Ajustes del Sistema) suenan mucho menos a robot que las básicas;
  // después, la voz de Google en español de España; después, Mónica, Paulina y el resto.
  function voiceScore(v) {
    const n = `${v.name} ${v.voiceURI || ''}`.toLowerCase();
    let s = 0;
    if (/premium|neural|natural/.test(n)) s += 60;
    else if (/mejorad|enhanced|siri/.test(n)) s += 45;
    if (/google/.test(n)) s += 30;
    if (v.lang === 'es-ES') s += 20; else if (/^es[-_]/i.test(v.lang)) s += 10;
    if (/m[oó]nica|marisol|paulina|jorge|carmen|elvira|lucia|lucía|dalia|helena|laura/.test(n)) s += 8;
    // Voces de broma o de baja calidad del Mac
    if (/eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|abuel|bad news|bells|boing|bubbles|cellos|wobble|zarvox|trinoids|whisper|organ|jester|superstar|albert|fred|junior|kathy|ralph/.test(n)) s -= 80;
    return s;
  }
  function spanishVoices() {
    try { return speechSynthesis.getVoices().filter((v) => /^es([-_]|$)/i.test(v.lang) && voiceScore(v) > -40).sort((a, b) => voiceScore(b) - voiceScore(a)); } catch { return []; }
  }
  function pickVoice() {
    const vs = spanishVoices();
    VOICE.voice = (S.prefs.voiceName && vs.find((v) => v.name === S.prefs.voiceName)) || vs[0] || null;
    if (el.voiceSel) fillVoiceSelect();
  }
  try { if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.addEventListener('voiceschanged', pickVoice); } } catch { /* sin voz */ }
  // Selector de voz en Ajustes › Sesión: «Automática» elige la mejor que haya.
  function fillVoiceSelect() {
    const sel = el.voiceSel;
    if (!sel) return;
    const vs = spanishVoices();
    const best = vs[0];
    const opts = [h('option', { value: '' }, best ? `Automática (${best.name})` : 'Automática')];
    for (const v of vs) opts.push(h('option', { value: v.name }, `${v.name} · ${v.lang}`));
    sel.replaceChildren(...opts);
    sel.value = S.prefs.voiceName && vs.some((v) => v.name === S.prefs.voiceName) ? S.prefs.voiceName : '';
  }
  function testVoice() {
    VOICE.last = '';
    speak(pick('test', ['Hola. Así sonarán los avisos mientras pedaleas.', 'Hola, soy la voz de GrinWatt. Te iré avisando de cada intervalo.', '¿Qué tal? Así te avisaré de los cambios de ritmo.']), true);
  }
  if (el.voiceSel) {
    el.voiceSel.addEventListener('change', () => { S.prefs.voiceName = el.voiceSel.value; savePrefs(); pickVoice(); testVoice(); });
    refreshers.push(() => { pickVoice(); el.voiceRow.classList.toggle('muted', S.prefs.voice === false); });
  }
  // Una frase al azar de varias, sin repetir la última: así no suena siempre igual.
  const lastPick = {};
  function pick(key, list) {
    let i = Math.floor(Math.random() * list.length);
    if (list.length > 1 && i === lastPick[key]) i = (i + 1) % list.length;
    lastPick[key] = i;
    return list[i];
  }
  function duck(on) {
    const v = findVideo();
    if (!v) return;
    if (on && VOICE.ducked === null && !v.paused && !v.muted) {
      VOICE.ducked = v.volume;
      v.volume = Math.max(0.05, v.volume * 0.3);
      VOICE.duckedTo = v.volume;
    } else if (!on && VOICE.ducked !== null) {
      if (Math.abs(v.volume - VOICE.duckedTo) < 0.01) v.volume = VOICE.ducked; // si lo has tocado tú, no lo cambio
      VOICE.ducked = null;
    }
  }
  function speak(text, urgent = false) {
    if (!text || !voiceOn()) return;
    const now = Date.now();
    if (text === VOICE.last && now - VOICE.lastAt < 8000) return;
    VOICE.last = text; VOICE.lastAt = now;
    VOICE.log.push(text); if (VOICE.log.length > 30) VOICE.log.shift();
    try {
      if (urgent) speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const vo = VOICE.voice;
      u.lang = vo ? vo.lang : 'es-ES';
      if (vo) u.voice = vo;
      // Las voces básicas del Mac suenan más humanas un pelín más lentas y graves; las de
      // Google y las mejoradas, a su ritmo natural.
      const basic = !vo || (vo.localService && voiceScore(vo) < 45);
      u.rate = basic ? 0.94 : 1.0;
      u.pitch = basic ? 0.96 : 1.0;
      u.volume = 1;
      u.onstart = () => duck(true);
      u.onend = u.onerror = () => { if (!speechSynthesis.speaking && !speechSynthesis.pending) duck(false); };
      speechSynthesis.speak(u);
    } catch { /* sin voz */ }
  }
  const sayN = (n, one, many, fem = false) => (n === 1 ? `${fem ? 'una' : 'un'} ${one}` : `${n} ${many}`);
  function sayDur(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return sayN(sec, 'segundo', 'segundos');
    const hh = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, ss = sec % 60;
    const parts = [];
    if (hh) parts.push(sayN(hh, 'hora', 'horas', true));
    if (m) parts.push(sayN(m, 'minuto', 'minutos'));
    if (ss && !hh) parts.push(sayN(ss, 'segundo', 'segundos'));
    return parts.join(' y ');
  }
  const sayDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} metros` : `${comma(m / 1000, 1)} kilómetros`);
  function saySeg(seg, dur = seg.dur) {
    const d = sayDur(dur);
    if (seg.free) return `${d} de rodaje libre`;
    const a = Math.round(wattsOf(seg, seg.from)), b = Math.round(wattsOf(seg, seg.to));
    const cad = seg.cad ? `, cadencia ${seg.cad}` : '';
    return (a === b ? `${d} a ${a} vatios` : `${d} de ${a} a ${b} vatios`) + cad;
  }
  // Subidas: avisa una vez unos 400 m antes de cada subida de más de 300 m al 4 % o más.
  function routeVoice() {
    if (!R.ele || S.rec !== 'recording' || !voiceOn()) return;
    if (!R.loop && R.pos >= R.len) {
      if (A.routeEnd !== R.name) {
        A.routeEnd = R.name;
        speak(pick('rtEnd', ['¡Ruta completada! Puedes seguir rodando o pulsar Finalizar.', 'Y hasta aquí la ruta. Bien rodado. Sigue si quieres, o pulsa Finalizar.', 'Fin de la ruta. Buen trabajo.']));
      }
      return;
    }
    const info = nextRampInfo();
    if (!info || info.lenM < 300 || info.avgGrade < 4 || info.distToStart > 400 || info.distToStart < 40) return;
    const abs = Math.floor(R.progress / R.len) * R.len + info.at * R.step;
    if (A.rampAt !== null && Math.abs(abs - A.rampAt) < 150) return;
    A.rampAt = abs;
    const dm = Math.round(info.distToStart / 50) * 50, len = sayDist(info.lenM), gr = Math.round(info.avgGrade);
    speak(pick('climb', [
      `Ojo, que viene subida. En ${dm} metros empiezan ${len} al ${gr} por ciento.`,
      `Subida a la vista: ${len} al ${gr} por ciento, dentro de ${dm} metros.`,
      `En ${dm} metros la carretera se empina: ${len} al ${gr} por ciento.`
    ]));
  }

  // ---------------------------------------------------------------------------
  // Récords en directo: 5 s, 1, 5 y 20 min frente a tus mejores marcas guardadas
  // ---------------------------------------------------------------------------
  const LIVE_W = [[5, '5 s', '5 segundos'], [60, '1 min', '1 minuto'], [300, '5 min', '5 minutos'], [1200, '20 min', '20 minutos']];
  const LIVE = { prior: {}, best: {}, said: {}, pend: {}, buf: [], sums: {}, lastT: 0 };
  async function loadLivePrior() {
    try {
      const hist = await loadHistory();
      LIVE.prior = Object.fromEntries(LIVE_W.map(([w]) => [w, hist.records[w] ? hist.records[w].w : 0]));
    } catch { /* sin historial */ }
  }
  function resetLive() { LIVE.best = {}; LIVE.said = {}; LIVE.pend = {}; LIVE.buf = []; LIVE.sums = {}; LIVE.lastT = 0; }
  // Se avisa en el pico, no al cruzar la marca: cuando la media empieza a bajar, o como mucho
  // 30 s (5 s en el sprint) después de superarla, para dar la cifra buena.
  function announceRecord(w, silent) {
    const [, short, long] = LIVE_W.find(([x]) => x === w);
    const val = LIVE.best[w], prior = LIVE.prior[w];
    LIVE.said[w] = val;
    delete LIVE.pend[w];
    if (silent) return;
    showToast(`Récord de ${short}: ${val} W (antes ${prior} W)`, 'record');
    if (S.prefs.alerts === 'sound') { beep(1046, 110, 0.14); setTimeout(() => beep(1568, 260, 0.16), 130); }
    speak(pick('rec', [`¡Nuevo récord de ${long}! ${val} vatios.`, `¡Récord! ${val} vatios en ${long}. Qué piernas.`, `Eso es un récord: ${val} vatios en ${long}.`]));
  }
  // Medias móviles con sumas acumuladas; una pausa de más de 5 s corta las ventanas, como en el resumen.
  function liveRecords(t, p, silent = false) {
    if (LIVE.lastT && t - LIVE.lastT > 5000) {
      for (const w of Object.keys(LIVE.pend)) announceRecord(Number(w), silent);
      LIVE.buf = []; LIVE.sums = {};
    }
    LIVE.lastT = t;
    const b = LIVE.buf;
    b.push(p);
    for (const [w] of LIVE_W) {
      LIVE.sums[w] = (LIVE.sums[w] || 0) + p - (b.length > w ? b[b.length - 1 - w] : 0);
      if (b.length < w) continue;
      const avg = Math.round(LIVE.sums[w] / w);
      if (avg > (LIVE.best[w] || 0)) LIVE.best[w] = avg;
      const prior = LIVE.prior[w] || 0;
      if (LIVE.said[w] || !(prior > 0)) continue;
      if (!LIVE.pend[w] && avg > prior) LIVE.pend[w] = t;
      if (LIVE.pend[w] && (silent || avg < LIVE.best[w] || t - LIVE.pend[w] >= Math.min(w, 30) * 1000)) announceRecord(w, silent);
    }
    if (b.length > 1400) b.splice(0, 100);
  }

  function showWoMsg(msg) {
    A.msg = msg;
    A.msgUntil = Date.now() + 10000;
    if (S.prefs.alerts === 'sound') beep(988, 90, 0.1);
    speak(msg);
  }
  function workoutAlerts(now) {
    if (!WO.segs || WO.done || S.rec !== 'recording') { A.lastIdx = WO.segs ? segIndex(WO.elapsed) : -1; return; }
    const i = segIndex(WO.elapsed);
    const seg = WO.segs[i];
    const left = seg.start + seg.dur - WO.elapsed;
    const intro = `${WO.name}:${WO.total}`;
    if (A.introKey !== intro && WO.elapsed <= 2) {
      A.introKey = intro; A.previewFor = i;
      speak(pick('intro', [`Vamos allá. Empezamos con ${saySeg(seg)}.`, `Arrancamos: ${saySeg(seg)}.`, `Empezamos suave: ${saySeg(seg)}.`]));
    }
    if (A.lastIdx !== -1 && i !== A.lastIdx) {
      markLap(true);
      if (S.prefs.alerts !== 'off') {
        beep(1318, 280, 0.2);
        A.flashUntil = now + 1300;
      }
      if (A.previewFor !== i && seg.dur >= 20) speak(pick('now', [`Ahora, ${saySeg(seg, left)}.`, `Cambio: ${saySeg(seg, left)}.`, `Vamos con ${saySeg(seg, left)}.`]), true);
      A.previewFor = i;
    }
    A.lastIdx = i;
    if (S.prefs.alerts === 'off') return;
    const key = `${i}:${left}`;
    if (WO.segs[i + 1] && left >= 1 && left <= 3 && A.lastCount !== key) { A.lastCount = key; beep(880, 120); }
    if (A.spoke !== key) {
      const nx = WO.segs[i + 1];
      const hard = !seg.free && wattsOf(seg, Math.max(seg.from, seg.to)) >= 0.85 * S.ftp;
      if (nx && left === 10 && seg.dur >= 20) {
        A.spoke = key; A.previewFor = i + 1;
        const up = !nx.free && wattsOf(nx, nx.from) > (seg.free ? 0 : wattsOf(seg, seg.to)) + 20;
        speak(pick(up ? 'next-up' : 'next', up
          ? [`Prepárate, en diez segundos sube: ${saySeg(nx)}.`, `En diez segundos toca apretar: ${saySeg(nx)}.`, `Ojo, que en diez segundos viene ${saySeg(nx)}.`]
          : [`En diez segundos, ${saySeg(nx)}.`, `Diez segundos y descansas un poco: ${saySeg(nx)}.`, `Ya casi está. Luego, ${saySeg(nx)}.`]));
      } else if (left === 30 && seg.dur >= 90 && hard) {
        A.spoke = key;
        speak(pick('last30', ['Últimos treinta segundos. Aguanta, que ya está.', 'Treinta segundos y se acaba este bloque.', 'Quedan treinta segundos. ¡Tú puedes!']));
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Recordatorio de agua (por tiempo o cada 250 kJ) y atajos de teclado
  // ---------------------------------------------------------------------------
  function showWater(label = 'Hora de beber agua') {
    showToast(label, 'water');
    if (S.prefs.alerts === 'sound') { beep(660, 140, 0.12); setTimeout(() => beep(990, 200, 0.12), 170); }
    speak(pick('water', ['Hora de beber un poco de agua.', 'Toca un traguito de agua.', 'Acuérdate de beber agua.', 'Bebe un poco, que se suda mucho en el rodillo.']));
  }
  // Aviso flotante encima del panel: agua (azul) o récord (dorado)
  function showToast(label, kind = 'water') {
    el.toastText.textContent = label;
    el.toast.dataset.kind = kind;
    el.toast.firstChild.replaceWith(icon(kind === 'record' ? 'bolt' : 'drop', 'ic drop'));
    el.toast.hidden = false;
    const hr = host.getBoundingClientRect();
    const tw = el.toast.offsetWidth, th = el.toast.offsetHeight;
    const vw = (PIP.win || window).innerWidth, vh = (PIP.win || window).innerHeight;
    let x = clamp(hr.left + (hr.width - tw) / 2, MARGIN, Math.max(MARGIN, vw - tw - MARGIN));
    let y;
    // Encima del panel; si no cabe, debajo; si tampoco, a su lado; y si no, sobre su parte de arriba.
    if (PIP.win) y = MARGIN;
    else if (hr.top - th - 10 >= MARGIN) y = hr.top - th - 10;
    else if (hr.bottom + 10 + th <= vh - MARGIN) y = hr.bottom + 10;
    else {
      y = hr.top + 14;
      if (hr.left - tw - 12 >= MARGIN) x = hr.left - tw - 12;
      else if (hr.right + 12 + tw <= vw - MARGIN) x = hr.right + 12;
    }
    el.toast.style.left = `${Math.round(x - hr.left)}px`;
    el.toast.style.top = `${Math.round(y - hr.top)}px`;
    clearTimeout(el.toast._t);
    el.toast._t = setTimeout(() => { el.toast.hidden = true; }, kind === 'record' ? 7000 : 5000);
  }

  // Escape cierra el resumen, la biblioteca o los ajustes aunque el foco esté en la página.
  // Atajos con Alt (Opción en Mac): se mira la tecla física (e.code), porque en Mac
  // Opción+L escribe «¬» y e.key no sería la letra.
  function onKey(e) {
    if (e.key === 'Escape' && (!summary.hidden || S.sheet || S.menu || !guide.hidden)) {
      if (S.menu) closeMenu(); else if (!guide.hidden) { if (G.splash) endSplash(); else closeGuide(false); } else if (!summary.hidden) closeSummary(); else toggleSheet(false);
      e.stopPropagation();
      return;
    }
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;
    const k = e.code;
    if (k === 'KeyP') { e.preventDefault(); onRecClick(); }
    else if (k === 'KeyL') { e.preventDefault(); markLap(); }
    else if (k === 'KeyS' && WO.segs && !WO.done) { e.preventDefault(); skipInterval(); }
    else if (k === 'KeyA' && WO.segs) { e.preventDefault(); prevInterval(); }
    else if (e.key === 'ArrowUp' && WO.segs) { e.preventDefault(); changeIntensity(5); }
    else if (e.key === 'ArrowDown' && WO.segs) { e.preventDefault(); changeIntensity(-5); }
    else if (k === 'KeyH') { e.preventDefault(); toggle(); }
    else if (k === 'KeyV' && pipSupported()) { e.preventDefault(); togglePip(); }
  }
  document.addEventListener('keydown', onKey, true);

  let lastMove = Date.now();
  function onMouseMove() {
    lastMove = Date.now();
    if (ro.classList.contains('calm')) ro.classList.remove('calm');
  }
  document.addEventListener('mousemove', onMouseMove, { passive: true, capture: true });

  // ---------------------------------------------------------------------------
  // Ventana flotante (Document Picture-in-Picture): el mismo panel sale del navegador y se
  // queda encima de cualquier app. Al cerrarla vuelve a YouTube donde estaba. Los ajustes,
  // el resumen y las bibliotecas se abren siempre en YouTube: antes devuelven el panel.
  // ---------------------------------------------------------------------------
  function pipSupported() { return 'documentPictureInPicture' in window; }
  function pipFirst(fn) {
    if (!PIP.win) return false;
    PIP.after = fn;
    closePip();
    return true;
  }
  function togglePip() { if (PIP.win) closePip(); else openPip(); }
  function closePip() { try { if (PIP.win) PIP.win.close(); } catch { onPipClosed(); } }
  function fitPip() {
    if (!PIP.win) return;
    const natW = ro.offsetWidth, natH = ro.offsetHeight;
    if (!natW || !natH) return;
    const z = Math.round(clamp(Math.min((PIP.win.innerWidth - 12) / natW, (PIP.win.innerHeight - 12) / natH), 0.4, 3) * 100) / 100;
    if (Math.abs(Number(ro.style.zoom || 1) - z) >= 0.01) ro.style.zoom = String(z);
  }
  async function openPip() {
    if (PIP.win || PIP.busy || !pipSupported()) return;
    PIP.busy = true;
    try {
      if (S.sheet) toggleSheet(false);
      if (!summary.hidden) closeSummary();
      const r = ro.getBoundingClientRect();
      const win = await window.documentPictureInPicture.requestWindow({
        width: Math.max(280, Math.ceil(r.width) + 24),
        height: Math.max(110, Math.ceil(r.height) + 24)
      });
      PIP.win = win;
      const d = win.document;
      d.title = 'GrinWatt';
      const base = d.createElement('style');
      base.textContent = 'html,body{margin:0;height:100%;overflow:hidden;background:#0f1115}body{display:flex;align-items:center;justify-content:center}';
      d.head.append(base);
      S.hidden = false;
      host.style.cssText = 'position:relative;display:block;visibility:visible;';
      d.body.append(host);
      if (CSS_TEXT) {
        const sh = new win.CSSStyleSheet();
        sh.replaceSync(CSS_TEXT);
        root.adoptedStyleSheets = [sh];
      }
      ro.classList.add('in-pip');
      d.addEventListener('keydown', onKey, true);
      d.addEventListener('mousemove', onMouseMove, { passive: true, capture: true });
      win.addEventListener('resize', fitPip);
      win.addEventListener('pagehide', onPipClosed, { once: true });
      fitPip();
      render();
      const bytes = await getFontBytes();
      if (bytes && PIP.win === win) {
        const face = new win.FontFace('Rodillo Archivo', bytes, { weight: '100 900', stretch: '62% 125%' });
        await face.load();
        d.fonts.add(face);
        fitPip();
      }
    } catch (err) {
      console.warn('[GrinWatt] ventana flotante:', err);
      setStatus('No se ha podido abrir la ventana flotante. Necesita Chrome 116 o posterior.', 'error');
    } finally {
      PIP.busy = false;
    }
  }
  function onPipClosed() {
    if (!PIP.win) return;
    const win = PIP.win;
    PIP.win = null;
    try { win.document.removeEventListener('keydown', onKey, true); } catch { /* ya cerrada */ }
    ro.classList.remove('in-pip');
    host.style.cssText = 'position:fixed;z-index:2147483647;top:80px;left:0;display:block;visibility:visible;';
    mount();
    if (MAIN_SHEET) root.adoptedStyleSheets = [MAIN_SHEET];
    applyPrefs();
    render();
    const after = PIP.after;
    PIP.after = null;
    if (after) setTimeout(after, 60);
  }

  // ---------------------------------------------------------------------------
  // Garmin Connect
  // ---------------------------------------------------------------------------
  const GARMIN_TEXT = {
    opening: 'Garmin Connect: abriendo la importación en otra pestaña…',
    sent: 'Garmin Connect: archivo enviado; revisa su pestaña.',
    ready: 'Garmin Connect: pulsa «Importar» en su pestaña para terminar.',
    fail: 'Garmin Connect: no he podido ponerlo solo; arrastra el archivo de Descargas en su pestaña.'
  };
  async function sendToGarmin() {
    SUM.garmin = 'opening';
    await stravaMsg({ type: 'garmin-upload', fitB64: toBase64(S.lastFit), fileName: S.lastName });
    if (!summary.hidden) buildSummary();
  }
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.ro_garmin_result || !changes.ro_garmin_result.newValue) return;
      SUM.garmin = changes.ro_garmin_result.newValue.state;
      if (!summary.hidden && SUM.saved) buildSummary();
    });
  } catch { /* extensión recargada */ }

  // ---------------------------------------------------------------------------
  // Reloj
  // ---------------------------------------------------------------------------
  // ---------------------------------------------------------------------------
  // Velocidad calculada: potencia, peso y pendiente real de la ruta
  // ---------------------------------------------------------------------------
  const PHYS = { v: 0, at: 0 };
  function physicsStep(now) {
    const dtAll = PHYS.at ? Math.min(2, (now - PHYS.at) / 1000) : 0;
    PHYS.at = now;
    if (dtAll <= 0) return;
    const m = (S.prefs.weight || 75) + 9, g = 9.80665, crr = 0.004, k = 0.5 * 1.225 * 0.32;
    const grade = R.ele ? clamp((R.gradeNow || 0) / 100, -0.25, 0.25) : 0;
    const th = Math.atan(grade);
    const fGrav = m * g * (Math.sin(th) + crr * Math.cos(th));
    const p = Math.max(0, S.power);
    let v = PHYS.v;
    for (let t = 0; t < dtAll - 1e-6; t += 0.1) {
      const dt = Math.min(0.1, dtAll - t);
      const drive = p / Math.max(v, 1);
      const resist = fGrav + k * v * v;
      v = clamp(v + ((drive - resist) / m) * dt, 0, 25);
      if (p === 0 && v < 0.3 && fGrav >= 0) v = 0;
    }
    PHYS.v = v;
  }
  function updateSpeed(now) {
    if (now - Math.max(T.lastData, P.state === 'on' ? P.lastData : 0) > 3000) { T.speed = 0; PHYS.v = 0; PHYS.at = now; S.speed = 0; return; }
    physicsStep(now);
    S.speed = S.prefs.speedModel === 'trainer' ? T.speed : PHYS.v * 3.6;
  }

  // Si la pestaña de YouTube queda oculta (ventana flotante y otra app delante), Chrome frena
  // los temporizadores; las notificaciones Bluetooth siguen llegando y empujan el reloj.
  let lastTickAt = 0;
  function nudgeTick(now) { if (now - lastTickAt > 1100) tick(); }
  function tick() {
    const now = Date.now();
    lastTickAt = now;
    updateRoute();
    if (now - Math.max(T.lastData, P.state === 'on' ? P.lastData : 0) > 3000) { S.power = 0; S.cadence = 0; S.powerBuf = []; }
    // Si el potenciómetro deja de enviar, la cadencia vuelve a ser la del rodillo
    if (P.cadAt && now - P.cadAt > 3000 && now - T.cadAt > 3000) S.cadence = 0;
    updatePowerMatch(now);
    updateSpeed(now);
    if (now - H.lastData > 5000) S.hr = 0;
    autoPause(now);
    if (S.rec === 'recording') {
      // Si el Mac se ha dormido o la pestaña estuvo congelada más de un minuto, no se rellena el hueco.
      if (now - S.nextSample > 60000) S.nextSample = now;
      while (S.nextSample <= now) {
        S.distance += S.speed / 3.6;
        const p = Math.round(S.power);
        S.sumPower += p;
        const wseg = WO.segs && !WO.done ? WO.segs[segIndex(WO.elapsed)] : null;
        const target = wseg && !wseg.free ? Math.round(segWatts(wseg, WO.elapsed)) : 0;
        if (R.ele) { R.progress += S.speed / 3.6; checkRouteLap(); }
        const alt = R.ele && R.eleNow !== null ? Math.round(R.eleNow * 10) / 10 : null;
        const rpos = R.ele && R.lat ? Math.round(Math.min(R.pos, R.len)) : null;
        S.samples.push([S.nextSample, p, Math.round(S.cadence), Math.round(S.speed * 100) / 100, S.hr, Math.round(S.distance * 10) / 10, target, alt, rpos]);
        liveRecords(S.nextSample, p);

        const totalKj = S.sumPower / 1000;
        if (S.prefs.water === 'kj250') {
          if (totalKj - S.lastWaterKj >= 250) {
            S.lastWaterKj = totalKj;
            showWater(`Hora de beber (${Math.round(totalKj)} kJ)`);
          }
        } else if (typeof S.prefs.water === 'number' && S.prefs.water > 0 && S.samples.length % (S.prefs.water * 60) === 0) {
          showWater('Hora de beber agua');
        }

        S.nextSample += 1000;
        if (WO.segs && !WO.done) {
          WO.elapsed += 1;
          for (const ev of WO.events) if (ev.t === WO.elapsed) showWoMsg(ev.msg);
          if (WO.elapsed >= WO.total) {
            // Entreno sin fin: el último bloque se alarga otra media hora en vez de acabar
            const last = WO.segs[WO.segs.length - 1];
            if (last.inf) { last.dur += 1800; WO.total += 1800; renderProfile(); } else workoutDone();
          }
        }
      }
      if (now - S.lastSave > 15000) { saveSession(); saveRoute(); }
    }
    updateErg(now);
    workoutAlerts(now);
    routeVoice();
    syncVideo(now);
    // Controles ocultos a los 4 s sin mover el ratón, salvo con los ajustes o el resumen abiertos
    // o con el ratón encima del panel.
    ro.classList.toggle('calm', !!S.prefs.autohide && !S.sheet && !S.menu && guide.hidden && summary.hidden && now - lastMove > 4000 && !ro.matches(':hover'));
    if (!host.isConnected) mount();
    render();
  }

  // ---------------------------------------------------------------------------
  // Menú «Más» (v0.21): lo que antes eran iconos sueltos, ahora con nombre.
  // ---------------------------------------------------------------------------
  function menuItem(ic, label, fn) {
    return h('button', { type: 'button', class: 'gw-menu-item', role: 'menuitem', onclick: () => { closeMenu(); fn(); } }, icon(ic), h('span', {}, label));
  }
  function toggleMenu(anchor) { if (S.menu) closeMenu(); else openMenu(anchor); }
  function openMenu(anchor) {
    if (pipFirst(() => openMenu(el.menuBtn))) return;
    if (S.sheet) toggleSheet(false);
    const items = [];
    if (S.rec === 'recording') items.push(menuItem('lap', 'Marcar una vuelta', () => markLap()));
    if (pipSupported()) items.push(menuItem('pip', 'Ventana flotante (el panel encima de todo)', () => togglePip()));
    items.push(menuItem('workout', WO.segs ? 'Cambiar de entreno' : 'Elegir un entreno', () => openLibrary()));
    items.push(menuItem('route', R.ele ? 'Cambiar de ruta' : 'Elegir una ruta', () => openRouteLibrary()));
    items.push(menuItem('mountain', 'Cargar un archivo (.gpx, .zwo, .erg)', () => el.file.click()));
    items.push(menuItem('bike', 'Rodillo y pulsómetro', () => toggleSheet(true, 'dev')));
    items.push(menuItem('list', 'Historial de sesiones', () => openHistory()));
    items.push(menuItem('check', 'Guía de inicio', () => openGuide('connect')));
    menu.replaceChildren(...items);
    menu.hidden = false;
    S.menu = true;
    el.menuBtn.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => positionMenu(anchor));
  }
  function positionMenu(anchor) {
    if (!S.menu) return;
    const hr = host.getBoundingClientRect();
    let ar = anchor.getBoundingClientRect();
    if (!ar.width) ar = el.calmMenu.getBoundingClientRect();
    const mw = menu.offsetWidth, mh = menu.offsetHeight, W = window.innerWidth, H = window.innerHeight;
    const x = clamp(ar.right - mw, MARGIN, Math.max(MARGIN, W - mw - MARGIN));
    let y = ar.bottom + 8;
    if (y + mh > H - MARGIN) y = Math.max(MARGIN, ar.top - 8 - mh);
    menu.style.left = `${Math.round(x - hr.left)}px`;
    menu.style.top = `${Math.round(y - hr.top)}px`;
    const first = menu.querySelector('button');
    if (first) first.focus({ preventScroll: true });
  }
  function closeMenu() {
    if (!S.menu) return;
    menu.hidden = true;
    S.menu = false;
    el.menuBtn.setAttribute('aria-expanded', 'false');
  }

  // ---------------------------------------------------------------------------
  // Guía de inicio (v0.21). Sale al abrir YouTube, antes de entrenar. La primera vez:
  // bienvenida y tu perfil (peso, FTP, pulso, Strava y Garmin). Siempre: conectar el rodillo
  // y el pulsómetro, elegir modo (libre, entreno, ruta o entreno + ruta) y prepararlo.
  // Pensada para quien no es muy amigo de la tecnología: textos grandes, botones con nombre
  // y siempre una salida («Ir al panel», «Saltar»).
  // ---------------------------------------------------------------------------
  const G = { step: 'welcome', first: false, wo: false, rt: false, woPick: null, rtPick: null, woCat: 'todos', rtCat: 'todas', control: 'erg', strava: false, sig: '', shown: '', wasAuto: false, autoDone: false, live: [] };
  const G_STEPS = ['Tu perfil', 'Conectar', 'Elegir modo', 'Preparar'];

  const gBtn = (label, onclick, kind = 'primary') => h('button', { type: 'button', class: `gbtn ${kind}`, onclick }, label);
  const gLink = (label, onclick) => h('button', { type: 'button', class: 'glink', onclick }, label);
  const gTag = (text) => h('span', { class: 'g-tag' }, text);
  const gState = (text, kind = '') => h('span', { class: `g-state ${kind}` }, h('i'), text);

  function gProgress(idx) {
    return h('div', { class: 'g-prog', 'aria-label': `Paso ${idx} de 4` }, G_STEPS.map((label, i) =>
      h('button', { type: 'button', class: `g-step${i < idx ? ' done' : ''}${i === idx - 1 ? ' now' : ''}`, disabled: i >= idx - 1, title: i < idx - 1 ? `Volver a «${label}»` : null,
        onclick: () => goGuide(['profile', 'connect', 'mode', G.wo ? 'workout' : 'route'][i]) }, h('i'), h('span', {}, `${i + 1}. ${label}`))));
  }
  function gCard(idx, title, sub, ...body) {
    return h('div', { class: 'g-card', onscroll: (e) => markMoreBelow(e.currentTarget) },
      h('div', { class: 'g-top' }, logoSvg(true, 'g-logo'), iconBtn('close', 'Cerrar la guía e ir al panel', () => closeGuide(false), 'icon-btn g-x')),
      idx ? gProgress(idx) : null,
      h('div', { class: 'g-text' }, h('h2', { class: 'g-title' }, title), sub ? h('p', { class: 'g-sub' }, sub) : null),
      ...body);
  }
  function gFoot({ label, onclick, disabled, back, note, link }) {
    const main = gBtn(label, onclick, 'primary');
    main.disabled = !!disabled;
    return h('div', { class: 'g-foot' },
      note ? h('p', { class: 'g-note' }, note) : null,
      h('div', { class: 'g-btns' }, back ? gBtn('Atrás', back, 'secondary') : null, main),
      link ? gLink(link[0], link[1]) : null);
  }

  // 0 · Bienvenida
  function gWelcome() {
    const items = [['Tu perfil', 'Peso, FTP y dónde guardar tus salidas.'], ['Conectar', 'El rodillo y, si tienes, el pulsómetro.'], ['Elegir cómo entrenar', 'Libre, un entreno, una ruta o los dos.'], ['¡A pedalear!', 'Los datos aparecen encima del vídeo.']];
    return gCard(0, 'Bienvenido a GrinWatt', 'Vamos a dejarlo todo listo en cuatro pasos. Se tarda unos dos minutos y solo hay que hacerlo una vez.',
      h('ol', { class: 'g-steps' }, items.map(([t, d], i) => h('li', { class: 'g-box g-row' }, h('span', { class: 'g-num' }, String(i + 1)), h('span', { class: 'g-row-txt' }, h('b', {}, t), h('span', {}, d))))),
      gFoot({ label: 'Empezar', onclick: () => goGuide('profile'), link: ['Ya sé usarlo, ir directo al panel', () => closeGuide(false)] }));
  }

  // 1 · Tu perfil: datos, con botones − y + grandes (sin tener que escribir)
  // El valor se puede escribir a mano o cambiar con − y +.
  function gStepper(name, value, unit, help, optional, dec, inc, set) {
    const inp = h('input', { type: 'text', inputmode: 'decimal', class: `g-big${value === '—' ? ' empty' : ''}`, value: value === '—' ? '' : value, placeholder: '—', 'aria-label': name, size: '4' });
    const commit = () => {
      const raw = inp.value.trim().replace(',', '.');
      if (raw === '') { if (optional) set(0); else renderGuide(true); return; }
      const v = Number(raw);
      if (isFinite(v) && v > 0) set(v); else renderGuide(true);
    };
    inp.addEventListener('change', commit);
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') inp.blur(); });
    inp.addEventListener('focus', () => inp.select());
    return h('div', { class: 'g-box' },
      h('div', { class: 'g-label' }, h('b', {}, name), optional ? gTag('Opcional') : null),
      h('div', { class: 'g-stepper' },
        h('button', { type: 'button', class: 'g-round', title: `Bajar ${name.toLowerCase()}`, 'aria-label': `Bajar ${name.toLowerCase()}`, onclick: dec }, icon('minus')),
        h('div', { class: 'g-val' }, inp, h('span', { class: 'g-unit' }, unit)),
        h('button', { type: 'button', class: 'g-round', title: `Subir ${name.toLowerCase()}`, 'aria-label': `Subir ${name.toLowerCase()}`, onclick: inc }, icon('plus'))),
      h('p', { class: 'g-help' }, help));
  }
  function gSetWeight(v) { S.prefs.weight = clamp(Math.round(v * 2) / 2, 35, 160); savePrefs(); refreshers.forEach((f) => f()); renderGuide(true); }
  function gSetLthr(v) { S.prefs.lthr = v < 100 ? 0 : clamp(Math.round(v), 100, 210); savePrefs(); refreshers.forEach((f) => f()); render(); renderGuide(true); }
  function gSetFtp(v) { setFtp(clamp(Math.round(v), 50, 600)); renderGuide(true); }
  function gProfile() {
    const w = S.prefs.weight || 75, lt = S.prefs.lthr || 0;
    return gCard(1, 'Tus datos', 'Sirven para calcular tus zonas, los W/kg y la velocidad en las rutas. Si no sabes alguno, déjalo como está.',
      h('div', { class: 'g-stack' },
        gStepper('Peso', comma(w, w % 1 ? 1 : 0), 'kg', 'Tu peso con ropa de ciclismo, más o menos. Puedes escribirlo o usar − y +.', false, () => gSetWeight(w - 1), () => gSetWeight(w + 1), gSetWeight),
        gStepper('FTP', String(S.ftp), 'W', 'Los vatios que aguantas durante una hora. Si no lo sabes, déjalo así: lo puedes cambiar en Ajustes.', false, () => gSetFtp(S.ftp - 5), () => gSetFtp(S.ftp + 5), gSetFtp),
        gStepper('Pulso umbral', lt ? String(lt) : '—', 'ppm', 'Para ver tus zonas de pulso. Si no lo sabes, déjalo vacío.', true, () => gSetLthr(lt ? lt - 1 : 0), () => gSetLthr(lt ? lt + 1 : 150), gSetLthr)),
      gFoot({ label: 'Siguiente', onclick: () => goGuide('accounts'), back: () => goGuide('welcome'), link: ['Saltar, usar estos valores', () => goGuide('accounts')] }));
  }

  // 1 · Tu perfil: dónde guardar las salidas
  function gAccounts() {
    let strava;
    if (STV.connected) strava = [gState(`Conectada${STV.athlete ? ` como ${STV.athlete}` : ''}`, 'ok')];
    else if (G.strava) strava = [el.stvBox];
    else {
      strava = [h('p', { class: 'g-help' }, 'Gratis: al terminar descargas el archivo y lo subes tú en Strava con un botón del resumen. No hace falta configurar nada.'),
        h('p', { class: 'g-help' }, 'Para que se suba sola, Strava exige desde junio de 2026 una suscripción de pago. Si la tienes, conéctala ahora: se tarda unos tres minutos.'),
        gBtn('Tengo Strava de pago: conectar', () => { G.strava = true; renderStravaSettings(); renderGuide(true); }, 'secondary block')];
    }
    const plat = PLATFORMS[S.prefs.platform] || PLATFORMS.none;
    return gCard(1, '¿Dónde guardamos tus salidas?', 'Al terminar, GrinWatt guarda la actividad en tu ordenador y te ayuda a subirla. Puedes configurarlo ahora o más tarde en Ajustes.',
      h('div', { class: 'g-stack' },
        h('div', { class: 'g-box' }, h('div', { class: 'g-label' }, h('b', {}, 'Strava')), h('p', { class: 'g-help' }, 'Sube la salida con su mapa y tus datos.'), ...strava),
        h('div', { class: 'g-box' }, h('div', { class: 'g-label' }, h('b', {}, '¿Usas otra plataforma?'), plat.beta ? gTag('En pruebas') : null),
          h('p', { class: 'g-help' }, 'Garmin, Wahoo, TrainingPeaks, COROS… Elige la tuya y, al guardar, te decimos cómo subirla.'),
          h('div', { class: 'voice-pick g-plat' }, platformSelect(() => { savePrefs(); refreshers.forEach((f) => f()); renderGuide(true); }, false)),
          plat.blurb ? h('p', { class: 'g-help' }, plat.blurb) : null)),
      gFoot({ label: 'Siguiente: conectar el rodillo', onclick: () => goGuide('connect'), back: () => goGuide('profile'), link: ['Ahora no', () => goGuide('connect')] }));
  }

  // 2 · Conectar: rodillo, pulsómetro y potenciómetro, con su estado bien claro
  // Textos de cada aparato en la guía
  const G_DEV = {
    T: {
      fn: () => connectTrainer, ic: 'bike', title: 'Rodillo inteligente', kind: 'Rodillo', sub: 'Potencia, cadencia, velocidad y ERG',
      pick: 'tu rodillo', other: 'Usar otro rodillo', find: 'Buscar rodillo', last: 'Es el de la última vez. Pedalea un poco para despertarlo.',
      off: 'Enciéndelo y pedalea unos segundos para despertarlo. Después pulsa «Buscar rodillo».',
      notFound: 'Si no sale en la lista, pedalea para despertarlo y cierra Zwift o la app del fabricante.',
      errT: 'No hemos podido conectar tu rodillo',
      tips: ['Pedalea unos segundos: muchos rodillos se duermen.', 'Cierra Zwift o la app de Wahoo: pueden tenerlo ocupado.', 'Comprueba que el Bluetooth del ordenador está activado.']
    },
    H: {
      fn: () => connectHrm, ic: 'heartO', title: 'Pulsómetro', kind: 'Banda de pulso', sub: 'Banda de pulso por Bluetooth', optional: true,
      pick: 'tu banda', other: 'Usar otra banda', find: 'Buscar pulsómetro', last: 'Es la de la última vez. Póntela para que empiece a emitir.',
      off: 'Póntelo y humedece los electrodos para que empiece a emitir.',
      notFound: 'Si no sale en la lista, humedece los electrodos y póntela: así empieza a emitir.',
      errT: 'No hemos podido conectar tu pulsómetro',
      tips: ['Póntela y humedece los electrodos.', 'Cierra otras apps que la usen (Zwift, Garmin…).', 'Comprueba que el Bluetooth del ordenador está activado.']
    },
    P: {
      fn: () => connectPm, ic: 'bolt', title: 'Potenciómetro', kind: 'Potenciómetro', sub: 'Pedales o biela: vatios más precisos', optional: true,
      pick: 'tus pedales o tu biela (no el rodillo)', other: 'Usar otro potenciómetro', find: 'Buscar potenciómetro', last: 'Es el de la última vez. Pedalea un poco para despertarlo.',
      off: '¿Tienes pedales o biela con potenciómetro (Favero Assioma, Garmin Rally, Stages…)? Si lo conectas, sus vatios mandan y en ERG el rodillo se ajusta a ellos. Pedalea para despertarlo.',
      notFound: 'Si no sale en la lista, pedalea unos segundos para despertarlo y cierra otras apps que lo usen.',
      errT: 'No hemos podido conectar tu potenciómetro',
      tips: ['Pedalea unos segundos: los pedales se duermen al no moverse.', 'Cierra otras apps que lo usen (Zwift, Garmin Connect, la app de Favero…).', 'Comprueba que el Bluetooth del ordenador está activado.']
    }
  };
  function gDev(dev) {
    const isT = dev === T;
    const tx = G_DEV[dev === T ? 'T' : dev === H ? 'H' : 'P'];
    const connectFn = tx.fn();
    const name = dev.device && dev.device.name;
    let st, cls = '', body;
    if (dev.state === 'on') {
      st = gState('Conectado', 'ok'); cls = 'ok';
      const live = h('p', { class: 'g-live' });
      G.live.push([live, dev]);
      body = [live, h('div', { class: 'g-acts' }, gBtn('Cambiar', () => { disconnectDevice(dev); connectFn(true); }, 'secondary'))];
    } else if (dev.choosing) {
      st = gState('Buscando…', 'warn'); cls = 'warn';
      body = [h('div', { class: 'g-hint' }, icon('arrowUL', 'ic g-arrow'), h('span', {}, `Chrome ha abierto una ventana arriba a la izquierda. Elige ${tx.pick} en la lista y pulsa «Vincular».`)),
        h('p', { class: 'g-help' }, tx.notFound)];
    } else if (dev.state === 'busy') {
      st = gState(dev.auto ? 'Reconectando…' : 'Conectando…', 'warn'); cls = 'warn';
      body = [h('p', { class: 'g-help' }, 'Un momento…')];
    } else if (dev.auto) {
      st = gState('Reconectando…', 'warn');
      body = [h('p', { class: 'g-help' }, tx.last),
        h('div', { class: 'g-acts' }, gBtn(tx.other, () => connectFn(true), 'secondary'))];
    } else if (dev.err) {
      st = gState('No conectado', 'err'); cls = 'err';
      body = [h('b', { class: 'g-errt' }, tx.errT),
        h('ol', { class: 'g-checks' }, tx.tips.map((t, i) => h('li', {}, h('span', {}, String(i + 1)), h('span', {}, t)))),
        gBtn('Reintentar', () => connectFn(), isT ? 'primary block' : 'secondary block')];
    } else {
      st = gState('Sin conectar');
      body = [h('p', { class: 'g-help' }, tx.off),
        gBtn(tx.find, () => connectFn(), isT ? 'primary block' : 'secondary block')];
    }
    return h('div', { class: `g-box g-dev ${cls}` },
      h('div', { class: 'g-dev-top' },
        h('span', { class: 'g-ic' }, icon(tx.ic)),
        h('span', { class: 'g-dev-name' },
          h('span', { class: 'g-label' }, h('b', {}, dev.state === 'on' && name ? name : tx.title), tx.optional ? gTag('Opcional') : null),
          h('span', { class: 'g-small' }, dev.state === 'on' ? tx.kind : tx.sub)),
        st),
      ...body);
  }
  function gConnect() {
    const tOn = T.state === 'on', hOn = H.state === 'on';
    let title = 'Conecta tu rodillo';
    let sub = 'GrinWatt necesita el rodillo para leer tus vatios y controlar la resistencia. El pulsómetro y el potenciómetro son opcionales.';
    if (tOn && hOn) { title = 'Todo listo'; sub = 'Rodillo y pulsómetro conectados.'; }
    else if (tOn) { title = '¡Rodillo conectado!'; sub = 'Ya leemos tus vatios. Si quieres ver el pulso, conecta también el pulsómetro.'; }
    else if (T.auto || H.auto) { title = 'Hola de nuevo'; sub = 'Estamos conectando los aparatos de la última vez. Pedalea un poco para despertar el rodillo.'; }
    G.live = [];
    const note = tOn ? (hOn ? null : 'Puedes conectar el pulsómetro más tarde desde Ajustes.')
      : T.auto ? 'Cuando el rodillo conecte pasamos solos al siguiente paso.' : 'Conecta el rodillo para continuar.';
    return gCard(2, title, sub,
      h('div', { class: 'g-stack' }, gDev(T), gDev(H), gDev(P)),
      gFoot({ label: 'Continuar', onclick: () => goGuide('mode'), disabled: !tOn, back: () => goGuide(G.first ? 'accounts' : 'profile'), note,
        link: tOn ? null : ['Seguir sin rodillo', () => goGuide('mode')] }));
  }

  // 3 · Elegir modo: libre, o entreno y/o ruta
  function gOption(ic, title, desc, on, multi, onclick) {
    return h('button', { type: 'button', class: `g-box g-opt${on ? ' on' : ''}`, role: multi ? 'checkbox' : 'radio', 'aria-checked': String(on), onclick },
      h('span', { class: 'g-ic' }, icon(ic)),
      h('span', { class: 'g-row-txt' }, h('b', {}, title), h('span', {}, desc)),
      h('span', { class: multi ? 'g-check' : 'g-radio' }, multi ? icon('check') : null));
  }
  function gMode() {
    const libre = !G.wo && !G.rt;
    const label = libre ? 'Empezar a pedalear' : G.wo ? 'Elegir entreno' : 'Elegir ruta';
    return gCard(3, '¿Cómo quieres entrenar hoy?', 'Entreno y ruta se pueden combinar: el entreno pone los vatios y la ruta, el paisaje y la pendiente.',
      h('div', { class: 'g-stack tight' },
        gOption('bike', 'Libre', 'Pedaleas a tu ritmo, sin entreno ni ruta. El rodillo se queda en llano.', libre, false, () => { G.wo = false; G.rt = false; renderGuide(true); }),
        h('div', { class: 'g-sep' }, h('span', {}, 'o elige entreno, ruta o los dos')),
        gOption('workout', 'Entreno', 'El rodillo pone los vatios de cada intervalo en modo ERG.', G.wo, true, () => { G.wo = !G.wo; renderGuide(true); }),
        gOption('route', 'Ruta', 'El rodillo simula la pendiente de una ruta real.', G.rt, true, () => { G.rt = !G.rt; renderGuide(true); })),
      gFoot({ label, onclick: () => (libre ? finishGuide() : goGuide(G.wo ? 'workout' : 'route')), back: () => goGuide('connect') }));
  }

  // 4 · Preparar: elegir el entreno y/o la ruta
  function gChips(cats, cur, set) {
    return h('div', { class: 'g-chips' }, cats.map(([id, label]) => h('button', { type: 'button', 'aria-pressed': String(cur === id), onclick: () => { set(id); renderGuide(true, true); } }, label)));
  }
  function gPickRow(name, meta, vis, on, onclick) {
    return h('button', { type: 'button', class: `g-box g-pick${on ? ' on' : ''}`, role: 'radio', 'aria-checked': String(on), title: name, onclick },
      h('span', { class: 'g-row-txt' }, h('b', {}, name), h('span', {}, meta)), vis, h('span', { class: 'g-radio' }));
  }
  function gWoItems() {
    const presets = (globalThis.RO_PRESETS || []).map((p) => ({ name: p.name, cat: p.cat, segs: presetSegs(p.segs), events: p.events || [] }));
    const mine = LIB.mine.map((w) => ({ name: w.name, cat: 'mios', segs: w.segs, events: w.events }));
    return G.woCat === 'todos' ? [...mine, ...presets] : G.woCat === 'mios' ? mine : presets.filter((p) => p.cat === G.woCat);
  }
  function gWorkout() {
    const items = gWoItems();
    if (!G.woPick && items.length) G.woPick = items[0];
    const cats = LIB_CATS.filter(([id]) => id === 'todos' || id === 'mios' || (globalThis.RO_PRESETS || []).some((p) => p.cat === id));
    const list = items.map((w) => {
      const total = w.segs.reduce((a, x) => a + x.dur, 0);
      const inf = w.segs.some((x) => x.inf);
      const meta = inf ? `Sin fin · ${workoutTSS(w.segs, S.ftp) * 2} TSS por hora` : `${fmtDurHuman(total)}${w.segs.every((x) => x.free) ? ' · libre' : ` · ${workoutTSS(w.segs, S.ftp)} TSS`}`;
      return gPickRow(w.name, meta, miniProfile(w.segs), !!G.woPick && G.woPick.name === w.name, () => { G.woPick = w; renderGuide(true, true); });
    });
    return gCard(4, G.rt ? 'Elige el entreno' : 'Elige un entreno', `${G.rt ? '1 de 2 · Después eliges la ruta. ' : ''}Calculado con tu FTP de ${S.ftp} W.`,
      gChips(cats, G.woCat, (id) => { G.woCat = id; }),
      h('div', { class: 'g-list' }, list.length ? list : h('p', { class: 'g-help' }, G.woCat === 'mios' ? 'Aquí aparecen los entrenos que cargas desde archivo.' : 'No hay entrenos aquí.')),
      h('div', { class: 'g-links' }, gLink('Ver la biblioteca completa', () => { closeGuide(false); openLibrary(); }), gLink('Cargar desde archivo', () => el.file.click())),
      gFoot({ label: G.rt ? 'Siguiente: elegir ruta' : 'Empezar', onclick: () => (G.rt ? goGuide('route') : finishGuide()), disabled: !G.woPick, back: () => goGuide('mode'),
        link: G.rt ? ['Saltar el entreno', () => { G.wo = false; goGuide('route'); }] : ['Saltar y pedalear libre', () => { G.wo = false; G.rt = false; finishGuide(); }] }));
  }
  function gRtItems() {
    const catOrder = (c) => { const i = RTLIB_CATS.findIndex(([id]) => id === c); return i < 0 ? 99 : i; };
    const presets = (globalThis.RO_ROUTES || []).slice().sort((a, b) => (catOrder(a.cat) - catOrder(b.cat)) || ((a.rank || 0) - (b.rank || 0)) || (a.gain - b.gain));
    const mine = RTLIB.mine.map((r) => ({ ...r, cat: 'mias' }));
    const id = G.rtCat;
    return id === 'todas' ? [...mine, ...presets] : id === 'mias' ? mine : id === 'circuitos' ? [...mine, ...presets].filter(isLoopRoute) : presets.filter((p) => p.cat === id);
  }
  function gRoute() {
    const items = gRtItems();
    if (!G.rtPick && items.length) G.rtPick = items[0];
    const all = [...RTLIB.mine, ...(globalThis.RO_ROUTES || [])];
    const cats = RTLIB_CATS.filter(([id]) => id === 'todas' || id === 'mias' || (id === 'circuitos' ? all.some(isLoopRoute) : all.some((r) => r.cat === id)));
    const list = items.map((r) => gPickRow(r.name, `${comma(r.len / 1000, 1)} km · +${r.gain} m${isLoopRoute(r) ? ' · circuito' : ''}`,
      h('span', { class: 'g-ele' }, miniEleSvg(r.ele)), !!G.rtPick && G.rtPick.name === r.name, () => { G.rtPick = r; renderGuide(true, true); }));
    const combo = G.wo && !!G.woPick;
    const chosen = combo ? h('div', { class: 'g-box g-chosen' },
      h('span', { class: 'g-ok' }, icon('check')),
      h('span', { class: 'g-row-txt' }, h('span', {}, 'Entreno'), h('b', {}, G.woPick.name)),
      gLink('Cambiar', () => goGuide('workout'))) : null;
    const ctl = combo ? h('div', { class: 'g-ctl' },
      h('b', {}, '¿Qué controla el rodillo?'),
      h('div', { class: 'g-seg' }, [['erg', 'ERG del entreno'], ['sim', 'Pendiente de la ruta']].map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(G.control === v), onclick: () => { G.control = v; renderGuide(true, true); } }, l))),
      h('p', { class: 'g-help' }, G.control === 'erg'
        ? 'El rodillo pone los vatios del entreno y la ruta avanza según tu velocidad. Puedes cambiarlo en el panel.'
        : 'El rodillo sigue la pendiente de la ruta y el entreno solo te marca los vatios. Puedes cambiarlo en el panel.')) : null;
    return gCard(4, combo ? 'Ahora, la ruta' : 'Elige una ruta', combo ? '2 de 2 · La ruta se recorre mientras haces el entreno.' : 'El rodillo cambiará la resistencia según la pendiente.',
      chosen,
      gChips(cats, G.rtCat, (id) => { G.rtCat = id; }),
      h('div', { class: 'g-list' }, list.length ? list : h('p', { class: 'g-help' }, G.rtCat === 'mias' ? 'Aquí aparecen las rutas .gpx que cargues.' : 'No hay rutas aquí.')),
      h('div', { class: 'g-links' }, gLink('Ver la biblioteca completa', () => { closeGuide(false); openRouteLibrary(); }), gLink('Cargar .gpx', () => el.file.click())),
      ctl,
      gFoot({ label: 'Empezar', onclick: () => finishGuide(), disabled: !G.rtPick, back: () => goGuide(G.wo ? 'workout' : 'mode'),
        link: combo ? ['Saltar la ruta', () => { G.rt = false; finishGuide(); }] : ['Saltar y pedalear libre', () => { G.wo = false; G.rt = false; finishGuide(); }] }));
  }

  // Pinta la guía solo cuando cambia algo que se ve (estado de los aparatos, paso…); los datos en
  // vivo se actualizan sin rehacerla. keepScroll conserva el desplazamiento al elegir de una lista.
  function guideSig() {
    const d = (x) => `${x.state}${x.choosing ? 'c' : ''}${x.auto ? 'a' : ''}${x.err ? 'e' : ''}${x.device ? x.device.name : ''}`;
    return [G.step, d(T), d(H), d(P), STV.connected, STV.athlete, G.strava].join('|');
  }
  function renderGuide(force = false, keepScroll = false) {
    if (guide.hidden) return;
    if (T.auto) G.wasAuto = true;
    if (G.step === 'connect' && G.wasAuto && T.state === 'on' && !G.autoDone) {
      G.autoDone = true;
      setTimeout(() => { if (!guide.hidden && G.step === 'connect' && T.state === 'on') goGuide('mode'); }, 1500);
    }
    const sig = guideSig();
    if (force || sig !== G.sig) {
      G.sig = sig;
      const same = G.shown === G.step;
      const oldCard = guide.querySelector('.g-card'), oldList = guide.querySelector('.g-list');
      const cardTop = oldCard && same ? oldCard.scrollTop : 0, listTop = oldList && same ? oldList.scrollTop : 0;
      if (G.splash) {
        if (!guide.querySelector('.g-splash')) guide.replaceChildren(gSplash());
        return;
      }
      const build = { welcome: gWelcome, profile: gProfile, accounts: gAccounts, connect: gConnect, mode: gMode, workout: gWorkout, route: gRoute }[G.step] || gConnect;
      const card = build();
      guide.replaceChildren(card);
      G.shown = G.step;
      requestAnimationFrame(() => markMoreBelow(card));
      if (same || keepScroll) {
        card.scrollTop = cardTop;
        const nl = card.querySelector('.g-list');
        if (nl) nl.scrollTop = listTop;
      }
    }
    for (const [node, dev] of G.live) {
      const t = dev === T ? `${pmLive(Date.now()) ? trainer3s() : power3s()} W · ${Math.round(S.cadence)} rpm · ${comma(S.speed, 1)} km/h`
        : dev === P ? `${power3s()} W · sus vatios mandan` : (S.hr ? `${S.hr} ppm` : 'Esperando pulso…');
      if (node.textContent !== t) node.textContent = t;
    }
  }
  // Si queda contenido debajo de los botones, se funde para que se note que hay más
  function markMoreBelow(card) {
    if (card) card.classList.toggle('more-below', card.scrollHeight - card.scrollTop - card.clientHeight > 4);
  }
  function restoreStv() { if (el.stvHome && el.stvBox.parentNode !== el.stvHome) el.stvHome.append(el.stvBox); }
  function goGuide(step) {
    if (G.step === 'accounts' && step !== 'accounts') { restoreStv(); G.strava = false; }
    G.step = step;
    if (step === 'workout') loadMine().then(() => renderGuide(true, true));
    if (step === 'route') loadMyRoutes().then(() => renderGuide(true, true));
    renderGuide(true);
  }
  function openGuide(step = 'connect') {
    if (pipFirst(() => openGuide(step))) return;
    if (S.sheet) toggleSheet(false);
    closeMenu();
    if (!summary.hidden) closeSummary();
    G.first = step === 'welcome';
    G.wasAuto = false; G.autoDone = false; G.strava = false; G.shown = '';
    G.wo = !!WO.segs; G.rt = !!R.ele;
    G.woPick = WO.segs ? { name: WO.name, segs: WO.segs.map(({ start, ...x }) => x), events: WO.events } : null;
    G.rtPick = R.ele ? { name: R.name, ele: R.ele, lat: R.lat, lon: R.lon, len: R.len, gain: R.gain, loop: R.loop } : null;
    G.control = WO.erg === false ? 'sim' : 'erg';
    G.step = step;
    // La primera vez, el logo aparece animado antes de la bienvenida (se salta con un clic o Esc).
    G.splash = step === 'welcome' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (G.splash) setTimeout(endSplash, 2300);
    guide.hidden = false;
    ro.classList.add('behind-guide');   // el panel de datos no se ve hasta acabar la guía
    renderGuide(true);
    Promise.all([loadMine(), loadMyRoutes()]).then(() => renderGuide(true, true));
  }
  function endSplash() {
    if (!G.splash) return;
    G.splash = false;
    renderGuide(true);
  }
  // Logo de entrada: el círculo amarillo crece, la cara aparece y las letras entran una a una.
  function gSplash() {
    const L = globalThis.GW_LOGO;
    const s = svgEl('svg', { viewBox: `0 0 ${L ? L.w : 72} ${L ? L.h : 72}`, class: 'g-splash-logo', role: 'img', 'aria-label': 'GrinWatt' });
    if (L) {
      s.append(svgEl('path', { d: L.circle, fill: L.yellow, class: 'sp-circle' }));
      const face = svgEl('g', { class: 'sp-face' });
      for (const d of L.face) face.append(svgEl('path', { d, fill: '#000' }));
      s.append(face);
      L.word.forEach((d, i) => { const w = svgEl('path', { d, fill: 'currentColor', class: 'sp-word' }); w.style.setProperty('--i', i); s.append(w); });
    }
    return h('div', { class: 'g-splash', onclick: endSplash }, s, h('p', { class: 'g-splash-tag' }, 'Tu rodillo, sobre YouTube'));
  }
  function closeGuide(done) {
    if (guide.hidden) return;
    G.splash = false;
    restoreStv();
    guide.hidden = true;
    ro.classList.remove('behind-guide');
    guide.replaceChildren();
    G.live = [];
    store.set({ ro_onboarded: true });
    onMouseMove();     // que el panel se vea entero, con sus botones
    render();
  }
  // Al terminar: carga lo elegido, quita lo que no, y deja «Grabar» resaltado unos segundos.
  function finishGuide() {
    const parts = [];
    if (G.wo && G.woPick) { useWorkout(G.woPick.name, G.woPick.segs, G.woPick.events); parts.push(`entreno «${G.woPick.name}»`); }
    else if (WO.segs) removeWorkout();
    if (G.rt && G.rtPick) { usePresetRoute(G.rtPick); parts.push(`ruta «${G.rtPick.name}»`); }
    else if (R.ele) removeRoute();
    if (WO.segs && R.ele) setErgMode(G.control === 'erg');
    closeGuide(true);
    S.nudgeUntil = Date.now() + 15000;
    setStatus(WO.segs ? `Listo: ${parts.join(' y ')}.` : `${parts.length ? `Listo: ${parts.join(' y ')}.` : 'Listo.'} Pulsa «Grabar» cuando empieces.`);
    render();
  }
  // Un archivo cargado desde la guía queda elegido en su lista.
  function guideAfterFile() {
    if (guide.hidden) return;
    if (G.step === 'workout' && WO.segs) {
      G.woPick = { name: WO.name, segs: WO.segs.map(({ start, ...x }) => x), events: WO.events };
      G.woCat = 'mios';
      loadMine().then(() => renderGuide(true));
    } else if (G.step === 'route' && R.ele) {
      G.rtPick = { name: R.name, ele: R.ele, lat: R.lat, lon: R.lon, len: R.len, gain: R.gain, loop: R.loop };
      G.rtCat = 'mias';
      loadMyRoutes().then(() => renderGuide(true));
    }
  }

  // ---------------------------------------------------------------------------
  // Arranque
  // ---------------------------------------------------------------------------
  // Los estilos se piden al service worker de la extensión: así la página de YouTube
  // no intenta cargar ningún archivo chrome-extension:// (Chrome lo marca como inseguro).
  let CSS_TEXT = '', MAIN_SHEET = null, FONT_BYTES = null;
  async function getFontBytes() {
    if (FONT_BYTES) return FONT_BYTES;
    try {
      const res = await chrome.runtime.sendMessage({ type: 'ro-font' });
      if (!res || !res.b64) return null;
      FONT_BYTES = Uint8Array.from(atob(res.b64), (c) => c.charCodeAt(0));
    } catch { /* sin fuente */ }
    return FONT_BYTES;
  }
  async function loadStyles() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'ro-css' });
      if (!res || !res.css) throw new Error((res && res.error) || 'sin CSS');
      const sheetObj = new CSSStyleSheet();
      sheetObj.replaceSync(res.css);
      root.adoptedStyleSheets = [sheetObj];
      CSS_TEXT = res.css;
      MAIN_SHEET = sheetObj;
    } catch (err) {
      console.warn('[GrinWatt] No he podido cargar los estilos:', err);
    }
  }

  // Tipografía Archivo (variable, licencia OFL): también se pide al service worker.
  async function loadFont() {
    try {
      for (const f of document.fonts) if (f.family.replace(/"/g, '') === 'Rodillo Archivo') return;
      const bytes = await getFontBytes();
      if (!bytes) throw new Error('sin fuente');
      const face = new FontFace('Rodillo Archivo', bytes, { weight: '100 900', stretch: '62% 125%' });
      await face.load();
      document.fonts.add(face);
    } catch (err) {
      console.warn('[GrinWatt] No he podido cargar la tipografía:', err);
    }
  }

  function toggle() {
    if (PIP.win) { closePip(); return; }
    S.hidden = !S.hidden;
    host.style.display = S.hidden ? 'none' : 'block';
    if (!S.hidden && closeNote) closeNote.remove();
  }

  // v1.1.1: botón X para cerrar. Como el icono de la extensión puede estar escondido en la pieza
  // de puzle, al cerrar se explica unos segundos, fuera del panel, cómo volver a abrirlo.
  let closeNote = null;
  function closePanel() {
    if (PIP.win) closePip();
    if (S.menu) closeMenu();
    if (S.sheet) toggleSheet(false);
    S.hidden = true;
    host.style.display = 'none';
    if (closeNote) closeNote.remove();
    const box = document.createElement('grin-watt-note');
    box.style.cssText = 'position:fixed;z-index:2147483647;top:16px;right:16px;display:block;';
    const sh = box.attachShadow({ mode: 'open' });
    const card = document.createElement('div');
    card.setAttribute('role', 'status');
    card.style.cssText = 'max-width:340px;padding:14px 18px;border-radius:16px;background:#15171c;color:#fff;box-shadow:0 8px 30px rgba(0,0,0,.5),inset 0 0 0 1px rgba(255,255,255,.14);font:500 14px/1.4 "Rodillo Archivo",system-ui,sans-serif;';
    const title = document.createElement('b');
    title.textContent = S.rec === 'recording' ? 'GrinWatt cerrado (sigue grabando)' : 'GrinWatt cerrado';
    title.style.cssText = 'display:block;margin-bottom:4px;font-size:15px;';
    const txt = document.createElement('span');
    txt.textContent = 'Para volver a abrirlo, pulsa el icono de GrinWatt arriba a la derecha. Si no lo ves, está dentro de la pieza de puzle.';
    card.append(title, txt);
    sh.append(card);
    document.documentElement.append(box);
    closeNote = box;
    setTimeout(() => { if (closeNote === box) { box.remove(); closeNote = null; } }, 7000);
  }

  async function init() {
    mount();
    await Promise.all([loadStyles(), loadFont()]);
    const data = await store.get(['ro_session', 'ro_ftp', 'ro_pos2', 'ro_collapsed', 'ro_prefs', 'ro_workout', 'ro_route', 'ro_onboarded']);
    if (data.ro_ftp) { S.ftp = data.ro_ftp; el.ftp.value = String(S.ftp); }
    if (data.ro_collapsed) { S.collapsed = true; el.fold.replaceChildren(icon('plus')); el.fold.title = 'Desplegar'; }
    if (data.ro_pos2) S.pos = { ...S.pos, ...data.ro_pos2 };
    if (data.ro_prefs) {
      const p = data.ro_prefs;
      S.prefs = { ...S.prefs, ...p, show: { ...S.prefs.show, ...(p.show || {}) } };
      if (typeof p.tint !== 'number') S.prefs.tint = DEFAULT_PREFS.tint;
      if (!p.metricsV) { S.prefs.show.avg = true; S.prefs.show.avgspd = true; S.prefs.metricsV = 2; }
      if (!PLATFORMS[p.platform]) S.prefs.platform = p.garmin ? 'garmin' : 'none';
      S.prefs.garmin = S.prefs.platform === 'garmin';
      delete S.prefs.bg;
      delete S.prefs.barPos;
    }
    if (data.ro_workout && data.ro_workout.segs && data.ro_workout.segs.length) setWorkout(data.ro_workout);
    if (data.ro_route && data.ro_route.ele && data.ro_route.ele.length > 1) setRoute(data.ro_route);
    const saved = data.ro_session && data.ro_session.samples;
    if (saved && saved.length) {
      S.samples = saved;
      S.laps = data.ro_session.laps || [];
      S.distance = saved[saved.length - 1][5];
      S.sumPower = saved.reduce((a, s) => a + s[1], 0);
      S.lastWaterKj = S.sumPower / 1000;
      await loadLivePrior();
      for (const x of saved) liveRecords(x[0], x[1], true);
      S.rec = 'paused';
      showPausedStatus(`Sesión recuperada (${fmtTime(saved.length)}). Pulsa Seguir para continuar o Finalizar para guardarla.`);
    }
    if (!saved || !saved.length) loadLivePrior();
    applyPrefs();
    renderProfile();
    render();
    refreshStrava();
    tryAutoReconnect();
    host.style.visibility = 'visible';
    // Guía de inicio: la primera vez desde la bienvenida; las siguientes, directa en «Conectar».
    // Quien ya usaba GrinWatt antes de la v0.21 (tiene ajustes guardados) entra en «Conectar».
    if (!saved || !saved.length) openGuide(data.ro_onboarded || data.ro_prefs || data.ro_ftp ? 'connect' : 'welcome');
    setInterval(tick, 500);
  }

  window.__rodilloOverlay = {
    alive,
    toggle,
    _internals: {
      S, T, H, P, PM, C, WO, R, V, A, SUM, STV, LIB, openLibrary, openRouteLibrary, workoutTSS, uploadToStrava, parseGPX, loadRouteText, computeStats, openSummary, openHistory, fitnessSeries, parseIndoorBikeData, parseCyclingPower, parseZWO, parseErgMrc, loadWorkoutText,
      onIndoorBikeData, onCyclingPower, onHeartRate, onCpResponse, buildFIT, tick, render, applyPrefs, savePrefs, PHYS, physicsStep, VOICE, LIVE, liveRecords, loadLivePrior, renderShareCanvas, shareImage, speak,
      usePresetRoute, useWorkout, presetSegs, autoPause, prevInterval, skipInterval, spanishVoices, testVoice, buildRouteLibrary, buildLibrary, G, openGuide, closeGuide, goGuide, openMenu, closeMenu, buildSummary, setPlatform, onPmPower, updatePowerMatch, pmOffset, updateErg, connectPm, renderDevices, toggleSheet
    }
  };
  init();
})();
