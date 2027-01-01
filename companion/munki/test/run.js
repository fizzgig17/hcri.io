// Checks munki.js against the ESP32 bridge's C++ driver (src/munki_argyll.cpp): both are run against the same fake
// ColorMunki (fix.json: a synthetic calibration block and light shape made by gen.py) and the spectra compared with what
// the C++ driver printed (cpp_expected.txt, made by dump.cpp). Run:  node test/run.js
const fs = require('fs'), path = require('path');
const M = require('../munki.js');
const fix = JSON.parse(fs.readFileSync(path.join(__dirname, 'fix.json')));
const eeprom = Uint8Array.from(fix.eeprom), shape = fix.shape;
const TICK_S = 0.0000910, MIN_COUNT = 110, HIGHGAIN = 4.0;
let light = 0, stream = null;
function put32(b, o, v) { b[o] = v & 255; b[o+1] = (v>>8)&255; b[o+2] = (v>>16)&255; b[o+3] = (v>>>24)&255; }
const darkLevel = (j, T, gain) => 900 + 0.5 * j + (gain ? 400 : 100) * T;
const tx = {
  async ctrlIn(req, len) { const d = new Uint8Array(len); if (req === 0x86) { put32(d, 8, Math.round(TICK_S*1e6)); put32(d, 12, MIN_COUNT); } else if (req === 0x87) { d[0] = 3; } return d; },
  async ctrlOut(req, data) {
    const rd32 = (o) => data[o] | data[o+1]<<8 | data[o+2]<<16 | data[o+3]<<24;
    if (req === 0x81) stream = eeprom.slice(rd32(0), rd32(0) + rd32(4));
    else if (req === 0x80) {
      const gain = data[2], T = rd32(4) * TICK_S, n = rd32(8), out = new Uint8Array(274*n);
      for (let i = 0; i < n; i++) { const o = i*274, dl = Math.trunc(darkLevel(0, T, gain));
        for (let k = 0; k < 4; k++) { out[o+k*2] = dl & 255; out[o+k*2+1] = dl >> 8; }
        for (let j = 0; j < 128; j++) { const v = darkLevel(j, T, gain) + light * shape[j] * T * (gain ? HIGHGAIN : 1); const iv = v > 65535 ? 65535 : Math.trunc(v); out[o+(6+j)*2] = iv & 255; out[o+(6+j)*2+1] = iv >> 8; } }
      stream = out;
    }
  },
  async bulkIn(len) { const n = Math.min(len, stream.length), r = stream.slice(0, n); stream = stream.slice(n); return r; },
};
function parse(text) {
  const d = { spec: [], hires: [], absraw: [], light: [] };
  for (const l of text.split('\n')) { if (!l || l.startsWith('  [log]')) continue; const p = l.split(/\s+/);
    if (d[p[0]] && p[0] !== 'light') d[p[0]].push(p.slice(1).map(Number)); else if (p[0] === 'light') d.light.push(p); else d[p[0]] = p.slice(1); }
  return d;
}
(async () => {
  const drv = new M.Driver(tx, { log: () => {} });
  await drv.getFirmware(); const e = await drv.readCalibration(); light = 0; await drv.darkCalibrate();
  const got = { spec: [], hires: [], absraw: [], light: [] };
  for (const L of [400000, 9000, 300]) {
    light = L; const r = await drv.measureSpectrum(M.MODE_AMBIENT);
    got.light.push([L, r.result, r.nmeas, r.gain]); got.spec.push(Array.from(r.spectrum)); got.hires.push(Array.from(r.hires)); got.absraw.push(Array.from(drv.lastAbsraw()));
  }
  const exp = parse(fs.readFileSync(path.join(__dirname, 'cpp_expected.txt'), 'utf8'));
  let fails = 0, worst = 0;
  const check = (ok, msg) => { if (!ok) { fails++; console.log('FAIL', msg); } else console.log('ok  ', msg); };
  check(e.sumOk && drv.hiresReady() && drv.darkValid() && drv.highGainReady(), 'checksum, high resolution and high gain ready');
  ['spec', 'hires', 'absraw'].forEach((k) => got[k].forEach((row, i) => {
    const m = Math.max(...row.map((v, j) => Math.abs(v - exp[k][i][j]) / Math.max(Math.abs(exp[k][i][j]), 1e-9))); worst = Math.max(worst, m);
    check(row.length === exp[k][i].length && m < 1e-5, `${k} #${i} matches the C++ driver (max relative difference ${m.toExponential(2)})`);
  }));
  got.light.forEach((g, i) => { const x = exp.light[i]; console.log(`     light ${g[0]}: ${g[1]}, n ${g[2]}, gain ${g[3]} (C++: ${x.slice(3).join(' ')})`);
    check(g[2] === Number(x[x.indexOf('n') + 1]) && g[3] === Number(x[x.indexOf('gain') + 1]), `light ${g[0]}: same number of readings and gain as C++`); });
  // and the conversion to what hCRI.io wants
  const conv = M.toHcri({ spectrum: Float32Array.from(got.spec[1]), hires: Float32Array.from(got.hires[1]), result: 'OK' });
  check(conv.nm.length === 351 && conv.nm[0] === 380 && conv.nm[350] === 730 && conv.value.every((v) => v >= 0 && isFinite(v)) && M.lux(conv.value) > 0, `1 nm spectrum: 351 points, lux ${M.lux(conv.value).toFixed(1)}`);
  console.log(fails ? `\n${fails} FAILED` : `\nALL PASSED (worst difference ${worst.toExponential(2)})`); process.exit(fails ? 1 : 0);
})().catch((x) => { console.error(x); process.exit(1); });
