// frontend/src/components/RuntimeTab.jsx
//
// Explore > Runtime: your private output-over-time curves (a light's output sampled at a fixed interval).
// Grouped list with a sparkline and retention at 1/5/10/30 min; tick lights to overlay them; click one for its
// own chart. Upload a CSV (first column minutes, one column per light) or delete curves. Curves are private to you.
// History: a light's page is `?explore=runtime&rt=<id>`, so Back and refresh work like the rest of the app.

import { redirectCmpToShared } from '../lib/runtimeLink.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from 'react';
import { api } from '../lib/api';
import usePanelBackClose from '../hooks/usePanelBackClose';
import { LiveStationPanel } from './LiveStation.jsx';
import { MARKS, stats, valueAt, timeToFraction, fmtVal, fmtPctV, fmtMin } from '../lib/runtime';

const PALETTE = ['#4aa3ff', '#ff8a3d', '#3dd68c', '#e5539b', '#f2c94c', '#9b7bff', '#2fc4c4', '#ff5d5d', '#a3c43a', '#c08a5a', '#7f8fa6', '#d36bff'];
const META = [['cct', 'CCT', (v) => `${Math.round(v)} K`], ['duv', 'Duv', (v) => (v > 0 ? '+' : '') + v.toFixed(4)], ['cri', 'CRI Ra', (v) => v.toFixed(1)],
  ['r9', 'R9', (v) => v.toFixed(1)], ['r12', 'R12', (v) => v.toFixed(1)], ['rf', 'Rf', (v) => v.toFixed(1)], ['rg', 'Rg', (v) => v.toFixed(1)],
  ['tempF', 'Temp', (v) => `${Math.round(v)} °F`]];
const JSON_HINT = 'A .json file like {"items":[{"label":"My light","meta":{"cct":5000,"duv":0.001,"cri":95,"r9":90,"rf":93,"rg":101}}]} adds meter readings to lights you already have.';
const hasMeta = (c) => !!(c.meta && Object.keys(c.meta).length);
const winFromUrl = () => { try { const m = parseFloat(new URLSearchParams(window.location.search).get('w')); return m > 0 && m < 100000 ? m : 0; } catch { return 0; } };
const rtFromUrl = () => { try { return new URLSearchParams(window.location.search).get('rt') || null; } catch { return null; } };
// An admin working on another user's runtime: `&for=<user id>`, so a refresh keeps that user.
const forFromUrl = () => { try { return (new URLSearchParams(window.location.search).get('for') || '').replace(/\D/g, ''); } catch { return ''; } };
// A comparison's page is `?explore=runtime&cmp=<id>,<id>...` (your own curve ids, so it only opens for you; the
// "Share comparison link" button makes the public link).
const cmpFromUrl = () => {
  try { return (new URLSearchParams(window.location.search).get('cmp') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 12); } catch { return []; }
};

function ticks(lo, hi, n = 5) {
  const span = hi - lo || 1;
  const raw = span / n;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toFixed(10));
  return out;
}

/** Spacing of the finest grid lines: the smallest 1-2-5 step that keeps the chart to 30 lines or fewer (50 up to 1500 lm, 100 up to 3000 ...). */
export function gridStep(yMax) {
  if (!(yMax > 0)) return 1;
  const need = yMax / 30, k = Math.pow(10, Math.floor(Math.log10(need)));
  for (const m of [1, 2, 5, 10]) if (m * k >= need - 1e-12) return +(m * k).toPrecision(6);
  return 10 * k;
}
/** How a grid line looks: faint fine dots (50), dotted (every 100), solid (every 500); scales with the chart. */
export function gridLevel(v, minor) {
  const H = Math.pow(10, Math.floor(Math.log10(5 * minor)));
  const is = (m) => Math.abs(v / m - Math.round(v / m)) < 1e-6;
  if (is(5 * H)) return { level: 3, dash: undefined, opacity: 0.7 };
  if (is(H)) return { level: 1, dash: '2 4', opacity: 0.45 };
  return { level: 0, dash: '1 3', opacity: 0.25 };
}
/** Every how many grid lines gets a number (no closer than about 14 px in the chart's own units). */
export function gridLabelEvery(pxPerStep) {
  const need = Math.ceil(14 / Math.max(0.5, pxPerStep));
  return [1, 2, 5, 10, 20].find((k) => k >= need) || 20;
}

function Spark({ c, T, w = 110, h = 30 }) {
  const v = c.values || [];
  if (v.length < 2) return null;
  const hi = Math.max(...v) || 1;
  const d = v.map((y, i) => `${i ? 'L' : 'M'}${((i / (v.length - 1)) * w).toFixed(1)} ${(h - 2 - (y / hi) * (h - 4)).toFixed(1)}`).join('');
  return <svg width={w} height={h} style={{ flexShrink: 0 }} aria-hidden="true"><path d={d} fill="none" stroke={T.accent} strokeWidth="1.5" /></svg>;
}

