// Se ejecuta DENTRO de Figma (plugin Desktop Bridge de figma-console, herramienta figma_execute).
// Lee los JSON de capturar.mjs desde un servidor local (servir.mjs) y monta cada pantalla con
// auto layout, capas con nombre y la tipografía que usa Chrome.
//
// En figma_execute:
//   const base = 'http://localhost:9232/';
//   eval(await (await fetch(base + 'construir.js')).text());
//   return await GW_CONSTRUIR(base, { archivos: ['01-barra-con-ruta'] });
globalThis.GW_CONSTRUIR = async function (base, opciones) {
  const opts = Object.assign({ seccion: 'GrinWatt · Pantalla actual (13 dic 2026)', columnas: 3, separacion: 160, pagina: 'GrinWatt' }, opciones || {});
  const getJSON = async (p) => JSON.parse(await (await fetch(base + p)).text());
  const indice = await getJSON('indice.json');
  const archivos = opts.archivos || indice.map((x) => x.archivo);

  // ---------- Tipografías disponibles en Figma ----------
  const todas = await figma.listAvailableFontsAsync();
  const familias = new Map();
  for (const f of todas) {
    if (!familias.has(f.fontName.family)) familias.set(f.fontName.family, []);
    familias.get(f.fontName.family).push(f.fontName.style);
  }
  const PESOS = [[/thin|hairline/i, 100], [/extra ?light|ultra ?light/i, 200], [/light/i, 300], [/semi ?bold|demi ?bold/i, 600], [/extra ?bold|ultra ?bold/i, 800], [/black|heavy/i, 900], [/bold/i, 700], [/medium/i, 500], [/regular|normal|book|roman|^italic$/i, 400]];
  function pesoDe(style) { for (const [re, w] of PESOS) if (re.test(style)) return w; return 400; }
  function anchoDe(style) {
    if (/ultra ?condensed/i.test(style)) return 50;
    if (/extra ?condensed/i.test(style)) return 62.5;
    if (/semi ?condensed/i.test(style)) return 87.5;
    if (/condensed|narrow/i.test(style)) return 75;
    if (/semi ?expanded/i.test(style)) return 112.5;
    if (/extra ?expanded/i.test(style)) return 150;
    if (/expanded|wide/i.test(style)) return 125;
    return 100;
  }
  // Mismo criterio que CSS para elegir el grosor más cercano
  function elegirEstilo(family, peso, ancho, cursiva) {
    let styles = familias.get(family) || [];
    const it = styles.filter((s) => /italic|oblique/i.test(s) === !!cursiva);
    if (it.length) styles = it;
    const anchos = [...new Set(styles.map(anchoDe))];
    const mejorAncho = anchos.sort((a, b) => Math.abs(a - ancho) - Math.abs(b - ancho))[0];
    styles = styles.filter((s) => anchoDe(s) === mejorAncho);
    const conPeso = styles.map((s) => [s, pesoDe(s)]);
    let orden;
    if (peso > 500) orden = [...conPeso.filter((x) => x[1] >= peso).sort((a, b) => a[1] - b[1]), ...conPeso.filter((x) => x[1] < peso).sort((a, b) => b[1] - a[1])];
    else if (peso >= 400) orden = [...conPeso.filter((x) => x[1] >= peso && x[1] <= 500).sort((a, b) => a[1] - b[1]), ...conPeso.filter((x) => x[1] < peso).sort((a, b) => b[1] - a[1]), ...conPeso.filter((x) => x[1] > 500).sort((a, b) => a[1] - b[1])];
    else orden = [...conPeso.filter((x) => x[1] <= peso).sort((a, b) => b[1] - a[1]), ...conPeso.filter((x) => x[1] > peso).sort((a, b) => a[1] - b[1])];
    return orden.length ? orden[0][0] : 'Regular';
  }
  const ALIAS = { 'Rodillo Archivo': 'Archivo' };
  function familiaDe(platform, pila) {
    if (platform) {
      if (familias.has(platform)) return platform;
      let best = null;
      for (const f of familias.keys()) if (platform.startsWith(f + ' ') && (!best || f.length > best.length)) best = f;
      if (best) return best;
      if (ALIAS[platform] && familias.has(ALIAS[platform])) return ALIAS[platform];
    }
    for (let f of (pila || '').split(',')) {
      f = f.trim().replace(/^["']|["']$/g, '');
      f = ALIAS[f] || f;
      if (familias.has(f)) return f;
    }
    return familias.has('Archivo') ? 'Archivo' : 'Inter';
  }
  const cargadas = new Set();
  async function cargar(fn) {
    const k = fn.family + '|' + fn.style;
    if (cargadas.has(k)) return;
    await figma.loadFontAsync(fn); cargadas.add(k);
  }
  const usadas = {};
  const familiasUsadas = {};

  // ---------- Utilidades ----------
  const rgb = (c) => ({ r: c[0], g: c[1], b: c[2] });
  function paints(list) {
    const out = [];
    for (const f of list || []) {
      if (f.k === 'solid') out.push({ type: 'SOLID', color: rgb(f.c), opacity: f.c[3] });
      else if (f.k === 'linear' || f.k === 'radial') {
        const stops = f.stops.map((s) => ({ position: s.p, color: { r: s.c[0], g: s.c[1], b: s.c[2], a: s.c[3] } }));
        let t;
        if (f.k === 'linear') {
          // Ángulo CSS (0 = hacia arriba, 180 = hacia abajo) a matriz de Figma
          const a = ((f.a - 90) * Math.PI) / 180;
          const cos = Math.cos(a), sin = Math.sin(a);
          t = [[cos, sin, 0.5 - cos / 2 - sin / 2], [-sin, cos, 0.5 + sin / 2 - cos / 2]];
        } else t = [[1, 0, 0], [0, 1, 0]];
        out.push({ type: f.k === 'linear' ? 'GRADIENT_LINEAR' : 'GRADIENT_RADIAL', gradientStops: stops, gradientTransform: t });
      }
    }
    // En CSS la primera capa va encima; en Figma, la última
    return out.reverse();
  }
  function efectos(list) {
    return (list || []).map((e) => {
      if (e.k === 'bgblur') return { type: 'BACKGROUND_BLUR', radius: e.r, visible: true };
      return { type: e.k === 'inner' ? 'INNER_SHADOW' : 'DROP_SHADOW', color: { r: e.c[0], g: e.c[1], b: e.c[2], a: e.c[3] }, offset: { x: e.x, y: e.y }, radius: e.b, spread: e.s, visible: true, blendMode: 'NORMAL' };
    });
  }
  const JC = { 'flex-start': 'MIN', start: 'MIN', normal: 'MIN', left: 'MIN', center: 'CENTER', 'flex-end': 'MAX', end: 'MAX', right: 'MAX', 'space-between': 'SPACE_BETWEEN', 'space-around': 'SPACE_BETWEEN', 'space-evenly': 'SPACE_BETWEEN' };
  const AI = { center: 'CENTER', 'flex-end': 'MAX', end: 'MAX', baseline: 'BASELINE', 'first baseline': 'BASELINE', 'last baseline': 'BASELINE' };

  let spec;
  function nombreLimpio(n) { return String(n || 'capa').replace(/\s+/g, ' ').trim() || 'capa'; }

  async function texto(k) {
    const t = figma.createText();
    t.name = nombreLimpio(k.s).slice(0, 40);
    const b = k.base;
    const baseId = (k.runs && k.runs[0] && k.runs[0].id) || k.pseudoOf || k.gwtParent;
    const plat = spec.fuentes[baseId];
    const fam = familiaDe(plat && plat.family, b.ff);
    const fn = { family: fam, style: elegirEstilo(fam, b.fw, b.st, b.it) };
    await cargar(fn);
    usadas[fn.family + ' ' + fn.style] = (usadas[fn.family + ' ' + fn.style] || 0) + 1;
    familiasUsadas[fam] = (familiasUsadas[fam] || 0) + k.s.length;
    t.fontName = fn;
    t.characters = k.s || ' ';
    t.fontSize = b.fs;
    if (b.lh) t.lineHeight = { value: b.lh, unit: 'PIXELS' };
    if (b.ls) t.letterSpacing = { value: b.ls, unit: 'PIXELS' };
    t.fills = paints([{ k: 'solid', c: b.c }]);
    if (b.u) t.textDecoration = 'UNDERLINE';
    // Tramos con otro estilo (negritas, colores)
    for (const r of k.runs || []) {
      if (r.b <= r.a) continue;
      const p = spec.fuentes[r.id];
      const rf = familiaDe(p && p.family, r.ff);
      const rfn = { family: rf, style: elegirEstilo(rf, r.fw, r.st, r.it) };
      if (rfn.family !== fn.family || rfn.style !== fn.style) { await cargar(rfn); t.setRangeFontName(r.a, r.b, rfn); }
      if (r.fs !== b.fs) t.setRangeFontSize(r.a, r.b, r.fs);
      if (String(r.c) !== String(b.c)) t.setRangeFills(r.a, r.b, paints([{ k: 'solid', c: r.c }]));
      if (r.u && !b.u) t.setRangeTextDecoration(r.a, r.b, 'UNDERLINE');
      if (r.lh && r.lh !== b.lh) t.setRangeLineHeight(r.a, r.b, { value: r.lh, unit: 'PIXELS' });
    }
    t.textAlignHorizontal = /center/.test(k.ta) ? 'CENTER' : /right|end/.test(k.ta) ? 'RIGHT' : 'LEFT';
    if (k.fixedW) { t.textAutoResize = 'HEIGHT'; t.resize(Math.max(1, k.w), Math.max(1, k.h)); }
    else t.textAutoResize = 'WIDTH_AND_HEIGHT';
    if (k.op != null && k.op < 1) t.opacity = k.op;
    return t;
  }

  async function nodo(k) {
    if (k.t === 'T') return texto(k);
    if (k.t === 'V') {
      let v;
      try { v = figma.createNodeFromSvg(spec.svgs[k.ref]); } catch (e) { v = figma.createFrame(); v.fills = []; }
      v.name = 'icono' + (k.n && k.n.includes('·') ? ' ·' + k.n.split('·').slice(1).join('·') : '');
      v.resize(Math.max(1, k.w), Math.max(1, k.h));
      if (k.op != null && k.op < 1) v.opacity = k.op;
      return v;
    }
    const f = figma.createFrame();
    f.name = nombreLimpio(k.n);
    if (k.t === 'I') {
      const data = spec.imagenes[k.ref].split(',')[1];
      const img = figma.createImage(figma.base64Decode(data));
      f.fills = [{ type: 'IMAGE', imageHash: img.hash, scaleMode: 'FILL' }];
      f.name = 'imagen · ' + nombreLimpio(k.n);
      f.resize(Math.max(1, k.w), Math.max(1, k.h));
      if (k.r) [f.topLeftRadius, f.topRightRadius, f.bottomRightRadius, f.bottomLeftRadius] = k.r;
      return f;
    }
    f.fills = paints(k.fills);
    if (k.stroke) {
      f.strokes = paints(k.stroke.fills);
      f.strokeAlign = 'INSIDE';
      const s = k.stroke.sides;
      if (s && !(s[0] === s[1] && s[1] === s[2] && s[2] === s[3])) {
        f.strokeTopWeight = s[0]; f.strokeRightWeight = s[1]; f.strokeBottomWeight = s[2]; f.strokeLeftWeight = s[3];
      } else f.strokeWeight = k.stroke.w;
    }
    if (k.r) [f.topLeftRadius, f.topRightRadius, f.bottomRightRadius, f.bottomLeftRadius] = k.r;
    if (k.fx) f.effects = efectos(k.fx);
    if (k.op != null && k.op < 1) f.opacity = k.op;
    f.clipsContent = !!k.clip;
    f.resize(Math.max(1, k.w), Math.max(1, k.h));

    const kids = (k.kids || []).slice();
    const flow = kids.filter((c) => !c.abs);
    const auto = (k.lm === 'H' || k.lm === 'V') && flow.length > 0;
    if (auto) {
      f.layoutMode = k.lm === 'H' ? 'HORIZONTAL' : 'VERTICAL';
      const pad = k.pad || [0, 0, 0, 0];
      [f.paddingTop, f.paddingRight, f.paddingBottom, f.paddingLeft] = pad;
      if (k.wrap && k.lm === 'H') { f.layoutWrap = 'WRAP'; f.counterAxisSpacing = k.cgap || 0; }
      f.primaryAxisAlignItems = JC[k.jc] || 'MIN';
      f.counterAxisAlignItems = AI[k.ai] && !(AI[k.ai] === 'BASELINE' && k.lm === 'V') ? AI[k.ai] : 'MIN';
      if (k.lm === 'V' && /center/.test(k.ai || '')) f.counterAxisAlignItems = 'CENTER';
    }
    // Separaciones reales (márgenes de CSS): si no son todas iguales, se añaden huecos con nombre
    let ordenados = k.reverse ? flow.slice().reverse() : flow;
    let gap = k.gap || 0;
    const huecos = [];
    if (auto && !k.wrap && f.primaryAxisAlignItems === 'MIN' && ordenados.length > 1) {
      const pos = (c) => (k.lm === 'H' ? c.x : c.y), size = (c) => (k.lm === 'H' ? c.w : c.h);
      const reales = ordenados.slice(1).map((c, i) => pos(c) - pos(ordenados[i]) - size(ordenados[i]));
      const conPos = ordenados.every((c) => c.x != null && c.y != null);
      if (conPos && reales.some((g) => Math.abs(g - gap) > 1.5)) {
        gap = Math.max(0, Math.min(...reales));
        reales.forEach((g, i) => { if (g - gap > 1.5) huecos[i + 1] = Math.round((g - gap) * 10) / 10; });
      }
    }
    if (auto) f.itemSpacing = gap;

    for (let i = 0; i < ordenados.length; i++) {
      if (huecos[i]) {
        const sp = figma.createFrame(); sp.name = 'espacio'; sp.fills = [];
        f.appendChild(sp);
        sp.resize(k.lm === 'H' ? huecos[i] : 1, k.lm === 'H' ? 1 : huecos[i]);
      }
      const c = ordenados[i];
      const n = await nodo(c);
      f.appendChild(n);
      colocar(n, c, k, auto);
    }
    for (const c of kids.filter((x) => x.abs)) {
      const n = await nodo(c);
      f.appendChild(n);
      if (auto) n.layoutPositioning = 'ABSOLUTE';
      n.x = c.x || 0; n.y = c.y || 0;
    }
    if (auto) {
      f.layoutSizingHorizontal = k.fw ? 'FIXED' : 'HUG';
      f.layoutSizingVertical = k.fh ? 'FIXED' : 'HUG';
    }
    return f;
  }

  function colocar(n, c, padre, auto) {
    if (!auto) { n.x = c.x || 0; n.y = c.y || 0; return; }
    const H = padre.lm === 'H';
    try {
      if (c.grow) { if (H) n.layoutSizingHorizontal = 'FILL'; else n.layoutSizingVertical = 'FILL'; }
      if (c.stretch) { if (H) n.layoutSizingVertical = 'FILL'; else n.layoutSizingHorizontal = 'FILL'; }
    } catch (e) { /* el padre se ajusta al contenido: se queda fijo */ }
  }

  // ---------- Sección y pantallas ----------
  const pagina = figma.root.children.find((p) => p.name === opts.pagina) || figma.currentPage;
  await figma.setCurrentPageAsync(pagina);
  let seccion = pagina.children.find((n) => n.type === 'SECTION' && n.name === opts.seccion);
  if (!seccion) {
    seccion = figma.createSection();
    seccion.name = opts.seccion;
    let maxX = 0;
    for (const n of pagina.children) if (n !== seccion) maxX = Math.max(maxX, n.x + n.width);
    seccion.x = maxX + 800; seccion.y = 0;
    pagina.appendChild(seccion);
  }
  const hechas = [];
  for (const archivo of archivos) {
    spec = await getJSON(archivo + '.json');
    const idx = indice.findIndex((x) => x.archivo === archivo);
    const nombre = archivo.split('-')[0] + ' · ' + (spec.pantalla.nombre || archivo);
    const vieja = seccion.children.find((n) => n.name === nombre);
    if (vieja) vieja.remove();
    const W = spec.pantalla.w, Hh = spec.pantalla.h;
    const pant = figma.createFrame();
    pant.name = nombre;
    pant.resize(W, Hh);
    pant.fills = paints(spec.pantalla.fondo).length ? paints(spec.pantalla.fondo) : [{ type: 'SOLID', color: { r: 0.05, g: 0.05, b: 0.05 } }];
    pant.clipsContent = true;
    seccion.appendChild(pant);
    const col = idx % opts.columnas, fila = Math.floor(idx / opts.columnas);
    pant.x = 120 + col * (1728 + opts.separacion);
    pant.y = 240 + fila * (1117 + opts.separacion);
    const top = spec.nodos;
    if (top.length === 1) {
      // Un solo bloque: la pantalla es un auto layout que lo coloca con su margen
      const c = top[0];
      pant.layoutMode = 'VERTICAL';
      const centrado = Math.abs(c.x + c.w / 2 - W / 2) < 2;
      pant.counterAxisAlignItems = centrado ? 'CENTER' : 'MIN';
      pant.primaryAxisAlignItems = Math.abs(c.y + c.h / 2 - Hh / 2) < 2 ? 'CENTER' : 'MIN';
      if (pant.primaryAxisAlignItems === 'MIN') pant.paddingTop = c.y;
      if (!centrado) pant.paddingLeft = c.x;
      pant.layoutSizingHorizontal = 'FIXED'; pant.layoutSizingVertical = 'FIXED';
      const n = await nodo({ ...c, abs: false });
      pant.appendChild(n);
    } else {
      for (const c of top) { const n = await nodo(c); pant.appendChild(n); n.x = c.x; n.y = c.y; }
    }
    hechas.push(nombre);
  }
  // Título de la sección (una vez)
  if (!seccion.children.find((n) => n.name === 'Título')) {
    const tit = figma.createFrame();
    tit.name = 'Título'; tit.fills = [];
    tit.layoutMode = 'VERTICAL'; tit.itemSpacing = 12;
    seccion.appendChild(tit);
    tit.x = 120; tit.y = 80;
    const fam = Object.keys(familiasUsadas).sort((a, b) => familiasUsadas[b] - familiasUsadas[a])[0] || familiaDe(null, 'Archivo');
    const linea = async (txt, size, peso, op) => {
      const fn = { family: fam, style: elegirEstilo(fam, peso, 100, false) };
      await cargar(fn);
      const t = figma.createText(); t.fontName = fn; t.characters = txt; t.fontSize = size;
      t.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 }, opacity: op }];
      t.name = txt.slice(0, 40); tit.appendChild(t);
    };
    await linea('GrinWatt · Pantalla actual', 56, 700, 1);
    await linea('Versión ' + (opts.version || '1.0.0') + ' tal como se ve hoy en Chrome, capturada de la extensión real. Tipografía: ' + Object.keys(usadas).join(', ') + '.', 22, 400, 0.7);
    tit.layoutSizingHorizontal = 'HUG'; tit.layoutSizingVertical = 'HUG';
  }
  // La sección crece para que quepan todas
  let w = 0, h = 0;
  for (const n of seccion.children) { w = Math.max(w, n.x + n.width); h = Math.max(h, n.y + n.height); }
  seccion.resizeWithoutConstraints(w + 120, h + 120);
  return { seccion: seccion.id, hechas, tipografias: usadas };
};
