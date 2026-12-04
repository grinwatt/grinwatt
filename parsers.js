// GrinWatt · parsers de entrenamientos, rutas GPX y exportación TCX
// Tramo de entreno: { dur (s), from, to, abs (true = vatios, false = fracción de FTP), free, cad }
(() => {
  'use strict';

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function attrsOf(s) {
    const a = {};
    s.replace(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, (_, k, v1, v2) => {
      a[k.toLowerCase()] = v1 !== undefined ? v1 : v2;
      return '';
    });
    return a;
  }

  function parseZWO(text) {
    const name = ((text.match(/<name>([\s\S]*?)<\/name>/i) || [])[1] || '').trim();
    const body = (text.match(/<workout>([\s\S]*?)<\/workout>/i) || [])[1];
    if (!body) throw new Error('no encuentro el bloque <workout>');
    const segs = [];
    const frac = (v) => (v > 5 ? v / 100 : v);   // acepta 0.75 o 75
    const push = (dur, from, to, cad) => {
      if (!(dur > 0) || isNaN(from) || isNaN(to)) return;
      segs.push({ dur: Math.round(dur), from: frac(from), to: frac(to), abs: false, free: false, cad: cad || null });
    };
    const events = [];
    let elemFirst = 0;
    const re = /<\s*([A-Za-z]+)\b([^>]*?)\/?>/g;
    let m;
    while ((m = re.exec(body))) {
      const tag = m[1].toLowerCase();
      const a = attrsOf(m[2]);
      const num = (k) => (a[k] !== undefined ? parseFloat(a[k]) : NaN);
      const dur = num('duration');
      const cad = num('cadence') || null;
      if (tag === 'textevent' || tag === 'textnotification') {
        // Mensajes del entreno: su tiempo cuenta desde el inicio del bloque que los contiene.
        const msg = (a.message || a.text || '').trim();
        if (msg) events.push({ seg: elemFirst, off: num('timeoffset') || 0, msg });
        continue;
      }
      elemFirst = segs.length;
      if (tag === 'steadystate' || tag === 'solidstate') {
        let p = num('power');
        if (isNaN(p)) p = (num('powerlow') + num('powerhigh')) / 2;
        push(dur, p, p, cad);
      } else if (tag === 'warmup' || tag === 'cooldown' || tag === 'ramp') {
        let lo = num('powerlow'), hi = num('powerhigh');
        if (isNaN(lo) || isNaN(hi)) { lo = hi = num('power'); }
        push(dur, lo, hi, cad);
      } else if (tag === 'intervalst') {
        const rep = Math.max(1, Math.round(num('repeat') || 1));
        let onP = num('onpower'), offP = num('offpower');
        if (isNaN(onP)) onP = (num('poweronlow') + num('poweronhigh')) / 2;
        if (isNaN(offP)) offP = (num('powerofflow') + num('poweroffhigh')) / 2;
        for (let r = 0; r < rep; r += 1) {
          push(num('onduration'), onP, onP, cad);
          push(num('offduration'), offP, offP, num('cadenceresting') || null);
        }
      } else if (tag === 'freeride' || tag === 'maxeffort') {
        if (dur > 0) segs.push({ dur: Math.round(dur), from: 0, to: 0, abs: false, free: true, cad: null });
      } else if (dur > 0 && !isNaN(num('power'))) {
        push(dur, num('power'), num('power'), cad);
      }
    }
    return { name, segs, events, ftp: null };
  }

  function parseErgMrc(text) {
    const header = (text.match(/\[COURSE HEADER\]([\s\S]*?)\[END COURSE HEADER\]/i) || [])[1] || '';
    const data = (text.match(/\[COURSE DATA\]([\s\S]*?)\[END COURSE DATA\]/i) || [])[1];
    if (!data) throw new Error('no encuentro [COURSE DATA]');
    const percent = /MINUTES\s+PERCENT/i.test(header);
    const ftpM = header.match(/^\s*FTP\s*=\s*([\d.]+)/im);
    const name = ((header.match(/^\s*DESCRIPTION\s*=\s*(.+)$/im) || [])[1] || '').trim();
    const pts = data.trim().split(/\r?\n/)
      .map((l) => l.trim().split(/[\s,;]+/).map(Number))
      .filter((p) => p.length >= 2 && !isNaN(p[0]) && !isNaN(p[1]));
    const segs = [];
    for (let i = 0; i < pts.length - 1; i += 1) {
      const dur = Math.round((pts[i + 1][0] - pts[i][0]) * 60);
      if (dur < 1) continue;
      let a = pts[i][1], b = pts[i + 1][1];
      if (percent) { a /= 100; b /= 100; }
      segs.push({ dur, from: a, to: b, abs: !percent, free: false, cad: null });
    }
    return { name, segs, ftp: ftpM ? Math.round(parseFloat(ftpM[1])) : null };
  }

  function haversine(a, b) {
    const rad = Math.PI / 180, dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(x)));
  }

  function parseGPX(text) {
    const name = ((text.match(/<trk>[\s\S]*?<name>([\s\S]*?)<\/name>/i) || text.match(/<name>([\s\S]*?)<\/name>/i) || [])[1] || '')
      .replace(/<!\[CDATA\[|\]\]>/g, '').trim();
    const pts = [];
    const re = /<(trkpt|rtept)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let m;
    while ((m = re.exec(text))) {
      const a = attrsOf(m[2]);
      const ele = (m[3].match(/<ele>\s*([-\d.]+)\s*<\/ele>/i) || [])[1];
      if (a.lat === undefined || a.lon === undefined || ele === undefined) continue;
      pts.push([parseFloat(a.lat), parseFloat(a.lon), parseFloat(ele)]);
    }
    if (pts.length < 2) throw new Error('la ruta no tiene puntos con altitud');
    // Altitud: se quitan los picos sueltos del GPS (mediana de 3 puntos) y, si la ruta acaba donde
    // empieza, se igualan el principio y el final para que la vuelta cierre sin escalón.
    const e0 = pts.map((p) => p[2]), last = pts.length - 1;
    const med = (a, b, c) => Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
    if (pts.length >= 3) {
      for (let i = 0; i <= last; i += 1) {
        if (i === 0) pts[i][2] = med(e0[0], e0[1], e0[2]);
        else if (i === last) pts[i][2] = med(e0[last], e0[last - 1], e0[last - 2]);
        else pts[i][2] = med(e0[i - 1], e0[i], e0[i + 1]);
      }
    }
    if (haversine(pts[0], pts[last]) < 150) {
      const avg = (pts[0][2] + pts[last][2]) / 2;
      pts[0][2] = avg;
      pts[last][2] = avg;
    }
    const dist = [0];
    for (let i = 1; i < pts.length; i += 1) dist.push(dist[i - 1] + haversine(pts[i - 1], pts[i]));
    const len = dist[dist.length - 1];
    if (len < 200) throw new Error('la ruta es demasiado corta');
    // Remuestreo cada 10 m y suavizado de la altitud (media móvil de 70 m)
    const step = 10, n = Math.floor(len / step) + 1, raw = new Float32Array(n);
    const lat = new Array(n), lon = new Array(n);
    let j = 0;
    for (let k = 0; k < n; k += 1) {
      const d = k * step;
      while (j < dist.length - 2 && dist[j + 1] < d) j += 1;
      const span = dist[j + 1] - dist[j] || 1;
      const f = clamp((d - dist[j]) / span, 0, 1);
      raw[k] = pts[j][2] + ((pts[j + 1][2] - pts[j][2]) * f);
      lat[k] = Math.round((pts[j][0] + (pts[j + 1][0] - pts[j][0]) * f) * 1e6) / 1e6;
      lon[k] = Math.round((pts[j][1] + (pts[j + 1][1] - pts[j][1]) * f) * 1e6) / 1e6;
    }
    const ele = new Float32Array(n);
    for (let k = 0; k < n; k += 1) {
      let sum = 0, c = 0;
      for (let q = Math.max(0, k - 3); q <= Math.min(n - 1, k + 3); q += 1) { sum += raw[q]; c += 1; }
      ele[k] = sum / c;
    }
    return { name, ele: Array.from(ele, (v) => Math.round(v * 10) / 10), lat, lon, len: Math.round(len) };
  }

  // ---------------------------------------------------------------------------
  // Archivo FIT (el formato propio de Garmin): lo leen Garmin Connect, Strava y TrainingPeaks.
  // Va marcado como ciclismo «virtual» si la sesión lleva ruta (con mapa y perfil) o «indoor» si no,
  // con una vuelta por cada corte de «laps», pausas como eventos del temporizador y NP / IF / TSS.
  // ---------------------------------------------------------------------------
  const FIT_EPOCH = 631065600;               // 31-12-1989 00:00 UTC, en segundos Unix
  const CRC_TABLE = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401,
    0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400];
  function fitCrc(bytes, from = 0, to = bytes.length) {
    let crc = 0;
    for (let i = from; i < to; i += 1) {
      const b = bytes[i];
      let t = CRC_TABLE[crc & 0xF]; crc = (crc >> 4) & 0x0FFF; crc = crc ^ t ^ CRC_TABLE[b & 0xF];
      t = CRC_TABLE[crc & 0xF]; crc = (crc >> 4) & 0x0FFF; crc = crc ^ t ^ CRC_TABLE[(b >> 4) & 0xF];
    }
    return crc;
  }
  // Tipos base FIT: tamaño y valor «sin dato»
  const T = {
    enum: [0x00, 1, 0xFF], uint8: [0x02, 1, 0xFF], uint16: [0x84, 2, 0xFFFF], sint32: [0x85, 4, 0x7FFFFFFF],
    uint32: [0x86, 4, 0xFFFFFFFF], uint32z: [0x8C, 4, 0], string: [0x07, 0, 0]
  };

  function buildFIT(samples, opts = {}) {
    const { route = null, laps = [], stats = null, ftp = 0, productName = 'GrinWatt' } = opts;
    const n = samples.length;
    if (!n) return new Uint8Array();
    const gps = !!(route && route.ele && route.lat && samples.some((x) => x[8] !== null && x[8] !== undefined));
    const SPORT = 2;                          // ciclismo
    const SUB = gps ? 58 : 6;                  // 58 = virtual_activity, 6 = indoor_cycling
    const ts = (ms) => Math.round(ms / 1000) - FIT_EPOCH;
    const semi = (deg) => Math.round(deg * (2 ** 31 / 180));
    const coordAt = (pos) => {
      const f = clamp(pos, 0, route.len) / route.step;
      const i = Math.min(route.lat.length - 1, Math.floor(f));
      const k = Math.min(route.lat.length - 1, i + 1);
      const t = f - i;
      return [route.lat[i] + (route.lat[k] - route.lat[i]) * t, route.lon[i] + (route.lon[k] - route.lon[i]) * t];
    };

    const out = [];
    const dv = new DataView(new ArrayBuffer(4));
    const put = (type, v) => {
      const [, size, invalid] = T[type];
      const val = v === null || v === undefined || Number.isNaN(v) ? invalid : v;
      if (size === 1) out.push(val & 0xFF);
      else if (size === 2) out.push(val & 0xFF, (val >> 8) & 0xFF);
      else {
        if (type === 'sint32') dv.setInt32(0, val, true); else dv.setUint32(0, val >>> 0, true);
        out.push(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
      }
    };
    const defs = {};
    // fields: [nombre, nº de campo, tipo, tamaño de texto]
    const define = (local, global, fields) => {
      defs[local] = fields;
      out.push(0x40 | local, 0, 0, global & 0xFF, (global >> 8) & 0xFF, fields.length);
      for (const [, num, type, strLen] of fields) out.push(num, type === 'string' ? strLen : T[type][1], T[type][0]);
    };
    const write = (local, values) => {
      out.push(local);
      for (const [name, , type, strLen] of defs[local]) {
        if (type === 'string') {
          const bytes = new TextEncoder().encode(values[name] || '').slice(0, strLen - 1);
          for (let i = 0; i < strLen; i += 1) out.push(i < bytes.length ? bytes[i] : 0);
        } else put(type, values[name]);
      }
    };
    const clampInt = (v, max) => (v === null || v === undefined ? null : Math.max(0, Math.min(max, Math.round(v))));

    // file_id (0)
    define(0, 0, [['type', 0, 'enum'], ['manufacturer', 1, 'uint16'], ['product', 2, 'uint16'],
      ['serial', 3, 'uint32z'], ['created', 4, 'uint32'], ['productName', 8, 'string', 20]]);
    write(0, { type: 4, manufacturer: 255, product: 1, serial: 20251201, created: ts(samples[0][0]), productName });

    // event (21): temporizador en marcha / parado (las pausas quedan marcadas)
    define(1, 21, [['timestamp', 253, 'uint32'], ['event', 0, 'enum'], ['eventType', 1, 'enum']]);
    // record (20): un punto por segundo
    define(2, 20, [['timestamp', 253, 'uint32'], ['lat', 0, 'sint32'], ['lon', 1, 'sint32'], ['alt', 2, 'uint16'],
      ['dist', 5, 'uint32'], ['speed', 6, 'uint16'], ['power', 7, 'uint16'], ['hr', 3, 'uint8'], ['cad', 4, 'uint8']]);

    write(1, { timestamp: ts(samples[0][0]), event: 0, eventType: 0 });
    for (let i = 0; i < n; i += 1) {
      const [t, p, cad, kmh, hr, dist, , alt, rpos] = samples[i];
      if (i > 0 && t - samples[i - 1][0] > 2500) {      // pausa: el temporizador se para y vuelve a arrancar
        write(1, { timestamp: ts(samples[i - 1][0]), event: 0, eventType: 4 });
        write(1, { timestamp: ts(t), event: 0, eventType: 0 });
      }
      let lat = null, lon = null;
      if (gps && rpos !== null && rpos !== undefined) [lat, lon] = coordAt(rpos).map(semi);
      write(2, {
        timestamp: ts(t), lat, lon,
        alt: alt !== null && alt !== undefined ? clampInt((alt + 500) * 5, 0xFFFE) : null,
        dist: clampInt(dist * 100, 0xFFFFFFFE), speed: clampInt((kmh / 3.6) * 1000, 0xFFFE),
        power: clampInt(p, 0xFFFE), hr: hr > 0 ? clampInt(hr, 254) : null, cad: clampInt(cad, 254)
      });
    }
    write(1, { timestamp: ts(samples[n - 1][0]), event: 0, eventType: 4 });

    // Resumen de un tramo (vuelta o sesión entera)
    const summarize = (a, b) => {
      let sumP = 0, maxP = 0, sumHr = 0, nHr = 0, maxHr = 0, sumCad = 0, nCad = 0, maxSpd = 0, asc = 0, lastAlt = null;
      for (let i = a; i < b; i += 1) {
        const s = samples[i];
        sumP += s[1]; if (s[1] > maxP) maxP = s[1];
        if (s[4] > 0) { sumHr += s[4]; nHr += 1; if (s[4] > maxHr) maxHr = s[4]; }
        if (s[2] > 0) { sumCad += s[2]; nCad += 1; }
        if (s[3] / 3.6 > maxSpd) maxSpd = s[3] / 3.6;
        if (s[7] !== null && s[7] !== undefined) { if (lastAlt !== null && s[7] > lastAlt) asc += s[7] - lastAlt; lastAlt = s[7]; }
      }
      const secs = b - a;
      const dist = Math.max(0, samples[b - 1][5] - (a > 0 ? samples[a - 1][5] : 0));
      return {
        start: ts(samples[a][0]), end: ts(samples[b - 1][0]),
        elapsed: clampInt((samples[b - 1][0] - samples[a][0] + 1000) * 1, 0xFFFFFFFE), timer: secs * 1000,
        dist: clampInt(dist * 100, 0xFFFFFFFE), avgSpd: secs ? clampInt((dist / secs) * 1000, 0xFFFE) : null, maxSpd: clampInt(maxSpd * 1000, 0xFFFE),
        avgP: secs ? clampInt(sumP / secs, 0xFFFE) : null, maxP: clampInt(maxP, 0xFFFE),
        avgHr: nHr ? clampInt(sumHr / nHr, 254) : null, maxHr: maxHr ? clampInt(maxHr, 254) : null,
        avgCad: nCad ? clampInt(sumCad / nCad, 254) : null, asc: clampInt(asc, 0xFFFE), kcal: clampInt(sumP / 1000, 0xFFFE)
      };
    };

    // lap (19)
    define(3, 19, [['timestamp', 253, 'uint32'], ['event', 0, 'enum'], ['eventType', 1, 'enum'], ['start', 2, 'uint32'],
      ['elapsed', 7, 'uint32'], ['timer', 8, 'uint32'], ['dist', 9, 'uint32'], ['kcal', 11, 'uint16'], ['avgSpd', 13, 'uint16'],
      ['maxSpd', 14, 'uint16'], ['avgHr', 15, 'uint8'], ['maxHr', 16, 'uint8'], ['avgCad', 17, 'uint8'], ['avgP', 19, 'uint16'],
      ['maxP', 20, 'uint16'], ['asc', 21, 'uint16'], ['sport', 25, 'enum'], ['subSport', 39, 'enum'], ['index', 254, 'uint16']]);
    const cuts = [...new Set([0, ...laps.filter((i) => i > 0 && i < n), n])].sort((x, y) => x - y);
    let nLaps = 0;
    for (let c = 0; c < cuts.length - 1; c += 1) {
      if (cuts[c + 1] <= cuts[c]) continue;
      const L = summarize(cuts[c], cuts[c + 1]);
      write(3, { ...L, timestamp: L.end, event: 9, eventType: 1, sport: SPORT, subSport: SUB, index: nLaps });
      nLaps += 1;
    }

    // session (18)
    define(4, 18, [['timestamp', 253, 'uint32'], ['event', 0, 'enum'], ['eventType', 1, 'enum'], ['start', 2, 'uint32'],
      ['sport', 5, 'enum'], ['subSport', 6, 'enum'], ['elapsed', 7, 'uint32'], ['timer', 8, 'uint32'], ['dist', 9, 'uint32'],
      ['kcal', 11, 'uint16'], ['avgSpd', 14, 'uint16'], ['maxSpd', 15, 'uint16'], ['avgHr', 16, 'uint8'], ['maxHr', 17, 'uint8'],
      ['avgCad', 18, 'uint8'], ['avgP', 20, 'uint16'], ['maxP', 21, 'uint16'], ['asc', 22, 'uint16'], ['firstLap', 25, 'uint16'],
      ['numLaps', 26, 'uint16'], ['np', 34, 'uint16'], ['tss', 35, 'uint16'], ['if', 36, 'uint16'], ['ftp', 45, 'uint16'],
      ['index', 254, 'uint16']]);
    const Ssum = summarize(0, n);
    write(4, {
      ...Ssum, timestamp: Ssum.end, event: 8, eventType: 1, sport: SPORT, subSport: SUB, firstLap: 0, numLaps: nLaps, index: 0,
      np: stats ? clampInt(stats.np, 0xFFFE) : null, tss: stats && ftp ? clampInt(stats.tss * 10, 0xFFFE) : null,
      if: stats && ftp ? clampInt(stats.IF * 1000, 0xFFFE) : null, ftp: ftp ? clampInt(ftp, 0xFFFE) : null
    });

    // activity (34)
    define(5, 34, [['timestamp', 253, 'uint32'], ['timer', 0, 'uint32'], ['sessions', 1, 'uint16'], ['type', 2, 'enum'],
      ['event', 3, 'enum'], ['eventType', 4, 'enum'], ['local', 5, 'uint32']]);
    const endTs = Ssum.end;
    write(5, { timestamp: endTs, timer: n * 1000, sessions: 1, type: 0, event: 26, eventType: 1,
      local: endTs - Math.round(new Date(samples[n - 1][0]).getTimezoneOffset() * 60) });

    // Cabecera de 14 bytes + datos + CRC
    const dataLen = out.length;
    const head = [14, 0x20, 2132 & 0xFF, (2132 >> 8) & 0xFF, dataLen & 0xFF, (dataLen >> 8) & 0xFF, (dataLen >> 16) & 0xFF, (dataLen >>> 24) & 0xFF, 0x2E, 0x46, 0x49, 0x54];
    const hcrc = fitCrc(head);
    const file = new Uint8Array(14 + dataLen + 2);
    file.set(head, 0);
    file[12] = hcrc & 0xFF; file[13] = hcrc >> 8;
    file.set(out, 14);
    const crc = fitCrc(file, 0, 14 + dataLen);
    file[14 + dataLen] = crc & 0xFF; file[15 + dataLen] = crc >> 8;
    return file;
  }

  globalThis.RO_PARSERS = { attrsOf, parseZWO, parseErgMrc, parseGPX, buildFIT };
})();