/** One or more curves on a shared minutes axis. mode 'abs' = real values, 'pct' = % of each curve's starting value. */
export const TEMP_COLORS = ['#f0782c', '#d9a400', '#a566f0', '#1fa86a'];
/** temps (optional): [{ ch, name, values }] drawn as lines on a second scale (degrees C) on the right, on the same minutes axis as the first curve (null = no reading). */
export function RuntimeChart({ curves, T, mode, height = 300, temps = null }) {
  const hasT = !!(temps && temps.length);
  const W = 720, L = 52, R = hasT ? 54 : 14, Tp = 14, B = 38;
  const [hover, setHover] = useState(null);
  const series = useMemo(() => curves.map((c, k) => {
    const v = c.values || [];
    const base = mode === 'pct' ? (v[0] || 1) / 100 : 1;
    return { c, color: PALETTE[k % PALETTE.length], pts: v.map((y, i) => ({ x: (i * c.intervalSeconds) / 60, y: y / base })) };
  }), [curves, mode]);
  const tIv = curves[0] ? curves[0].intervalSeconds : 1;
  const tSeries = hasT ? temps.map((t) => ({ t, color: TEMP_COLORS[t.ch % 4], pts: (t.values || []).map((y, i) => (y == null ? null : { x: (i * tIv) / 60, y })) })) : [];
  let tLo = 0, tHi = 1, tStep = 1;
  if (hasT) {
    let lo = Infinity, hi = -Infinity;
    tSeries.forEach((s) => s.pts.forEach((p) => { if (p) { if (p.y < lo) lo = p.y; if (p.y > hi) hi = p.y; } }));
    if (!isFinite(lo)) { lo = 20; hi = 30; }
    if (hi - lo < 10) { const mid = (hi + lo) / 2; lo = mid - 5; hi = mid + 5; }
    if (lo < 0) { lo = 0; if (hi < 10) hi = 10; }   // the scale never goes below zero
    tStep = [1, 2, 5, 10, 20, 50, 100].find((s) => (hi - lo) / s <= 6) || 200;
    tLo = Math.floor(lo / tStep) * tStep; tHi = Math.ceil(hi / tStep) * tStep;
  }
  const xMax = Math.max(1e-6, ...series.map((s) => (s.pts.length ? s.pts[s.pts.length - 1].x : 0)), ...tSeries.map((s) => (s.pts.length ? s.pts[s.pts.length - 1].x : 0)));
  const yMaxRaw = Math.max(1e-6, ...series.flatMap((s) => s.pts.map((p) => p.y)));
  const yMax = mode === 'pct' ? Math.max(100, yMaxRaw) * 1.04 : yMaxRaw * 1.06;
  const px = (x) => L + (x / xMax) * (W - L - R);
  const py = (y) => Tp + (1 - y / yMax) * (height - Tp - B);
  const pt = (y) => Tp + (1 - (y - tLo) / (tHi - tLo)) * (height - Tp - B);
  const tTicks = []; if (hasT) for (let v = tLo; v <= tHi + 1e-9; v += tStep) tTicks.push(+v.toFixed(6));
  const tAt = (s, x) => { const i = Math.round((x * 60) / tIv); const p = s.pts[Math.min(i, s.pts.length - 1)]; return p || null; };
  const xT = ticks(0, xMax, 6);
  // Output in absolute units: faint dots every 50, dotted every 100, solid every 500 (see gridStep / gridLevel). Percent charts keep their round steps.
  let yT, yEvery = 1, gMinor = 0;
  if (mode === 'pct') yT = ticks(0, yMax, 5);
  else {
    const gs = gridStep(yMax); gMinor = gs;
    yT = []; for (let k = 0; k * gs <= yMax + 1e-9; k++) yT.push(+(k * gs).toFixed(6));
    yEvery = gridLabelEvery(Math.abs(py(gs) - py(0)) * (W / 720));
  }
  const unit = curves[0] && curves[0].unit;
  const onMove = (ev) => {
    const r = ev.currentTarget.getBoundingClientRect();
    const x = ((ev.clientX - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(xMax, ((x - L) / (W - L - R)) * xMax)));
  };
  const at = (s, x) => { const i = Math.round((x * 60) / s.c.intervalSeconds); return s.pts[Math.min(i, s.pts.length - 1)]; };
  return (
    <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label="Output over time"
      onMouseMove={onMove} onMouseLeave={() => setHover(null)}
      style={{ width: '100%', maxWidth: 820, height: 'auto', display: 'block', background: T.chartBg, borderRadius: 6, border: `1px solid ${T.border}` }}>
      {yT.map((v, i) => {
        const dotted = mode !== 'pct';
        const labelled = !dotted || i % yEvery === 0;
        const lv = dotted ? gridLevel(v, gMinor) : null;
        return (
          <g key={'y' + v}>
            <line x1={L} x2={W - R} y1={py(v)} y2={py(v)} stroke={T.gridLine} strokeDasharray={dotted ? lv.dash : undefined} opacity={dotted ? lv.opacity : 1} />
            {dotted && <line x1={L - 3 - (lv.level === 3 ? 4 : lv.level === 1 ? 2 : 0)} x2={L} y1={py(v)} y2={py(v)} stroke={T.axisLabel} />}
            {labelled && <text x={L - 7} y={py(v) + 4} textAnchor="end" fontSize="11" fill={T.axisLabel} fontFamily="monospace">{mode === 'pct' ? `${v}%` : fmtVal(v)}</text>}
          </g>
        );
      })}
      {xT.map((v) => (
        <g key={'x' + v}>
          <line x1={px(v)} x2={px(v)} y1={Tp} y2={height - B} stroke={T.gridLine} />
          <text x={px(v)} y={height - B + 15} textAnchor="middle" fontSize="11" fill={T.axisLabel} fontFamily="monospace">{v}</text>
        </g>
      ))}
      {series.map((s) => (
        <path key={s.c.id} fill="none" stroke={s.color} strokeWidth="1.8" strokeLinejoin="round"
          d={s.pts.map((p, i) => `${i ? 'L' : 'M'}${px(p.x).toFixed(1)} ${py(p.y).toFixed(1)}`).join('')} />
      ))}
      {hasT && tTicks.map((v) => (
        <g key={'t' + v}>
          <line x1={W - R} x2={W - R + 4} y1={pt(v)} y2={pt(v)} stroke={T.axisLabel} />
          <text x={W - R + 7} y={pt(v) + 4} fontSize="11" fill={T.axisLabel} fontFamily="monospace">{v}</text>
        </g>
      ))}
      {hasT && <text x={W - R + 7} y={Tp - 6} fontSize="11" fill={T.axisLabel} fontFamily="monospace">°C</text>}
      {tSeries.map((s) => {
        let d = '', pen = false;
        s.pts.forEach((p) => { if (!p) { pen = false; return; } d += `${pen ? 'L' : 'M'}${px(p.x).toFixed(1)} ${pt(p.y).toFixed(1)}`; pen = true; });
        return <path key={'tp' + s.t.ch} fill="none" stroke={s.color} strokeWidth="1.8" strokeLinejoin="round" d={d} />;
      })}
      {hover != null && (
        <g>
          <line x1={px(hover)} x2={px(hover)} y1={Tp} y2={height - B} stroke={T.dim} strokeDasharray="3 3" />
          {series.map((s) => { const p = at(s, hover); return p ? <circle key={s.c.id} cx={px(p.x)} cy={py(p.y)} r="3.5" fill={s.color} /> : null; })}
          {tSeries.map((s) => { const p = tAt(s, hover); return p ? <circle key={'tc' + s.t.ch} cx={px(p.x)} cy={pt(p.y)} r="3.5" fill={s.color} /> : null; })}
          <text x={px(hover) > W / 2 ? px(hover) - 6 : px(hover) + 6} y={Tp + 12} textAnchor={px(hover) > W / 2 ? 'end' : 'start'} fontSize="11" fill={T.text} fontFamily="monospace">
            {fmtMin(hover)}{series.length <= 4 ? '  ' + series.map((s) => { const p = at(s, hover); return p ? (mode === 'pct' ? fmtPctV(p.y) : fmtVal(p.y)) : '–'; }).join(' / ') : ''}{tSeries.map((s) => { const p = tAt(s, hover); return `  ${s.t.name} ${p ? p.y.toFixed(1) : '–'}°`; }).join('')}
          </text>
        </g>
      )}
      <text x={W / 2} y={height - 4} textAnchor="middle" fontSize="11" fill={T.axisLabel} fontFamily="monospace">Minutes</text>
      <text transform={`translate(11 ${height / 2}) rotate(-90)`} textAnchor="middle" fontSize="11" fill={T.axisLabel} fontFamily="monospace">
        {mode === 'pct' ? '% of starting output' : `Output${unit ? ` (${unit})` : ''}`}
      </text>
    </svg>
  );
}

