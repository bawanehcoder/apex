// Pearson correlation between two numeric series.
// Used to prevent auto-track from piling correlated exposure (e.g. five
// long alts all moving together = one concentrated bet on BTC).

export function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 4) return 0;
  let sumA = 0, sumB = 0;
  for (let i = 0; i < n; i++) { sumA += a[i]; sumB += b[i]; }
  const meanA = sumA / n, meanB = sumB / n;
  let num = 0, dA = 0, dB = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - meanA;
    const y = b[i] - meanB;
    num += x * y;
    dA += x * x;
    dB += y * y;
  }
  const denom = Math.sqrt(dA * dB);
  if (denom === 0) return 0;
  return num / denom;
}

/** Log-return series derived from a closes array: r_i = ln(c_i / c_{i-1}). */
export function logReturns(closes: number[], window = 20): number[] {
  if (!closes || closes.length < 2) return [];
  const start = Math.max(1, closes.length - window);
  const out: number[] = [];
  for (let i = start; i < closes.length; i++) {
    const p = closes[i - 1];
    const c = closes[i];
    if (p > 0 && c > 0) out.push(Math.log(c / p));
  }
  return out;
}
