// SPDX-License-Identifier: Apache-2.0
/** Slab-space centimetres, snapped to the editor's 0.1 cm inputs. */
export function clampDefectRectangle(start, end, slab) {
  if (![start?.x, start?.y, end?.x, end?.y, slab?.w, slab?.h].every(Number.isFinite) || slab.w < .1 || slab.h < .1) {
    throw new Error('Kusur çizimi için geçerli plaka koordinatları gerekli.');
  }
  // Floor the maximum edge so rounding never sends a rectangle off the slab.
  const axis = (a, b, size) => {
    const limit = Math.floor(size * 10) / 10;
    const snap = v => Math.min(limit, Math.max(0, Math.round(v * 10) / 10));
    let lo = Math.min(snap(a), snap(b)), hi = Math.max(snap(a), snap(b));
    if (hi - lo < .1 - 1e-8) { lo = Math.min(lo, limit - .1); hi = lo + .1; }
    return [Number(lo.toFixed(1)), Number((hi - lo).toFixed(1))];
  };
  const [x, w] = axis(start.x, end.x, slab.w), [y, h] = axis(start.y, end.y, slab.h);
  return { x, y, w, h };
}
