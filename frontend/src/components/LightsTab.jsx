// frontend/src/components/LightsTab.jsx
//
// Explore > Lights: group several readings (reports) under one light. A light is an overview card (latest reading as the headline,
// per-metric range / change / sparkline) with a sub-card per reading, a spectra overlay and enlargeable trend charts. A report can
// belong to several lights; it is linked after the fact ("Add to light" on My Reports). Deleting a light never deletes readings.
// API: GET/POST /api/lights, GET/PATCH/DELETE /api/lights/:id, POST /api/lights/:id/reports, PATCH/DELETE /api/lights/:id/reports/:rid

import { useEffect, useState, useCallback, useRef } from 'react';
import { api, basePath } from '../lib/api';
import CategoryEditor from './CategoryEditor.jsx';

const LIGHT_KINDS = ['light_brand', 'light_model', 'led_brand', 'led_model', 'led_cct', 'optic'];
export const METRICS = [
  ['cct', 'CCT', 0, 'K'], ['duv', 'Duv', 4, ''], ['ra', 'Ra', 1, ''], ['r9', 'R9', 1, ''],
  ['rf', 'Rf', 0, ''], ['rg', 'Rg', 0, ''], ['lux', 'Lux', 0, ''],
];
const fmtN = (v, d = 0) => (v == null || Number.isNaN(v) ? '–' : Number(v).toFixed(d));
const fmtD = (v, d = 0) => (v == null ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d));
const when = (s) => { const d = new Date(String(s).replace(' ', 'T') + 'Z'); return isNaN(d) ? s : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); };
const epoch = (s) => { const t = new Date(String(s).replace(' ', 'T') + 'Z').getTime(); return isNaN(t) ? 0 : t; };
const PALETTE = ['#4ea1ff', '#f5a623', '#7ed957', '#e66ba8', '#a98bff', '#37c6c0', '#ff7b54', '#c0c84a'];

export function Sparkline({ values, x, color, w = 110, h = 28, onDot, big = false, dec = 0, T }) {
  const pts = values.map((v, i) => [x ? x[i] : i, v]).filter((p) => p[1] != null);
  if (pts.length < 1) return <div style={{ width: w, height: h }} />;
  const padX = big ? 38 : 3, padY = big ? 14 : 4, padB = big ? 22 : 4;
  const xmin = Math.min(...pts.map((p) => p[0])), xmax = Math.max(...pts.map((p) => p[0]));
  let ymin = Math.min(...pts.map((p) => p[1])), ymax = Math.max(...pts.map((p) => p[1]));
  if (ymax === ymin) { ymax += 1; ymin -= 1; }
  const sx = (v) => padX + (xmax === xmin ? (w - 2 * padX) / 2 : ((v - xmin) / (xmax - xmin)) * (w - 2 * padX));
  const sy = (v) => padY + (1 - (v - ymin) / (ymax - ymin)) * (h - padY - padB);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ display: 'block', maxWidth: '100%' }}>
      {big && [ymin, (ymin + ymax) / 2, ymax].map((v, i) => (
        <g key={i}>
          <line x1={padX} x2={w - 4} y1={sy(v)} y2={sy(v)} stroke={T.border} strokeWidth="1" />
          <text x={padX - 4} y={sy(v) + 4} textAnchor="end" fontSize="10" fill={T.dim}>{v.toFixed(dec)}</text>
        </g>
      ))}
      <path d={d} fill="none" stroke={color} strokeWidth={big ? 2 : 1.5} strokeLinejoin="round" />
      {values.map((v, i) => v == null ? null : (
        <circle key={i} cx={sx(x ? x[i] : i)} cy={sy(v)} r={big ? 5 : (i === values.length - 1 ? 2.8 : 1.6)} fill={color}
          style={onDot ? { cursor: 'pointer' } : undefined} onClick={onDot ? () => onDot(i) : undefined}><title>{v.toFixed(dec)}</title></circle>
      ))}
    </svg>
  );
}

function SpectraOverlay({ readings, T }) {
  const withSpd = readings.filter((r) => r.spd && r.spd.length);
  if (!withSpd.length) return null;
  const W = 520, H = 170, p = { l: 8, r: 8, t: 8, b: 20 };
  const all = withSpd.flatMap((r) => r.spd.map((q) => q[0]));
  const lo = Math.min(...all), hi = Math.max(...all);
  const sx = (w) => p.l + ((w - lo) / (hi - lo || 1)) * (W - p.l - p.r);
  const sy = (v) => p.t + (1 - v) * (H - p.t - p.b);
  const path = (r) => r.spd.map((q, i) => `${i ? 'L' : 'M'}${sx(q[0]).toFixed(1)},${sy(q[1]).toFixed(1)}`).join(' ');
  const first = withSpd[0], last = withSpd[withSpd.length - 1];
  return (
    <div style={{ border: `1px solid ${T.border}`, borderRadius: 8, padding: 10, marginBottom: 14 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: T.text, marginBottom: 6 }}>Spectra overlay <span style={{ color: T.dim, fontWeight: 400 }}>(normalised; first and latest highlighted)</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', display: 'block' }}>
        {withSpd.slice(1, -1).map((r) => <path key={r.id} d={path(r)} fill="none" stroke={T.dim} strokeOpacity="0.35" strokeWidth="1" />)}
        <path d={path(first)} fill="none" stroke="#f5a623" strokeWidth="2" />
        {withSpd.length > 1 && <path d={path(last)} fill="none" stroke="#4ea1ff" strokeWidth="2" />}
        {[400, 500, 600, 700].filter((w) => w >= lo && w <= hi).map((w) => <text key={w} x={sx(w)} y={H - 5} fontSize="10" textAnchor="middle" fill={T.dim}>{w}</text>)}
      </svg>
      <div style={{ fontSize: 11, color: T.dim }}><span style={{ color: '#f5a623' }}>■</span> first &nbsp;<span style={{ color: '#4ea1ff' }}>■</span> latest</div>
    </div>
  );
}

// Draws the enlarged trend at the width of its container so text stays readable on phones and fills the card on desktop.
function FitChart(props) {
  const ref = useRef(null);
  const [w, setW] = useState(560);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const f = () => setW(Math.max(260, Math.floor(el.clientWidth)));
    f();
    const ro = new ResizeObserver(f); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div ref={ref} style={{ width: '100%' }}><Sparkline {...props} w={w} h={200} /></div>;
}

const box = (T, extra) => ({ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 10, padding: 14, ...extra });
const btnS = (T, kind) => ({ background: kind === 'primary' ? T.accent : 'none', color: kind === 'primary' ? (T.name === 'dark' ? '#06121f' : '#fff') : kind === 'bad' ? T.bad : T.text, border: kind === 'primary' ? 'none' : `1px solid ${kind === 'bad' ? T.bad : T.border}`, borderRadius: 6, padding: '6px 12px', fontSize: 12, fontWeight: 700, fontFamily: 'monospace', cursor: 'pointer' });
const inputS = (T) => ({ width: '100%', boxSizing: 'border-box', background: T.bg || T.surface, border: `1px solid ${T.border}`, borderRadius: 6, padding: '7px 9px', color: T.text, fontSize: 13, fontFamily: 'monospace' });

