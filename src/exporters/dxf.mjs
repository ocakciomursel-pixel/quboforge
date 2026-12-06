// SPDX-License-Identifier: Apache-2.0
// ASCII DXF (AutoCAD R12, AC1009) writer for cutting plans.
//
// The output is the most conservative DXF dialect: it opens in AutoCAD, LibreCAD,
// QCAD and the nesting / CAM software used on laser, plasma and waterjet tables
// (CypCut, Lantek, SigmaNEST, ...). Units are millimetres. Every stock sheet is
// drawn side by side along +X with a gap, Y points up (sheet origin bottom-left).
//
//   Layer SHEET_BORDER  closed outline of every stock sheet        (colour 8)
//   Layer CUT_PARTS     one closed rectangle per placed part        (colour 7)
//   Layer LABELS        part code + size in the part, sheet title   (colour 2)
//
// Entities: POLYLINE (66=1, 70=1 closed) + VERTEX + SEQEND, and TEXT. No
// LWPOLYLINE, no handles, no OBJECTS section: all of those are R13+ features.

export const DXF_LAYERS = ['SHEET_BORDER', 'CUT_PARTS', 'LABELS'];

const LAYER_COLOURS = { SHEET_BORDER: 8, CUT_PARTS: 7, LABELS: 2 };

/** Number as DXF text: fixed decimals, no exponent, no negative zero. */
function n(v) {
  const r = Math.round(Number(v) * 1000) / 1000;
  return (Object.is(r, -0) ? 0 : r).toFixed(3);
}

/** DXF R12 text is single-byte; fold Turkish letters and drop anything non-printable. */
export function dxfText(text) {
  const map = { ç: 'c', Ç: 'C', ğ: 'g', Ğ: 'G', ı: 'i', İ: 'I', ö: 'o', Ö: 'O', ş: 's', Ş: 'S', ü: 'u', Ü: 'U', â: 'a', Â: 'A', î: 'i', û: 'u' };
  return String(text)
    .replace(/[çÇğĞıİöÖşŞüÜâÂîû]/g, (c) => map[c])
    .replace(/[^\x20-\x7e]/g, '')
    .slice(0, 200);
}

function pairs(out, list) {
  for (let k = 0; k < list.length; k += 2) out.push(String(list[k]), String(list[k + 1]));
}

function rectangle(out, layer, x, y, w, h) {
  pairs(out, [0, 'POLYLINE', 8, layer, 66, 1, 10, n(0), 20, n(0), 30, n(0), 70, 1]);
  for (const [vx, vy] of [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]) {
    pairs(out, [0, 'VERTEX', 8, layer, 10, n(vx), 20, n(vy), 30, n(0)]);
  }
  pairs(out, [0, 'SEQEND', 8, layer]);
}

function text(out, layer, x, y, height, value, centred = true) {
  if (centred) {
    // 72 = 1 (centre), 73 = 2 (middle): the alignment point 11/21 is used.
    pairs(out, [0, 'TEXT', 8, layer, 10, n(x), 20, n(y), 30, n(0), 40, n(height), 1, dxfText(value), 72, 1, 11, n(x), 21, n(y), 31, n(0), 73, 2]);
  } else {
    pairs(out, [0, 'TEXT', 8, layer, 10, n(x), 20, n(y), 30, n(0), 40, n(height), 1, dxfText(value)]);
  }
}

/**
 * Convert a cutting plan into DXF text.
 *   plan     { sheet: { w, h }, sheets: [{ placements: [{ x, y, w, h, id, rotated }], wastePct }] }
 *            (the `problem.sheet` + `optimized.sheets` of solveCuttingStock work directly)
 *   options  { gap (mm between sheets), title, labels (default true) }
 * Returns the DXF document as a string with CRLF line endings.
 */
