// frontend/src/components/RangeSlider.jsx
//
// Reconstructed from assets/app.js (minified function ze). A dual-handle
// (min/max) range slider used by the Explore page's filter panel (e.g.
// CCT range, Ra range). Pointer-based rather than relying on two native
// <input type=range> elements, so both handles can be dragged
// independently and the filled track between them is drawn manually.
//
// value is [low, high]; onChange receives the next [low, high] pair.
import { useEffect, useRef, useState } from 'react';

// Changes are only committed (onChange) when a drag is released or a typed number is confirmed, so the results do not refresh -- and
// scroll the panel away from the pointer -- while a handle is still being moved. softMin / softMax (optional) give the track a
// narrower, typical-values scale: dragging a handle to either end of the track means "no limit" (min / max), and an exact value
// outside the track, even one far out in the data, can still be typed into the boxes.
export default function RangeSlider({ label, min, max, value, onChange, step = 1, fmt = v => v, T: t, softMin, softMax, unit = '' }) {
  const tMin = softMin != null ? Math.max(min, softMin) : min;   // track scale
  const tMax = softMax != null ? Math.min(max, softMax) : max;
  const [live, setLive] = useState(null);                       // [low, high] while dragging
  const [low, high] = live || value;
  const [txt, setTxt] = useState(null);                         // { which, v } while a box is being edited
  const decimals = (String(step).split('.')[1] || '').length;
  const roundStep = v => Number((Math.round(v / step) * step).toFixed(decimals));
  const dark = t.name === 'dark';
  const trackRef = useRef(null);
  const [drag, setDrag] = useState(null); // 'low' | 'high' | null

  // Convert a value in [min, max] to a left-offset percentage along the track.
  const pct = v => (tMax === tMin ? 0 : Math.max(0, Math.min(100, ((v - tMin) / (tMax - tMin)) * 100)));

  // Convert a pointer event's clientX to a value on the track, snapped to `step`.
  const valFromClientX = cx => {
    const rc = trackRef.current.getBoundingClientRect();
    const p = Math.max(0, Math.min(1, (cx - rc.left) / (rc.width || 1))); // 0..1 across the track
    const raw = tMin + p * (tMax - tMin);
    const stepped = roundStep(raw);
    if (stepped <= tMin) return min;       // end of the track = no limit
    if (stepped >= tMax) return max;
    return Math.max(min, Math.min(max, stepped));
  };

  // Begin dragging a specific handle ('low' or 'high'); captures the pointer
  // so move/up events keep firing even if the cursor leaves the handle.
  const down = (which, ev) => {
    ev.preventDefault();
    try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (e) {}
    setDrag(which);
  };
  // While a handle is captured, recompute its value from the pointer position
  // and clamp it so the two handles can't cross (each stays `step` away from
  // the other).
  const move = ev => {
    if (!drag || !trackRef.current) return;
    ev.preventDefault();
    const v = valFromClientX(ev.clientX);
    if (drag === 'low') setLive([Math.min(v, high - step), high]);
    else setLive([low, Math.max(v, low + step)]);
  };
  const up = ev => {
    if (drag) {
      try { ev.currentTarget.releasePointerCapture(ev.pointerId); } catch (e) {}
      if (live && (live[0] !== value[0] || live[1] !== value[1])) onChange(live);
    }
    setLive(null);
    setDrag(null);
  };
  const commitBox = which => {
    if (!txt || txt.which !== which) return;
    const n = parseFloat(txt.v);
    setTxt(null);
    if (!Number.isFinite(n)) return;
    const c = Math.max(min, Math.min(max, n));
    const next = which === 'low' ? [Math.min(c, high - step), high] : [low, Math.max(c, low + step)];
    if (next[0] === low && next[1] === high) return;   // nothing changed (just clicked in and out of the box): don't refresh the results
    onChange(next);
  };
  const box = which => (
    <input
      type="number" step={step} inputMode="decimal"
      value={txt && txt.which === which ? txt.v : String(which === 'low' ? low : high)}
      onFocus={e => { setTxt({ which, v: String(which === 'low' ? low : high) }); e.target.select(); }}
      onChange={e => setTxt({ which, v: e.target.value })}
      onBlur={() => commitBox(which)}
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commitBox(which); e.target.blur(); } else if (e.key === 'Escape') { setTxt(null); e.target.blur(); } }}
      aria-label={`${label || 'Range'} ${which === 'low' ? 'minimum' : 'maximum'}`}
      style={{ width: 66, boxSizing: 'border-box', fontFamily: 'monospace', fontSize: 11, fontWeight: 700, textAlign: 'right', padding: '2px 4px', color: t.accent, background: 'transparent', border: `1px solid ${dark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.2)'}`, borderRadius: 4 }}
    />
  );
  // Clicking the bare track (not a handle) jumps whichever handle is closer
  // to the click, then starts dragging it from there.
  const onTrackDown = ev => {
    if (!trackRef.current) return;
    const v = valFromClientX(ev.clientX);
    const which = Math.abs(v - low) <= Math.abs(v - high) ? 'low' : 'high';
    down(which, ev);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontFamily: 'monospace' }}>
        <span style={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: t.text }}>{label}</span>
        <span style={{ color: t.accent, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>{box('low')}<span>–</span>{box('high')}{unit && <span style={{ fontWeight: 400 }}>{unit}</span>}</span>
      </div>
      <div
        ref={trackRef}
        onPointerDown={onTrackDown}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        style={{ position: 'relative', height: 24, display: 'flex', alignItems: 'center', touchAction: 'none', cursor: drag ? 'grabbing' : 'pointer' }}
      >
        <div style={{ position: 'absolute', left: 0, right: 0, height: 4, background: dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)', borderRadius: 2, pointerEvents: 'none' }}>
          <div style={{ position: 'absolute', left: `${pct(low)}%`, right: `${100 - pct(high)}%`, height: '100%', background: t.accent, borderRadius: 2 }} />
        </div>
        <div
          onPointerDown={ev => down('low', ev)}
          style={{
            position: 'absolute', left: `${pct(low)}%`, width: 20, height: 20, borderRadius: '50%', background: t.accent,
            transform: 'translateX(-50%)', boxShadow: drag === 'low' ? '0 2px 8px rgba(0,0,0,0.45)' : '0 1px 4px rgba(0,0,0,0.3)',
            cursor: drag === 'low' ? 'grabbing' : 'grab', zIndex: drag === 'low' ? 6 : 3, touchAction: 'none',
          }}
        />
        <div
          onPointerDown={ev => down('high', ev)}
          style={{
            position: 'absolute', left: `${pct(high)}%`, width: 20, height: 20, borderRadius: '50%', background: t.accent,
            transform: 'translateX(-50%)', boxShadow: drag === 'high' ? '0 2px 8px rgba(0,0,0,0.45)' : '0 1px 4px rgba(0,0,0,0.3)',
            cursor: drag === 'high' ? 'grabbing' : 'grab', zIndex: drag === 'high' ? 6 : 4, touchAction: 'none',
          }}
        />
      </div>
    </div>
  );
}