const FIELDS = [['brand', 'Light brand'], ['model', 'Light model'], ['led_brand', 'LED brand'], ['led_model', 'LED model'], ['optic', 'Optic']];
const fromLight = (l) => ({ name: l.name || '', notes: l.notes || '' });
function LightFields({ v, set, T, autoFocus }) {
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <input autoFocus={autoFocus} placeholder="Name" value={v.name} maxLength={160} onChange={(e) => set({ ...v, name: e.target.value })} style={inputS(T)} />
      {'notes' in v && <textarea placeholder="Notes" value={v.notes} rows={2} onChange={(e) => set({ ...v, notes: e.target.value })} style={inputS(T)} />}
    </div>
  );
}
const specLine = (l) => [l.brand, l.model].filter(Boolean).join(' ') + ([l.ledBrand, l.ledModel].some(Boolean) ? ' · LED ' + [l.ledBrand, l.ledModel].filter(Boolean).join(' ') : '') + (l.optic ? ' · ' + l.optic : '');

// ── Overview card (list) ─────────────────────────────────────────────────────
const COMPACT = ['cct', 'duv', 'ra', 'r9'];
function LightCard({ light, T, onOpen, checked, onCheck, compact }) {
  const l = light.latest;
  if (compact) return (
    <div onClick={onOpen} style={{ ...box(T, { padding: 10 }), cursor: 'pointer', borderColor: checked ? T.accent : T.border, minWidth: 0 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 6 }}>
        <input type="checkbox" checked={!!checked} onClick={(e) => e.stopPropagation()} onChange={onCheck} aria-label="Select to compare" style={{ accentColor: T.accent, width: 18, height: 18, marginTop: 1, cursor: 'pointer', flexShrink: 0 }} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: T.white || T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{light.name}</div>
          <div style={{ fontSize: 11, color: T.dim, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{specLine(light) || 'No brand / model'}</div>
          <div style={{ fontSize: 11, color: T.dim }}>
            {light.count} reading{light.count === 1 ? '' : 's'}{light.owner ? ` · by ${light.owner}` : ''}
            {light.owner == null && <span style={{ marginLeft: 6, color: light.isPublic ? T.good || T.accent : T.dim }}>· {light.isPublic ? 'public' : 'private'}</span>}
          </div>
        </div>
      </div>
      {light.count === 0 ? <div style={{ fontSize: 11, color: T.dim, fontStyle: 'italic' }}>No readings yet.</div> : (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          {METRICS.filter(([k]) => COMPACT.includes(k) && light.stats[k]).map(([k, lab, d, unit]) => {
            const st = light.stats[k]; const i = METRICS.findIndex((m) => m[0] === k);
            return (
              <div key={k} style={{ border: `1px solid ${T.border}`, borderRadius: 6, padding: '4px 6px', minWidth: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 4 }}>
                  <span style={{ fontSize: 9, color: T.dim, textTransform: 'uppercase', letterSpacing: 0.6 }}>{lab}</span>
                  <span style={{ fontSize: 13, fontWeight: 700, color: T.text }}>{fmtN(st.latest, d)}<span style={{ fontSize: 9, color: T.dim }}>{unit}</span></span>
                </div>
                <Sparkline values={light.series[k]} color={PALETTE[i % PALETTE.length]} w={110} h={20} dec={d} T={T} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
  return (
    <div onClick={onOpen} style={{ ...box(T), cursor: 'pointer', borderColor: checked ? T.accent : T.border }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          <input type="checkbox" checked={!!checked} onClick={(e) => e.stopPropagation()} onChange={onCheck} aria-label="Select to compare" style={{ accentColor: T.accent, width: 18, height: 18, marginTop: 2, cursor: 'pointer' }} />
          <div>
          <div style={{ fontSize: 15, fontWeight: 700, color: T.white || T.text }}>{light.name}{light.owner == null && <span style={{ marginLeft: 8, fontSize: 10, fontWeight: 400, border: `1px solid ${T.border}`, borderRadius: 10, padding: '1px 7px', color: light.isPublic ? T.good || T.accent : T.dim }}>{light.isPublic ? 'public' : 'private'}</span>}</div>
          <div style={{ fontSize: 11, color: T.dim }}>{specLine(light) || 'No brand / model'}{light.owner ? ` · by ${light.owner}` : ''}</div>
          </div>
        </div>
        <div style={{ fontSize: 11, color: T.dim, textAlign: 'right' }}>{light.count} reading{light.count === 1 ? '' : 's'}{l ? <><br />latest {when(l.createdAt)}</> : null}</div>
      </div>
      {light.count === 0 ? <div style={{ fontSize: 12, color: T.dim, fontStyle: 'italic' }}>No readings yet. Select reports in My Reports and choose “Add to light”.</div> : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 8 }}>
          {METRICS.filter(([k]) => light.stats[k]).map(([k, lab, d, unit], i) => {
            const s = light.stats[k];
            return (
              <div key={k} style={{ border: `1px solid ${T.border}`, borderRadius: 8, padding: '6px 8px' }}>
                <div style={{ fontSize: 10, color: T.dim, textTransform: 'uppercase', letterSpacing: 0.6 }}>{lab}</div>
                <div style={{ fontSize: 16, fontWeight: 700, color: T.text }}>{fmtN(s.latest, d)}<span style={{ fontSize: 10, color: T.dim }}> {unit}</span></div>
                {s.n > 1 && <div style={{ fontSize: 10, color: T.dim }}>{fmtD(s.change, d)} since first</div>}
                <Sparkline values={light.series[k]} color={PALETTE[i % PALETTE.length]} w={110} h={24} dec={d} T={T} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// A small output-over-time preview of one attached run: lumens from 0 up to its peak, minutes along the bottom. Click it to open the run.
function RunPreview({ r, T, link }) {
  const v = (r.preview && r.preview.values) || [];
  if (v.length < 2) return null;
  const W = 300, H = 72, peak = Math.max(...v, 1);
  const d = v.map((y, i) => `${i ? 'L' : 'M'}${((i / (v.length - 1)) * W).toFixed(1)},${(H - 3 - (y / peak) * (H - 6)).toFixed(1)}`).join(' ');
  const fmtLm = (x) => (x == null ? '–' : x < 10 && x > 0 ? x.toFixed(1) : Math.round(x));
  const left = r.startLm > 0 && r.endLm != null ? Math.round((r.endLm / r.startLm) * 100) : null;
  const mins = Number(r.minutes) || 0;
  const fmtMin = (x) => (x >= 100 ? Math.round(x) : Math.round(x * 10) / 10);
  const yl = { fontSize: 13, fontFamily: 'monospace', lineHeight: 1, textAlign: 'right', color: T.dim };
  return (
    <a href={link} style={{ flexBasis: '100%', display: 'block', textDecoration: 'none', color: T.dim }} title="Open this run">
      <div style={{ display: 'flex', gap: 4 }}>
        <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', minWidth: 40, height: H, padding: '1px 0' }}>
          <span style={yl}>{fmtLm(peak)}</span><span style={yl}>{fmtLm(peak / 2)}</span><span style={yl}>0</span>
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${r.label} output over time`}
          style={{ flex: 1, minWidth: 0, height: H, display: 'block', background: T.surface, border: `1px solid ${T.border}`, borderRadius: 6 }}>
          <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke={T.border} strokeWidth="1" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          <path d={d} fill="none" stroke={T.accent} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, fontFamily: 'monospace', marginTop: 3, paddingLeft: 44 }}>
        <span>0 min</span><span>{fmtMin(mins / 2)} min</span><span>{fmtMin(mins)} min</span>
      </div>
      <div style={{ fontSize: 13, fontFamily: 'monospace', marginTop: 4, textAlign: 'center' }}>
        Start {fmtLm(r.startLm)} lm → End {fmtLm(r.endLm)} lm{left != null ? ` (${left}% left)` : ''} · Peak {fmtLm(r.peakLm)} lm
      </div>
    </a>
  );
}

// ── Runs (TKLamp runtime curves) attached to a light: links to each run, attach / detach. Owner's own view only. ──────────
function LightRuns({ light, T, reload }) {
  const runs = light.runs || [];
  const fu = (url) => (light.mine === false && light.userId ? url + (url.includes('?') ? '&' : '?') + 'for_user=' + light.userId : url);   // a super admin working on someone else's light
  const [attaching, setAttaching] = useState(false);
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const openAttach = async () => {
    setAttaching(true); setErr('');
    try { const d = await api.get(fu('/runtime')); setRows((d.items || []).filter((c) => c.lightId == null)); } catch (e) { setErr(e.message); }
  };
  const attach = async (c) => {
    try { await api.post(fu(`/runtime?light=${encodeURIComponent(c.id)}`), { lightId: light.id }); setAttaching(false); reload(); } catch (e) { setErr(e.message); }
  };
  const detach = async (c) => {
    try { await api.post(fu(`/runtime?light=${encodeURIComponent(c.id)}`), { lightId: null }); reload(); } catch (e) { setErr(e.message); }
  };
  const link = (id) => `?explore=runtime&rt=${encodeURIComponent(id)}` + (light.mine === false && light.userId ? `&for=${light.userId}` : '');
  return (
    <div style={{ margin: '4px 0 14px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: T.text }}>Runtime ({runs.length}) <span style={{ color: T.dim, fontWeight: 400 }}>· TKLamp runs of this light</span></div>
        {!attaching && <button onClick={openAttach} style={btnS(T)}>＋ Attach run</button>}
      </div>
      {err && <div style={{ color: T.bad, fontSize: 12, marginBottom: 6 }}>{err}</div>}
      {runs.map((r) => (
        <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0', borderBottom: `1px solid ${T.border}`, flexWrap: 'wrap' }}>
          <a href={link(r.id)} style={{ color: T.accent, fontSize: 13, fontWeight: 700, flex: '1 1 160px', textDecoration: 'underline', wordBreak: 'break-word' }}>{r.label}</a>
          <span style={{ fontSize: 12, color: T.dim }}>{r.minutes} min · {r.points} readings</span>
          <button onClick={() => detach(r)} style={btnS(T)} title="The run itself is kept; it just stops belonging to this light">Detach</button>
          <RunPreview r={r} T={T} link={link(r.id)} />
        </div>
      ))}
      {!runs.length && !attaching && <div style={{ fontSize: 12, color: T.dim, fontStyle: 'italic' }}>No runs attached. Use “Attach run”, or open a run in Explore → Runtime and choose “Attach to light”.</div>}
      {attaching && (
        <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 8, padding: 10, marginTop: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>Attach one of your runs to this light</span>
            <button onClick={() => setAttaching(false)} style={btnS(T)}>Cancel</button>
          </div>
          {rows == null && !err && <div style={{ color: T.dim, fontSize: 13 }}>Loading…</div>}
          {rows && !rows.length && <div style={{ color: T.dim, fontSize: 13 }}>You have no runs that aren't already attached to a light.</div>}
          <div style={{ maxHeight: 240, overflowY: 'auto' }}>
            {(rows || []).map((c) => (
              <div key={c.id} role="button" tabIndex={0} onClick={() => attach(c)} onKeyDown={(e) => { if (e.key === 'Enter') attach(c); }}
                style={{ padding: '7px 4px', borderBottom: `1px solid ${T.border}`, cursor: 'pointer', fontSize: 13 }}>{c.label}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Detail ───────────────────────────────────────────────────────────────────
const urlTokens = () => { try { return new URLSearchParams(window.location.search).get('t') || ''; } catch { return ''; } };

function LightDetail({ id, T, onBack, onChanged, pub, onNotFound }) {
  const tk = urlTokens();
  const base = pub ? `/lights/public/${id}${tk ? `?tokens=${encodeURIComponent(tk)}` : ''}` : `/lights/${id}`;
  const [light, setLight] = useState(null);
  const [err, setErr] = useState('');
  const [edit, setEdit] = useState(null);
  const [sharing, setSharing] = useState(false);
  const [drag, setDrag] = useState(null);   // drag-to-reorder: { from, over }
  const dragRef = useRef(null);
  const [big, setBig] = useState(null);      // metric key being enlarged
    const [labelEdit, setLabelEdit] = useState({});
  const cardRefs = useRef({});

  const load = useCallback(() => api.get(base).then(setLight).catch((e) => { if (onNotFound && /not found/i.test(e.message || '')) onNotFound(); else setErr(e.message); }), [base]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  if (err) return <div style={{ color: T.bad, fontSize: 13 }}>{err}</div>;
  if (!light) return <div style={{ color: T.dim, fontSize: 13 }}>Loading…</div>;

  const R = light.readings;
  const jump = (i) => { const el = cardRefs.current[R[i].id]; if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.style.outline = `2px solid ${T.accent}`; setTimeout(() => { el.style.outline = 'none'; }, 1500); } };
  const saveEdit = async () => { try { setLight(await api.patch(`/lights/${id}`, edit)); setEdit(null); onChanged(); } catch (e) { setErr(e.message); } };
  const del = async () => {
    if (!window.confirm(`Delete the light “${light.name}”? Its ${light.count} reading${light.count === 1 ? '' : 's'} stay in My Reports; only the grouping is removed.`)) return;
    try { await api.del(`/lights/${id}`); onChanged(); onBack(); } catch (e) { setErr(e.message); }
  };
  const remove = async (r) => { if (!window.confirm('Remove this reading from the light? The report itself is kept.')) return; await api.del(`/lights/${id}/reports/${r.id}`); load(); onChanged(); };
  const saveLabel = async (r) => { const v = labelEdit[r.id]; if (v == null) return; await api.patch(`/lights/${id}/reports/${r.id}`, { label: v }); setLabelEdit((c) => { const n = { ...c }; delete n[r.id]; return n; }); load(); };
  const move = async (i, d) => {
    const ids = R.map((x) => x.id); const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try { setLight(await api.post(`/lights/${id}/reports/order`, { reportIds: ids })); onChanged(); } catch (e) { setErr(e.message); }
  };
  const saveOrder = async (ids) => { try { setLight(await api.post(`/lights/${id}/reports/order`, { reportIds: ids })); onChanged(); } catch (e) { setErr(e.message); } };
  // Drag to reorder (mouse and touch): press the ⠿ handle, drag over another reading, release.
  const overAt = (y) => { let o = R.length; for (let k = 0; k < R.length; k++) { const el = cardRefs.current[R[k].id]; if (!el) continue; const b = el.getBoundingClientRect(); if (y < b.top + b.height / 2) { o = k; break; } } return o; };
  const scroller = (el) => { for (let n = el && el.parentElement; n; n = n.parentElement) { const oy = getComputedStyle(n).overflowY; if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n; } return null; };
  const dragStart = (e, i) => {
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    dragRef.current = { from: i, over: i };
    setDrag({ from: i, over: i });
  };
  const dragMove = (e) => {
    const d = dragRef.current; if (!d) return;
    const over = overAt(e.clientY);
    if (over !== d.over) { d.over = over; setDrag({ from: d.from, over }); }
    const sc = scroller(cardRefs.current[R[d.from].id]); const top = sc ? sc.getBoundingClientRect().top : 0; const bot = sc ? sc.getBoundingClientRect().bottom : window.innerHeight;   // scroll while near an edge
    const dy = e.clientY < top + 50 ? -14 : e.clientY > bot - 50 ? 14 : 0;
    if (dy) { if (sc) sc.scrollBy(0, dy); else window.scrollBy(0, dy); }
  };
  const dragEnd = () => {
    const d = dragRef.current; dragRef.current = null; setDrag(null);
    if (!d || d.over === d.from || d.over === d.from + 1) return;
    const ids = R.map((x) => x.id); const [moved] = ids.splice(d.from, 1);
    ids.splice(d.over > d.from ? d.over - 1 : d.over, 0, moved);
    saveOrder(ids);
  };
  const sortByDate = async () => { try { setLight(await api.post(`/lights/${id}/reports/order`, { reportIds: [...R].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0)).map((x) => x.id) })); onChanged(); } catch (e) { setErr(e.message); } };
  // The normal compare page for this light's readings (private ones carry their share token in a shared link).
  const compareHref = `?compare=${R.slice(-12).map((r) => (pub && !r.isPublic && r.token ? `${r.id}.${r.token}` : r.id)).join(',')}${pub ? `&light=${id}${tk ? `&t=${encodeURIComponent(tk)}` : ''}` : `&from=light-${id}&light=${id}`}`;
  const bigDef = big && METRICS.find((m) => m[0] === big);

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        {onBack && <button onClick={onBack} style={btnS(T)}>← All lights</button>}
        {R.length > 1 && <a href={compareHref} style={{ ...btnS(T), textDecoration: 'none', display: 'inline-block' }}>Compare readings</a>}
        <button onClick={() => setSharing(true)} style={btnS(T, 'primary')}>Share</button>
      </div>
      {sharing && <ShareLightsModal T={T} ids={[light.id]} owner={!pub} hasPrivate={!pub && R.some((r) => !r.isPublic)} onClose={() => setSharing(false)} />}
      <div style={{ ...box(T), marginBottom: 14 }}>
        {edit ? (
          <div style={{ display: 'grid', gap: 8 }}>
            <LightFields v={edit} set={setEdit} T={T} />
            <CategoryEditor key={light.id} lightId={light.id} kinds={LIGHT_KINDS} report={{ id: light.id, categories: light.categories }} isGuest={false} />
            <div style={{ display: 'flex', gap: 8 }}><button onClick={saveEdit} style={btnS(T, 'primary')}>Save</button><button onClick={() => setEdit(null)} style={btnS(T)}>Cancel</button></div>
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 18, fontWeight: 700, color: T.white || T.text }}>{light.name}</div>
                <div style={{ fontSize: 12, color: T.dim }}>{specLine(light)}{pub && light.owner ? ` · by ${light.owner}` : ''}</div>
              </div>
              {!pub && <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <button onClick={() => setEdit(fromLight(light))} style={btnS(T)}>Edit</button>
                <button onClick={del} style={btnS(T, 'bad')}>Delete light</button>
              </div>}
            </div>
            {light.notes && <div style={{ fontSize: 12, color: T.text, marginTop: 8, whiteSpace: 'pre-wrap' }}>{light.notes}</div>}
          </>
        )}
      </div>

      {!pub && <LightRuns light={light} T={T} reload={load} />}
      {R.length === 0 ? <div style={{ color: T.dim, fontSize: 13, fontStyle: 'italic' }}>No readings in this light yet.</div> : (
        <>
          <div style={{ fontSize: 12, color: T.dim, marginBottom: 6 }}>
            Headline is the last reading in the order below. Tap a trend to enlarge it.{pub ? ' Only public readings are shown.' : (light.isPublic ? ' This light is public; others see only its public readings.' : ' This light is private: none of its readings is public.')}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(145px, 1fr))', gap: 8, marginBottom: 14 }}>
            {METRICS.filter(([k]) => light.stats[k]).map(([k, lab, d, unit], i) => {
              const s = light.stats[k];
              return (
                <div key={k} onClick={() => setBig(big === k ? null : k)} style={{ ...box(T, { padding: 10, cursor: 'pointer' }), borderColor: big === k ? T.accent : T.border }}>
                  <div style={{ fontSize: 10, color: T.dim, textTransform: 'uppercase', letterSpacing: 0.6 }}>{lab}</div>
                  <div style={{ fontSize: 20, fontWeight: 700, color: T.text }}>{fmtN(s.latest, d)}<span style={{ fontSize: 11, color: T.dim }}> {unit}</span></div>
                  <div style={{ fontSize: 11, color: T.dim }}>range {fmtN(s.min, d)}–{fmtN(s.max, d)}</div>
                  {s.n > 1 && <div style={{ fontSize: 11, color: T.dim }}>{fmtD(s.change, d)} since first · median {fmtN(s.median, d)}</div>}
                  <Sparkline values={light.series[k]} color={PALETTE[i % PALETTE.length]} w={150} h={30} dec={d} T={T} />
                </div>
              );
            })}
          </div>
          {bigDef && (
            <div style={{ ...box(T), marginBottom: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: T.text }}>{bigDef[1]} trend <span style={{ color: T.dim, fontWeight: 400 }}>· in the order of the readings below; tap a dot to jump to that reading</span></div>
              </div>
              <FitChart big values={light.series[big]} color={PALETTE[METRICS.findIndex((m) => m[0] === big) % PALETTE.length]} dec={bigDef[2]} onDot={jump} T={T} />
            </div>
          )}
          <SpectraOverlay readings={R} T={T} />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: T.text }}>Readings ({R.length}) <span style={{ color: T.dim, fontWeight: 400 }}>{pub ? '' : '· this order is the trend order'}</span></div>
            {!pub && R.length > 1 && <button onClick={sortByDate} style={btnS(T)}>Sort by date</button>}
          </div>
          <div style={{ display: 'grid', gap: 8 }}>
            {R.map((r, i) => (
              <div key={r.id} ref={(el) => { cardRefs.current[r.id] = el; }} style={{ ...box(T, { padding: 10 }), borderRadius: 8, opacity: drag && drag.from === i ? 0.45 : 1, boxShadow: drag && drag.over === i && drag.over !== drag.from && drag.over !== drag.from + 1 ? `0 -3px 0 0 ${T.accent}` : (drag && drag.over === R.length && i === R.length - 1 && drag.from !== R.length - 1 ? `0 3px 0 0 ${T.accent}` : 'none') }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
                  <div style={{ fontSize: 13, color: T.text, fontWeight: 700 }}>
                    {!pub && R.length > 1 && <span role="button" aria-label="Drag to reorder" title="Drag to reorder" onPointerDown={(e) => dragStart(e, i)} onPointerMove={dragMove} onPointerUp={dragEnd} onPointerCancel={dragEnd}
                      style={{ cursor: 'grab', touchAction: 'none', userSelect: 'none', padding: '4px 8px 4px 0', marginRight: 2, color: T.dim, fontSize: 16, lineHeight: 1 }}>⠿</span>}
                    <span style={{ color: T.dim, fontWeight: 400 }}>#{i + 1} </span>
                    <a href={pub ? (r.isPublic ? `?report=${r.id}` : `?share=${r.token}`) : `?explore=mine&rid=${r.id}&from=light-${id}`} style={{ color: T.accent, textDecoration: 'none' }}>{r.label}</a>
                    {!pub && !r.isPublic && <span style={{ marginLeft: 8, fontSize: 11, border: `1px solid ${T.border}`, borderRadius: 10, padding: '1px 7px', color: T.dim, fontWeight: 400 }}>private</span>}
                    {r.linkLabel && <span style={{ marginLeft: 8, fontSize: 11, border: `1px solid ${T.border}`, borderRadius: 10, padding: '1px 7px', color: T.dim, fontWeight: 400 }}>{r.linkLabel}</span>}
                  </div>
                  <div style={{ fontSize: 11, color: T.dim, display: 'flex', gap: 6, alignItems: 'center' }}>
                    {when(r.createdAt)}
                    {!pub && R.length > 1 && <>
                      <button disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up" title="Move earlier in the trend order" style={{ ...btnS(T), padding: '6px 12px', opacity: i === 0 ? 0.35 : 1 }}>↑</button>
                      <button disabled={i === R.length - 1} onClick={() => move(i, 1)} aria-label="Move down" title="Move later in the trend order" style={{ ...btnS(T), padding: '6px 12px', opacity: i === R.length - 1 ? 0.35 : 1 }}>↓</button>
                    </>}
                  </div>
                </div>
                <div style={{ fontSize: 12, color: T.text, margin: '4px 0' }}>
                  {METRICS.filter(([k]) => r[k] != null).map(([k, lab, d, unit]) => `${lab} ${fmtN(r[k], d)}${unit ? ' ' + unit : ''}`).join(' · ')}
                </div>
                {pub ? null : <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input placeholder="Label (e.g. Turbo, after 10 min)" maxLength={80}
                    value={labelEdit[r.id] ?? r.linkLabel} onChange={(e) => setLabelEdit({ ...labelEdit, [r.id]: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveLabel(r); }}
                    style={{ ...inputS(T), flex: '1 1 180px', width: 'auto', padding: '4px 8px', fontSize: 12 }} />
                  {labelEdit[r.id] != null && labelEdit[r.id] !== r.linkLabel && <button onClick={() => saveLabel(r)} style={btnS(T, 'primary')}>Save label</button>}
                  <button onClick={() => remove(r)} style={btnS(T)}>Remove from light</button>
                </div>}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}


// ── Compare lights ───────────────────────────────────────────────────────────
function MultiTrend({ lights, metric, dec, T }) {
  const ref = useRef(null);
  const [w, setW] = useState(560);
  useEffect(() => { const el = ref.current; if (!el) return; const f = () => setW(Math.max(260, Math.floor(el.clientWidth))); f(); const ro = new ResizeObserver(f); ro.observe(el); return () => ro.disconnect(); }, []);
  const h = 200, padL = 40, padR = 8, padT = 10, padB = 20;
  const series = lights.map((l) => l.series[metric].map((v, i) => [i + 1, v]).filter((p) => p[1] != null));
  const all = series.flat();
  if (!all.length) return <div style={{ fontSize: 12, color: T.dim }}>No {metric} data.</div>;
  const xmax = Math.max(...all.map((p) => p[0])), xmin = 1;
  let ymin = Math.min(...all.map((p) => p[1])), ymax = Math.max(...all.map((p) => p[1]));
  if (ymax === ymin) { ymax += 1; ymin -= 1; }
  const sx = (v) => padL + (xmax === xmin ? (w - padL - padR) / 2 : ((v - xmin) / (xmax - xmin)) * (w - padL - padR));
  const sy = (v) => padT + (1 - (v - ymin) / (ymax - ymin)) * (h - padT - padB);
  return (
    <div ref={ref} style={{ width: '100%' }}>
      <svg width={w} height={h} style={{ display: 'block' }}>
        {[ymin, (ymin + ymax) / 2, ymax].map((v, i) => (<g key={i}><line x1={padL} x2={w - padR} y1={sy(v)} y2={sy(v)} stroke={T.border} /><text x={padL - 4} y={sy(v) + 4} textAnchor="end" fontSize="10" fill={T.dim}>{v.toFixed(dec)}</text></g>))}
        <text x={w / 2} y={h - 4} textAnchor="middle" fontSize="10" fill={T.dim}>reading #</text>
        {series.map((pts, li) => (
          <g key={li}>
            <path d={pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join(' ')} fill="none" stroke={PALETTE[li % PALETTE.length]} strokeWidth="2" />
            {pts.map((p, i) => <circle key={i} cx={sx(p[0])} cy={sy(p[1])} r="3.5" fill={PALETTE[li % PALETTE.length]}><title>{lights[li].name} #{p[0]}: {p[1].toFixed(dec)}</title></circle>)}
          </g>
        ))}
      </svg>
    </div>
  );
}

function CompareLights({ ids, T, onBack, pub }) {
  const [lights, setLights] = useState(null);
  const [err, setErr] = useState('');
  const [metric, setMetric] = useState('cct');
  const [sharing, setSharing] = useState(false);
  const [dragFrom, setDragFrom] = useState(-1);
  // Reorder the compared lights (columns, colours, legend and the shared link all follow this order).
  const move = (from, to) => setLights((arr) => { if (!arr || from === to || to < 0 || to >= arr.length) return arr; const a = arr.slice(); a.splice(to, 0, a.splice(from, 1)[0]); return a; });
  useEffect(() => { Promise.all(ids.map((i) => api.get(pub ? `/lights/public/${i}${urlTokens() ? `?tokens=${encodeURIComponent(urlTokens())}` : ''}` : `/lights/${i}`))).then(setLights).catch((e) => setErr(e.message)); }, [ids.join(',')]); // eslint-disable-line
  if (err) return <div style={{ color: T.bad, fontSize: 13 }}>{err}</div>;
  if (!lights) return <div style={{ color: T.dim, fontSize: 13 }}>Loading…</div>;
  const shareIds = lights.map((l) => l.id);
  const anyPrivate = !pub && lights.some((l) => l.readings.some((r) => !r.isPublic));
  const metrics = METRICS.filter(([k]) => lights.some((l) => l.stats[k]));
  const md = METRICS.find((m) => m[0] === metric) || METRICS[0];
  const spd = lights.map((l, i) => ({ l, i, r: [...l.readings].reverse().find((x) => x.spd && x.spd.length) })).filter((x) => x.r);
  const W = 520, H = 170, p = { l: 8, r: 8, t: 8, b: 20 };
  const all = spd.flatMap((x) => x.r.spd.map((q) => q[0]));
  const lo = Math.min(...all), hi = Math.max(...all);
  const sx = (w) => p.l + ((w - lo) / (hi - lo || 1)) * (W - p.l - p.r);
  const sy = (v) => p.t + (1 - v) * (H - p.t - p.b);
  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        {onBack && <button onClick={onBack} style={btnS(T)}>← All lights</button>}
        <button onClick={() => setSharing(true)} style={btnS(T, 'primary')}>Share</button>
      </div>
      {sharing && <ShareLightsModal T={T} ids={shareIds} owner={!pub} hasPrivate={anyPrivate} onClose={() => setSharing(false)} />}
      <div style={{ fontSize: 16, fontWeight: 700, color: T.white || T.text, marginBottom: 4 }}>Compare lights ({lights.length})</div>
      <div style={{ fontSize: 12, color: T.dim, marginBottom: 10 }}>Each light is represented by its latest reading; trends run in reading order.</div>
      <div style={{ overflowX: 'auto', marginBottom: 14 }}>
        <table style={{ borderCollapse: 'collapse', fontSize: 12, width: '100%' }}>
          <thead><tr>
            <th style={{ textAlign: 'left', padding: '6px 8px', color: T.dim }}></th>
            {lights.map((l, i) => (<th key={l.id}
              draggable onDragStart={(ev) => { setDragFrom(i); ev.dataTransfer.effectAllowed = 'move'; try { ev.dataTransfer.setData('text/plain', String(i)); } catch {} }}
              onDragOver={(ev) => { ev.preventDefault(); if (dragFrom >= 0 && dragFrom !== i) { move(dragFrom, i); setDragFrom(i); } }}
              onDrop={(ev) => ev.preventDefault()} onDragEnd={() => setDragFrom(-1)}
              title="Drag to reorder, or use the arrows"
              style={{ textAlign: 'right', padding: '6px 6px', color: T.text, borderBottom: `2px solid ${PALETTE[i % PALETTE.length]}`, verticalAlign: 'bottom', wordBreak: 'break-word', minWidth: 70, cursor: 'grab', opacity: dragFrom === i ? 0.5 : 1 }}>
              {lights.length > 1 && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 2, marginBottom: 2 }}>
                  <button type="button" disabled={i === 0} onClick={() => move(i, i - 1)} aria-label={`Move ${l.name} left`} title="Move left" style={{ ...btnS(T), padding: '0 6px', fontSize: 11, lineHeight: '16px', opacity: i === 0 ? 0.3 : 1 }}>◀</button>
                  <button type="button" disabled={i === lights.length - 1} onClick={() => move(i, i + 1)} aria-label={`Move ${l.name} right`} title="Move right" style={{ ...btnS(T), padding: '0 6px', fontSize: 11, lineHeight: '16px', opacity: i === lights.length - 1 ? 0.3 : 1 }}>▶</button>
                </div>
              )}
              {l.name}<div style={{ fontWeight: 400, color: T.dim, fontSize: 10 }}>{l.count} reading{l.count === 1 ? '' : 's'}</div></th>))}
          </tr></thead>
          <tbody>
            {metrics.map(([k, lab, d, unit]) => (
              <tr key={k} style={{ borderTop: `1px solid ${T.border}` }}>
                <td style={{ padding: '6px 6px 6px 0', color: T.dim, verticalAlign: 'top' }}>{lab}</td>
                {lights.map((l) => { const s = l.stats[k]; return (
                  <td key={l.id} style={{ padding: '6px 6px', textAlign: 'right', color: T.text, verticalAlign: 'top' }}>
                    {s ? <>{fmtN(s.latest, d)}<div style={{ fontSize: 10, color: T.dim }}>{s.n > 1 ? `${fmtN(s.min, d)}–${fmtN(s.max, d)} · ${fmtD(s.change, d)}` : ''}</div></> : '–'}
                  </td>); })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {spd.length > 0 && (
        <div style={{ ...box(T), marginBottom: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: T.text, marginBottom: 6 }}>Spectra <span style={{ color: T.dim, fontWeight: 400 }}>(latest reading of each light, normalised)</span></div>
          <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', display: 'block' }}>
            {spd.map((x) => <path key={x.l.id} d={x.r.spd.map((q, i) => `${i ? 'L' : 'M'}${sx(q[0]).toFixed(1)},${sy(q[1]).toFixed(1)}`).join(' ')} fill="none" stroke={PALETTE[x.i % PALETTE.length]} strokeWidth="2" />)}
            {[400, 500, 600, 700].filter((w) => w >= lo && w <= hi).map((w) => <text key={w} x={sx(w)} y={H - 5} fontSize="10" textAnchor="middle" fill={T.dim}>{w}</text>)}
          </svg>
        </div>
      )}
      <div style={{ ...box(T), marginBottom: 14 }}>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 }}>
          {metrics.map(([k, lab]) => <button key={k} onClick={() => setMetric(k)} style={{ ...btnS(T), padding: '3px 9px', borderColor: metric === k ? T.accent : T.border, fontWeight: metric === k ? 700 : 400 }}>{lab}</button>)}
        </div>
        <MultiTrend lights={lights} metric={md[0]} dec={md[2]} T={T} />
      </div>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12, color: T.text }}>
        {lights.map((l, i) => <span key={l.id}><span style={{ color: PALETTE[i % PALETTE.length] }}>■</span> {l.name}</span>)}
      </div>
    </div>
  );
}


// ── Share card: one card for a light or for a comparison (the same image the link preview uses) ───────────────────────────────
export function ShareLightsModal({ T, ids, owner, hasPrivate, onClose }) {
  const list = ids.join(',');
  const [include, setInclude] = useState(true);     // include private readings, through the same share tokens a shared report uses
  const [toks, setToks] = useState(owner ? null : urlTokens());
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!owner) return;
    if (!hasPrivate || !include) { setToks(''); return; }
    setToks(null);
    Promise.all(ids.map((i) => api.post(`/lights/${i}/share_tokens`, {}))).then((rs) => setToks(rs.flatMap((r) => r.tokens).join(','))).catch((e) => setErr(e.message));
  }, [include, owner, hasPrivate, list]); // eslint-disable-line
  const ready = toks !== null;
  const tq = toks ? `&t=${toks}` : '';
  const url = `${window.location.origin}${window.location.pathname}?lights=${list}${tq}`;
  const img = `${basePath()}index.php/api/og/lights.png?l=${list}${tq}`;
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { window.prompt('Copy this link', url); } };
  return (
    <div onClick={(e) => e.target === e.currentTarget && onClose()} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', zIndex: 2600, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ ...box(T), width: '100%', maxWidth: 640, maxHeight: '90dvh', overflowY: 'auto', fontFamily: 'monospace' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
          <div style={{ fontWeight: 700, color: T.white || T.text }}>Share {ids.length === 1 ? 'light' : `comparison of ${ids.length} lights`}</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: T.dim, fontSize: 18, cursor: 'pointer' }}>✕</button>
        </div>
        {err && <div style={{ color: T.bad, fontSize: 12, marginBottom: 8 }}>{err}</div>}
        {ready ? <img key={img} src={img} alt="Share card" style={{ width: '100%', borderRadius: 8, border: `1px solid ${T.border}`, display: 'block', marginBottom: 10, background: '#0d1117', aspectRatio: '1200 / 630' }} />
          : <div style={{ aspectRatio: '1200 / 630', display: 'flex', alignItems: 'center', justifyContent: 'center', color: T.dim, fontSize: 12, border: `1px solid ${T.border}`, borderRadius: 8, marginBottom: 10 }}>Preparing…</div>}
        {owner && hasPrivate && (
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, color: T.text, marginBottom: 8, cursor: 'pointer' }}>
            <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} style={{ accentColor: T.accent, marginTop: 2 }} />
            <span>Include private readings. Each gets a share link, the same as a shared report, so anyone with this link can see (and open) them. Untick to share public readings only.</span>
          </label>
        )}
        <div style={{ fontSize: 11, color: T.dim, marginBottom: 8 }}>The preview is also what shows when the link is posted.</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button disabled={!ready} onClick={copy} style={btnS(T, 'primary')}>{copied ? 'Copied ✓' : '🔗 Copy link'}</button>
          <a href={img} download="hcri-lights.png" style={{ ...btnS(T), textDecoration: 'none', display: 'inline-block' }}>↓ Download card</a>
          <a href={url} target="_blank" rel="noreferrer" style={{ ...btnS(T), textDecoration: 'none', display: 'inline-block' }}>Open link</a>
        </div>
      </div>
    </div>
  );
}

// What a shared link (?lights=ID or ?lights=ID,ID,...) shows, signed in or not: one light, or a comparison.
export function SharedLights({ T, ids }) {
  return <div style={{ padding: 16, maxWidth: 900, margin: '0 auto', width: '100%', boxSizing: 'border-box' }}>
    {ids.length === 1 ? <LightDetail id={ids[0]} pub T={T} onChanged={() => {}} /> : <CompareLights ids={ids} pub T={T} />}
  </div>;
}

// ── The tab ──────────────────────────────────────────────────────────────────
const PAGE = 24;
export default function LightsTab({ T, loggedIn = true }) {
  const [lights, setLights] = useState(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(() => { try { const v = new URLSearchParams(window.location.search).get('light'); return v ? parseInt(v, 10) || null : null; } catch { return null; } });
  const [creating, setCreating] = useState(false);
  const [pick, setPick] = useState([]);       // light ids ticked for Compare
  const [comparing, setComparing] = useState(false);
  const [pub, setPub] = useState(() => { if (!loggedIn) return true; try { return new URLSearchParams(window.location.search).get('scope') === 'public'; } catch { return false; } });
  const blank = { name: '', notes: '' };
  const [draft, setDraft] = useState(blank);

  const load = useCallback(() => { setLights(null); return api.get(pub ? '/lights/public' : '/lights').then((d) => { setLights(d); setErr(''); }).catch((e) => setErr(e.message)); }, [pub]);
  useEffect(() => { load(); }, [load]);
  const setScope = (v) => { setPub(v); setFo(''); setFb(''); setFq(''); setPick([]); setOpen(null); setCreating(false); try { const u = new URL(window.location.href); u.searchParams.delete('light'); if (v) u.searchParams.set('scope', 'public'); else u.searchParams.delete('scope'); window.history.replaceState(window.history.state, '', u); } catch {} };
  // The Lights tab in the bar was clicked while a light / comparison is open: back to the list, same scope.
  useEffect(() => { const h = () => { setComparing(false); setCreating(false); setOpen(null); try { const u = new URL(window.location.href); u.searchParams.delete('light'); window.history.replaceState(window.history.state, '', u); } catch {} }; window.addEventListener('hcri-lights-home', h); return () => window.removeEventListener('hcri-lights-home', h); }, []);
  const go = (id) => { setOpen(id); try { const u = new URL(window.location.href); if (id) u.searchParams.set('light', id); else u.searchParams.delete('light'); window.history.replaceState(window.history.state, '', u); } catch {} };

  const create = async () => {
    if (!draft.name.trim()) return;
    try { const l = await api.post('/lights', draft); setCreating(false); setDraft(blank); await load(); go(l.id); } catch (e) { setErr(e.message); }
  };

  const [fq, setFq] = useState('');
  const [fo, setFo] = useState('');
  const [fb, setFb] = useState('');
  const [fs, setFs] = useState('recent');
  const [shown, setShown] = useState(PAGE);
  const [compactView, setCompactView] = useState(() => { try { return localStorage.getItem('hcri_lights_view') !== 'detailed'; } catch { return true; } });
  useEffect(() => { try { localStorage.setItem('hcri_lights_view', compactView ? 'cards' : 'detailed'); } catch {} }, [compactView]);
  const tally = (arr) => Object.entries(arr.reduce((m, x) => { if (x) m[x] = (m[x] || 0) + 1; return m; }, {})).sort((a, b) => a[0].localeCompare(b[0]));
  const owners = tally((lights || []).map((l) => l.owner));
  const brands = tally((lights || []).map((l) => l.brand));
  const filtered = (lights || []).filter((l) => {
    if (fo && l.owner !== fo) return false;
    if (fb && l.brand !== fb) return false;
    const q = fq.trim().toLowerCase();
    return !q || [l.name, l.brand, l.model, l.ledBrand, l.ledModel, l.optic, l.owner].some((x) => x && String(x).toLowerCase().includes(q));
  }).sort((a, b) => fs === 'name' ? a.name.localeCompare(b.name) : fs === 'count' ? b.count - a.count || a.name.localeCompare(b.name) : (epoch(b.latest?.createdAt || b.createdAt) - epoch(a.latest?.createdAt || a.createdAt)));

  if (comparing) return <div style={{ padding: 16, maxWidth: 900, margin: '0 auto' }}><CompareLights ids={pick} pub={pub} T={T} onBack={() => setComparing(false)} /></div>;
  if (open) return <div style={{ padding: 16, maxWidth: 900, margin: '0 auto' }}><LightDetail id={open} pub={pub} T={T} onBack={() => go(null)} onChanged={load} onNotFound={loggedIn && !pub ? () => setPub(true) : null} /></div>;
  return (
    <div style={{ padding: 16, maxWidth: 1100, margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <div style={{ fontSize: 16, fontWeight: 700, color: T.white || T.text }}>Lights</div>
          <div style={{ fontSize: 12, color: T.dim }}>Group several readings of the same light. Add reports from My Reports with “Add to light”.</div>
        </div>
        {!pub && loggedIn && <button onClick={() => setCreating(true)} style={btnS(T, 'primary')}>+ New light</button>}
      </div>
      {loggedIn && <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
        {[[false, 'My lights'], [true, 'Public lights']].map(([v, lab]) => (
          <button key={lab} onClick={() => setScope(v)} style={{ ...btnS(T), borderColor: pub === v ? T.accent : T.border, fontWeight: pub === v ? 700 : 400 }}>{lab}</button>
        ))}
      </div>}
      {creating && (
        <div style={{ ...box(T), marginBottom: 12, display: 'grid', gap: 8 }}>
          <LightFields v={draft} set={setDraft} T={T} autoFocus />
          <div style={{ display: 'flex', gap: 8 }}><button onClick={create} style={btnS(T, 'primary')}>Create</button><button onClick={() => setCreating(false)} style={btnS(T)}>Cancel</button></div>
        </div>
      )}
      {err && <div style={{ color: T.bad, fontSize: 13 }}>{err}</div>}
      {!lights && !err && <div style={{ color: T.dim, fontSize: 13 }}>Loading…</div>}
      {lights && lights.length === 0 && !creating && <div style={{ color: T.dim, fontSize: 13, fontStyle: 'italic' }}>{pub ? 'No public lights yet: a light appears here once one of its readings is public.' : 'No lights yet. Create one, or select reports in My Reports and choose “Add to light”.'}</div>}
      {lights && lights.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10, alignItems: 'center' }}>
          <input value={fq} onChange={(e) => { setFq(e.target.value); setShown(PAGE); }} placeholder="Search name, brand, model, LED, optic…" style={{ ...inputS(T), flex: '1 1 200px', width: 'auto' }} />
          {pub && owners.length > 1 && (
            <select value={fo} onChange={(e) => { setFo(e.target.value); setShown(PAGE); }} style={{ ...inputS(T), width: 'auto', flex: '0 1 170px' }} aria-label="Filter by user">
              <option value="">All users ({lights.length})</option>
              {owners.map(([n, c]) => <option key={n} value={n}>{n} ({c})</option>)}
            </select>
          )}
          {brands.length > 1 && (
            <select value={fb} onChange={(e) => { setFb(e.target.value); setShown(PAGE); }} style={{ ...inputS(T), width: 'auto', flex: '0 1 150px' }} aria-label="Filter by brand">
              <option value="">All brands</option>
              {brands.map(([n, c]) => <option key={n} value={n}>{n} ({c})</option>)}
            </select>
          )}
          <select value={fs} onChange={(e) => setFs(e.target.value)} style={{ ...inputS(T), width: 'auto', flex: '0 1 150px' }} aria-label="Sort">
            <option value="recent">Latest reading</option>
            <option value="name">Name A–Z</option>
            <option value="count">Most readings</option>
          </select>
          <div style={{ display: 'flex' }}>
            {[[true, '▦', 'Cards'], [false, '☰', 'Detailed']].map(([v, ic, t]) => (
              <button key={t} title={t} aria-label={t} onClick={() => setCompactView(v)} style={{ ...btnS(T), borderRadius: v ? '6px 0 0 6px' : '0 6px 6px 0', borderColor: compactView === v ? T.accent : T.border, fontWeight: compactView === v ? 700 : 400 }}>{ic}</button>
            ))}
          </div>
          {(fq || fo || fb) && <button onClick={() => { setFq(''); setFo(''); setFb(''); setShown(PAGE); }} style={btnS(T)}>Clear</button>}
        </div>
      )}
      {lights && lights.length > 0 && <div style={{ fontSize: 11, color: T.dim, marginBottom: 8 }}>{filtered.length === lights.length ? `${lights.length} light${lights.length === 1 ? '' : 's'}` : `${filtered.length} of ${lights.length} lights`}</div>}
      {lights && lights.length > 0 && filtered.length === 0 && <div style={{ color: T.dim, fontSize: 13, fontStyle: 'italic' }}>No lights match.</div>}
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: compactView ? 'repeat(auto-fill, minmax(260px, 1fr))' : '1fr' }}>
        {filtered.slice(0, shown).map((l) => <LightCard key={l.id} light={l} compact={compactView} T={T} onOpen={() => go(l.id)} checked={pick.includes(l.id)} onCheck={() => setPick((c) => c.includes(l.id) ? c.filter((x) => x !== l.id) : [...c, l.id].slice(-8))} />)}
      </div>
      {filtered.length > shown && <div style={{ textAlign: 'center', marginTop: 12 }}><button onClick={() => setShown((n) => n + PAGE)} style={btnS(T)}>Show more ({filtered.length - shown} left)</button></div>}
      {pick.length > 0 && (
        <div style={{ position: 'sticky', bottom: 12, marginTop: 12, display: 'flex', gap: 8, alignItems: 'center', background: T.surface, border: `1px solid ${T.border}`, borderRadius: 10, padding: '10px 14px', boxShadow: '0 6px 24px rgba(0,0,0,0.45)' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: T.text, flex: 1 }}>{pick.length} selected</span>
          <button onClick={() => setPick([])} style={btnS(T)}>Clear</button>
          <button disabled={pick.length < 2} onClick={() => setComparing(true)} style={{ ...btnS(T, 'primary'), opacity: pick.length < 2 ? 0.5 : 1 }}>Compare →</button>
        </div>
      )}
    </div>
  );
}

// ── "Add to light" modal, used from My Reports ───────────────────────────────
export function AddToLightModal({ T, reportIds, onClose, onDone }) {
  const [lights, setLights] = useState(null);
  const [name, setName] = useState('');
  const [sug, setSug] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [done, setDone] = useState(null);     // the light just made or added to: { id, name, categories }
  useEffect(() => { api.get('/lights').then(setLights).catch((e) => setMsg(e.message)); }, []);
  // Suggested name and categories from the selected readings: light brand + model, then LED brand, LED model and CCT, with anything
  // after those (e.g. "- Turbo") dropped. The categories are applied to the new light and can then be edited like a reading's.
  useEffect(() => { api.post('/lights/suggest', { reportIds }).then((d) => { if (d.name) { setSug(d); setName((c) => c || d.name); } }).catch(() => {}); }, []); // eslint-disable-line
  const addTo = async (l) => {
    setBusy(true);
    try { const d = await api.post(`/lights/${l.id}/reports`, { reportIds }); setMsg(`Added ${d.added} reading${d.added === 1 ? '' : 's'} to “${l.name}”${d.added < reportIds.length ? ` (${reportIds.length - d.added} already there)` : ''}.`); setDone({ id: l.id, name: l.name, categories: d.light.categories, edit: false }); onDone && onDone(); }
    catch (e) { setMsg(e.message); }
    setBusy(false);
  };
  const createAndAdd = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const same = sug && name.trim() === sug.name;
      const l = await api.post('/lights', { name: name.trim(), reportIds, categories: same ? sug.categories : {} });
      setMsg(`Created “${l.name}” with ${l.count} reading${l.count === 1 ? '' : 's'}.`); setDone({ id: l.id, name: l.name, categories: l.categories, edit: true }); onDone && onDone();
    } catch (e) { setMsg(e.message); }
    setBusy(false);
  };
  const openHref = done ? `${window.location.pathname}?explore=lights&light=${done.id}` : '#';
  return (
    <div onClick={(e) => e.target === e.currentTarget && onClose()} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', zIndex: 2500, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ ...box(T), width: '100%', maxWidth: 460, maxHeight: '85dvh', overflowY: 'auto', fontFamily: 'monospace' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
          <div style={{ fontWeight: 700, color: T.white || T.text }}>Add {reportIds.length} reading{reportIds.length === 1 ? '' : 's'} to a light</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: T.dim, fontSize: 18, cursor: 'pointer' }}>✕</button>
        </div>
        {msg && <div style={{ fontSize: 12, color: T.good || T.accent, marginBottom: 8 }}>{msg}</div>}
        {done ? (
          <>
            <div style={{ fontSize: 11, color: T.dim, marginBottom: 6 }}>Light details (brand, model, LED, optic) work like a reading's. Pick from the lists or request a new entry.</div>
            <CategoryEditor key={done.id} lightId={done.id} kinds={LIGHT_KINDS} report={{ id: done.id, categories: done.categories }} isGuest={false} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
              <a href={openHref} style={{ ...btnS(T, 'primary'), textDecoration: 'none', display: 'inline-block' }}>Open “{done.name}”</a>
              <button onClick={onClose} style={btnS(T)}>Close</button>
            </div>
          </>
        ) : (
          <>
            <div style={{ display: 'grid', gap: 6, marginBottom: 12 }}>
              {lights === null ? <div style={{ color: T.dim, fontSize: 12 }}>Loading…</div> : lights.length === 0 ? <div style={{ color: T.dim, fontSize: 12 }}>No lights yet; create one below.</div> :
                lights.map((l) => (
                  <button key={l.id} disabled={busy} onClick={() => addTo(l)} style={{ ...btnS(T), textAlign: 'left', fontWeight: 400, padding: '8px 10px' }}>
                    <b>{l.name}</b> <span style={{ color: T.dim }}>{specLine(l)} · {l.count} reading{l.count === 1 ? '' : 's'}</span>
                  </button>
                ))}
            </div>
            <div style={{ fontSize: 12, fontWeight: 700, color: T.text, marginBottom: 4 }}>Or create a new light</div>
            {sug && <div style={{ fontSize: 11, color: T.dim, marginBottom: 4 }}>Suggested from the selected readings; edit the name if you like.</div>}
            <input placeholder="Name" value={name} maxLength={160} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') createAndAdd(); }} style={inputS(T)} />
            <button disabled={busy || !name.trim()} onClick={createAndAdd} style={{ ...btnS(T, 'primary'), marginTop: 8, opacity: name.trim() ? 1 : 0.5 }}>Create light</button>
          </>
        )}
      </div>
    </div>
  );
}
