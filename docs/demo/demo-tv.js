// Demostración: la pantalla va cambiando de vídeo (GrinWatt funciona con cualquiera) y un ratón
// de mentira entra y sale para enseñar que la barra se abre al moverlo y se queda en una línea sin él.
(function () {
  'use strict';
  if (window.GW_DEMO_SHOT) return;
  var VIDEOS = [
    { id: 'TuSgCSduDpo', start: 300, name: 'Ciclismo' },
    { id: 'OU254pcQCBM', start: 3, name: 'Los Simpson' },
    { id: 'aqz-KE-bpKQ', start: 60, name: 'Una película' },
    { id: 'BGtROJeMPeE', start: 40, name: 'League of Legends' }
  ];
  var SLOT = 14000;
  var i = 0;
  var cur = document.querySelector('.yt');
  window.GW_DEMO_NOW = VIDEOS[0];

  function make(v) {
    var f = document.createElement('iframe');
    f.className = 'yt';
    f.src = 'https://www.youtube-nocookie.com/embed/' + v.id + '?autoplay=1&start=' + v.start + '&mute=1&controls=0&playsinline=1&rel=0&iv_load_policy=3&disablekb=1&cc_load_policy=0';
    f.title = v.name + ', en YouTube';
    f.allow = 'autoplay; encrypted-media';
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.style.opacity = '0';
    document.body.prepend(f);
    return f;
  }
  // El siguiente vídeo se carga escondido y entra cuando ya está arrancando
  function next() {
    var n = (i + 1) % VIDEOS.length;
    var f = make(VIDEOS[n]);
    setTimeout(function () {
      f.style.opacity = '1';
      var old = cur;
      if (old) old.style.opacity = '0';
      setTimeout(function () { if (old) old.remove(); }, 700);
      cur = f; i = n;
      window.GW_DEMO_NOW = VIDEOS[n];
    }, 1800);
  }

  // Ratón: aparece abajo a la derecha, sube hacia la barra (se abre entera) y se va (a los 4 s se encoge)
  var NS = 'http://www.w3.org/2000/svg';
  var cursor = document.createElementNS(NS, 'svg');
  cursor.setAttribute('viewBox', '0 0 24 24');
  cursor.setAttribute('class', 'gw-cursor');
  var arrow = document.createElementNS(NS, 'path');
  arrow.setAttribute('d', 'M4 2l15 9.5-7 1.6-3.4 7.4z');
  arrow.setAttribute('fill', '#fff');
  arrow.setAttribute('stroke', '#000');
  arrow.setAttribute('stroke-width', '1.4');
  arrow.setAttribute('stroke-linejoin', 'round');
  cursor.append(arrow);
  document.body.append(cursor);
  function place(x, y) { cursor.style.left = x + 'px'; cursor.style.top = y + 'px'; }
  function wiggle() { document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); }
  function mouse() {
    var w = innerWidth, h = innerHeight;
    cursor.style.transition = 'none';
    place(w * 0.78, h * 0.86);
    void cursor.getBoundingClientRect();
    cursor.style.transition = '';
    cursor.style.opacity = '1';
    setTimeout(function () { place(w * 0.52, h * 0.34); }, 60);
    var n = 0;
    var t = setInterval(function () { wiggle(); if (++n >= 6) clearInterval(t); }, 250);
    setTimeout(function () { place(w * 0.64, h * 0.62); }, 1600);
    setTimeout(function () { cursor.style.opacity = "0"; }, 2700);
  }

  function slot() {
    setTimeout(mouse, 3500);
    setTimeout(next, SLOT - 1800);
  }
  setTimeout(function () { slot(); setInterval(slot, SLOT); }, 1200);
})();