export function planToDxf(plan, options = {}) {
  const sheet = plan && plan.sheet;
  const sheets = plan && Array.isArray(plan.sheets) ? plan.sheets : null;
  if (!sheet || !(Number(sheet.w) > 0 && Number(sheet.h) > 0) || !sheets) {
    throw new Error('dxf: expected { sheet: { w, h }, sheets: [{ placements }] }');
  }
  const W = Number(sheet.w);
  const H = Number(sheet.h);
  const gap = Number.isFinite(Number(options.gap)) && Number(options.gap) >= 0 ? Number(options.gap) : Math.max(100, Math.round(0.08 * W));
  const labels = options.labels !== false;
  const titleHeight = Math.max(12, Math.round(H * 0.03));
  const totalW = sheets.length ? sheets.length * W + (sheets.length - 1) * gap : W;
  const layers = sheets.some(s => s.defect) ? [...DXF_LAYERS, 'DEFECT_NO_CUT'] : DXF_LAYERS;

  const out = [];
  pairs(out, [999, dxfText(`quboforge cutting plan${options.title ? `: ${options.title}` : ''} | units: mm | sheets: ${sheets.length}`)]);
  // HEADER
  pairs(out, [0, 'SECTION', 2, 'HEADER']);
  pairs(out, [9, '$ACADVER', 1, 'AC1009']);
  pairs(out, [9, '$EXTMIN', 10, n(0), 20, n(-3 * titleHeight), 30, n(0)]);
  pairs(out, [9, '$EXTMAX', 10, n(totalW), 20, n(H), 30, n(0)]);
  pairs(out, [9, '$LIMMIN', 10, n(0), 20, n(0)]);
  pairs(out, [9, '$LIMMAX', 10, n(totalW), 20, n(H)]);
  pairs(out, [0, 'ENDSEC']);
  // TABLES: line type + layers
  pairs(out, [0, 'SECTION', 2, 'TABLES']);
  pairs(out, [0, 'TABLE', 2, 'LTYPE', 70, 1]);
  pairs(out, [0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, n(0)]);
  pairs(out, [0, 'ENDTAB']);
  pairs(out, [0, 'TABLE', 2, 'LAYER', 70, layers.length]);
  for (const layer of layers) pairs(out, [0, 'LAYER', 2, layer, 70, 0, 62, LAYER_COLOURS[layer] || 1, 6, 'CONTINUOUS']);
  pairs(out, [0, 'ENDTAB']);
  pairs(out, [0, 'ENDSEC']);
  // ENTITIES
  pairs(out, [0, 'SECTION', 2, 'ENTITIES']);
  let partCount = 0;
  sheets.forEach((s, si) => {
    const ox = si * (W + gap);
    rectangle(out, 'SHEET_BORDER', ox, 0, W, H);
    if (s.defect) rectangle(out, 'DEFECT_NO_CUT', ox + s.defect.x, H - s.defect.y - s.defect.h, s.defect.w, s.defect.h);
    if (labels) {
      const waste = Number.isFinite(Number(s.wastePct)) ? ` | fire/waste ${Number(s.wastePct).toFixed(1)}%` : '';
      text(out, 'LABELS', ox, -1.6 * titleHeight, titleHeight, `PLAKA/SHEET ${si + 1} | ${W} x ${H} mm${waste}`, false);
    }
    for (const p of s.placements || []) {
      const x = ox + Number(p.x);
      // Plans use a top-left origin with y pointing down; DXF y points up.
      const y = H - Number(p.y) - Number(p.h);
      rectangle(out, 'CUT_PARTS', x, y, Number(p.w), Number(p.h));
      partCount++;
      if (labels) {
        const size = Math.min(Number(p.w), Number(p.h));
        const h = Math.max(4, Math.min(60, size * 0.16));
        const code = `${p.id}${p.rotated ? 'R' : ''}`;
        if (Number(p.w) >= h * (code.length + 1) * 0.9) {
          text(out, 'LABELS', x + Number(p.w) / 2, y + Number(p.h) / 2 + (size > 6 * h ? 0.7 * h : 0), h, code);
          if (size > 6 * h) text(out, 'LABELS', x + Number(p.w) / 2, y + Number(p.h) / 2 - 0.9 * h, 0.7 * h, `${Number(p.w)} x ${Number(p.h)}`);
        }
      }
    }
  });
  pairs(out, [0, 'ENDSEC']);
  pairs(out, [999, `parts: ${partCount}`]);
  pairs(out, [0, 'EOF']);
  return out.join('\r\n') + '\r\n';
}

/** Small parser used by the tests and the studio self-check: returns the group-code pairs. */
export function readDxfPairs(dxf) {
  const lines = String(dxf).split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  if (lines.length % 2) throw new Error('dxf: odd number of lines');
  const out = [];
  for (let k = 0; k < lines.length; k += 2) {
    const code = Number(lines[k].trim());
    if (!Number.isInteger(code)) throw new Error(`dxf: line ${k + 1} is not a group code`);
    out.push([code, lines[k + 1]]);
  }
  return out;
}

/** Entity summary of a DXF document: counts per entity type and layer. */
export function summariseDxf(dxf) {
  const pairsList = readDxfPairs(dxf);
  const entities = [];
  let section = null;
  let current = null;
  for (let k = 0; k < pairsList.length; k++) {
    const [code, value] = pairsList[k];
    if (code === 0 && value === 'SECTION') {
      section = pairsList[k + 1] && pairsList[k + 1][0] === 2 ? pairsList[k + 1][1] : null;
      continue;
    }
    if (code === 0 && value === 'ENDSEC') {
      section = null;
      current = null;
      continue;
    }
    if (section !== 'ENTITIES') continue;
    if (code === 0) {
      current = { type: value, layer: null, points: [] };
      entities.push(current);
    } else if (current && code === 8) current.layer = value;
    else if (current && code === 1) current.text = value;
  }
  const count = (type, layer) => entities.filter((e) => e.type === type && (!layer || e.layer === layer)).length;
  return {
    entities,
    polylines: count('POLYLINE'),
    vertices: count('VERTEX'),
    texts: count('TEXT'),
    parts: count('POLYLINE', 'CUT_PARTS'),
    sheets: count('POLYLINE', 'SHEET_BORDER'),
    labels: count('TEXT', 'LABELS'),
  };
}
