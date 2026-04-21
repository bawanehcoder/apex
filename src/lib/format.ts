export function fmtPrice(p: number): string {
  if (!Number.isFinite(p)) return '—';
  if (p < 0.001) return p.toFixed(6);
  if (p < 0.1) return p.toFixed(5);
  if (p < 1) return p.toFixed(4);
  if (p < 100) return p.toFixed(3);
  return p.toFixed(2);
}

export function fmtVol(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(0) + 'K';
  return v.toFixed(0);
}

export function fmtUnits(u: number): string {
  if (!Number.isFinite(u)) return '—';
  if (u >= 1000) return u.toFixed(0);
  if (u >= 1) return u.toFixed(2);
  if (u >= 0.01) return u.toFixed(4);
  return u.toFixed(6);
}

export function timeAgo(ts: number): string {
  const diff = Date.now() - ts;
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}