function Legend({ curves, T }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', margin: '8px 0 0', fontSize: 12 }}>
      {curves.map((c, k) => (
        <span key={c.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: T.text }}>
          <span style={{ width: 12, height: 3, background: PALETTE[k % PALETTE.length], display: 'inline-block' }} />{c.label}
        </span>
      ))}
    </div>
  );
}

const pillFor = (T, mode, setMode) => (id, label) => (
  <button key={id} onClick={() => setMode(id)} style={{ background: mode === id ? `${T.accent}30` : 'none', border: `1px solid ${mode === id ? T.accent : T.border}`,
    color: mode === id ? T.accent : T.dim, borderRadius: 999, padding: '3px 12px', fontSize: 12, fontFamily: 'monospace', fontWeight: 700, cursor: 'pointer' }}>{label}</button>
);

/** One light's page: title, chart, numbers and meter readings. Used by the owner's page and by shared links. */
export function RuntimeLight({ c, T, win: winProp, onWin, initialWin = 0 }) {
  const [mode, setMode] = useState('pct');
  const [winOwn, setWinOwn] = useState(initialWin > 0 ? initialWin : 0); // 0 = the full run, otherwise the first N minutes
  const win = onWin ? winProp : winOwn;   // the owner's page controls it (so its share link can carry it); shared links keep their own
  const setWin = onWin || setWinOwn;
  const pill = pillFor(T, mode, setMode);
  const st = stats(c);
  const runMin = ((c.values || []).length - 1) * c.intervalSeconds / 60;
  const wins = [1, 5, 60].filter((m) => m < runMin - 1e-9);   // only windows shorter than the run
  const [cust, setCust] = useState(() => (initialWin > 0 && ![1, 5, 60].includes(initialWin) ? String(+initialWin.toFixed(2)) : ''));
  const w = win > 0 && win < runMin - 1e-9 ? win : 0;   // any window shorter than the run; otherwise the full run
  const isCustom = w > 0 && !wins.includes(w);
  const applyCust = () => { const m = parseFloat(cust); if (m > 0) setWin(m); else { setCust(''); if (isCustom) setWin(0); } };
  const cw = useMemo(() => {
    if (!w) return c;
    const n = Math.floor((w * 60) / c.intervalSeconds) + 1;
    return { ...c, values: (c.values || []).slice(0, n), temps: (c.temps || []).map((t) => ({ ...t, values: (t.values || []).slice(0, n) })) };
  }, [c, w]);
  const t90 = timeToFraction(c, 0.9), t50 = timeToFraction(c, 0.5);
  return (
    <>
    <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>{c.label}</h2>
    <div style={{ color: T.dim, fontSize: 12, marginBottom: 12 }}>{c.group || 'Ungrouped'} · {c.points} samples every {+c.intervalSeconds.toFixed(2)} s · {fmtMin(st && st.durationMin)}</div>
    <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>{pill('pct', '% of start')}{pill('abs', c.unit ? `Absolute (${c.unit})` : 'Absolute')}</div>
    {runMin > 0.05 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10, alignItems: 'center' }}>
      {[[0, 'Full run'], ...wins.map((m) => [m, m + ' min'])].map(([m, l]) => (
        <button key={m} onClick={() => { setWin(m); setCust(''); }} style={{ background: w === m ? `${T.accent}30` : 'none', border: `1px solid ${w === m ? T.accent : T.border}`,
          color: w === m ? T.accent : T.dim, borderRadius: 6, padding: '3px 12px', fontSize: 12, fontFamily: 'monospace', fontWeight: 700, cursor: 'pointer' }}>{l}</button>
      ))}
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: `1px solid ${isCustom ? T.accent : T.border}`, background: isCustom ? `${T.accent}30` : 'none', borderRadius: 6, padding: '1px 6px', fontSize: 12, fontFamily: 'monospace', color: isCustom ? T.accent : T.dim }}>
        Custom
        <input value={cust} inputMode="decimal" placeholder="min" aria-label="Custom window in minutes"
          onChange={(e) => setCust(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') applyCust(); }} onBlur={() => { if (cust !== '') applyCust(); }}
          style={{ width: 48, background: T.surface2, color: T.text, border: `1px solid ${T.border}`, borderRadius: 4, padding: '2px 4px', fontFamily: 'monospace', fontSize: 12 }} />
      </span>
      <span style={{ color: T.dim, fontSize: 11 }}>{w ? `first ${+w.toFixed(2)} min of the run` : ''}</span>
    </div>}
    <RuntimeChart curves={[cw]} T={T} mode={mode} temps={cw.temps && cw.temps.length ? cw.temps : null} />
    {c.temps && c.temps.length > 0 && (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', margin: '8px 0 0', fontSize: 12 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: T.dim }}>Temperature (°C, right scale):</span>
        {c.temps.map((t) => {
          const v = (t.values || []).filter((x) => x != null);
          return (
            <span key={t.ch} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: T.text }}>
              <span style={{ width: 12, height: 3, background: TEMP_COLORS[t.ch % 4], display: 'inline-block' }} />{t.name}{v.length ? ` ${v[0].toFixed(1)} → ${v[v.length - 1].toFixed(1)}, max ${Math.max(...v).toFixed(1)}` : ''}
            </span>
          );
        })}
      </div>
    )}
    {st && (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(130px,1fr))', gap: 8, margin: '14px 0' }}>
        {[['Start', fmtVal(st.start)], ...MARKS.map((m) => [`@ ${m} min`, st.at[m].v == null ? '–' : `${fmtVal(st.at[m].v)} (${fmtPctV(st.at[m].pct)})`]),
          ['End', `${fmtVal(st.end)} (${fmtPctV(st.endPct)})`], ['Peak', fmtVal(st.peak)], ['Minimum', fmtVal(st.min)],
          ['Below 90%', t90 == null ? 'never' : fmtMin(t90)], ['Below 50%', t50 == null ? 'never' : fmtMin(t50)]].map(([k, v]) => (
          <div key={k} style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 10px' }}>
            <div style={{ fontSize: 11, color: T.dim }}>{k}</div><div style={{ fontWeight: 800, fontSize: 14 }}>{v}</div>
          </div>
        ))}
      </div>
    )}
    {hasMeta(c) && (
      <>
        <div style={{ fontSize: 12, color: T.dim, fontWeight: 800, textTransform: 'uppercase', margin: '4px 0 6px' }}>Meter readings</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(110px,1fr))', gap: 8, marginBottom: 14 }}>
          {META.filter(([k]) => c.meta[k] != null).map(([k, lab, f]) => (
            <div key={k} style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 10px' }}>
              <div style={{ fontSize: 11, color: T.dim }}>{lab}</div><div style={{ fontWeight: 800, fontSize: 14 }}>{f(c.meta[k])}</div>
            </div>
          ))}
        </div>
      </>
    )}
    </>
  );
}

