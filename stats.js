// GrinWatt · estadísticas, curva de potencia y serie de forma (CTL/ATL/TSB)
(() => {
  'use strict';

  const CURVE = [1, 5, 10, 30, 60, 120, 300, 600, 1200, 1800, 3600];
  const BESTS = [[5, '5 s'], [60, '1 min'], [300, '5 min'], [1200, '20 min']];
  // Zonas de pulso de Joe Friel para ciclismo, en % del pulso umbral (LTHR)
  const HR_ZONES = [
    { max: 0.81, name: 'Z1', label: 'Recuperación' },
    { max: 0.90, name: 'Z2', label: 'Resistencia' },
    { max: 0.94, name: 'Z3', label: 'Tempo' },
    { max: 1.00, name: 'Z4', label: 'Umbral' },
    { max: Infinity, name: 'Z5', label: 'VO2 y más' }
  ];
  const hrZoneIdx = (hr, lthr) => { const i = HR_ZONES.findIndex((z) => hr / lthr < z.max); return i === -1 ? HR_ZONES.length - 1 : i; };

  // Desacople aeróbico (Pa:Hr): cuánto cae la relación potencia/pulso de la primera mitad a la
  // segunda. Solo con 20 min o más de pulso y pedaleo. Menos del 5 % = buena base aeróbica.
  function decoupling(samples) {
    const pts = samples.filter((s) => s[4] > 0 && s[1] > 0);
    if (pts.length < 1200) return null;
    const half = Math.floor(pts.length / 2);
    const ef = (arr) => {
      let p = 0, hr = 0;
      for (const s of arr) { p += s[1]; hr += s[4]; }
      return hr ? p / hr : 0;
    };
    const a = ef(pts.slice(0, half)), b = ef(pts.slice(half));
    return a > 0 ? ((a - b) / a) * 100 : null;
  }

  const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const addDays = (ms, n) => { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); };

  // Trozos sin pausas (huecos de más de 5 s): NP y mejores potencias no mezclan antes y después de una pausa.
  function continuousBlocks(samples) {
    if (!samples.length) return [];
    const blocks = [];
    let cur = [samples[0]];
    for (let i = 1; i < samples.length; i += 1) {
      if (samples[i][0] - samples[i - 1][0] > 5000) {
        blocks.push(cur);
        cur = [];
      }
      cur.push(samples[i]);
    }
    if (cur.length) blocks.push(cur);
    return blocks;
  }

  function computeStats(samples, ftp, zoneFor, lthr = 0) {
    const n = samples.length;
    let totalP = 0, maxP = 0, sumHr = 0, nHr = 0, maxHr = 0, sumCad = 0, nCad = 0, inT = 0, nT = 0, elev = 0, lastAlt = null;
    const zoneSecs = [0, 0, 0, 0, 0, 0, 0];
    const hrZoneSecs = [0, 0, 0, 0, 0];

    for (let i = 0; i < n; i += 1) {
      const s = samples[i];
      const p = s[1];
      totalP += p;
      if (p > maxP) maxP = p;
      if (s[4] > 0) {
        sumHr += s[4]; nHr += 1; if (s[4] > maxHr) maxHr = s[4];
        if (lthr > 0) hrZoneSecs[hrZoneIdx(s[4], lthr)] += 1;
      }
      if (s[2] > 0) { sumCad += s[2]; nCad += 1; }
      const zIdx = zoneFor(p);
      if (zIdx >= 0 && zIdx < zoneSecs.length) zoneSecs[zIdx] += 1;
      if (s[6] > 0) { nT += 1; if (Math.abs(p - s[6]) <= Math.max(10, s[6] * 0.05)) inT += 1; }
      if (s[7] !== null && s[7] !== undefined) {
        if (lastAlt !== null && s[7] > lastAlt) elev += s[7] - lastAlt;
        lastAlt = s[7];
      }
    }

    const blocks = continuousBlocks(samples);
    const avgP = n ? totalP / n : 0;

    let s4 = 0, count30 = 0;
    for (const blk of blocks) {
      if (blk.length < 30) continue;
      const pre = new Float64Array(blk.length + 1);
      for (let i = 0; i < blk.length; i += 1) pre[i + 1] = pre[i] + blk[i][1];
      for (let i = 30; i <= blk.length; i += 1) {
        s4 += ((pre[i] - pre[i - 30]) / 30) ** 4;
        count30 += 1;
      }
    }
    const np = count30 > 0 ? (s4 / count30) ** 0.25 : avgP;
    const IF = ftp ? np / ftp : 0;

    const best = {};
    for (const w of CURVE) best[w] = null;
    for (const blk of blocks) {
      const mLen = blk.length;
      const pre = new Float64Array(mLen + 1);
      for (let i = 0; i < mLen; i += 1) pre[i + 1] = pre[i] + blk[i][1];
      for (const w of CURVE) {
        if (mLen < w) continue;
        let m = 0;
        for (let i = w; i <= mLen; i += 1) m = Math.max(m, pre[i] - pre[i - w]);
        const val = Math.round(m / w);
        if (best[w] === null || val > best[w]) best[w] = val;
      }
    }

    const dist = n ? samples[n - 1][5] : 0;
    return {
      n, start: samples[0][0], dist, kj: totalP / 1000, avgP, np, IF,
      tss: ftp ? ((n * np * IF) / (ftp * 3600)) * 100 : 0,
      maxP, avgHr: nHr ? sumHr / nHr : null, maxHr: maxHr || null, avgCad: nCad ? sumCad / nCad : null,
      avgSpd: n ? (dist / n) * 3.6 : 0, zoneSecs, best, compliance: nT >= 60 ? inT / nT : null, elev,
      hrZoneSecs: lthr > 0 && nHr ? hrZoneSecs : null, decoupling: decoupling(samples)
    };
  }

  // TSS estimado del entreno con tu FTP (los tramos libres cuentan como rodaje suave)
  function workoutTSS(segs, ftp) {
    const p = [];
    for (const s of segs) {
      for (let i = 0; i < s.dur; i += 1) {
        if (s.free) { p.push(0.5); continue; }
        const v = s.from + (s.to - s.from) * (i / Math.max(1, s.dur - 1));
        p.push(s.abs ? v / ftp : v);
      }
    }
    if (p.length < 30) return 0;
    let sum = 0, acc = 0, n = 0;
    for (let i = 0; i < p.length; i += 1) {
      sum += p[i];
      if (i >= 30) sum -= p[i - 30];
      if (i >= 29) { acc += (sum / 30) ** 4; n += 1; }
    }
    const np = (acc / n) ** 0.25;
    return Math.round((p.length / 3600) * np * np * 100);
  }

  // Fitness (CTL, 42 días), fatiga (ATL, 7 días) y forma (TSB = fitness − fatiga del día anterior)
  function fitnessSeries(sessions, days) {
    if (!sessions.length) return [];
    const byDay = new Map();
    for (const s of sessions) byDay.set(dayStart(s.at), (byDay.get(dayStart(s.at)) || 0) + (s.tss || 0));
    const today = dayStart(Date.now());
    let d = Math.min(...byDay.keys());
    let ctl = 0, atl = 0;
    const out = [];
    while (d <= today) {
      const tsb = ctl - atl;
      const tss = byDay.get(d) || 0;
      ctl += (tss - ctl) / 42;
      atl += (tss - atl) / 7;
      out.push({ d, ctl, atl, tsb });
      d = addDays(d, 1);
    }
    return out.slice(-days);
  }

  function weeklyLoad(sessions, weeks) {
    const now = new Date();
    const monday = dayStart(addDays(now.getTime(), -((now.getDay() + 6) % 7)));
    const out = [];
    for (let k = weeks - 1; k >= 0; k -= 1) {
      const from = addDays(monday, -7 * k), to = addDays(from, 7);
      const inWeek = sessions.filter((s) => s.at >= from && s.at < to);
      out.push({ from, tss: inWeek.reduce((a, s) => a + (s.tss || 0), 0), secs: inWeek.reduce((a, s) => a + s.secs, 0), n: inWeek.length });
    }
    return out;
  }

  globalThis.RO_STATS = { CURVE, BESTS, HR_ZONES, hrZoneIdx, decoupling, dayStart, addDays, computeStats, workoutTSS, fitnessSeries, weeklyLoad };
})();