// Demostración: un ciclista simulado sube por una ruta real mientras suena el vídeo.
(function () {
  'use strict';
  var ro = window.__rodilloOverlay;
  if (!ro) return;
  var I = ro._internals;
  var S = I.S, T = I.T, H = I.H, R = I.R;

  function bikeData(power, cadence, speed) {
    var dv = new DataView(new ArrayBuffer(8));
    dv.setUint16(0, 0x0044, true);              // velocidad, cadencia y potencia
    dv.setUint16(2, Math.round(speed * 100), true);
    dv.setUint16(4, Math.round(cadence * 2), true);
    dv.setInt16(6, Math.round(power), true);
    return dv;
  }
  function heart(bpm) {
    var dv = new DataView(new ArrayBuffer(2));
    dv.setUint8(0, 0);
    dv.setUint8(1, Math.round(bpm));
    return dv;
  }

  // Empieza al pie de la subida más dura de la Volta a Collserola
  function startPoint(route) {
    var ele = route.ele, best = 0, at = 0, w = 60;   // 60 puntos = 600 m
    for (var k = 0; k + w < ele.length; k += 5) {
      var g = ele[k + w] - ele[k];
      if (g > best) { best = g; at = k; }
    }
    return Math.max(0, at - 15) * 10;
  }

  // Si el navegador no admite hojas de estilo construidas (Safari antiguo), el panel saldría
  // sin estilos, como un bloque blanco: se le ponen con una etiqueta <style> o se esconde.
  async function ensureStyles() {
    var host = document.querySelector('grin-watt');
    var root = host && host.shadowRoot;
    if (!root) return;
    if (root.adoptedStyleSheets && root.adoptedStyleSheets.length) return;
    try {
      var css = await (await fetch('overlay.css')).text();
      var tag = document.createElement('style');
      tag.textContent = css;
      root.prepend(tag);
    } catch (e) {
      host.style.display = 'none';
    }
  }

  async function go() {
    await new Promise(function (r) { setTimeout(r, 400); });
    await ensureStyles();
    var shown = document.querySelector('grin-watt');
    if (shown) shown.classList.add('ready');
    var route = (globalThis.RO_ROUTES || []).find(function (r) { return r.id === 'bcn-volta-collserola-real'; }) || (globalThis.RO_ROUTES || [])[0];
    if (!route) return;
    I.usePresetRoute(route);
    R.progress = startPoint(route);
    T.state = 'on'; H.state = 'on';
    T.device = { name: 'Rodillo de ejemplo', id: 'demo' };
    H.device = { name: 'Banda de ejemplo', id: 'demo-hr' };
    // Punto de control simulado: el rodillo acepta la pendiente de la ruta
    I.C.cp = {
      writeValueWithResponse: async function (bytes) {
        setTimeout(function () { I.onCpResponse(new DataView(new Uint8Array([0x80, bytes[0], 0x01]).buffer)); }, 40);
      }
    };
    var host = document.querySelector('grin-watt');
    var rec = host && host.shadowRoot && host.shadowRoot.querySelector('button.rec');
    if (rec) rec.click(); else { S.rec = 'recording'; S.nextSample = Date.now(); }
    var t0 = Date.now();
    var hr = 150;
    setInterval(function () {
      var t = (Date.now() - t0) / 1000;
      var grade = R.gradeNow || 0;
      var target = 235 + Math.max(-60, Math.min(70, grade * 9));
      var surge = Math.pow(Math.max(0, Math.sin(t / 19)), 6) * 140;   // algún acelerón de vez en cuando
      var power = target + surge + Math.sin(t * 1.7) * 9 + (Math.random() - 0.5) * 14;
      var cadence = 88 - Math.max(0, grade) * 0.9 + Math.sin(t / 7) * 2 + (Math.random() - 0.5) * 2;
      hr += ((132 + power * 0.12) - hr) * 0.01;
      I.onIndoorBikeData(bikeData(power, cadence, 0));
      I.onHeartRate(heart(hr + Math.sin(t / 9)));
    }, 250);
    I.render();

    // Como si alguien moviera el ratón de vez en cuando: el panel se abre entero unos segundos
    // y, a los 4 s sin tocarlo, vuelve a quedarse en una línea para que se vea el vídeo.
    function wiggle() { document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); }
    var cycle = 30000, open = 4000;
    function showFull() {
      wiggle();
      var start = Date.now();
      var keep = setInterval(function () {
        if (Date.now() - start >= open) { clearInterval(keep); return; }
        wiggle();
      }, 1000);
    }
    var shot = window.GW_DEMO_SHOT;
    // La guía de inicio se abre sola al cargar: en la demo se cierra, salvo en sus capturas
    if (shot.indexOf('guide-') === 0) {
      var step = shot.slice(6);
      if (step === 'mode') { I.G.wo = true; I.G.rt = true; }
      setTimeout(function () { I.goGuide(step); }, 300);
      hideBar();
      return;
    }
    if (I.closeGuide) I.closeGuide(true);
    // Sin modo de captura, el ratón y el cambio de vídeo los lleva demo-tv.js
    if (!shot) return;
    function hideBar() { var b = host.shadowRoot.querySelector('.ro'); if (b) b.style.visibility = 'hidden'; }
    if (shot === 'workouts') {
      hideBar();
      await I.openLibrary();
    }
    if (shot === 'lib') {
      hideBar();
      await I.openRouteLibrary();
      setTimeout(function () {
        var root = host.shadowRoot;
        var tab = Array.prototype.find.call(root.querySelectorAll('button'), function (b) { return b.textContent.trim() === 'Emojis'; });
        if (tab) tab.click();
      }, 300);
    }
    function fakeRide(secs) {
      // Minutos de ejemplo por la ruta, para que el resumen y las medias tengan datos
      var samples = [], dist = 0, now = Date.now() - secs * 1000, h = 120;
      for (var k = 0; k < secs; k += 1) {
        var w = Math.round(210 + Math.sin(k / 240) * 40 + Math.pow(Math.max(0, Math.sin(k / 97)), 8) * 230 + (Math.random() - 0.5) * 30 + Math.min(1, k / 300) * 30);
        var kmh = 26 + Math.sin(k / 240) * -6 + (Math.random() - 0.5);
        h += ((120 + w * 0.17) - h) * 0.02;
        dist += kmh / 3.6;
        var idx = Math.min(route.ele.length - 1, Math.floor((startPoint(route) + dist) / 10));
        samples.push([now + k * 1000, w, Math.round(86 + (Math.random() - 0.5) * 6), Math.round(kmh * 100) / 100, Math.round(h), Math.round(dist * 10) / 10, 0, route.ele[idx], Math.round(startPoint(route) + dist)]);
      }
      S.samples = samples;
      S.distance = dist;
      S.sumPower = samples.reduce(function (a, x) { return a + x[1]; }, 0);
    }
    if (shot === 'calm' || shot === 'bar') { fakeRide(1394); S.nextSample = Date.now(); }
    if (shot === 'summary') {
      fakeRide(3120);
      await I.openSummary();
      hideBar();
    }
  }
  go();
})();