/** The overlay of several lights with its table. Used by the owner's page and by shared links. */
export function RuntimeCompare({ cs, T }) {
  const [mode, setMode] = useState('pct');
  const pill = pillFor(T, mode, setMode);
  return (
    <>
    <h2 style={{ margin: '0 0 10px', fontSize: 18 }}>Compare runtime <span style={{ color: T.dim, fontWeight: 400 }}>({cs.length})</span></h2>
    <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>{pill('pct', '% of start')}{pill('abs', 'Absolute')}</div>
    <RuntimeChart curves={cs} T={T} mode={mode} />
    <Legend curves={cs} T={T} />
    <div style={{ overflowX: 'auto', marginTop: 16 }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
        <thead><tr style={{ color: T.dim, textAlign: 'right' }}>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Light</th><th style={{ padding: '4px 8px' }}>Start</th>
          {MARKS.map((m) => <th key={m} style={{ padding: '4px 8px' }}>@{m} min</th>)}<th style={{ padding: '4px 8px' }}>End</th>
          {cs.some(hasMeta) && ['CCT', 'Duv', 'Ra', 'R9', 'Rf', 'Rg'].map((h) => <th key={h} style={{ padding: '4px 8px' }}>{h}</th>)}
        </tr></thead>
        <tbody>
          {cs.map((c, k) => { const st = stats(c); return (
            <tr key={c.id} style={{ borderTop: `1px solid ${T.border}`, textAlign: 'right' }}>
              <td style={{ textAlign: 'left', padding: '5px 8px', color: PALETTE[k % PALETTE.length], fontWeight: 700 }}>{c.label}</td>
              <td style={{ padding: '5px 8px' }}>{fmtVal(st.start)}</td>
              {MARKS.map((m) => <td key={m} style={{ padding: '5px 8px' }}>{st.at[m].v == null ? '–' : `${fmtVal(st.at[m].v)} · ${fmtPctV(st.at[m].pct)}`}</td>)}
              <td style={{ padding: '5px 8px' }}>{fmtVal(st.end)} · {fmtPctV(st.endPct)}</td>
              {cs.some(hasMeta) && ['cct', 'duv', 'cri', 'r9', 'rf', 'rg'].map((k) => { const m = META.find((x) => x[0] === k); return <td key={k} style={{ padding: '5px 8px' }}>{c.meta && c.meta[k] != null ? m[2](c.meta[k]) : '–'}</td>; })}
            </tr>); })}
        </tbody>
      </table>
    </div>
    </>
  );
}

/** Public page for a ?runtime=<token>[,<token>...] link: one light, or a comparison when there are several. */
export function SharedRuntime({ T, tokens }) {
  const [items, setItems] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    fetch(`./index.php/api/runtime_shared?t=${encodeURIComponent(tokens.join(','))}`)
      .then((r) => r.json())
      .then((d) => (d.error ? setErr(d.error) : setItems(d.items || [])))
      .catch(() => setErr('Could not load this runtime link.'));
  }, [tokens]);
  const wrap = { maxWidth: 980, margin: '0 auto', padding: '16px 16px 60px', fontFamily: 'monospace', color: T.text };
  if (err) return <div style={wrap}><p style={{ color: T.bad }}>{err}</p></div>;
  if (!items) return <div style={wrap}><p style={{ color: T.dim }}>Loading…</p></div>;
  const cs = items.map((c) => ({ ...c, meta: c.meta || {} }));
  return (
    <div style={wrap}>
      {cs.length === 1 ? <RuntimeLight c={cs[0]} T={T} initialWin={winFromUrl()} /> : <RuntimeCompare cs={cs} T={T} />}
      <p style={{ color: T.dim, fontSize: 12, marginTop: 18 }}>Shared from hCRI.io by its owner. Output over time, measured with an integrating sphere.</p>
    </div>
  );
}

