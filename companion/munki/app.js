// ColorMunki Logger (browser, WebUSB). The instrument driver is munki.js; this file is the page around it:
// finding the meter, reading the dial, making sure it is calibrated, saving readings here and uploading them to hCRI.io.
// Everything that happens is written to the log (Log tab) so a remote tester can send it back.
(function () {
'use strict';

var PAGE_VERSION = '2026-12-31.1';
var VID = 0x0971, PID = 0x2007;
var API = '/index.php/api';
var POLL_MS = 400;

function $(id) { return document.getElementById(id); }
function pad(n, w) { n = String(n); while (n.length < (w || 2)) n = '0' + n; return n; }
function pref(k, d) { try { var v = localStorage.getItem('munki_' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }
function setPref(k, v) { try { localStorage.setItem('munki_' + k, JSON.stringify(v)); } catch (e) {} }

// ---- the log ---------------------------------------------------------------------------------------------------------
var logLines = [], LOG_MAX = 6000;
function stamp(d) { d = d || new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + '.' + pad(d.getMilliseconds(), 3); }
function log(msg) {
  var line = stamp() + '  ' + msg;
  logLines.push(line);
  if (logLines.length > LOG_MAX) logLines.splice(0, logLines.length - LOG_MAX + 500);
  var box = $('logbox');
  if (box) {
    box.textContent += line + '\n';
    if (box.textContent.length > 600000) box.textContent = logLines.join('\n') + '\n';
    if ($('logAuto').checked) box.scrollTop = box.scrollHeight;
  }
  try { console.log('[munki] ' + msg); } catch (e) {}
}
function logText() { return logLines.join('\n') + '\n'; }
window.addEventListener('error', function (e) { log('PAGE ERROR: ' + e.message + ' (' + (e.filename || '').split('/').pop() + ':' + e.lineno + ')'); });
window.addEventListener('unhandledrejection', function (e) { log('UNHANDLED: ' + (e.reason && (e.reason.stack || e.reason.message) || e.reason)); });
function hex(u8, max) { var s = [], n = Math.min(u8.length, max || 24); for (var i = 0; i < n; i++) s.push(pad(u8[i].toString(16), 2)); return s.join(' ') + (u8.length > n ? ' ...' : ''); }

// ---- state ---------------------------------------------------------------------------------------------------------------
var lastNextKey = '';
var S = {
  dev: null, drv: null, tx: null, info: null, connecting: false, busy: false, cancelling: false,
  dial: null, button: false, prevButton: false, dialSince: 0, pollTimer: null, pollFails: 0, calFailedDial: false,
  cal: { ok: false, at: 0 }, last: null, readings: [], sel: null, user: '', quiet: false, lastDialLogged: null
};
function status(t) { $('status').textContent = t || ''; if (t) log('status: ' + t); }

// ---- WebUSB transport (with logging) -----------------------------------------------------------------------------------
function makeTransport(dev) {
  var t = {};
  function check(r, what) {
    if (r.status !== 'ok') { var e = new Error(what + ' failed: ' + r.status); e.usbStatus = r.status; throw e; }
  }
  t.ctrlIn = async function (req, len) {
    var t0 = performance.now();
    var r;
    try { r = await dev.controlTransferIn({ requestType: 'vendor', recipient: 'device', request: req, value: 0, index: 0 }, len); }
    catch (e) { if (!S.quiet) log('USB ctrl IN 0x' + req.toString(16) + ' (' + len + ' B) ERROR ' + e.message); throw e; }
    check(r, 'request 0x' + req.toString(16));
    var d = new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    if (!S.quiet) log('USB ctrl IN  0x' + req.toString(16) + ' -> ' + d.length + ' B  ' + hex(d, 20) + '  (' + Math.round(performance.now() - t0) + ' ms)');
    return d;
  };
  t.ctrlOut = async function (req, data) {
    var t0 = performance.now(), r;
    try { r = await dev.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: req, value: 0, index: 0 }, data); }
    catch (e) { log('USB ctrl OUT 0x' + req.toString(16) + ' ERROR ' + e.message); throw e; }
    check(r, 'request 0x' + req.toString(16));
    log('USB ctrl OUT 0x' + req.toString(16) + ' ' + hex(data, 16) + '  (' + Math.round(performance.now() - t0) + ' ms)');
  };
  t.bulkIn = async function (len, timeoutMs) {
    var t0 = performance.now(), timer, timedOut = false;
    var tmo = new Promise(function (_, rej) { timer = setTimeout(function () { timedOut = true; rej(new Error('BULK TIMEOUT')); }, timeoutMs || 3000); });
    var r;
    var pend = dev.transferIn(1, len); pend.catch(function () {});
    try { r = await Promise.race([pend, tmo]); }
    catch (e) {
      log('USB bulk IN ' + len + ' B ERROR ' + e.message + '  (' + Math.round(performance.now() - t0) + ' ms)');
      if (timedOut) { try { await dev.clearHalt('in', 1); log('USB bulk IN halt cleared after the timeout'); } catch (x) { log('clearHalt failed: ' + x.message); } }
      throw e;
    } finally { clearTimeout(timer); }
    check(r, 'bulk read');
    var d = new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    log('USB bulk IN  ' + len + ' B -> ' + d.length + ' B  (' + Math.round(performance.now() - t0) + ' ms)');
    return d;
  };
  // After a failed reading the instrument may still be sending: read and throw away what is left, with short waits.
  t.drain = async function () {
    var n = 0, until = Date.now() + 3000;
    while (Date.now() < until) {
      var timer, gone = false;
      var tmo = new Promise(function (res) { timer = setTimeout(function () { gone = true; res(null); }, 250); });
      var r = await Promise.race([dev.transferIn(1, 4096).catch(function () { return null; }), tmo]);
      clearTimeout(timer);
      if (gone || !r || r.status !== 'ok' || !r.data.byteLength) { if (gone) { try { await dev.clearHalt('in', 1); } catch (x) {} } break; }
      n += r.data.byteLength;
    }
    log('USB drained ' + n + ' leftover bytes');
  };
  return t;
}

// ---- finding and opening the meter ---------------------------------------------------------------------------------
function isMunki(d) { return d && d.vendorId === VID && d.productId === PID; }
function devName(d) { return (d.productName || 'ColorMunki') + ' (' + pad(d.vendorId.toString(16), 4) + ':' + pad(d.productId.toString(16), 4) + (d.serialNumber ? ' serial ' + d.serialNumber : '') + ')'; }

function accessHelp(e) {
  var ua = navigator.userAgent, win = /Windows/.test(ua), lin = /Linux/.test(ua) && !/Android/.test(ua);
  var t = 'The browser found the ColorMunki but was not allowed to open it (' + e.message + '). ';
  if (win) t += 'On Windows this nearly always means another program or X-Rite\'s own driver has the meter. Close X-Rite or i1Profiler software, unplug and replug, and if it still fails install the WinUSB driver for the meter with Zadig (see the Help tab).';
  else if (lin) t += 'On Linux add the udev rule shown in the Help tab, then unplug and replug the meter.';
  else t += 'Close any other program or tab that may be using the meter, then unplug and replug it.';
  $('accessText').textContent = t; $('accessHelp').hidden = false;
}

async function connectDevice(dev, how) {
  if (S.connecting || (S.dev && S.dev === dev && S.drv)) return;
  S.connecting = true; $('accessHelp').hidden = true;
  setInst('Connecting...', devName(dev));
  log('connecting to ' + devName(dev) + ' (' + how + ')');
  try {
    await dev.open();
    log('device opened. configuration=' + (dev.configuration ? dev.configuration.configurationValue : 'none') + ' USB ' + dev.usbVersionMajor + '.' + dev.usbVersionMinor + ' device ' + dev.deviceVersionMajor + '.' + dev.deviceVersionMinor);
    if (!dev.configuration) { await dev.selectConfiguration(1); log('configuration 1 selected'); }
    try {
      var ifs = dev.configuration.interfaces.map(function (i) { return i.interfaceNumber + ':' + i.alternates[0].interfaceClass + ' eps[' + i.alternates[0].endpoints.map(function (e) { return e.endpointNumber + (e.direction === 'in' ? 'in' : 'out') + '/' + e.type; }).join(',') + ']'; });
      log('interfaces: ' + ifs.join('  '));
    } catch (e) {}
    await dev.claimInterface(0);
    log('interface 0 claimed');
  } catch (e) {
    log('OPEN FAILED: ' + e.name + ': ' + e.message);
    S.connecting = false; setInst('Cannot open', e.message);
    accessHelp(e);
    return;
  }
  S.dev = dev; S.tx = makeTransport(dev);
  S.drv = new Munki.Driver(S.tx, { log: function (m) { log('driver: ' + m); } });
  S.drv.reset();
  try {
    var fw = await S.drv.getFirmware();
    log('firmware ' + fw.fwMajor + '.' + fw.fwMinor + ', tick ' + fw.tickDur + ' us, min integration count ' + fw.minIntCount + ', eeprom ' + fw.eeBlocks + ' x ' + fw.eeBlockSize);
    var ver = '', chip = '';
    try { ver = await S.drv.getVersion(); log('version string: ' + ver); } catch (e) { log('version request failed: ' + e.message); }
    try { chip = await S.drv.getChipId(); log('chip id: ' + chip); } catch (e) { log('chip id request failed: ' + e.message); }
    var ee = await S.drv.readCalibration();
    log('calibration block: ' + ee.size + ' bytes, version ' + ee.calVersion + ' (compat ' + ee.compatVersion + '), checksum ' + (ee.sumOk ? 'OK' : 'MISMATCH stored ' + ee.sumStored + ' calc ' + ee.sumCalc) + ', high resolution ' + (S.drv.hiresReady() ? 'ready' : 'not available'));
    if (!ee.sumOk) throw new Error('The ColorMunki\'s calibration data failed its checksum, so readings would not be trustworthy.');
    S.info = { fw: fw, version: ver, chip: chip, cal: ee };
  } catch (e) {
    log('SETUP FAILED: ' + e.message);
    S.connecting = false; setInst('Not answering', e.message);
    showNext('err', 'The ColorMunki did not answer', e.message + ' Unplug it, plug it in again and press Connect.');
    try { await dev.close(); } catch (x) {}
    S.dev = null; S.drv = null;
    return;
  }
  S.connecting = false; S.cal = { ok: false, at: 0 }; S.dial = null; S.pollFails = 0; S.calFailedDial = false;
  setInst('Connected', (S.info.version || 'ColorMunki') + ' · firmware ' + S.info.fw.fwMajor + '.' + S.info.fw.fwMinor + (S.drv.hiresReady() ? ' · high resolution' : ''));
  $('connState').textContent = '';
  startPolling();
  render();
}

async function disconnected(why) {
  if (!S.dev) return;
  log('meter gone: ' + why);
  stopPolling();
  try { await S.dev.close(); } catch (e) {}
  S.dev = null; S.drv = null; S.tx = null; S.busy = false; S.dial = null; S.cal = { ok: false, at: 0 }; S.info = null;
  setInst('Not found', 'Plug it in and it is picked up by itself.');
  render();
}

async function findAndConnect() {
  if (!navigator.usb || S.dev || S.connecting) return;
  try {
    var devs = (await navigator.usb.getDevices()).filter(isMunki);
    log('auto-detect: ' + devs.length + ' allowed ColorMunki device(s) present');
    if (devs.length) await connectDevice(devs[0], 'already allowed');
    else setInst('Not found', 'Plug it in. The first time, press Connect ColorMunki.');
  } catch (e) { log('auto-detect failed: ' + e.message); }
}

$('connectBtn').onclick = async function () {
  if (!navigator.usb) return;
  try {
    log('asking the browser for a ColorMunki (requestDevice)');
    var dev = await navigator.usb.requestDevice({ filters: [{ vendorId: VID, productId: PID }] });
    if (S.dev) { await disconnected('reconnect requested'); }
    await connectDevice(dev, 'chosen');
  } catch (e) {
    if (e && e.name === 'NotFoundError') { log('no device chosen'); status('No ColorMunki was chosen. Plug it in with its USB cable and try again. Other ColorMunki models (Display, Smile) are not supported.'); }
    else { log('requestDevice failed: ' + e.name + ': ' + e.message); status('Could not ask for a device: ' + e.message); }
  }
};
if (navigator.usb) {
  navigator.usb.addEventListener('connect', function (e) {
    log('USB connect event: ' + devName(e.device));
    if (isMunki(e.device)) setTimeout(findAndConnect, 400);
  });
  navigator.usb.addEventListener('disconnect', function (e) {
    log('USB disconnect event: ' + devName(e.device));
    if (S.dev && e.device === S.dev) disconnected('unplugged');
  });
}

// ---- dial and button ---------------------------------------------------------------------------------------------------
function startPolling() { stopPolling(); S.pollTimer = setInterval(poll, POLL_MS); }
function stopPolling() { if (S.pollTimer) clearInterval(S.pollTimer); S.pollTimer = null; }
var polling = false;
async function poll() {
  if (!S.drv || S.busy || polling) return;
  polling = true; S.quiet = true;
  try {
    var st = await S.drv.getStatus();
    S.pollFails = 0;
    var changed = st.pos !== S.dial;
    S.button = st.button;
    if (changed) { S.dial = st.pos; S.dialSince = Date.now(); if (S.lastDialLogged !== st.pos) { log('dial: ' + (Munki.POS_NAME[st.pos] || ('unknown ' + st.pos))); S.lastDialLogged = st.pos; } S.calFailedDial = false; }
    if (st.button !== S.prevButton) { log('meter button ' + (st.button ? 'pressed' : 'released')); }
    var press = st.button && !S.prevButton;
    S.prevButton = st.button;
    S.quiet = false;
    if (S.dev && !S.busy) {
      await maybeAct(press);
    }
    render();
  } catch (e) {
    S.quiet = false;
    S.pollFails++;
    log('status read failed (' + S.pollFails + '): ' + e.message);
    if (S.pollFails >= 5) { polling = false; await disconnected('the meter stopped answering'); showNext('err', 'The ColorMunki stopped answering', 'Unplug it, plug it in again and it is picked up by itself.'); return; }
  } finally { S.quiet = false; polling = false; }
}

function calLimitMin() { return parseInt($('calLimit').value, 10) || 0; }
function calAgeMin() { return S.cal.ok ? (Date.now() - S.cal.at) / 60000 : null; }
function calState() {   // 'none' | 'ok' | 'expired'
  if (!S.cal.ok || !S.drv || !S.drv.darkValid()) return 'none';
  var lim = calLimitMin();
  if (lim && calAgeMin() > lim) return 'expired';
  return 'ok';
}

// What to do now the dial or button changed: calibrate by itself when the dial is on Calibration and the meter needs it,
// and take a reading or calibrate when the meter's own button is pressed.
async function maybeAct(press) {
  var cs = calState();
  if (S.dial === Munki.POS.CALIB) {
    if (press) { await doCalibrate('meter button'); return; }
    if (cs !== 'ok' && !S.calFailedDial && Date.now() - S.dialSince > 700) { await doCalibrate('dial is on Calibration and the meter is not calibrated'); return; }
  } else if (S.dial === Munki.POS.AMBIENT && press) {
    await doMeasure('meter button');
  } else if (press) {
    status('Turn the dial to Ambient to measure, or to Calibration to calibrate.');
  }
}

// ---- calibrating and measuring -----------------------------------------------------------------------------------------
function setBusy(on, what) {
  S.busy = on; S.cancelling = false;
  $('busyStat').textContent = on ? what : '';
  $('stopBtn').hidden = !on;
  render();
}
async function doCalibrate(why) {
  if (!S.drv || S.busy) return;
  if (S.dial !== Munki.POS.CALIB) { status('Turn the dial to Calibration first.'); return; }
  log('CALIBRATE (' + why + ')');
  S.drv.clearCancel(); setBusy(true, 'Calibrating...');
  showNext('wait', 'Calibrating. Keep the dial on Calibration.', 'This takes about 10 seconds.');
  var t0 = performance.now();
  try {
    var ok = await S.drv.darkCalibrate();
    if (ok) {
      S.cal = { ok: true, at: Date.now() };
      log('calibration finished in ' + Math.round(performance.now() - t0) + ' ms; high gain ' + (S.drv.highGainReady() ? 'ready' : 'off'));
      status('Calibrated.');
    } else { S.calFailedDial = true; log('calibration cancelled'); status('Calibration stopped.'); }
  } catch (e) {
    S.calFailedDial = true;
    log('CALIBRATION FAILED: ' + e.message);
    status('Calibration failed: ' + e.message + ' Check the dial is on Calibration and the meter is still plugged in, then press Calibrate.');
  }
  setBusy(false);
}

var RESULT_TEXT = {
  NO_DARK: 'Calibrate first: turn the dial to Calibration.',
  NO_DATA: 'The ColorMunki\'s calibration data could not be used.',
  COMMS: 'The ColorMunki did not answer. Check it is still plugged in, then try again.',
  TOO_BRIGHT: 'The light is too bright for the ColorMunki. Move it further away or dim it, then try again.',
  NO_PROJ: 'Projector mode is not available on this meter.'
};
async function doMeasure(why) {
  if (!S.drv || S.busy) return;
  if (S.dial !== Munki.POS.AMBIENT) { status('Turn the dial to Ambient to measure.'); return; }
  var cs = calState();
  if (cs === 'none') { status('Calibrate first: turn the dial to Calibration.'); return; }
  if (cs === 'expired') { status('The calibration is older than ' + calLimitMin() + ' minutes. Turn the dial to Calibration to calibrate again.'); return; }
  log('MEASURE (' + why + ') calibration age ' + calAgeMin().toFixed(1) + ' min');
  S.drv.clearCancel(); setBusy(true, 'Measuring...');
  showNext('wait', 'Measuring. Hold the meter steady.', 'Dim light takes up to 8 seconds.');
  var t0 = performance.now(), m;
  try { m = await S.drv.measureSpectrum(Munki.MODE_AMBIENT); }
  catch (e) { m = { result: 'COMMS', error: e.message }; }
  log('measure result ' + m.result + ' in ' + Math.round(performance.now() - t0) + ' ms' + (m.inttime ? ', integration ' + m.inttime.toFixed(4) + ' s x ' + m.nmeas + ', gain ' + m.gain + ', signal ' + Math.round(m.signal) + ', peak ' + m.peakNm + ' nm' : ''));
  if (m.result === 'OK' || m.result === 'LOW_LIGHT') {
    var conv = Munki.toHcri(m), lux = Munki.lux(conv.value);
    var ageMin = calAgeMin();
    var rd = {
      id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      label: $('nameIn').value.trim() || defaultLabel(),
      takenAt: new Date().toISOString(), nm: conv.nm, values: conv.value, lux: lux,
      meta: { peakNm: m.peakNm, integrationMs: Math.round(m.inttime * 1000), readings: m.nmeas, gain: m.gain, signal: Math.round(m.signal), lowLight: m.result === 'LOW_LIGHT', hires: conv.hires,
              calAgeMin: ageMin == null ? null : +ageMin.toFixed(1), firmware: S.info ? S.info.fw.fwMajor + '.' + S.info.fw.fwMinor : '', pageVersion: PAGE_VERSION }
    };
    S.last = rd;
    log('reading ' + rd.id + ': ' + lux.toFixed(1) + ' lux, peak ' + m.peakNm + ' nm, ' + (conv.hires ? '3.3 nm' : '10 nm') + ' bands' + (m.result === 'LOW_LIGHT' ? ', LOW LIGHT' : ''));
    try { await idbPut('readings', rd); S.readings.unshift(rd); S.sel = rd.id; renderHist(); } catch (e) { log('could not keep the reading in this browser: ' + e.message); status('The reading could not be stored in this browser (' + e.message + '). Use Download CSV.'); }
    showReading(rd);
    status(m.result === 'LOW_LIGHT' ? 'Low light: the reading is noisy. Move the meter closer to the light if you can.' : 'Done.');
    if ($('autoUp').checked) { if (sessionToken()) uploadReading(rd); else status('Reading saved here. Sign in to hCRI.io to upload it.'); }
  } else if (m.result === 'CANCELLED') { status('Stopped.'); }
  else { status(RESULT_TEXT[m.result] || ('The reading failed (' + m.result + ').') + (m.error ? ' ' + m.error : '')); }
  setBusy(false);
}

$('measureBtn').onclick = function () { doMeasure('Measure button'); };
$('calBtn').onclick = function () { S.calFailedDial = false; doCalibrate('Calibrate button'); };
$('stopBtn').onclick = function () { if (S.drv) { S.cancelling = true; S.drv.cancel(); log('stop requested: the current step finishes first'); status('Stopping after the current step...'); } };

function friendlyStamp(d) {
  var h = d.getHours(), ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12;
  var tz = ''; try { var p = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(d).filter(function (x) { return x.type === 'timeZoneName'; })[0]; if (p) tz = ' ' + p.value.toUpperCase(); } catch (e) {}
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + h + ':' + pad(d.getMinutes()) + ap + tz;
}
function defaultLabel() { return (S.user ? S.user + ' ' : '') + friendlyStamp(new Date()) + ' ColorMunki'; }

// ---- showing things ---------------------------------------------------------------------------------------------------
function setInst(v, sub) { $('stInst').textContent = v; $('stInstSub').textContent = sub || ''; $('stInst').className = 'v ' + (v === 'Connected' ? 'ok' : (/Cannot|Not answering/.test(v) ? 'bad' : '')); }
function showNext(kind, title, sub) {
  lastNextKey = '';
  var n = $('next'); n.className = 'next' + (kind === 'wait' ? ' wait' : kind === 'err' ? ' err' : '');
  n.innerHTML = ''; n.appendChild(document.createTextNode(title));
  if (sub) { var s = document.createElement('small'); s.textContent = sub; n.appendChild(s); }
}
function render() {
  var connected = !!(S.drv && S.dev);
  var dialName = S.dial == null ? '--' : (Munki.POS_NAME[S.dial] || ('Unknown (' + S.dial + ')'));
  $('stDial').textContent = connected ? dialName : '--';
  var pills = $('dialPills').children;
  for (var i = 0; i < pills.length; i++) pills[i].className = connected && String(S.dial) === pills[i].getAttribute('data-p') ? 'on' : '';
  var cs = connected ? calState() : 'none', age = calAgeMin();
  var cv = $('stCal'), cs2 = $('stCalSub');
  if (!connected) { cv.textContent = '--'; cv.className = 'v'; cs2.textContent = ''; }
  else if (cs === 'ok') { cv.textContent = 'Calibrated'; cv.className = 'v ok'; cs2.textContent = Math.floor(age) + ' min ago' + (calLimitMin() ? ', good for ' + Math.max(0, Math.ceil(calLimitMin() - age)) + ' more min' : '') + (S.drv.highGainReady() ? ' · high gain ready' : ''); }
  else if (cs === 'expired') { cv.textContent = 'Expired'; cv.className = 'v warnc'; cs2.textContent = 'older than ' + calLimitMin() + ' min'; }
  else { cv.textContent = 'Not calibrated'; cv.className = 'v bad'; cs2.textContent = 'needed before measuring'; }
  $('measureBtn').disabled = !connected || S.busy || S.dial !== Munki.POS.AMBIENT || cs !== 'ok';
  $('calBtn').disabled = !connected || S.busy || S.dial !== Munki.POS.CALIB;
  if (S.busy) return;
  // the banner: the one thing to do next
  var k, t, s = '', kind = '';
  if (!navigator.usb) { return; }
  if (!connected) { k = 'plug'; kind = 'wait'; t = S.connecting ? 'Connecting to the ColorMunki...' : 'Plug in the ColorMunki'; s = 'It is found by itself. The first time on this browser, press Connect ColorMunki and pick it.'; }
  else if (S.dial == null) { k = 'dial?'; kind = 'wait'; t = 'Reading the dial...'; }
  else if (S.dial === Munki.POS.CALIB && cs !== 'ok') { k = 'calnow'; kind = 'wait'; t = S.calFailedDial ? 'Calibration did not finish' : 'Starting calibration...'; s = S.calFailedDial ? 'Press Calibrate, or press the meter\'s button, to try again.' : 'Keep the dial on Calibration.'; if (S.calFailedDial) kind = 'err'; }
  else if (cs !== 'ok') { k = 'needcal' + cs; kind = 'wait'; t = cs === 'expired' ? 'Calibration expired: turn the dial to Calibration' : 'Calibrate first: turn the dial to Calibration'; s = 'Calibration starts by itself when the dial is there (or press the meter\'s button).'; }
  else if (S.dial === Munki.POS.CALIB) { k = 'caldone'; kind = ''; t = 'Calibrated. Now turn the dial to Ambient'; s = 'Then point the dome at the light and press the meter\'s button or Measure.'; }
  else if (S.dial === Munki.POS.AMBIENT) { k = 'ready'; kind = ''; t = 'Ready: point the dome at the light and press Measure'; s = 'Or press the button on the ColorMunki.'; }
  else { k = 'wrongdial'; kind = 'wait'; t = 'Turn the dial to Ambient'; s = 'Only ambient readings are supported. It is on ' + dialName + '.'; }
  if (k + '|' + t !== lastNextKey) { showNext(kind, t, s); lastNextKey = k + '|' + t; }
}
setInterval(function () { if (S.drv && !S.busy) render(); }, 15000);   // calibration age counts down

function showReading(rd) {
  $('lux').textContent = rd.lux >= 100 ? Math.round(rd.lux).toLocaleString() : rd.lux.toFixed(1);
  var m = rd.meta;
  $('detail').textContent = rd.label + '\n' + new Date(rd.takenAt).toLocaleString() + '\nPeak ' + m.peakNm + ' nm · ' + (m.hires ? '3.3 nm bands' : '10 nm bands') + ' · exposure ' + m.integrationMs + ' ms x ' + m.readings + (m.gain ? ' · high gain' : '') + (m.lowLight ? ' · LOW LIGHT, noisy' : '') + ' · calibration ' + (m.calAgeMin == null ? '?' : m.calAgeMin + ' min old');
  drawSpectrum($('cv'), rd.nm, rd.values);
}
function drawSpectrum(cv, nm, v) {
  var dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  var g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  var cs = getComputedStyle(document.documentElement), dim = cs.getPropertyValue('--dim').trim() || '#888', grid = cs.getPropertyValue('--border').trim() || '#444', acc = cs.getPropertyValue('--accent').trim() || '#0bf';
  var L = 46, R = 12, T = 10, B = 26, mx = 0, i;
  for (i = 0; i < v.length; i++) if (v[i] > mx) mx = v[i];
  if (!(mx > 0)) mx = 1;
  var scale = 1, unit = 'W/m2/nm'; if (mx < 0.01) { scale = 1000; unit = 'mW/m2/nm'; } if (mx * scale < 1) { scale *= 1000; unit = 'uW/m2/nm'; }
  var top = niceMax(mx * scale);
  function X(n) { return L + (n - nm[0]) / (nm[nm.length - 1] - nm[0]) * (w - L - R); }
  function Y(val) { return T + (1 - val * scale / top) * (h - T - B); }
  g.font = '11px monospace'; g.fillStyle = dim; g.strokeStyle = grid; g.lineWidth = 1;
  for (i = 0; i <= 4; i++) { var yy = T + i / 4 * (h - T - B); g.beginPath(); g.moveTo(L, yy); g.lineTo(w - R, yy); g.stroke(); g.textAlign = 'right'; g.fillText(fmtAxis(top * (1 - i / 4)), L - 4, yy + 4); }
  g.textAlign = 'center';
  for (var n = 400; n <= 700; n += 50) { g.beginPath(); g.moveTo(X(n), T); g.lineTo(X(n), h - B); g.stroke(); g.fillText(String(n), X(n), h - B + 14); }
  g.textAlign = 'left'; g.fillText(unit, L + 6, T + 12);
  g.strokeStyle = acc; g.lineWidth = 2; g.beginPath();
  for (i = 0; i < v.length; i++) { var x = X(nm[i]), y = Y(v[i]); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
  g.stroke();
}
function niceMax(x) { var e = Math.pow(10, Math.floor(Math.log10(x))), f = x / e; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * e; }
function fmtAxis(v) { return v >= 100 ? String(Math.round(v)) : v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2); }

// ---- storage: readings live in this browser (IndexedDB) -------------------------------------------------------------------
var dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise(function (res, rej) {
    var rq = indexedDB.open('munki_logger', 1);
    rq.onupgradeneeded = function () { rq.result.createObjectStore('readings', { keyPath: 'id' }); };
    rq.onsuccess = function () { res(rq.result); };
    rq.onerror = function () { rej(rq.error); };
  });
  return dbp;
}
function tx(store, mode, fn) {
  return db().then(function (d) { return new Promise(function (res, rej) {
    var t = d.transaction(store, mode), s = t.objectStore(store), out = fn(s);
    t.oncomplete = function () { res(out && out.result !== undefined ? out.result : undefined); };
    t.onerror = function () { rej(t.error); }; t.onabort = function () { rej(t.error); };
  }); });
}
function idbAll(store) { return tx(store, 'readonly', function (s) { return s.getAll(); }); }
function idbPut(store, v) { return tx(store, 'readwrite', function (s) { s.put(v); }); }
function idbDel(store, k) { return tx(store, 'readwrite', function (s) { s.delete(k); }); }

// ---- hCRI.io -----------------------------------------------------------------------------------------------------------------
function sessionToken() { try { return localStorage.getItem('spd_token') || ''; } catch (e) { return ''; } }
function showAccount() {
  if (sessionToken()) {
    $('acctBtn').textContent = 'Sign out'; $('acct').textContent = 'hCRI.io: signed in';
    fetch(API + '/auth/me', { headers: { Authorization: 'Bearer ' + sessionToken() } }).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (u) { if (u) { S.user = u.name || ''; $('acct').textContent = 'hCRI.io: ' + (u.name || u.email); } }).catch(function () {});
  } else { S.user = ''; $('acct').textContent = 'hCRI.io: not signed in'; $('acctBtn').textContent = 'Sign in'; }
}
var afterSign = null;
function signIn(then) { afterSign = then || null; $('signErr').textContent = ''; $('signPw').value = ''; $('signDlg').showModal(); $('signWho').focus(); }
$('acctBtn').onclick = function () {
  if (sessionToken()) { if (confirm('Sign out of hCRI.io on this browser? (This also signs you out of the hCRI.io website here.)')) { try { localStorage.removeItem('spd_token'); } catch (e) {} log('signed out'); showAccount(); } }
  else signIn();
};
$('signCancel').onclick = function () { $('signDlg').close(); };
function doSignIn() {
  var who = $('signWho').value.trim(), pw = $('signPw').value;
  if (!who || !pw) { $('signErr').textContent = 'Email/username and password are both needed.'; return; }
  $('signGo').disabled = true; $('signErr').textContent = '';
  fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: who, password: pw }) })
    .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok || !j.token) throw new Error(j.error || 'Sign-in failed (' + r.status + ')'); return j; }); })
    .then(function (j) { try { localStorage.setItem('spd_token', j.token); } catch (e) { throw new Error('This browser would not keep the sign-in.'); } $('signPw').value = ''; $('signDlg').close(); log('signed in'); showAccount(); var f = afterSign; afterSign = null; if (f) f(); })
    .catch(function (e) { $('signErr').textContent = e.message; log('sign-in failed: ' + e.message); })
    .then(function () { $('signGo').disabled = false; });
}
$('signGo').onclick = doSignIn;
$('signPw').addEventListener('keydown', function (e) { if (e.key === 'Enter') doSignIn(); });

