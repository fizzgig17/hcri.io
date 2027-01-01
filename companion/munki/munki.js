// SPDX-License-Identifier: AGPL-3.0-or-later
// X-Rite ColorMunki Photo / Design (USB 0971:2007) driver in JavaScript, for the browser (WebUSB) and for Node tests.
//
// PORTED FROM the hCRI ESP32 bridge firmware (src/munki_argyll.cpp), which is itself PORTED FROM ArgyllCMS
// (spectro/munki_imp.c, https://github.com/capnm/ArgyllCMS, Copyright Graeme W. Gill, AGPL-3.0). This file is a derived
// work and carries the AGPL-3.0 licence of the original. Keep the Argyll-derived code in this one file, behind the small
// interface at the bottom, so it can be replaced by an independent rewrite later.
//
// The driver does no USB itself. It is given a "transport" with three async methods:
//   ctrlIn(request, length)  -> Uint8Array      vendor request, device to host (bmRequestType 0xC0)
//   ctrlOut(request, bytes)  -> undefined       vendor request, host to device (bmRequestType 0x40)
//   bulkIn(length, timeoutMs)-> Uint8Array      read up to `length` bytes from bulk IN endpoint 0x81 (fewer = short packet)
//   drain()                  -> undefined       (optional) throw away anything the instrument is still sending
// A reading is ambient mode only, as on the bridge: dark calibration with the dial on CALIBRATION, then readings.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Munki = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var NRAW = 128, HR_N = 106;
  var HR_WIDTH = 10.0 / 3.0, HR_SHORT = 380.0, HR_LONG = 730.0, HR_MIN_WL = 400.0, HR_MAXCOEF = 12;
  var MAX_INT = 4.5, TARG_MAX_INT = 2.0, TARG_SCALE = 0.90, TARG_SCALE2 = 0.15, DARK_T1 = 2.0, READ_TIME = 1.0, LOW_READ_TIME = 8.0;
  var MODE_AMBIENT = 0, MODE_EMISSION = 1, MODE_PROJECTOR = 2;
  var POS = { PROJ: 0, SURF: 1, CALIB: 2, AMBIENT: 3 };
  var POS_NAME = ['Projector', 'Surface', 'Calibration', 'Ambient'];
  var MK_UNITS = 0.001;   // the driver gives mW/m^2/nm; hCRI.io wants W/m^2/nm

  // CIE 1931 Y (photopic luminosity), 380..780 nm in 5 nm steps, as in the bridge firmware (metrics_tables.h).
  var CMF_Y = [3.9e-05,6.4e-05,0.00012,0.000217,0.000396,0.00064,0.00121,0.00218,0.004,0.0073,0.0116,0.01684,0.023,0.0298,0.038,0.048,0.06,0.0739,0.09098,0.1126,0.13902,0.1693,0.20802,0.2586,0.323,0.4073,0.503,0.6082,0.71,0.7932,0.862,0.91485,0.954,0.9803,0.99495,1.0,0.995,0.9786,0.952,0.9154,0.87,0.8163,0.757,0.6949,0.631,0.5668,0.503,0.4412,0.381,0.321,0.265,0.217,0.175,0.1382,0.107,0.0816,0.061,0.04458,0.032,0.0232,0.017,0.01192,0.00821,0.005723,0.004102,0.002929,0.002091,0.001484,0.001047,0.00074,0.00052,0.000361,0.000249,0.000172,0.00012,8.5e-05,6e-05,4.2e-05,3e-05,2.1e-05,1.5e-05];
  function interp5(t, w) {
    if (w <= 380) return t[0];
    if (w >= 780) return t[80];
    var x = (w - 380) / 5.0, k = Math.floor(x), q = x - k;
    return t[k] * (1 - q) + t[k + 1] * q;
  }

  var fr = Math.fround;
  function buf2int(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) | 0; }
  function buf2uint(b, o) { return buf2int(b, o) >>> 0; }
  function int2buf(b, o, v) { b[o] = v & 255; b[o + 1] = (v >> 8) & 255; b[o + 2] = (v >> 16) & 255; b[o + 3] = (v >> 24) & 255; }
  function u16at(b, o) { return b[o] | (b[o + 1] << 8); }
  function i16at(b, o) { return ((b[o] | (b[o + 1] << 8)) << 16) >> 16; }
  var f32tmp = new DataView(new ArrayBuffer(4));
  function f32at(b, o) { f32tmp.setUint8(0, b[o]); f32tmp.setUint8(1, b[o + 1]); f32tmp.setUint8(2, b[o + 2]); f32tmp.setUint8(3, b[o + 3]); return f32tmp.getFloat32(0, true); }

  // Natural cubic spline through (x[i], y[i]), x ascending; end cubics extrapolate.
  function Spline(xs, ys) {
    var n = xs.length, x = xs.slice(), y = ys.slice(), m = new Array(n).fill(0), u = new Array(n).fill(0);
    for (var i = 1; i < n - 1; i++) {
      var sig = (x[i] - x[i - 1]) / (x[i + 1] - x[i - 1]), p = sig * m[i - 1] + 2.0;
      m[i] = (sig - 1.0) / p;
      u[i] = (y[i + 1] - y[i]) / (x[i + 1] - x[i]) - (y[i] - y[i - 1]) / (x[i] - x[i - 1]);
      u[i] = (6.0 * u[i] / (x[i + 1] - x[i - 1]) - sig * u[i - 1]) / p;
    }
    m[n - 1] = 0;
    for (var k = n - 2; k >= 0; k--) m[k] = m[k] * m[k + 1] + u[k];
    this.at = function (v) {
      var k = 0;
      if (v >= x[n - 1]) k = n - 2;
      else if (v > x[0]) { k = 0; while (k < n - 2 && x[k + 1] < v) k++; }
      var h = x[k + 1] - x[k], a = (x[k + 1] - v) / h, b = (v - x[k]) / h;
      return a * y[k] + b * y[k + 1] + ((a * a * a - a) * m[k] + (b * b * b - b) * m[k + 1]) * (h * h) / 6.0;
    };
  }

  function hrWl(j) { return HR_SHORT + j * (HR_LONG - HR_SHORT) / (HR_N - 1.0); }
  function hrShape(wi, x) { wi = wi / Math.sqrt(2.0 * Math.log(2.0)); x = x / wi; return Math.exp(-(x * x)); }

  function Driver(transport, opts) {
    opts = opts || {};
    var self = this;
    var now = opts.now || function () { return Date.now(); };
    var tx = transport;
    var fw = null, cal = null, calSize = 0, tickUs = 0;
    var dark = [{ valid: false }, { valid: false }];
    var highgain = 0, darkAt = 0;
    var hr = null;                    // the high-resolution tables (built when the calibration block is read)
    var cancelFlag = false;
    var lastErr = '';
    var lastAbsraw = new Float32Array(NRAW);
    var lastHires = new Float32Array(HR_N);
    self.log = opts.log || function () {};

    function setErr(s) { lastErr = s; self.log('munki: ' + s); }
    self.lastError = function () { return lastErr; };
    self.cancel = function () { cancelFlag = true; };
    self.clearCancel = function () { cancelFlag = false; };
    function cancelled() { return cancelFlag; }
    self.lastAbsraw = function () { return lastAbsraw; };
    self.lastHires = function () { return lastHires; };
    self.calibration = function () { return cal; };

    // ---- the instrument's own requests ----
    self.reset = function () { fw = null; dark[0] = { valid: false }; dark[1] = { valid: false }; highgain = 0; };

    self.getFirmware = async function () {
      if (fw) return fw;
      var p = await tx.ctrlIn(0x86, 24);
      fw = { fwMajor: buf2int(p, 0), fwMinor: buf2int(p, 4), tickDur: buf2int(p, 8), minIntCount: buf2int(p, 12), eeBlocks: buf2int(p, 16), eeBlockSize: buf2int(p, 20) };
      tickUs = fw.tickDur;
      return fw;
    };
    self.getVersion = async function () {
      var p = await tx.ctrlIn(0x85, 36), s = '';
      for (var i = 0; i < 36 && p[i]; i++) s += (p[i] < 32 || p[i] > 126) ? '?' : String.fromCharCode(p[i]);
      return s;
    };
    self.getChipId = async function () { var p = await tx.ctrlIn(0x8A, 8), s = []; for (var i = 0; i < 8; i++) s.push(('0' + p[i].toString(16)).slice(-2)); return s.join(''); };
    // {pos: 0..3, button: bool}. pos 3 = ambient, 2 = calibration, 1 = surface, 0 = projector.
    self.getStatus = async function () { var p = await tx.ctrlIn(0x87, 2); return { pos: p[0], button: p[1] === 1 }; };

    // Vendor request 0x81 asks for the bytes, which then arrive on the bulk IN endpoint; read in 4 KB pieces like the bridge.
    async function bulkStream(total, timeoutMs) {
      var out = new Uint8Array(total), off = 0;
      while (off < total) {
        var chunk = Math.min(4096, total - off), alloc = Math.ceil(chunk / 64) * 64;
        var d = await tx.bulkIn(alloc, timeoutMs);
        if (d.length < chunk) { setErr('BULK GOT ' + d.length + '/' + chunk); throw new Error('The ColorMunki sent too little data (' + d.length + ' of ' + chunk + ' bytes).'); }
        out.set(d.subarray(0, chunk), off);
        off += chunk;
      }
      return out;
    }
    async function readEeprom(addr, size) {
      var p = new Uint8Array(8);
      int2buf(p, 0, addr); int2buf(p, 4, size);
      await tx.ctrlOut(0x81, p);
      return bulkStream(size, 6000);
    }
    self.readEeprom = readEeprom;

    // Argyll munki_imp_init(): size at offset 4, that many bytes from 0, 32 bit words summed with the stored checksum (offset 8) zeroed.
    self.readCalibration = async function () {
      cal = null; calSize = 0; hr = null;
      var sz = await readEeprom(4, 4), n = buf2int(sz, 0);
      if (n < 12 || n > 2 * 8192) throw new Error('The ColorMunki calibration block has an odd size (' + n + ').');
      var ru = (n + 3) & ~3, b = new Uint8Array(ru), got = await readEeprom(0, n);
      b.set(got, 0);
      var stored = buf2uint(b, 8);
      b[8] = b[9] = b[10] = b[11] = 0;
      var sum = 0;
      for (var i = 0; i < ru - 3; i += 4) sum = (sum + buf2uint(b, i)) >>> 0;
      var info = { size: n, calVersion: u16at(b, 0), compatVersion: u16at(b, 2), sumStored: stored, sumCalc: sum, sumOk: sum === stored };
      cal = b; calSize = n;
      if (info.sumOk) { try { hr = buildHires(b); } catch (e) { hr = null; self.log('high resolution not available: ' + e.message); } }
      return info;
    };
    self.hiresReady = function () { return !!hr; };

    function getParams() {
      if (!cal || tickUs <= 0) return null;
      return { minS: u16at(cal, 5400), optS: u16at(cal, 5402), maxS: u16at(cal, 5404), satLimit: u16at(cal, 5406),
               calInt: f32at(cal, 5408) * 1e-3, preheat: buf2int(cal, 5412) * 1e-3, wait: buf2int(cal, 5416) * 1e-3,
               holdDuty: u16at(cal, 5420), invalid: u16at(cal, 5422) * 1e-3, tick: tickUs * 1e-6 };
    }
    function minIntTime(pr) { return fw && fw.minIntCount > 0 ? pr.tick * fw.minIntCount : pr.tick * 224.0; }

    // ---- one averaged raw reading ----
    // Each reading is 137 little endian 16 bit values: 6 leading (the first 4 are shielded cells), 128 bands, 3 trailing (the last = LED temperature).
    async function measureRaw(lamp, gain, inttime, ninvalid, nmeas) {
      var pr = getParams();
      if (!pr || nmeas < 1 || ninvalid < 0) { setErr('NO PARAMS'); throw new Error('The ColorMunki calibration data has not been read.'); }
      var total = ninvalid + nmeas;
      var clocks = Math.floor(inttime / pr.tick + 0.5); if (clocks < 1) clocks = 1;
      var cmd = new Uint8Array(12);
      cmd[0] = lamp ? 1 : 0; cmd[1] = 0; cmd[2] = gain ? 1 : 0; cmd[3] = pr.holdDuty & 255;
      int2buf(cmd, 4, clocks); int2buf(cmd, 8, total);
      await tx.ctrlOut(0x80, cmd);
      var timeout = 2000 + Math.floor(clocks * pr.tick * total * 1000.0), data;
      try { data = await bulkStream(274 * total, timeout); }
      catch (e) { if (tx.drain) { try { await tx.drain(); } catch (x) {} } throw e; }
      var acc = new Float64Array(NRAW), shielded = 0, led = 0, peak = 0, counted = 0;
      for (var i = ninvalid; i < total; i++) {
        var o = i * 274;
        for (var k = 0; k < 4; k++) shielded += u16at(data, o + k * 2);
        for (var j = 0; j < NRAW; j++) { var v = u16at(data, o + (6 + j) * 2); acc[j] += v; if (v > peak) peak = v; }
        led += u16at(data, o + 136 * 2);
        counted++;
      }
      var band = new Float32Array(NRAW), sum = 0;
      for (var q = 0; q < NRAW; q++) { band[q] = fr(acc[q] / nmeas); sum += band[q]; }
      return { band: band, shielded: shielded / (4.0 * nmeas), mean: sum / NRAW, max: peak, led: led / nmeas, inttime: clocks * pr.tick, gain: gain ? 1 : 0, n: nmeas };
    }
    self.measureRaw = measureRaw;

    // ---- dark calibration: two dark readings per gain (many short, one 2 s), the dark level is then linear in integration time ----
    function putDark(r) { var d = new Float32Array(NRAW + 1); d[0] = fr(r.shielded); for (var j = 0; j < NRAW; j++) d[1 + j] = r.band[j]; return d; }
    async function darkPair(pr, gain) {
      var tmin = minIntTime(pr), d = { valid: false };
      var n0 = Math.floor(READ_TIME / tmin + 0.5); if (n0 < 1) n0 = 1; if (n0 > 140) n0 = 140;
      if (cancelled()) { setErr('CANCELLED'); throw new Error('cancelled'); }
      var r = await measureRaw(false, gain, tmin, 0, n0);
      d.t0 = r.inttime; d.d0 = putDark(r);
      if (cancelled()) { setErr('CANCELLED'); throw new Error('cancelled'); }
      r = await measureRaw(false, gain, DARK_T1, 0, 1);
      d.t1 = r.inttime; d.d1 = putDark(r);
      d.valid = d.t1 > d.t0;
      return d;
    }
    // Returns true when finished; false when cancelled. Throws when the instrument fails.
    self.darkCalibrate = async function () {
      var pr = getParams();
      if (!pr) throw new Error('The ColorMunki calibration data has not been read.');
      dark[1] = { valid: false };
      try { dark[0] = await darkPair(pr, 0); } catch (e) { dark[0] = { valid: false }; if (cancelled()) return false; throw e; }
      darkAt = now();
      var l1 = f32at(cal, 4952 + (3 - 1) * 4);
      highgain = (l1 > 0 && l1 === l1) ? 1.0 / l1 : 0;
      if (highgain > 1.0 && highgain < 100.0) {
        if (cancelled()) return true;
        try { dark[1] = await darkPair(pr, 1); } catch (e) { dark[1] = { valid: false }; self.log('high gain dark reference failed; high gain stays off'); }
      } else { self.log('high gain ratio ' + highgain + ' looks wrong; high gain stays off'); highgain = 0; }
      return true;
    };
    self.darkValid = function () { return !!dark[0].valid; };
    self.highGainReady = function () { return !!(dark[1].valid && highgain > 1.0); };
    self.darkAgeSeconds = function () { return dark[0].valid ? Math.floor((now() - darkAt) / 1000) : null; };

    function darkLevel(T, gain) {
      var d = dark[gain && dark[1].valid ? 1 : 0], out = new Float64Array(NRAW + 1);
      for (var j = 0; j <= NRAW; j++) {
        var slope = (d.d1[j] - d.d0[j]) / (d.t1 - d.t0), base = d.d0[j] - slope * d.t0;
        out[j] = base + T * slope;
      }
      return out;
    }

    // ---- raw to spectrum (Argyll munki_sub_raw_to_absraw, munki_absraw_to_abswav1, then the mode's calibration factors) ----
    function computeSpectrum(r, mode) {
      var e = cal, T = r.inttime, calver = u16at(e, 0), dk = darkLevel(T, r.gain);
      var subSh = dk[0], avgs = r.shielded, submax = -1e6, j, k;
      for (j = 0; j < NRAW; j++) if (dk[1 + j] > submax) submax = dk[1 + j];
      var zero = 1.08 * 0.5 * (avgs + subSh);
      if (zero < 1.005 * avgs) zero = 1.005 * avgs;
      if (zero < 1.005 * subSh) zero = 1.005 * subSh;
      if (zero < 1.005 * submax) zero = 1.005 * submax;
      var linOff = r.gain ? 4952 : 4936, lin = [];
      for (k = 0; k < 4; k++) lin.push(f32at(e, linOff + (3 - k) * 4));
      var absraw = new Float64Array(NRAW);
      for (j = 0; j < NRAW; j++) {
        var asub = zero - (zero - dk[1 + j]) * (zero - avgs) / (zero - subSh);
        var s = r.band[j] - asub, l = lin[3];
        for (k = 2; k >= 0; k--) l = l * s + lin[k];
        absraw[j] = l / T;
        lastAbsraw[j] = absraw[j];
      }
      var tm = new Float64Array(36);
      for (j = 0; j < 36; j++) {
        var sx = buf2int(e, 2488 + j * 4);
        if (sx < 0 || sx + 16 > NRAW) return null;
        var o = 0;
        for (k = 0; k < 16; k++) o += f32at(e, 2632 + (j * 16 + k) * 4) * absraw[sx + k];
        tm[j] = o;
      }
      var tdouble = calver >= 4 ? f32at(e, 8020) : 0.001;
      var calOff = mode === MODE_AMBIENT ? 5256 : mode === MODE_EMISSION ? 5112 : 8024, out = new Float32Array(36);
      for (j = 0; j < 36; j++) {
        var acc = 0;
        for (k = 0; k < 36; k++) {
          var sl = tdouble * i16at(e, 5428 + (j * 36 + k) * 2);
          if (j === k) sl += 1.0;
          acc += sl * tm[k];
        }
        var cf = f32at(e, calOff + j * 4);
        if (cf !== cf) return null;
        out[j] = fr(acc * cf);
      }
      return out;
    }

    // Argyll munki_optimise_sensor(): integration time and gain for the next trial.
    function optimise(T, gain, scale, tmin) {
      var want = T * scale * (gain ? highgain : 1.0), t = want, g = 0;
      if (t > TARG_MAX_INT) {
        if (TARG_MAX_INT / t > TARG_SCALE2) t = TARG_MAX_INT; else t *= TARG_SCALE2;
        if (self.highGainReady() && t > MAX_INT) { t /= highgain; g = 1; }
      }
      if (t > MAX_INT) t = MAX_INT;
      if (t < tmin) t = tmin;
      return { T: t, gain: g, fill: want > 0 ? t * (g ? highgain : 1.0) / want : 1.0 };
    }

    // Takes one ambient (or surface / projector) reading. The dial must already be on the matching position.
    // Resolves to { result, spectrum (36 bands 380..730, 10 nm, mW/m2/nm), hires (106 bands, 3.33 nm) or null, inttime, nmeas, gain, signal, peakNm }.
    // result: OK, LOW_LIGHT (still usable), NO_DARK, NO_DATA, COMMS, TOO_BRIGHT, NO_PROJ, CANCELLED.
    self.measureSpectrum = async function (mode) {
      var pr = getParams();
      if (!cal || !pr) return { result: 'NO_DATA' };
      if (!dark[0].valid) return { result: 'NO_DARK' };
      if (mode === MODE_PROJECTOR && u16at(cal, 0) < 5) return { result: 'NO_PROJ' };
      var tmin = minIntTime(pr), target = TARG_SCALE * pr.optS, T = 0.25, gain = 0, signal = 0, fill = 1.0, r;
      try {
        for (var it = 0; it < 5; it++) {
          if (cancelled()) return { result: 'CANCELLED' };
          if (T < tmin) T = tmin;
          r = await measureRaw(false, gain, T, 0, 1);
          T = r.inttime;
          if (r.max > pr.satLimit) {
            self.log('trial ' + it + ': T ' + T.toFixed(4) + ' s gain ' + gain + ' saturated (peak ' + r.max + ')');
            if (gain === 0 && T <= tmin * 1.001) return { result: 'TOO_BRIGHT' };
            T = it === 0 ? tmin : T * 0.25; gain = 0;
            continue;
          }
          var dk = darkLevel(T, gain), S = 0;
          for (var j = 0; j < NRAW; j++) if (r.band[j] - dk[1 + j] > S) S = r.band[j] - dk[1 + j];
          signal = S;
          var scale = target / (S < 1.0 ? 1.0 : S), nx = optimise(T, gain, scale, tmin);
          fill = nx.fill;
          self.log('trial ' + it + ': T ' + T.toFixed(4) + ' s gain ' + gain + ' signal ' + Math.round(S) + ' -> T ' + nx.T.toFixed(4) + ' gain ' + nx.gain);
          var close = nx.gain === gain && nx.T > T * 0.8 && nx.T < T * 1.25;
          T = nx.T; gain = nx.gain;
          if (close) break;
        }
        var dim = gain === 1 || T >= TARG_MAX_INT * 0.99;
        var n = Math.floor((dim ? LOW_READ_TIME : READ_TIME) / T + 0.5); if (n < 1) n = 1; if (n > 40) n = 40;
        if (cancelled()) return { result: 'CANCELLED' };
        r = await measureRaw(false, gain, T, 0, n);
        if (r.max > pr.satLimit) return { result: 'TOO_BRIGHT' };
      } catch (e) { self.log('reading failed: ' + e.message); return { result: 'COMMS', error: e.message }; }
      var v = computeSpectrum(r, mode);
      if (!v) return { result: mode === MODE_PROJECTOR ? 'NO_PROJ' : 'NO_DATA' };
      var hi = hiresSpectrum(lastAbsraw, mode), pk = 0;
      for (var q = 1; q < 36; q++) if (v[q] > v[pk]) pk = q;
      return { result: fill < TARG_SCALE2 * 1.01 ? 'LOW_LIGHT' : 'OK', spectrum: v, hires: hi, inttime: r.inttime, nmeas: n, gain: r.gain, signal: signal, peakNm: 380 + pk * 10 };
    };

    // ---- high resolution (3.33 nm), after ArgyllCMS munki_create_hr() for emission with its defaults ----
    function buildHires(e) {
      var coeff = [], ccd = [new Float64Array(NRAW), new Float64Array(NRAW)], j, k, i;
      var nw = 36, jj = 0, ws = 380.0, wlong = 730.0;
      for (j = 0; j < 36; j++) {
        var sx = buf2int(e, 2488 + j * 4);
        if (sx < 0 || sx + 16 > NRAW) throw new Error('bad filter table');
        if (j < 35 && sx === buf2int(e, 2488 + (j + 1) * 4)) { ws += 10.0; nw--; continue; }
        var row = [];
        for (k = 0; k < 16; k++) row.push({ ix: sx + k, we: f32at(e, 2632 + (j * 16 + k) * 4) });
        coeff.push(row); jj++;
      }
      if (nw < 4) throw new Error('too few filters');
      function wl1(ii) { return ws + ii * (wlong - ws) / (nw - 1.0); }
      // 1. crossover points between neighbouring filters (raw index, wavelength)
      var xr = new Array(nw + 1).fill(0), xw = new Array(nw + 1).fill(0), xy = new Array(nw + 1).fill(0), eps = 1e-6;
      for (i = 0; i < nw - 1; i++) {
        var best = -1e6;
        for (j = 0; j < 15; j++) for (k = 0; k < 15; k++) {
          if (coeff[i][j].ix !== coeff[i + 1][k].ix || coeff[i][j + 1].ix !== coeff[i + 1][k + 1].ix) continue;
          var y1 = coeff[i][j].we, y2 = coeff[i][j + 1].we, y3 = coeff[i + 1][k].we, y4 = coeff[i + 1][k + 1].we, den = -y4 + y3 + y2 - y1;
          if (Math.abs(den) < eps) continue;
          var yn = (y2 * y3 - y1 * y4) / den, xn = (y3 - y1) / den;
          if (xn < -eps || xn > 1.0 + eps) continue;
          if (yn > best) { xw[i + 1] = wl1(i + 0.5); xr[i + 1] = (1.0 - xn) * coeff[i][j].ix + xn * coeff[i][j + 1].ix; xy[i + 1] = yn; best = yn; }
        }
        if (best < 0.0) throw new Error('no crossover ' + i);
      }
      for (var end = 0; end < 2; end++) {   // extrapolated crossovers outside the first and last filter
        var a = end ? nw - 2 : 1, b = end ? nw - 1 : 2, f = end ? nw - 1 : 0, pos = end ? nw : 0;
        var x5 = xr[a], y5 = xy[a], x6 = xr[b], y6 = xy[b], e1 = 0, e2 = 0, e3 = 0, e4 = 0;
        for (j = 0; j < 15; j++) {
          e3 = y5 + (coeff[f][j].ix - x5) / (x6 - x5) * (y6 - y5);
          e4 = y5 + (coeff[f][j + 1].ix - x5) / (x6 - x5) * (y6 - y5);
          e1 = coeff[f][j].we; e2 = coeff[f][j + 1].we;
          var c0 = coeff[f][j].ix, c1 = coeff[f][j + 1].ix;
          if (((e1 >= e3 && e2 <= e4) || (e1 <= e3 && e2 >= e4)) &&
              ((c0 < x5 && c0 < x6 && c1 < x5 && c1 < x6) || (c1 > x5 && c1 > x6 && c0 > x5 && c0 > x6))) break;
        }
        if (j >= 15) throw new Error('no end crossover');
        var den2 = -e4 + e3 + e2 - e1, xn2 = (e3 - e1) / den2;
        xw[pos] = wl1(end ? nw - 0.5 : -0.5);
        xr[pos] = (1.0 - xn2) * coeff[f][j].ix + xn2 * coeff[f][j + 1].ix;
      }
      // spline raw index -> wavelength, sorted by raw index
      var pairs = [];
      for (i = 0; i < nw + 1; i++) pairs.push([xr[i], xw[i]]);
      pairs.sort(function (p, q) { return p[0] - q[0]; });
      var r2w = new Spline(pairs.map(function (p) { return p[0]; }), pairs.map(function (p) { return p[1]; }));
      // 2. narrow filters: the Gaussian integrated over each CCD cell's wavelength span (0.05 nm steps)
      var fshmax = 50.0;
      for (; fshmax >= 0.0; fshmax -= 0.1) if (Math.abs(hrShape(HR_WIDTH, fshmax)) > 0.001) { fshmax += 0.1; break; }
      var start = new Array(HR_N).fill(0), count = new Array(HR_N).fill(0), coef = [];
      for (j = 0; j < HR_N; j++) coef.push(new Float32Array(HR_MAXCOEF));
      for (i = 0; i < NRAW; i++) {
        var w1 = r2w.at(i - 0.5), w2 = r2w.at(i + 0.5);
        for (j = 0; j < HR_N; j++) {
          var cwl = hrWl(j); if (cwl < HR_MIN_WL) cwl = HR_MIN_WL;
          if (Math.abs(w1 - cwl) > fshmax && Math.abs(w2 - cwl) > fshmax) continue;
          var nn = Math.floor(Math.abs(w2 - w1) / 0.05 + 0.5), lw = w1, ll = hrShape(HR_WIDTH, w1 - cwl), we = 0.0;
          for (k = 0; k < nn; k++) {
            var cw = w1 + (k + 1.0) / (nn + 1.0) * (w2 - w1), cl = hrShape(HR_WIDTH, cw - cwl);
            we += 0.5 * (cl + ll) * (lw - cw); ll = cl; lw = cw;
          }
          if (count[j] >= HR_MAXCOEF) throw new Error('filter too wide');
          if (count[j] === 0) start[j] = i;
          else if (start[j] + count[j] !== i) throw new Error('filter not contiguous');
          coef[j][count[j]++] = we;
        }
      }
      for (j = 0; j < HR_N; j++) if (count[j] === 0) throw new Error('empty band ' + j);
      // 3. DO_CCDNORM + DO_CCDNORMAVG: scale so the average CCD weight matches the factory filters'
      for (j = 0; j < 36; j++) {
        var sx2 = buf2int(e, 2488 + j * 4);
        if (j < 34 && sx2 === buf2int(e, 2488 + (j + 1) * 4)) continue;
        for (k = 0; k < 16; k++) ccd[0][sx2 + k] += f32at(e, 2632 + (j * 16 + k) * 4);
      }
      for (j = 0; j < HR_N; j++) {
        if (j < HR_N - 2 && start[j] === start[j + 1]) continue;
        for (k = 0; k < count[j]; k++) ccd[1][start[j] + k] += coef[j][k];
      }
      var avg = [0, 0], dth = [0.0, 0.007];
      for (k = 0; k < 2; k++) {
        var mx = 0, mi = 0;
        for (i = 0; i < NRAW; i++) if (ccd[k][i] > mx) { mx = ccd[k][i]; mi = i; }
        var x = [mi, 0, 0, mi], y = [0, 0, 0, 0];
        for (i = mi; i >= 0 && ccd[k][i] > 0.8 * mx; i--) x[0] = i;
        for (i = mi; i < NRAW && ccd[k][i] > 0.8 * mx; i++) x[3] = i;
        x[0] += 2.0; x[3] -= 6.0;
        x[1] = Math.floor((2 * x[0] + x[3]) / 3.0); x[2] = Math.floor((x[0] + 2 * x[3]) / 3.0);
        for (i = 0; i < 4; i++) y[i] = ccd[k][x[i] | 0];
        for (i = 0; i < NRAW; i++) {
          var xw2 = i, yw = 0;
          for (var aa = 0; aa < 4; aa++) {
            var t = y[aa];
            for (var bb = 0; bb < 4; bb++) if (bb !== aa) t *= (xw2 - x[bb]) / (x[aa] - x[bb]);
            yw += t;
          }
          if ((xw2 < x[0] || xw2 > x[3]) && yw === yw && yw !== 0 && Math.abs(ccd[k][i] - yw) / yw > dth[k]) ccd[k][i] = yw;
          avg[k] += ccd[k][i];
        }
        avg[k] /= NRAW;
      }
      if (!(avg[1] > 0)) throw new Error('bad normalisation');
      var scale = 10.0 / HR_WIDTH * avg[0] / avg[1];
      for (j = 0; j < HR_N; j++) for (k = 0; k < count[j]; k++) coef[j][k] = coef[j][k] * scale;
      // 4. stray light (ONEDSTRAYLIGHTUS)
      var td = u16at(e, 0) >= 4 ? f32at(e, 8020) : 0.001;
      function s1(ii, jx) { return td * i16at(e, 5428 + (ii * 36 + jx) * 2) + (ii === jx ? 1.0 : 0.0); }
      var slp = [];
      for (i = 0; i < 36; i++) {
        var rowv = new Float32Array(36);
        for (j = 0; j < 36; j++) {
          var v = s1(i, j);
          if (j === i - 1 || j === i || j === i + 1) {
            var jA, jB;
            if (j === i - 1) { if (j <= 0) { jA = j + 3; jB = j + 4; } else if (j >= 33) { jA = j - 2; jB = j - 1; } else { jA = j - 1; jB = j + 3; } }
            else if (j === i) { if (j <= 1) { jA = j + 2; jB = j + 3; } else if (j >= 34) { jA = j - 3; jB = j - 2; } else { jA = j - 2; jB = j + 2; } }
            else { if (j <= 2) { jA = j + 1; jB = j + 2; } else if (j >= 35) { jA = j - 4; jB = j - 3; } else { jA = j - 3; jB = j + 1; } }
            var wq = Math.trunc((j - jA) / (jB - jA));   // int / int, as in Argyll
            v = (1.0 - wq) * s1(i, jA) + wq * s1(i, jB);
          }
          rowv[j] = v;
        }
        slp.push(rowv);
      }
      function strayOff(ii, jx) {
        var p0 = hrWl(ii), p1 = hrWl(jx);
        if (p0 < HR_MIN_WL) p0 = HR_MIN_WL; if (p1 < HR_MIN_WL) p1 = HR_MIN_WL;
        var xx = 35.0 * (p0 - 380.0) / 350.0, yy = 35.0 * (p1 - 380.0) / 350.0, x0 = Math.floor(xx), y0 = Math.floor(yy);
        if (x0 < 0) x0 = 0; else if (x0 > 34) x0 = 34;
        if (y0 < 0) y0 = 0; else if (y0 > 34) y0 = 34;
        var w1b = xx - x0, w0b = 1 - w1b, v1 = yy - y0, v0 = 1 - v1;
        var vv = w0b * v0 * slp[x0][y0] + w0b * v1 * slp[x0][y0 + 1] + w1b * v0 * slp[x0 + 1][y0] + w1b * v1 * slp[x0 + 1][y0 + 1];
        vv *= HR_WIDTH / 10.0;
        return vv > 0.0 ? 0.0 : vv;
      }
      var diag = new Float32Array(HR_N), off = [];
      for (i = 0; i < HR_N; i++) {
        var sum = 0, orow = new Float64Array(HR_N);
        for (j = 0; j < HR_N; j++) if (j < i - 1 || j > i + 1) { orow[j] = strayOff(i, j); sum += orow[j]; }
        diag[i] = 1.0 - sum; off.push(orow);
      }
      return { start: start, count: count, coef: coef, diag: diag, off: off };
    }

    // 106 bands (380..730, 3.33 nm) from the 128 linearised sensor values, in the mode's units.
    function hiresSpectrum(absraw, mode) {
      if (!hr || !cal) return null;
      var calOff = mode === MODE_AMBIENT ? 5256 : mode === MODE_EMISSION ? 5112 : 8024, cx = [], cy = [], j, k, i;
      for (j = 0; j < 36; j++) { cx.push(380.0 + 10.0 * j); cy.push(f32at(cal, calOff + j * 4)); if (cy[j] !== cy[j]) return null; }
      var cs = new Spline(cx, cy), tm = new Float64Array(HR_N);
      for (j = 0; j < HR_N; j++) { var o = 0; for (k = 0; k < hr.count[j]; k++) o += hr.coef[j][k] * absraw[hr.start[j] + k]; tm[j] = o; }
      for (i = 0; i < HR_N; i++) {
        var acc = hr.diag[i] * tm[i];
        for (j = 0; j < HR_N; j++) if (j < i - 1 || j > i + 1) acc += hr.off[i][j] * tm[j];
        var w = hrWl(i), cf = cs.at(w < HR_MIN_WL ? HR_MIN_WL : w);
        lastHires[i] = fr(acc * (cf < 0 ? 0 : cf));
      }
      return Float32Array.from(lastHires);
    }
  }

  // ---- turning a reading into what hCRI.io wants: 351 points, 380..730 nm at 1 nm, W/m^2/nm ----
  // Catmull-Rom from n bands (band k at first + k * step nm) onto the 1 nm grid, clamped at zero.
  function toOneNm(v, n, first, step) {
    var out = new Float32Array(351);
    for (var i = 0; i < 351; i++) {
      var x = (380 + i - first) / step, k = Math.floor(x);
      if (k < 0) k = 0; if (k > n - 2) k = n - 2;
      var t = x - k, p0 = v[k > 0 ? k - 1 : 0], p1 = v[k], p2 = v[k + 1], p3 = v[k + 2 < n ? k + 2 : n - 1];
      var r = 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
      out[i] = fr(r < 0 ? 0 : r);
    }
    return out;
  }
  function lum(spd) { var y = 0; for (var i = 0; i < 351; i++) y += spd[i] * interp5(CMF_Y, 380 + i); return y; }
  // The reading as the bridge sends it to the app: normally the high-resolution spectrum scaled to the standard one's luminance
  // (so lux stays on X-Rite's calibration); the standard 10 nm one in low light. Returns { nm: [...], value: [...], hires: bool }.
  function toHcri(m) {
    var std = toOneNm(m.spectrum, 36, 380.0, 10.0), src = std, hires = !!m.hires && m.result !== 'LOW_LIGHT';
    if (hires) {
      var hr1 = toOneNm(m.hires, HR_N, hrWl(0), hrWl(1) - hrWl(0)), ys = lum(std), yh = lum(hr1), k = (ys > 0 && yh > 0) ? fr(ys / yh) : 1.0;
      for (var i = 0; i < 351; i++) hr1[i] = fr(hr1[i] * k);
      src = hr1;
    }
    var nm = [], value = [];
    for (var j = 0; j < 351; j++) { nm.push(380 + j); value.push(fr(src[j] * MK_UNITS)); }
    return { nm: nm, value: value, hires: hires };
  }

  return { Driver: Driver, toHcri: toHcri, toOneNm: toOneNm, POS: POS, POS_NAME: POS_NAME,
           MODE_AMBIENT: MODE_AMBIENT, MODE_EMISSION: MODE_EMISSION, MODE_PROJECTOR: MODE_PROJECTOR, HR_N: HR_N, hrWl: hrWl,
           // illuminance in lux of a 380..730 nm, 1 nm spectrum in W/m^2/nm
           lux: function (values) { return 683.0 * lum(values); } };
});
