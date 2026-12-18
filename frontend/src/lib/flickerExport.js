// The same CSV the phone app's flicker "Share" produces (hCRI Companion flicker export v2): a commented header with the
// capture settings, then one row per waveform sample. Kept in step with hcri-companion/src/hcri/flickerExport.ts.
export const FLICKER_RATE_HZ = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000];
export const FLICKER_RATE_LABELS = ['100 Hz', '200 Hz', '500 Hz', '1 kHz', '2 kHz', '5 kHz', '10 kHz', '20 kHz', '50 kHz', '100 kHz', '200 kHz'];
export const FLICKER_GEAR_LABELS = ['x1', 'x10', 'x100', 'x1k'];

const mode = (a) => (a === undefined || a === null ? 'unknown' : a ? 'auto' : 'fixed');
const num = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '');
const q = (s) => `"${String(s).replace(/"/g, '""')}"`;

/** Everything worth knowing about how a capture was taken, derived from a stored reading ({ spanMs, settings, waveform, ... }). */
export function flickerCaptureInfo(r) {
  const st = (r && r.settings) || {};
  const n = (r && r.waveform && r.waveform.length) || 0;
  const idx = Number.isInteger(st.sampleIdx) && st.sampleIdx >= 0 && st.sampleIdx < FLICKER_RATE_HZ.length ? st.sampleIdx : null;
  const spanMs = r && r.spanMs > 0 ? r.spanMs : null;
  const dtMs = spanMs && n ? spanMs / n : null;
  const gear = Number.isInteger(st.gear) && st.gear >= 0 && st.gear < FLICKER_GEAR_LABELS.length ? st.gear : null;
  return {
    gear, gearLabel: gear == null ? null : FLICKER_GEAR_LABELS[gear], gearMode: mode(st.autoGear),
    idx, rateHz: idx == null ? null : FLICKER_RATE_HZ[idx], rateLabel: idx == null ? null : FLICKER_RATE_LABELS[idx], rateMode: mode(st.autoRate),
    spanMs, points: n, dtMs, pointRateHz: dtMs ? 1000 / dtMs : null,
    recordSamples: idx != null && spanMs ? Math.round((FLICKER_RATE_HZ[idx] * spanMs) / 1000) : null,
    timeBaseReliable: dtMs != null && st.autoRate !== true,
  };
}

export function flickerCsv(r, now = new Date()) {
  const info = flickerCaptureInfo(r);
  const wf = r.waveform || [];
  const max = wf.length ? Math.max(...wf) : 0, min = wf.length ? Math.min(...wf) : 0;
  const mid = (max + min) / 2;
  const duty = !wf.length ? 0 : max === min ? 100 : (wf.filter((v) => v > mid).length / wf.length) * 100;
  const iso = (d) => new Date(d).toISOString();
  const meta = [
    ['export_format', 'hCRI Companion flicker export v2'],
    ['exported_at', iso(now)],
    ...((r.capturedAt || r.createdAt) ? [['captured_at', iso(r.capturedAt || r.createdAt)]] : []),
    ...(r.model ? [['meter', q(r.model)]] : []),
    ...(r.label ? [['label', q(r.label)]] : []),
    ['meter_frequency_hz', num(r.frequencyHz, 3)],
    ['meter_percent_flicker', num(r.percentFlicker, 3)],
    ['meter_flicker_index', num(r.flickerIndex, 5)],
    ['meter_cycle_ms', num(r.cycleMs, 4)],
    ['meter_stats_note', q('The four meter_* values are calculated by the meter firmware from its own full sample record; the app only relays them. Their algorithm is not documented by the vendor and is not computed or checked from the points below.')],
    ['range_gear_index', info.gear == null ? '' : String(info.gear)],
    ['range_gear', info.gearLabel || ''],
    ['range_mode', info.gearMode],
    ['sample_rate_index', info.idx == null ? '' : String(info.idx)],
    ['sample_rate_nominal_hz', info.rateHz == null ? '' : String(info.rateHz)],
    ['sample_rate_label', info.rateLabel || ''],
    ['sample_rate_mode', info.rateMode],
    ['record_span_ms', info.spanMs == null ? '' : String(info.spanMs)],
    ['record_samples_at_nominal_rate', info.recordSamples == null ? '' : String(info.recordSamples)],
    ['points_in_export', String(info.points)],
    ['point_interval_ms', info.dtMs == null ? '' : info.dtMs.toFixed(6)],
    ['effective_point_rate_hz', info.pointRateHz == null ? '' : info.pointRateHz.toFixed(3)],
    ['time_base_reliable', info.timeBaseReliable ? 'yes' : 'no'],
    ['time_base_note', q(st(info) )],
    ['reduction_note', q("The meter sends 400 points per capture. The vendor's sampling-time table corresponds to a 10,000-sample record at the chosen rate, so these points are a reduced view of it. The reduction method (every Nth sample vs averaging) and any anti-alias filtering happen in the meter firmware and are not reported.")],
    ['value_units', q('raw 16-bit unsigned counts from the meter (uncalibrated; scale depends on range_gear). No dark/zero offset is reported by the meter.')],
    ['count_min', String(min)],
    ['count_max', String(max)],
    ['app_duty_estimate_pct', duty.toFixed(1)],
    ['app_duty_note', q('Share of points above the midpoint between min and max; an estimate.')],
  ];
  function st(i) {
    return i.rateMode === 'auto'
      ? 'Sample rate was on Auto: the meter chose the real rate itself and does not report it, so the time column assumes the stored manual rate and may be wrong. Use a fixed rate for analysis.'
      : i.spanMs == null ? 'The meter did not report its sample-rate setting, so only sample numbers are given.'
      : 'Time column = sample number x point_interval_ms (record span / points).';
  }
  const lines = meta.map(([k, v]) => `# ${k},${v}`);
  lines.push('sample,time_ms,counts');
  wf.forEach((v, i) => lines.push(`${i},${info.dtMs == null ? '' : (i * info.dtMs).toFixed(6)},${v}`));
  return lines.join('\n');
}

export function downloadFlickerCsv(r) {
  const blob = new Blob([flickerCsv(r)], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const safe = String(r.label || `flicker-${r.id || ''}`).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60) || 'flicker';
  a.download = `${safe}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
