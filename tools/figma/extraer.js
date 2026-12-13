// Se ejecuta dentro de la página de la demo (docs/demo). Recorre el Shadow DOM de GrinWatt y devuelve
// un árbol con cajas, auto layout, colores y textos para reconstruirlo en Figma (construir.js).
// Uso: window.GW_EXTRAER(opciones) → { pantalla, nodos, imagenes, svgs }
(function () {
  'use strict';
  const INLINE = new Set(['inline', 'inline-block', 'contents']);
  const TXT_TAGS = new Set(['B', 'STRONG', 'EM', 'I', 'SPAN', 'SMALL', 'SUB', 'SUP', 'A', 'BR', 'ABBR', 'TIME', 'U', 'S', 'MARK', 'LABEL', 'KBD']);

  function px(v) { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; }
  function r1(v) { return Math.round(v * 10) / 10; }

  function parseColor(s) {
    if (!s) return null;
    const m = s.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    const a = p.length > 3 ? p[3] : 1;
    if (a === 0) return null;
    return [p[0] / 255, p[1] / 255, p[2] / 255, a].map((x) => Math.round(x * 1000) / 1000);
  }
  // Divide por comas de primer nivel
  function splitTop(s) {
    const out = []; let depth = 0, cur = '';
    for (const ch of s) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  function parseGradient(s) {
    // Solo degradados lineales; los radiales se aproximan con su primer color
    const out = [];
    for (const g of splitTop(s)) {
      const lin = g.match(/^(?:-webkit-)?(repeating-)?linear-gradient\((.*)\)$/s);
      const rad = g.match(/^(?:-webkit-)?radial-gradient\((.*)\)$/s);
      const body = lin ? lin[2] : rad ? rad[1] : null;
      if (!body) continue;
      let parts = splitTop(body), angle = 180;
      if (lin) {
        const first = parts[0];
        if (/deg$/.test(first)) { angle = parseFloat(first); parts = parts.slice(1); }
        else if (/^to /.test(first)) {
          const map = { 'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270, 'to top right': 45, 'to bottom right': 135, 'to bottom left': 225, 'to top left': 315 };
          angle = map[first] ?? 180; parts = parts.slice(1);
        }
      } else if (!/^rgb|^#|^transparent/.test(parts[0])) parts = parts.slice(1);
      const stops = [];
      parts.forEach((p, i) => {
        const cm = p.match(/rgba?\([^)]+\)|transparent/);
        if (!cm) return;
        const c = cm[0] === 'transparent' ? [0, 0, 0, 0] : (parseColor(cm[0]) || [0, 0, 0, 0]);
        const rest = p.replace(cm[0], '').trim().split(/\s+/).filter(Boolean);
        let pos = rest.length ? parseFloat(rest[0]) / 100 : NaN;
        stops.push({ c, p: pos });
      });
      if (stops.length < 2) { if (stops[0]) out.push({ k: 'solid', c: stops[0].c }); continue; }
      stops.forEach((s, i) => { if (!Number.isFinite(s.p)) s.p = i === 0 ? 0 : i === stops.length - 1 ? 1 : NaN; });
      for (let i = 1; i < stops.length - 1; i++) if (!Number.isFinite(stops[i].p)) {
        let j = i; while (!Number.isFinite(stops[j].p)) j++;
        const a = stops[i - 1].p, b = stops[j].p;
        for (let k = i; k < j; k++) stops[k].p = a + (b - a) * (k - i + 1) / (j - i + 1);
      }
      if (rad) { out.push({ k: 'radial', stops: stops.map((s) => ({ c: s.c, p: Math.min(1, Math.max(0, s.p)) })) }); continue; }
      out.push({ k: 'linear', a: angle, stops: stops.map((s) => ({ c: s.c, p: Math.min(1, Math.max(0, s.p)) })) });
    }
    return out;
  }
  function parseShadows(s, inset) {
    if (!s || s === 'none') return [];
    return splitTop(s).map((sh) => {
      const cm = sh.match(/rgba?\([^)]+\)/);
      const c = cm ? parseColor(cm[0]) : [0, 0, 0, 0.5];
      const rest = sh.replace(cm ? cm[0] : '', '');
      const isInset = /inset/.test(rest);
      const n = rest.replace('inset', '').trim().split(/\s+/).map(parseFloat).filter(Number.isFinite);
      if (!c) return null;
      return { k: isInset ? 'inner' : 'drop', x: n[0] || 0, y: n[1] || 0, b: n[2] || 0, s: n[3] || 0, c };
    }).filter(Boolean);
  }
  function radii(cs, w, h) {
    const lim = Math.min(w, h) / 2;
    return [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius]
      .map((v) => r1(Math.min(lim, v.includes('%') ? px(v) / 100 * Math.min(w, h) : px(v))));
  }
  function visible(el, cs) {
    if (cs.display === 'none' || cs.visibility === 'hidden' || px(cs.opacity) === 0) return false;
    const b = el.getBoundingClientRect();
    return b.width > 0.5 && b.height > 0.5;
  }
  function nameOf(el) {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean) : [];
    const aria = el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title'));
    let base = cls.length ? cls[0] : el.tagName.toLowerCase();
    if (aria) base += ' · ' + aria;
    return base.slice(0, 60);
  }
  // Un elemento que solo lleva texto (y etiquetas de texto dentro) se convierte en una capa de texto
  function isTextOnly(el) {
    let hasText = false;
    for (const n of el.childNodes) {
      if (n.nodeType === 3) { if (n.textContent.trim()) hasText = true; continue; }
      if (n.nodeType !== 1) continue;
      if (!TXT_TAGS.has(n.tagName)) return false;
      const cs = getComputedStyle(n);
      if (cs.display === 'none') continue;
      if (!INLINE.has(cs.display)) return false;
      if (parseColor(cs.backgroundColor) || px(cs.borderTopWidth) || px(cs.paddingLeft) > 1 || cs.backgroundImage !== 'none') return false;
      if (!isTextOnly(n) && n.textContent.trim()) return false;
      if (n.textContent.trim()) hasText = true;
    }
    return hasText;
  }
  function textStyle(cs) {
    return {
      ff: cs.fontFamily, fw: px(cs.fontWeight), fs: px(cs.fontSize), st: px(cs.fontStretch) || 100,
      lh: cs.lineHeight === 'normal' ? null : px(cs.lineHeight), ls: cs.letterSpacing === 'normal' ? 0 : px(cs.letterSpacing),
      c: parseColor(cs.color) || [1, 1, 1, 1], it: cs.fontStyle === 'italic',
      u: /underline/.test(cs.textDecorationLine), tt: cs.textTransform, num: /tabular/.test(cs.fontVariantNumeric)
    };
  }
  function transformText(t, tt) {
    if (tt === 'uppercase') return t.toUpperCase();
    if (tt === 'lowercase') return t.toLowerCase();
    return t;
  }
  let textId = 0;
  // Texto con tramos (negritas, colores) a partir de los nodos de texto del elemento
  function buildText(el, cs, box) {
    const runs = []; let chars = '';
    const base = textStyle(cs);
    function walk(node, style) {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) {
          let t = n.textContent.replace(/\s+/g, ' ');
          if (!t) continue;
          if ((chars === '' || chars.endsWith(' ') || chars.endsWith('\n')) && t.startsWith(' ')) t = t.slice(1);
          if (!t) continue;
          t = transformText(t, style.tt);
          runs.push({ a: chars.length, b: chars.length + t.length, ...style });
          chars += t;
        } else if (n.nodeType === 1) {
          if (n.tagName === 'BR') { chars += '\n'; continue; }
          const ncs = getComputedStyle(n);
          if (ncs.display === 'none') continue;
          n.setAttribute('data-gwt', String(++textId));
          walk(n, { ...textStyle(ncs), id: textId });
        }
      }
    }
    el.setAttribute('data-gwt', String(++textId));
    walk(el, { ...base, id: textId });
    chars = chars.replace(/\s+$/, '');
    // Medida real del texto (sin relleno de la caja)
    const rg = document.createRange(); rg.selectNodeContents(el);
    const rects = [...rg.getClientRects()].filter((r) => r.width > 0);
    let tb = rg.getBoundingClientRect();
    const lines = new Set(rects.map((r) => Math.round(r.top))).size;
    const lh = base.lh || base.fs * 1.2;
    return { s: chars, runs: runs.filter((r) => r.a < chars.length).map((r) => ({ ...r, b: Math.min(r.b, chars.length) })), base, tw: r1(tb.width), th: r1(tb.height), tx: r1(tb.left - box.left), ty: r1(tb.top - box.top), multi: lines > 1 || tb.height > lh * 1.6, ta: cs.textAlign };
  }

  function svgMarkup(el) {
    const clone = el.cloneNode(true);
    const src = [el, ...el.querySelectorAll('*')];
    const dst = [clone, ...clone.querySelectorAll('*')];
    src.forEach((s, i) => {
      const cs = getComputedStyle(s), d = dst[i];
      for (const p of ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'fill-opacity', 'stroke-opacity', 'fill-rule']) {
        let v = cs.getPropertyValue(p);
        if (!v) continue;
        if (v === 'currentcolor' || v === 'currentColor') v = cs.color;
        if (p === 'fill' && /^url/.test(v)) continue;
        d.setAttribute(p, v);
      }
      d.removeAttribute('class'); d.removeAttribute('style');
    });
    const b = el.getBoundingClientRect();
    clone.setAttribute('width', r1(b.width)); clone.setAttribute('height', r1(b.height));
    if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    return clone.outerHTML.replace(/currentColor/g, getComputedStyle(el).color);
  }

  function pseudo(el, which, box) {
    const cs = getComputedStyle(el, which);
    if (!cs || cs.content === 'none' || cs.content === 'normal' || cs.display === 'none') return null;
    const bg = parseColor(cs.backgroundColor);
    const grads = cs.backgroundImage !== 'none' ? parseGradient(cs.backgroundImage) : [];
    const txt = cs.content.replace(/^"|"$/g, '');
    const abs = cs.position === 'absolute';
    // Borde de luz (inset: 0 con 1 px de relleno y degradado): se pasa como trazo del padre
    if (abs && px(cs.top) === 0 && px(cs.left) === 0 && px(cs.paddingTop) > 0 && px(cs.paddingTop) <= 2 && grads.length) {
      return { stroke: { w: px(cs.paddingTop), fills: grads } };
    }
    if (!bg && !grads.length && !(txt && txt.length)) return null;
    let w = px(cs.width), h = px(cs.height);
    if (abs && cs.width === 'auto' && cs.left !== 'auto' && cs.right !== 'auto') w = box.width - px(cs.left) - px(cs.right);
    if (abs && cs.height === 'auto' && cs.top !== 'auto' && cs.bottom !== 'auto') h = box.height - px(cs.top) - px(cs.bottom);
    if (txt && !bg && !grads.length) return { text: transformText(txt, cs.textTransform), style: textStyle(cs), first: which === '::before' };
    if (!(w > 0 && h > 0)) return null;
    const node = { t: 'F', n: which.replace('::', ''), w: r1(w), h: r1(h), lm: 'N', fills: [...(bg ? [{ k: 'solid', c: bg }] : []), ...grads], r: radii(cs, w, h), op: px(cs.opacity), first: which === '::before' };
    if (abs) {
      node.abs = true;
      node.x = cs.left !== 'auto' ? px(cs.left) : box.width - w - px(cs.right);
      node.y = cs.top !== 'auto' ? px(cs.top) : box.height - h - px(cs.bottom);
    }
    if (txt) node.kids = [{ t: 'T', n: 'texto', s: txt, base: textStyle(cs), runs: [], tw: w, th: h, multi: false, ta: 'center' }];
    return node;
  }

  const imagenes = []; const svgs = []; const svgIndex = new Map();

  function walkEl(el, parentBox) {
    const cs = getComputedStyle(el);
    if (!visible(el, cs)) return null;
    const b = el.getBoundingClientRect();
    const box = { left: b.left, top: b.top, width: b.width, height: b.height };
    const base = { n: nameOf(el), x: r1(b.left - parentBox.left), y: r1(b.top - parentBox.top), w: r1(b.width), h: r1(b.height) };
    const op = px(cs.opacity);
    if (op < 1) base.op = op;
    if (cs.position === 'absolute' || cs.position === 'fixed') base.abs = true;
    if (px(cs.flexGrow) > 0) base.grow = 1;

    if (el.tagName === 'svg' || el.tagName === 'SVG') {
      const markup = svgMarkup(el);
      if (!svgIndex.has(markup)) { svgIndex.set(markup, svgs.length); svgs.push(markup); }
      return { t: 'V', ...base, ref: svgIndex.get(markup) };
    }
    if (el.tagName === 'CANVAS' || el.tagName === 'IMG') {
      let data = null;
      try {
        if (el.tagName === 'CANVAS') data = el.toDataURL('image/png');
        else {
          const c = document.createElement('canvas'); c.width = el.naturalWidth || b.width; c.height = el.naturalHeight || b.height;
          c.getContext('2d').drawImage(el, 0, 0, c.width, c.height); data = c.toDataURL('image/png');
        }
      } catch (e) { data = null; }
      if (!data) return { t: 'F', ...base, lm: 'N', fills: [{ k: 'solid', c: [0.3, 0.3, 0.3, 1] }] };
      imagenes.push(data);
      return { t: 'I', ...base, ref: imagenes.length - 1, r: radii(cs, b.width, b.height) };
    }

    // Caja visual
    const fills = [];
    const bg = parseColor(cs.backgroundColor);
    if (bg) fills.push({ k: 'solid', c: bg });
    if (cs.backgroundImage && cs.backgroundImage !== 'none') fills.push(...parseGradient(cs.backgroundImage));
    const bw = [px(cs.borderTopWidth), px(cs.borderRightWidth), px(cs.borderBottomWidth), px(cs.borderLeftWidth)];
    const bcol = [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor].map(parseColor);
    let stroke = null;
    if (bw.some((w, i) => w > 0 && bcol[i])) {
      const i = bw.findIndex((w, k) => w > 0 && bcol[k]);
      stroke = { w: bw[i], fills: [{ k: 'solid', c: bcol[i] }], sides: bw.map((w, k) => (bcol[k] ? w : 0)) };
    }
    const effects = [...parseShadows(cs.boxShadow)];
    const blur = (cs.backdropFilter || cs.webkitBackdropFilter || '').match(/blur\(([\d.]+)px\)/);
    if (blur) effects.push({ k: 'bgblur', r: parseFloat(blur[1]) });
    const pad = [px(cs.paddingTop) + bw[0], px(cs.paddingRight) + bw[1], px(cs.paddingBottom) + bw[2], px(cs.paddingLeft) + bw[3]].map(r1);
    const visual = fills.length || stroke || effects.length;

    if (isTextOnly(el)) {
      const t = buildText(el, cs, box);
      const textNode = { t: 'T', n: t.s.slice(0, 40) || 'texto', ...t };
      const hasPad = pad.some((p) => p > 0.5);
      if (!visual && !hasPad) {
        // Capa de texto sola: si la caja es más ancha que el texto y está centrada/derecha, se fija el ancho
        Object.assign(textNode, { x: base.x, y: base.y, w: base.w, h: base.h, abs: base.abs, grow: base.grow, op: base.op });
        textNode.fixedW = t.multi || (t.ta !== 'left' && t.ta !== 'start' && b.width > t.tw + 2) || base.grow;
        return textNode;
      }
      textNode.x = t.tx; textNode.y = t.ty; textNode.w = t.tw; textNode.h = t.th;
      textNode.fixedW = t.multi;
      el.__kidsOverride = [textNode];
    }

    const node = { t: 'F', ...base, fills, r: radii(cs, b.width, b.height), pad };
    if (stroke) node.stroke = stroke;
    if (effects.length) node.fx = effects;
    if (cs.overflow !== 'visible' || cs.overflowX !== 'visible') node.clip = true;

    // Hijos
    let kids = [];
    if (el.__kidsOverride) { kids = el.__kidsOverride; delete el.__kidsOverride; }
    else {
      const elRoot = el.shadowRoot || el;
      for (const n of elRoot.childNodes) {
        if (n.nodeType === 1) {
          const k = walkEl(n, box);
          if (k) kids.push(k);
        } else if (n.nodeType === 3 && n.textContent.trim()) {
          // Texto suelto entre elementos
          const rg = document.createRange(); rg.selectNodeContents(n);
          const tb = rg.getBoundingClientRect();
          const span = document.createElement('span');
          kids.push({ t: 'T', n: n.textContent.trim().slice(0, 40), s: transformText(n.textContent.trim().replace(/\s+/g, ' '), cs.textTransform), base: textStyle(cs), runs: [], x: r1(tb.left - box.left), y: r1(tb.top - box.top), w: r1(tb.width), h: r1(tb.height), tw: r1(tb.width), th: r1(tb.height), multi: false, ta: cs.textAlign, gwtParent: el.getAttribute('data-gwt') || (el.setAttribute('data-gwt', String(++textId)), String(textId)) });
          void span;
        }
      }
    }
    for (const w of ['::before', '::after']) {
      const p = pseudo(el, w, box);
      if (!p) continue;
      if (p.stroke) { if (!node.stroke) node.stroke = p.stroke; continue; }
      if (p.text) {
        const tnode = { t: 'T', n: p.text.slice(0, 20), s: p.text, base: p.style, runs: [], multi: false, ta: 'left', pseudoOf: el.getAttribute('data-gwt') || (el.setAttribute('data-gwt', String(++textId)), String(textId)) };
        if (p.first) kids.unshift(tnode); else kids.push(tnode);
        continue;
      }
      if (p.first) kids.unshift(p); else kids.push(p);
    }
    node.kids = kids;

    // Auto layout
    const flow = kids.filter((k) => !k.abs);
    const disp = cs.display;
    let lm = 'N';
    if (/flex/.test(disp)) {
      lm = /column/.test(cs.flexDirection) ? 'V' : 'H';
      if (/reverse/.test(cs.flexDirection)) node.reverse = true;
      if (cs.flexWrap === 'wrap') node.wrap = true;
      node.gap = r1(px(lm === 'H' ? cs.columnGap : cs.rowGap));
      node.cgap = r1(px(lm === 'H' ? cs.rowGap : cs.columnGap));
      node.jc = cs.justifyContent; node.ai = cs.alignItems;
    } else if (/grid/.test(disp)) {
      const cols = cs.gridTemplateColumns.split(' ').length;
      // Solo rejillas «de baldosas» (se llenan fila a fila, mismas medidas); con áreas, posición libre
      const tiles = flow.every((k, i) => i === 0 || (Math.abs(k.y - flow[i - 1].y) < 2 && k.x > flow[i - 1].x) || (k.y >= flow[i - 1].y + flow[i - 1].h - 1 && Math.abs(k.x - flow[0].x) < 2));
      const sameW = flow.every((k) => Math.abs(k.w - flow[0].w) < 2);
      if (cols > 1 && tiles && sameW) { lm = 'H'; node.wrap = true; node.gap = r1(px(cs.columnGap)); node.cgap = r1(px(cs.rowGap)); }
      else if (cols === 1 && flow.every((k, i) => i === 0 || k.y >= flow[i - 1].y + flow[i - 1].h - 1.5)) { lm = 'V'; node.gap = r1(px(cs.rowGap)); }
      node.ai = cs.alignItems; node.jc = 'normal';
    } else if (flow.length) {
      const sorted = flow.every((k, i) => i === 0 || k.y >= flow[i - 1].y + flow[i - 1].h - 1.5);
      const row = flow.every((k, i) => i === 0 || k.x >= flow[i - 1].x + flow[i - 1].w - 1.5);
      if (sorted) lm = 'V'; else if (row) lm = 'H';
      if (lm !== 'N') {
        const gaps = flow.slice(1).map((k, i) => (lm === 'V' ? k.y - flow[i].y - flow[i].h : k.x - flow[i].x - flow[i].w));
        node.gap = gaps.length ? r1(Math.max(0, Math.min(...gaps))) : 0;
        node.ai = cs.textAlign === 'center' && lm === 'V' ? 'center' : 'normal';
        node.jc = 'normal';
        // Separaciones desiguales: se respetan con posición absoluta si difieren mucho
        if (gaps.some((g) => Math.abs(g - node.gap) > 3)) node.unevenGaps = gaps.map(r1);
      }
    }
    node.lm = lm;
    // Medidas fijas o ajustadas al contenido
    if (lm !== 'N' && flow.length) {
      const innerW = b.width - pad[1] - pad[3], innerH = b.height - pad[0] - pad[2];
      if (lm === 'H' && !node.wrap) {
        const sum = flow.reduce((s, k) => s + k.w, 0) + node.gap * (flow.length - 1);
        node.fw = innerW > sum + 1.5;
        node.fh = innerH > Math.max(...flow.map((k) => k.h)) + 1.5;
      } else if (lm === 'V') {
        const sum = flow.reduce((s, k) => s + k.h, 0) + (node.unevenGaps ? node.unevenGaps.reduce((a, c) => a + c, 0) : node.gap * (flow.length - 1));
        node.fh = innerH > sum + 1.5;
        node.fw = innerW > Math.max(...flow.map((k) => k.w)) + 1.5;
      } else { node.fw = true; node.fh = innerH > 0 && false; }
      // Hijos estirados en el eje cruzado
      flow.forEach((k) => {
        if (lm === 'V' && Math.abs(k.w - innerW) < 1 && node.fw) k.stretch = true;
        if (lm === 'H' && !node.wrap && Math.abs(k.h - innerH) < 1 && node.fh && /normal|stretch/.test(node.ai || '')) k.stretch = true;
      });
    }
    return node;
  }

  window.GW_EXTRAER = function (opts) {
    const host = document.querySelector((opts && opts.host) || 'grin-watt');
    const root = host.shadowRoot;
    textId = 0; imagenes.length = 0; svgs.length = 0; svgIndex.clear();
    const W = window.innerWidth, H = window.innerHeight;
    const screen = { left: 0, top: 0, width: W, height: H };
    const nodos = [];
    for (const el of root.children) {
      if (el.tagName === 'STYLE' || el.tagName === 'LINK') continue;
      const n = walkEl(el, screen);
      if (n) { n.abs = true; nodos.push(n); }
    }
    const bodyBg = getComputedStyle(document.body).backgroundImage;
    return { pantalla: { w: W, h: H, fondo: bodyBg !== 'none' ? parseGradient(bodyBg) : [{ k: 'solid', c: [0.05, 0.05, 0.05, 1] }], nombre: opts && opts.nombre }, nodos, imagenes, svgs };
  };
})();