// The CSV hCRI.io reads: the model, the wavelength range, then nm,value lines (W/m2/nm), exactly what the Companion app uploads.
function uploadCsv(rd) {
  var l = ['Model,COLORMUNKI', 'StartTestWave,' + rd.nm[0], 'EndTestWave,' + rd.nm[rd.nm.length - 1]];
  for (var i = 0; i < rd.nm.length; i++) l.push(rd.nm[i] + ',' + +rd.values[i].toPrecision(7));
  return l.join('\n');
}
// The CSV you download: the same, then notes about the reading after the data.
function downloadCsv(rd) {
  var m = rd.meta, l = [uploadCsv(rd), '', 'Summary,computed from the spectrum above',
    'Lux,' + rd.lux.toFixed(1), 'Instrument,ColorMunki (' + (m.hires ? '3.3 nm high resolution' : '10 nm optical bands') + ', interpolated to 1 nm)',
    'PeakNm,' + m.peakNm, 'IntegrationTimeMs,' + m.integrationMs, 'ReadingsAveraged,' + m.readings, 'Gain,' + (m.gain ? 'high' : 'normal'), 'PeakSignal,' + m.signal,
    'LowLight,' + (m.lowLight ? 'yes' : 'no'), 'CalibrationAgeMin,' + (m.calAgeMin == null ? '' : m.calAgeMin), 'SpectralCorrection,none (raw, X-Rite factory calibration)',
    'CapturedAt,' + rd.takenAt, 'Software,hCRI.io ColorMunki Logger ' + m.pageVersion + (m.firmware ? ', meter firmware ' + m.firmware : '')];
  return l.join('\n');
}
function asciiName(s) { return (s || 'reading').replace(/[^A-Za-z0-9._ -]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'reading'; }

async function uploadReading(rd) {
  if (!sessionToken()) { signIn(function () { uploadReading(rd); }); return; }
  status('Uploading...');
  log('upload ' + rd.id + ' "' + rd.label + '"');
  try {
    var fd = new FormData();
    fd.append('file', new Blob([uploadCsv(rd)], { type: 'text/csv' }), asciiName(rd.label) + '.csv');
    fd.append('label', rd.label);
    var r = await fetch(API + '/reports', { method: 'POST', headers: { Authorization: 'Bearer ' + sessionToken() }, body: fd });
    var text = await r.text(), j = {};
    try { j = text ? JSON.parse(text) : {}; } catch (e) {}
    log('upload reply ' + r.status + ' ' + text.slice(0, 300));
    if (r.status === 401) { try { localStorage.removeItem('spd_token'); } catch (e) {} showAccount(); throw new Error('Your hCRI.io session expired. Sign in again.'); }
    if (!r.ok) throw new Error(j.error || ('hCRI.io said ' + r.status));
    rd.meta.remote = { id: j.id || null, uploadedAt: new Date().toISOString(), isPublic: j.isPublic };
    await idbPut('readings', rd); renderHist();
    status('Uploaded to hCRI.io. Find it under My Reports' + (j.cct ? ' (CCT ' + j.cct + ' K).' : '.'));
  } catch (e) { log('UPLOAD FAILED: ' + e.message); status('Upload failed: ' + e.message + ' The reading is still saved in this browser.'); }
}

// ---- history -------------------------------------------------------------------------------------------------------------
function selRd() { return S.readings.filter(function (r) { return r.id === S.sel; })[0] || null; }
function renderHist() {
  var tb = $('histBody'); tb.textContent = '';
  S.readings.forEach(function (r) {
    var tr = document.createElement('tr'); if (r.id === S.sel) tr.className = 'sel';
    [r.label, new Date(r.takenAt).toLocaleString(), r.lux >= 100 ? Math.round(r.lux) : r.lux.toFixed(1), r.meta.peakNm + ' nm', r.meta.remote ? 'Uploaded' : 'In this browser'].forEach(function (t) { var td = document.createElement('td'); td.textContent = t; tr.appendChild(td); });
    tr.onclick = function () { S.sel = r.id; renderHist(); S.last = r; showReading(r); };
    tb.appendChild(tr);
  });
  $('histEmpty').hidden = S.readings.length > 0;
  $('histTab').textContent = 'History' + (S.readings.length ? ' (' + S.readings.length + ')' : '');
}
function download(name, text, type) {
  var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: type || 'text/csv' })); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