export default function RuntimeTab({ T, isAdmin }) {
  const [users, setUsers] = useState([]);
  const [forUser, setForUser] = useState(() => (isAdmin ? forFromUrl() : ''));
  const fuId = (url, id) => (id ? url + (url.includes('?') ? '&' : '?') + 'for_user=' + id : url);
  const fu = (url) => fuId(url, forUser);
  const [list, setList] = useState(null);
  const [rtWin, setRtWin] = useState(0);   // the chart window (minutes, 0 = full run) of the light being viewed
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [sel, setSel] = useState(() => (rtFromUrl() ? [] : cmpFromUrl()));
  const [q, setQ] = useState('');
  const [view, setViewState] = useState(() => { try { return localStorage.getItem('runtime_view') === 'newest' ? 'newest' : 'group'; } catch (e) { return 'group'; } });
  const setView = (v) => { setViewState(v); try { localStorage.setItem('runtime_view', v); } catch (e) { /* private mode */ } };
  const [rt, setRt] = useState(rtFromUrl);
  useEffect(() => { setRtWin(0); }, [rt]);   // each light opens on its full run
  const [noteEdit, setNoteEdit] = useState(null);
  const [lightPick, setLightPick] = useState(null); // null = closed, else { lights: [...], sel: '' } // null = not editing, else the note being typed
  const [comparing, setComparing] = useState(() => !rtFromUrl() && cmpFromUrl().length >= 2);
  const [shareUi, setShareUi] = useState(null); // {key, state: 'busy' | 'done' | 'manual'}: feedback on the copy-link buttons
  const shareTimer = useRef(null);
  const [showUp, setShowUp] = useState(false);
  const [upGroup, setUpGroup] = useState('');
  const [upUnit, setUpUnit] = useState('');
  const [upInterval, setUpInterval] = useState('');
  const [upName, setUpName] = useState('');
  const [allUsers, setAllUsers] = useState([]); // every user, for the upload panel's typeahead
  const [upUserText, setUpUserText] = useState(''); // admin: who the upload is for ('' = me)
  const [busy, setBusy] = useState(false);
  const userLabel = (u) => `${u.name || u.email} (${u.email})`;
  // The typed text → a user: an exact match on the label or email, else the only user whose label contains it.
  const upTarget = (() => {
    const t = upUserText.trim().toLowerCase();
    if (!t) return { id: '', ok: true };
    const exact = allUsers.find((u) => userLabel(u).toLowerCase() === t || String(u.email || '').toLowerCase() === t);
    if (exact) return { id: String(exact.id), ok: true, u: exact };
    const part = allUsers.filter((u) => userLabel(u).toLowerCase().includes(t));
    return part.length === 1 ? { id: String(part[0].id), ok: true, u: part[0] } : { id: '', ok: false, many: part.length > 1 };
  })();
  const fileRef = useRef(null);

  const load = useCallback(() => api.get(fu('/runtime?full=1')).then((d) => { setList(d.items || []); setErr(''); }).catch((e) => setErr(e.message)), [forUser]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  // The admin's user list: the dropdown shows only users who have runtimes; the upload panel's typeahead takes everyone.
  const refreshUsers = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const d = await api.get('/admin/users');
      const all = Array.isArray(d) ? d : d.users || [];
      setAllUsers(all);
      try {
        const c = await api.get('/runtime?users=1');
        const n = Object.fromEntries(((c && c.users) || []).map((x) => [String(x.id), x.count]));
        setUsers(all.filter((u) => n[String(u.id)]).map((u) => ({ ...u, runtimes: n[String(u.id)] })));
      } catch (e) { setUsers(all); }
    } catch (e) { /* the picker just stays empty */ }
  }, [isAdmin]);
  useEffect(() => { refreshUsers(); }, [refreshUsers]);

  // A light's page and the comparison are "panels": the browser Back button closes them (same mechanism as the report
  // pages in Explore), so Back never reloads the screen, and the list keeps its scroll position underneath.
  const rootRef = useRef(null);
  const savedTop = useRef(0);
  const scroller = () => {
    let el = rootRef.current && rootRef.current.parentElement;
    while (el) { const o = getComputedStyle(el).overflowY; if (o === 'auto' || o === 'scroll') return el; el = el.parentElement; }
    return null;
  };
  const remember = () => { const sc = scroller(); savedTop.current = sc ? sc.scrollTop : 0; };
  const base = () => window.location.pathname + '?explore=runtime' + (forUser ? `&for=${forUser}` : '');
  usePanelBackClose(!!rt, () => setRt(null), () => ({
    state: { hcri: 1, view: 'explore', etab: 'runtime', rt }, url: `${base()}&rt=${encodeURIComponent(rt)}`,
    closedState: { hcri: 1, view: 'explore', etab: 'runtime' }, closedUrl: base(),
  }));
  usePanelBackClose(comparing, () => setComparing(false), () => ({
    state: { hcri: 1, view: 'explore', etab: 'runtime', cmp: sel }, url: `${base()}&cmp=${sel.map(encodeURIComponent).join(',')}`,
    closedState: { hcri: 1, view: 'explore', etab: 'runtime' }, closedUrl: base(),
  }));
  // A comparison opened from the URL: once the list is here, drop lights that no longer exist, and close if fewer than 2 are left.
  useEffect(() => {
    if (!list || !comparing) return;
    const ok = sel.filter((id) => list.some((c) => c.id === id));
    if (ok.length !== sel.length) setSel(ok);
    if (ok.length < 2) { setComparing(false); redirectCmpToShared(); }  // not your lights: open the public comparison page
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const sc = scroller();
    if (!sc) return;
    sc.scrollTop = rt || comparing ? 0 : savedTop.current;
  }, [rt, comparing]);
  const open = (id) => { remember(); setNoteEdit(null); setLightPick(null); setRt(id); };
  const back = () => { setRt(null); setNoteEdit(null); setLightPick(null); setComparing(false); };

  const btn = (color = 'accent', off) => ({
    background: `${T[color] || T.accent}20`, border: `1.5px solid ${T[color] || T.accent}`, color: T[color] || T.accent,
    borderRadius: 6, padding: '6px 14px', fontSize: 13, cursor: off ? 'default' : 'pointer', fontFamily: 'monospace', fontWeight: 700, opacity: off ? 0.45 : 1,
  });
  const wrap = { maxWidth: 980, margin: '0 auto', padding: '16px 16px 90px', fontFamily: 'monospace', color: T.text };

  const upload = async (file) => {
    if (!file) return;
    if (isAdmin && !upTarget.ok) { setErr(upTarget.many ? 'More than one user matches. Type more of the name or email, or pick one from the list.' : 'No such user. Pick one from the list, or clear the box to upload for yourself.'); return; }
    const target = isAdmin ? upTarget.id : '';
    setBusy(true); setErr(''); setMsg('');
    try {
      let r;
      if (/\.json$/i.test(file.name)) {
        // JSON: {"items":[{label, meta:{cct,duv,cri,r9,rf,rg,tempF}}]} (readings for lights you already have) or full curves.
        const j = JSON.parse(await file.text());
        r = await api.post(fuId('/runtime', target), Array.isArray(j) ? { items: j } : j);
      } else {
        const fd = new FormData();
        fd.append('file', file);
        if (upGroup.trim()) fd.append('group', upGroup.trim());
        if (upUnit.trim()) fd.append('unit', upUnit.trim());
        if (Number(upInterval) > 0) fd.append('interval', String(Number(upInterval)));
        if (upName.trim()) fd.append('name', upName.trim());
        r = await api.upload(fuId('/runtime', target), fd);
      }
      const whom = target && upTarget.u ? ` for ${upTarget.u.name || upTarget.u.email}` : '';
      setMsg(`Saved ${r.saved} light${r.saved === 1 ? '' : 's'}${whom}${r.skipped && r.skipped.length ? `, skipped ${r.skipped.length} (${r.skipped.slice(0, 3).map((s) => `${s.label || '?'}: ${s.reason}`).join('; ')}${r.skipped.length > 3 ? '…' : ''})` : ''}.`);
      setShowUp(false);
      if (String(target || '') === String(forUser || '')) await load();
      else await refreshUsers();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const remove = async (ids) => {
    if (!window.confirm(ids.length === 1 ? 'Delete this runtime curve?' : `Delete ${ids.length} runtime curves?`)) return;
    try {
      for (const id of ids) await api.post(fu('/runtime?delete=' + encodeURIComponent(id)), {});
      setSel((s) => s.filter((x) => !ids.includes(x)));
      setMsg(`Deleted ${ids.length}.`);
      await load();
      if (rt && ids.includes(rt)) back();
    } catch (e) { setErr(e.message); }
  };

  const linkFor = (tokens) => `${window.location.origin}${window.location.pathname}?runtime=${tokens.join(',')}${tokens.length === 1 && rt && rtWin > 0 ? '&w=' + +rtWin.toFixed(3) : ''}`;   // a single light's link keeps the chart window being viewed
  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); return true; } catch { window.prompt('Copy this link:', text); return false; }
  };
  // Make (or reuse) a share token for each curve; the same token is returned every time, so links already given out keep working.
  const shareLink = async (ids) => {
    const key = ids.join(',');
    clearTimeout(shareTimer.current);
    setErr(''); setMsg('');
    setShareUi({ key, state: 'busy' });
    try {
      const tokens = [];
      for (const id of ids) { const r = await api.post(fu('/runtime?share=' + encodeURIComponent(id)), {}); tokens.push(r.shareToken); }
      await load();
      const ok = await copy(linkFor(tokens));
      setShareUi({ key, state: ok ? 'done' : 'manual' });
      setMsg(ok ? 'Link copied. Anyone with it can view this runtime, without signing in.' : 'Link ready.');
      shareTimer.current = setTimeout(() => setShareUi(null), 3500);
    } catch (e) { setShareUi(null); setErr(e.message); }
  };
  useEffect(() => () => clearTimeout(shareTimer.current), []);
  // The copy-link buttons: "Making link…" while working, then a solid green "✓ Link copied" for a few seconds.
  const shareBtn = (ids, idle) => {
    const key = ids.join(',');
    const st = shareUi && shareUi.key === key ? shareUi.state : null;
    const style = st === 'done'
      ? { ...btn('good'), background: T.good, color: '#06210f', transform: 'scale(1.04)', boxShadow: `0 0 0 4px ${T.good}40`, transition: 'all .15s' }
      : { ...btn('accent', st === 'busy'), transition: 'all .15s' };
    const label = st === 'busy' ? 'Making link…' : st === 'done' ? '✓ Link copied!' : st === 'manual' ? 'Link ready' : idle;
    return <button style={style} disabled={st === 'busy'} onClick={() => shareLink(ids)}>{label}</button>;
  };
  const toast = shareUi && shareUi.state === 'done' && (
    <div role="status" style={{ position: 'fixed', left: '50%', bottom: 28, transform: 'translateX(-50%)', zIndex: 9999, background: T.good, color: '#06210f', fontFamily: 'monospace', fontWeight: 700, fontSize: 14, padding: '10px 18px', borderRadius: 10, boxShadow: '0 6px 24px rgba(0,0,0,.35)', maxWidth: '90vw', textAlign: 'center' }}>
      ✓ Link copied to clipboard
    </div>
  );
  const unshare = async (id) => {
    if (!window.confirm('Stop sharing this light? Links already sent (including comparisons that use it) will stop working.')) return;
    setErr(''); setMsg('');
    try { await api.post(fu('/runtime?unshare=' + encodeURIComponent(id)), {}); await load(); setMsg('Sharing stopped.'); } catch (e) { setErr(e.message); }
  };
  const setDuration = async (c) => {
    const cur = ((c.points - 1) * (c.sourceIntervalSeconds || c.intervalSeconds)) / 60;
    const a = window.prompt(`How long did this run really last, in minutes? (It currently shows ${+cur.toFixed(1)} min.)`, String(+cur.toFixed(1)));
    const mins = Number(a);
    if (a == null || !(mins > 0)) return;
    setErr(''); setMsg('');
    try {
      await api.post(fu(`/runtime?duration=${encodeURIComponent(c.id)}&minutes=${mins}`), {});
      await load();
      setMsg(`Duration set to ${mins} min.`);
    } catch (e) { setErr(e.message); }
  };
  const openLightPick = async (c) => {
    setErr('');
    try { const ls = await api.get('/lights'); setLightPick({ lights: Array.isArray(ls) ? ls : [], sel: c.lightId ? String(c.lightId) : '' }); } catch (e) { setErr(e.message); }
  };
  const setLight = async (c, lightId) => {
    setErr(''); setMsg('');
    try { await api.post(fu('/runtime?light=' + encodeURIComponent(c.id)), { lightId }); setLightPick(null); await load(); setMsg(lightId ? 'Attached to the light.' : 'Detached from the light.'); } catch (e) { setErr(e.message); }
  };
  const saveNote = async (c) => {
    setErr(''); setMsg('');
    try {
      await api.post(fu('/runtime?note=' + encodeURIComponent(c.id)), { notes: noteEdit || '' });
      setNoteEdit(null);
      await load();
      setMsg('Note saved.');
    } catch (e) { setErr(e.message); }
  };
  const rename = async (c) => {
    const a = window.prompt(forUser ? 'New name for this runtime (super admin: renaming another user\'s):' : 'New name for this runtime:', c.label);
    const label = (a || '').trim();
    if (!label || label === c.label) return;
    setErr(''); setMsg('');
    try {
      const r = await api.post(fu('/runtime?rename=' + encodeURIComponent(c.id)), { label });
      await load();
      if (r && r.id) { if (rt) setRt(r.id); setSel((x) => x.map((i) => (i === c.id ? r.id : i))); }   // a curve's id follows its name
      setMsg('Renamed.');
    } catch (e) { setErr(e.message); }
  };
  const trim = async (id) => {
    setErr(''); setMsg('');
    try {
      const r = await api.post(fu('/runtime?trim=' + encodeURIComponent(id)), {});
      await load();
      setMsg(r.trimmed > 0 ? `Trimmed ${r.trimmed} leading reading${r.trimmed === 1 ? '' : 's'} (before the light came on).` : 'Nothing to trim: this curve already starts when the light does.');
    } catch (e) { setErr(e.message); }
  };

  const byId = useMemo(() => Object.fromEntries((list || []).map((c) => [c.id, c])), [list]);

  // The list carries long curves averaged down to a few thousand points; a light's own page loads its full curve.
  const [fullState, setFullState] = useState({ list: null, map: {} });
  const fullById = fullState.list === list ? fullState.map : {};
  const listC = rt && byId[rt];
  useEffect(() => {
    if (!rt || !listC || !listC.downsampled || fullById[rt]) return;
    let live = true;
    api.get(fu('/runtime?id=' + encodeURIComponent(rt))).then((d) => { if (live) setFullState((st) => ({ list, map: { ...(st.list === list ? st.map : {}), [rt]: d } })); }).catch(() => {});
    return () => { live = false; };
  }, [rt, listC && listC.downsampled]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── One light ────────────────────────────────────────────────────────────
  if (rt && list) {
    const c0 = byId[rt];
    const c = c0 && fullById[rt] ? { ...c0, values: fullById[rt].values, intervalSeconds: fullById[rt].intervalSeconds, temps: fullById[rt].temps || c0.temps, downsampled: false } : c0;
    if (!c) return <div ref={rootRef} style={wrap}><button style={btn('dim')} onClick={back}>← Back to runtime</button><p style={{ color: T.dim }}>That curve no longer exists.</p></div>;
    return (
      <div ref={rootRef} style={wrap}>
        <button style={{ ...btn('dim'), marginBottom: 14 }} onClick={back}>← Back to runtime</button>
        <RuntimeLight c={c} T={T} win={rtWin} onWin={setRtWin} />
        <div style={{ margin: '12px 0' }}>
          <div style={{ color: T.dim, fontSize: 12, textTransform: 'uppercase', letterSpacing: 1, marginBottom: 4 }}>Light</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 14 }}>
            {c.lightId ? <a href={`?explore=lights&light=${c.lightId}`} style={{ color: T.accent, fontWeight: 700, textDecoration: 'underline' }}>{c.lightName}</a> : <span style={{ color: T.dim }}>Not attached to a light.</span>}
            {!forUser && lightPick === null && <button style={btn('dim')} onClick={() => openLightPick(c)}>{c.lightId ? 'Change light…' : 'Attach to light…'}</button>}
            {!forUser && c.lightId && lightPick === null && <button style={btn('dim')} onClick={() => setLight(c, null)}>Detach</button>}
          </div>
          {lightPick !== null && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 }}>
              <select value={lightPick.sel} onChange={(e) => setLightPick({ ...lightPick, sel: e.target.value })} style={{ background: T.surface2, color: T.text, border: `1px solid ${T.border}`, borderRadius: 6, padding: '6px 8px', fontFamily: 'inherit', fontSize: 13, maxWidth: '100%' }}>
                <option value="">Choose a light…</option>
                {lightPick.lights.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
              <button style={btn('accent', !lightPick.sel)} disabled={!lightPick.sel} onClick={() => setLight(c, Number(lightPick.sel))}>Attach</button>
              <button style={btn('dim')} onClick={() => setLightPick(null)}>Cancel</button>
              {!lightPick.lights.length && <span style={{ color: T.dim, fontSize: 12 }}>You have no lights yet. Make one in Explore → Lights.</span>}
            </div>
          )}
        </div>
        <div style={{ margin: '12px 0' }}>
          <div style={{ color: T.dim, fontSize: 12, textTransform: 'uppercase', letterSpacing: 1, marginBottom: 4 }}>Note</div>
          {noteEdit === null ? (
            <>
              <div style={{ color: c.notes ? T.text : T.dim, fontSize: 14, lineHeight: 1.5, whiteSpace: 'pre-wrap', marginBottom: 6 }}>{c.notes || 'No note yet.'}</div>
              <button style={btn('dim')} onClick={() => setNoteEdit(c.notes || '')}>{c.notes ? 'Edit note…' : 'Add note…'}</button>
            </>
          ) : (
            <>
              <textarea value={noteEdit} onChange={(e) => setNoteEdit(e.target.value)} maxLength={2000} rows={4} autoFocus placeholder="Cell, driver mode, what you tested…"
                style={{ width: '100%', boxSizing: 'border-box', background: T.surface2, color: T.text, border: `1px solid ${T.border}`, borderRadius: 6, padding: 8, fontFamily: 'inherit', fontSize: 14 }} />
              <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                <button style={btn('accent')} onClick={() => saveNote(c)}>Save note</button>
                <button style={btn('dim')} onClick={() => setNoteEdit(null)}>Cancel</button>
              </div>
            </>
          )}
        </div>
        {err && <div style={{ color: T.bad, fontSize: 13, margin: '10px 0' }}>{err}</div>}
        {msg && <div style={{ color: T.good, fontSize: 13, margin: '10px 0' }}>{msg}</div>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {shareBtn([c.id], c.shareToken ? 'Copy share link' : 'Share link')}
          {c.shareToken && <button style={btn('dim')} onClick={() => unshare(c.id)}>Stop sharing</button>}
          <button style={btn('dim')} onClick={() => rename(c)} title="Change this run's name (a share link keeps working; an old address with the old name does not)">Rename…</button>
          <button style={btn('dim')} onClick={() => setDuration(c)} title="Fix the time spacing if the length is wrong">Set duration…</button>
          <button style={btn('dim')} onClick={() => trim(c.id)} title="Drops the near-dark readings before the light came on">Trim leading zeros</button>
          <button style={btn('bad')} onClick={() => remove([c.id])}>Delete</button>
        </div>
        {toast}
      </div>
    );
  }

  // ── Overlay ──────────────────────────────────────────────────────────────
  if (comparing) {
    if (!list) return <div ref={rootRef} style={wrap}><p style={{ color: T.dim }}>{err || 'Loading…'}</p></div>;
    const cs = sel.map((id) => byId[id]).filter(Boolean);
    return (
      <div ref={rootRef} style={wrap}>
        <button style={{ ...btn('dim'), marginBottom: 14 }} onClick={() => setComparing(false)}>← Back to runtime</button>
        <RuntimeCompare cs={cs} T={T} />
        {err && <div style={{ color: T.bad, fontSize: 13, margin: '10px 0' }}>{err}</div>}
        {msg && <div style={{ color: T.good, fontSize: 13, margin: '10px 0' }}>{msg}</div>}
        <div style={{ marginTop: 14 }}>
          {shareBtn(cs.map((x) => x.id), 'Share comparison link')}
          <span style={{ color: T.dim, fontSize: 12, marginLeft: 10 }}>Makes a link for these {cs.length} lights; anyone with it can view them.</span>
        </div>
        {toast}
      </div>
    );
  }

  // ── List ─────────────────────────────────────────────────────────────────
  const needle = q.trim().toLowerCase();
  const shown = (list || []).filter((c) => !needle || c.label.toLowerCase().includes(needle) || (c.group || '').toLowerCase().includes(needle));
  const groups = {};
  shown.forEach((c) => { (groups[c.group || 'Ungrouped'] = groups[c.group || 'Ungrouped'] || []).push(c); });
  // Grouped (A-Z by group), or one flat list with the most recently saved light first.
  const sections = view === 'newest'
    ? [[null, [...shown].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))]]
    : Object.keys(groups).sort().map((g) => [g, groups[g]]);
  const toggle = (id) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const input = { background: T.surface, border: `1px solid ${T.border}`, color: T.text, borderRadius: 6, padding: '6px 10px', fontSize: 13, fontFamily: 'monospace' };

  return (
    <div ref={rootRef} style={wrap}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
        <h2 style={{ margin: 0, fontSize: 18, flex: 1 }}>Runtime <span style={{ color: T.dim, fontWeight: 400, fontSize: 13 }}>output over time · private until you share a link</span></h2>
        <select style={input} value={view} onChange={(e) => setView(e.target.value)} title="How to list the lights">
          <option value="group">Grouped</option>
          <option value="newest">Newest first</option>
        </select>
        <input style={{ ...input, width: 170 }} placeholder="Search lights…" value={q} onChange={(e) => setQ(e.target.value)} />
        {shown.length > 0 && <button style={btn('dim')} onClick={() => setSel(shown.every((c) => sel.includes(c.id)) ? [] : shown.map((c) => c.id))}>{shown.every((c) => sel.includes(c.id)) ? 'Clear all' : `Select all (${shown.length})`}</button>}
        <button style={btn('accent')} onClick={() => { if (!showUp && isAdmin) { const cur = allUsers.find((u) => String(u.id) === String(forUser)); setUpUserText(cur ? userLabel(cur) : ''); } setShowUp((v) => !v); }}>Upload CSV</button>
      </div>
      {!forUser && <LiveStationPanel T={T} />}
      {isAdmin && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14, fontSize: 13 }}>
          <span style={{ color: T.dim }}>Admin: working on</span>
          <select style={{ ...input, maxWidth: 320 }} value={forUser} onChange={(e) => {
            const v = e.target.value;
            setForUser(v); setList(null); setSel([]); setMsg('');
            try { window.history.replaceState(window.history.state, '', window.location.pathname + '?explore=runtime' + (v ? `&for=${v}` : '')); } catch (e2) { /* ignore */ }
          }}>
            <option value="">My own curves</option>
            {forUser && !users.some((u) => String(u.id) === String(forUser)) && <option value={forUser}>{(() => { const u = allUsers.find((x) => String(x.id) === String(forUser)); return u ? userLabel(u) : `User ${forUser}`; })()}</option>}
            {users.map((u) => <option key={u.id} value={u.id}>{u.name || u.email} ({u.email}){u.runtimes ? ` · ${u.runtimes}` : ''}</option>)}
          </select>
        </div>
      )}
      {showUp && (
        <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 8, padding: 12, marginBottom: 14, fontSize: 13, lineHeight: 1.6 }}>
          <div style={{ color: T.dim, marginBottom: 8 }}>CSV with minutes in the first column and one column per light (the header is the light’s name). Optional rows under the header starting #group, #unit, #cct, #duv, #cri, #r9, #r12, #rf, #rg, #tempF set each light’s info. Re-uploading a light replaces its curve. {JSON_HINT} A TKLamp tester's Output CSV (a row number in the first column, then lumen, candela and lux) also works: type the seconds between readings, which is its Metadata file's Sampling time in ms divided by 1000.</div>
          {isAdmin && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
              <span style={{ color: T.dim }}>Upload for</span>
              <input list="rt-upload-users" style={{ ...input, width: 320, borderColor: upTarget.ok ? undefined : T.bad }} placeholder="Me (type a name or email to pick a user)" value={upUserText} onChange={(e) => setUpUserText(e.target.value)} onFocus={(e) => e.target.select()} autoComplete="off" />
              <datalist id="rt-upload-users">{allUsers.map((u) => <option key={u.id} value={userLabel(u)} />)}</datalist>
              {upUserText.trim() && <button style={btn('dim')} onClick={() => setUpUserText('')}>Me</button>}
              <span style={{ color: upTarget.ok ? T.dim : T.bad, fontSize: 12 }}>{upTarget.ok ? (upTarget.u ? `Saves to ${upTarget.u.name || upTarget.u.email}'s runtime.` : 'Saves to your own runtime.') : upTarget.many ? 'More than one match: keep typing.' : 'No user matches.'}</span>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input style={{ ...input, width: 150 }} placeholder="Group (optional)" value={upGroup} onChange={(e) => setUpGroup(e.target.value)} />
            <input style={{ ...input, width: 110 }} placeholder="Unit, e.g. lm" value={upUnit} onChange={(e) => setUpUnit(e.target.value)} />
            <input style={{ ...input, width: 150 }} placeholder="Name (optional)" title="Put in front of each light's name" value={upName} onChange={(e) => setUpName(e.target.value)} />
            <input style={{ ...input, width: 190 }} inputMode="decimal" placeholder="Seconds between readings" title="Use when the first column is a row number, not minutes (a TKLamp Output CSV). Its Metadata file's Sampling time is in ms: divide by 1000." value={upInterval} onChange={(e) => setUpInterval(e.target.value)} />
            <button style={btn('accent', busy)} disabled={busy} onClick={() => fileRef.current && fileRef.current.click()}>{busy ? 'Uploading…' : 'Choose file…'}</button>
            <input ref={fileRef} type="file" accept=".csv,.txt,.json" style={{ display: 'none' }} onChange={(e) => { upload(e.target.files[0]); e.target.value = ''; }} />
          </div>
        </div>
      )}
      {err && <div style={{ color: T.bad, fontSize: 13, marginBottom: 10 }}>{err}</div>}
      {msg && <div style={{ color: T.good, fontSize: 13, marginBottom: 10 }}>{msg}</div>}
      {list == null && !err && <div style={{ color: T.dim }}>Loading…</div>}
      {list && !list.length && (
        <div style={{ color: T.dim, fontSize: 14, lineHeight: 1.6, padding: '30px 0' }}>
          No runtime curves yet. Upload a CSV (or send them with your API token to <code>/api/v1/runtime</code>); they will show up here, private to you.
        </div>
      )}
      {sections.map(([g, rows]) => (
        <div key={g || 'all'} style={{ marginBottom: 18 }}>
          {g !== null && <div style={{ fontSize: 12, color: T.dim, fontWeight: 800, textTransform: 'uppercase', letterSpacing: 0.5, margin: '0 0 6px' }}>{g} <span style={{ fontWeight: 400 }}>({rows.length})</span>
            <button onClick={() => { const ids = rows.map((c) => c.id); setSel((x) => (ids.every((i) => x.includes(i)) ? x.filter((i) => !ids.includes(i)) : [...new Set([...x, ...ids])])); }}
              style={{ background: 'none', border: 'none', color: T.accent, cursor: 'pointer', fontFamily: 'monospace', fontSize: 11, marginLeft: 8, textTransform: 'none' }}>select group</button></div>}
          {rows.map((c) => {
            const on = sel.includes(c.id);
            const st = stats(c);
            return (
              <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px', marginBottom: 6, background: T.surface, border: `1px solid ${on ? T.accent : T.border}`, borderRadius: 8 }}>
                <input type="checkbox" checked={on} onChange={() => toggle(c.id)} title="Select to compare" style={{ width: 18, height: 18, flexShrink: 0, accentColor: T.accent }} />
                <div style={{ flex: 1, minWidth: 0, cursor: 'pointer' }} onClick={() => open(c.id)}>
                  <div style={{ fontWeight: 800, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.label}{view === 'newest' && <span style={{ color: T.dim, fontSize: 11, fontWeight: 400, marginLeft: 8 }}>{c.group || 'Ungrouped'}{c.updatedAt ? ` · ${String(c.updatedAt).slice(0, 16)}` : ''}</span>}{c.shareToken && <span style={{ color: T.accent, fontSize: 11, fontWeight: 700, marginLeft: 8 }}>shared</span>}</div>
                  {st && <div style={{ fontSize: 12, color: T.dim, marginTop: 3 }}>
                    {fmtVal(st.start)}{c.unit ? ' ' + c.unit : ''} start · {MARKS.filter((m) => valueAt(c, m) != null && m <= 10).map((m) => `${fmtPctV(st.at[m].pct)} @${m}m`).join(' · ')} · {fmtPctV(st.endPct)} @{Math.round(st.durationMin)}m
                    {c.meta && c.meta.cct != null ? ` · ${Math.round(c.meta.cct)} K${c.meta.cri != null ? ` · Ra ${c.meta.cri.toFixed(1)}` : ''}` : ''}
                  </div>}
                </div>
                <Spark c={c} T={T} />
              </div>
            );
          })}
        </div>
      ))}
      {sel.length > 0 && (
        <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 20, display: 'flex', justifyContent: 'center', gap: 10, alignItems: 'center',
          padding: '10px 14px calc(10px + env(safe-area-inset-bottom))', background: T.surface2, borderTop: `1px solid ${T.border}` }}>
          <span style={{ fontSize: 13, color: T.dim }}>{sel.length} selected</span>
          <button style={btn('dim')} onClick={() => setSel([])}>Clear</button>
          {sel.length === 1 && byId[sel[0]] && <button style={btn('dim')} onClick={() => rename(byId[sel[0]])}>Rename…</button>}
          <button style={btn('bad')} onClick={() => remove(sel)}>Delete</button>
          <button style={btn('accent', sel.length < 2 || sel.length > 12)} disabled={sel.length < 2 || sel.length > 12} title={sel.length > 12 ? 'Compare takes up to 12 lights' : ''} onClick={() => { remember(); setComparing(true); }}>{sel.length > 12 ? 'Compare (max 12)' : 'Compare →'}</button>
        </div>
      )}
    </div>
  );
}