document.querySelectorAll('#pane-hist [data-act]').forEach(function (b) {
  b.onclick = async function () {
    var r = selRd(); if (!r) { status('Select a reading in the list first.'); return; }
    var act = b.getAttribute('data-act');
    if (act === 'upload') uploadReading(r);
    else if (act === 'csv') { download(asciiName(r.label) + '.csv', downloadCsv(r)); log('downloaded ' + r.id); }
    else if (act === 'rename') { var n = prompt('Name for this reading:', r.label); if (n && n.trim()) { r.label = n.trim().slice(0, 160); await idbPut('readings', r); renderHist(); if (S.last && S.last.id === r.id) showReading(r); } }
    else if (act === 'delete') { if (confirm('Delete "' + r.label + '" from this browser?' + (r.meta.remote ? ' (The copy on hCRI.io stays.)' : ''))) { await idbDel('readings', r.id); S.readings = S.readings.filter(function (x) { return x.id !== r.id; }); S.sel = S.readings[0] ? S.readings[0].id : null; renderHist(); log('deleted ' + r.id); } }
  };
});

// ---- tabs, log buttons, settings -----------------------------------------------------------------------------------------
document.querySelectorAll('.tabs button').forEach(function (b) {
  b.onclick = function () {
    document.querySelectorAll('.tabs button').forEach(function (x) { x.className = x === b ? 'on' : ''; });
    ['measure', 'hist', 'log', 'help'].forEach(function (t) { $('pane-' + t).hidden = t !== b.getAttribute('data-tab'); });
    if (b.getAttribute('data-tab') === 'measure' && S.last) showReading(S.last);
    if (b.getAttribute('data-tab') === 'log') $('logbox').scrollTop = $('logbox').scrollHeight;
  };
});
$('logCopy').onclick = function () {
  var t = logText();
  (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { status('Log copied (' + logLines.length + ' lines).'); }, function () { var box = $('logbox'); var rng = document.createRange(); rng.selectNodeContents(box); var sel = getSelection(); sel.removeAllRanges(); sel.addRange(rng); status('Select-all done: press Ctrl+C (or copy) to copy the log.'); });
};
$('logDl').onclick = function () { var d = new Date(); download('colormunki-log-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + '.txt', logText(), 'text/plain'); };
$('logClear').onclick = function () { logLines = []; $('logbox').textContent = ''; log('log cleared'); };
$('autoUp').checked = !!pref('autoUp', false);
$('autoUp').onchange = function () { setPref('autoUp', $('autoUp').checked); log('upload each reading: ' + $('autoUp').checked); };
$('calLimit').value = String(pref('calLimit', 30));
if (!$('calLimit').value) $('calLimit').value = '30';
$('calLimit').onchange = function () { setPref('calLimit', parseInt($('calLimit').value, 10)); log('calibration limit: ' + $('calLimit').value + ' min'); render(); };
window.addEventListener('resize', function () { if (S.last && !$('pane-measure').hidden) showReading(S.last); });

// ---- start ----------------------------------------------------------------------------------------------------------------
log('ColorMunki Logger page ' + PAGE_VERSION);
log('browser: ' + navigator.userAgent);
log('platform: ' + (navigator.userAgentData && navigator.userAgentData.platform || navigator.platform) + ', timezone ' + (Intl.DateTimeFormat().resolvedOptions().timeZone || '?') + ', WebUSB ' + (navigator.usb ? 'yes' : 'NO') + ', secure context ' + window.isSecureContext);
showAccount();
renderHist();
if (!navigator.usb) { $('unsupported').hidden = false; $('connectBtn').disabled = true; showNext('err', 'This browser cannot open USB devices', 'Use Chrome or Edge on a computer or Android phone.'); log('WebUSB is not available in this browser'); }
else {
  setInst('Not found', 'Plug it in. The first time, press Connect ColorMunki.');
  render();
  findAndConnect();
}
idbAll('readings').then(function (all) {
  S.readings = all.sort(function (a, b) { return (b.takenAt || '').localeCompare(a.takenAt || ''); });
  S.sel = S.readings[0] ? S.readings[0].id : null; renderHist();
  log('history: ' + S.readings.length + ' reading(s) kept in this browser');
}).catch(function (e) { log('browser storage unavailable: ' + e.message); status('This browser would not open its storage, so readings will not be kept here. Use Download CSV after each reading.'); });
window.__munki = S;   // for testing
})();
