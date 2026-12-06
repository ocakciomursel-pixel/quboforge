// SPDX-License-Identifier: Apache-2.0
import { MARBLE_PRESETS, MARBLE_SAMPLE, solveMarble, marbleDxf } from '../src/compilers/marble.mjs';
import { parsePartsText } from '../src/exporters/csv.mjs';
import { readSpreadsheet } from '../src/exporters/spreadsheet.mjs';
import { clampDefectRectangle } from '../src/defect_geometry.mjs';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const nf = (n, d = 1) => new Intl.NumberFormat('tr-TR', { maximumFractionDigits: d }).format(n);
const icon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 20h16"/></svg>';
const kpi = (label, value, sub = '') => `<div class="metric"><span>${esc(label)}</span><b class="num">${esc(value)}</b><small>${esc(sub)}</small></div>`;
const bi = (tr, en) => `<span lang="tr">${tr}</span><span lang="en">${en}</span>`;
const input = (id, label, value, min, max, step = 1) => `<label class="field"><span>${label}</span><input id="${id}" type="number" value="${value}" min="${min}" max="${max}" step="${step}" required></label>`;
function download(name, content, type) {
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([content], { type }));
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
export function bindFileDrop(zone, inputElement, receive, report) {
  const read = async file => {
    if (!file) return;
    try { await receive(await readSpreadsheet(file)); } catch (e) { report(e.message); }
    inputElement.value = '';
  };
  inputElement.addEventListener('change', e => read(e.target.files[0]));
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragging'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragging'));
  zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove('dragging'); read(e.dataTransfer.files[0]); });
}
export function slabSvg(result, index, interactive = true, photo = '') {
  const p = result.problem, sheet = result.sheets[index], d = p.defect;
  const colors = ['#80d7bc','#a5bcf2','#e3c48a','#c3a4e5','#9fcedb'];
  const localPhoto = /^data:image\/[\w.+-]+;base64,[a-z\d+/=\s]+$/i.test(photo) ? photo : '';
  return `<svg class="marble-svg${localPhoto ? ' has-photo' : ''}" viewBox="-2 -2 ${p.w + 4} ${p.h + 4}" role="img" aria-label="Plaka ${index + 1}, parça yerleşimleri; ölçüler cm">
    <rect width="${p.w}" height="${p.h}" fill="#eee8dd" stroke="#6d716a" stroke-width=".6"/>
    ${localPhoto ? `<image href="${esc(localPhoto)}" x="0" y="0" width="${p.w}" height="${p.h}" preserveAspectRatio="none" opacity=".45" pointer-events="none"/>` : ''}
    <rect x="${p.trim}" y="${p.trim}" width="${p.w - 2 * p.trim}" height="${p.h - 2 * p.trim}" fill="none" stroke="#687570" stroke-dasharray="2 2" stroke-width=".4"/>
    ${d ? `<rect x="${d.x}" y="${d.y}" width="${d.w}" height="${d.h}" fill="#efb1a6" stroke="#a13224" stroke-width=".8"/><path d="M${d.x} ${d.y}l${d.w} ${d.h}m0 -${d.h}l-${d.w} ${d.h}" stroke="#a13224" stroke-width=".5"/><text x="${d.x + d.w / 2}" y="${d.y + d.h / 2}" text-anchor="middle" font-size="4" fill="#58190f">KUSUR</text>` : ''}
    ${sheet.placements.map((r, i) => {
      const info = `${r.id} · ${r.label} · ${nf(r.w)} × ${nf(r.h)} cm · X ${nf(r.x)} / Y ${nf(r.y)} cm · ${r.veinLock ? 'Damar kilitli' : r.rotated ? '90° döndürüldü' : 'Döndürülmedi'}`;
      const x = r.x + r.w / 2, y = r.y + r.h / 2, fs = Math.max(1, Math.min(5, r.w / 14, r.h / 5));
      const arrow = r.rotated ? `M${x} ${y + fs * 1.4}v${fs * 1.4}m-${fs * .5} -${fs * .5}l${fs * .5} ${fs * .5} ${fs * .5} -${fs * .5}` : `M${x - fs} ${y + fs * 2}h${fs * 2}m-${fs * .5} -${fs * .5}l${fs * .5} ${fs * .5}-${fs * .5} ${fs * .5}`;
      return `<g ${interactive ? `tabindex="0" role="button" data-piece-info="${esc(info)}" aria-label="${esc(info)}"` : ''}><title>${esc(info)}</title><rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="${colors[i % colors.length]}" stroke="#29483f" stroke-width=".3"/><text x="${x}" y="${y - fs * .3}" text-anchor="middle" font-size="${fs}" fill="#102b24">${esc(r.id)} · ${esc(r.label.slice(0, 24))}</text><text x="${x}" y="${y + fs}" text-anchor="middle" font-size="${fs * .8}" fill="#102b24">${nf(r.w)} × ${nf(r.h)} cm</text><path d="${arrow}" stroke="#29483f" stroke-width=".5" fill="none"/></g>`;
    }).join('')}</svg>`;
}
export function marbleSheetHtml(r) {
  const p = r.problem;
  return `<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>o2io · Usta Başı Kesim Föyü</title><style>body{font:14px/1.5 Arial;color:#17201b;margin:24px;font-variant-numeric:tabular-nums}svg{width:100%;max-height:55vh}table{border-collapse:collapse;width:100%}td,th{border:1px solid #aaa;padding:5px;text-align:left}section{break-before:page}tr{break-inside:avoid}@media print{body{margin:10mm}section{page-break-before:always}}</style><h1>o2io · Usta Başı Mermer Kesim Föyü</h1><p>${p.w} × ${p.h} cm · Bıçak ${p.kerf * 10} mm · Kenar ${p.trim * 10} mm · ${nf(p.price)} TL/m² · ${r.sheetCount} plaka · Fire %${nf(r.wastePct)}</p><p>Kusur: ${p.defect ? esc(JSON.stringify(p.defect)) + ' cm; her plakada aynı konum varsayılır.' : 'Yok'}</p><p>Damar oku referansı: plaka üzerinde yatay. Kilit yönü korur; sürekli desen eşleştirmesi ve blok dilimleme bu 2B plana dahil değildir. DXF bitmiş parça konturudur; bıçak telafisi CAM tarafında uygulanır. Tasarruf yalnızca plaka alım maliyetidir; işçilik ve enerji dahil değildir.</p>${r.sheets.map((s, i) => `<section><h2>Plaka ${i + 1} · Fire %${nf(s.wastePct)}</h2>${slabSvg(r, i, false)}<table><thead><tr><th>Parça</th><th>Ölçü cm</th><th>X / Y cm (sol üst)</th><th>Damar</th></tr></thead><tbody>${s.placements.map(p => `<tr><td>${esc(p.id)} · ${esc(p.label)}</td><td>${p.w} × ${p.h}</td><td>${p.x} / ${p.y}</td><td>${p.veinLock ? 'Kilitli' : p.rotated ? '90°' : '0°'}</td></tr>`).join('')}</tbody></table></section>`).join('')}</html>`;
}
export function initMarble() {
  let parts = parsePartsText(MARBLE_SAMPLE).parts.map(p => ({ ...p, veinLock: p.rotate }));
  let result = null, photo = '', photoRead = 0, gesture = null, solveFrame = null;
  $('p-marble').innerHTML = `<div class="head"><p class="eyebrow">${bi('QuboForge · ÜRETİM PLANLAMA', 'QuboForge · PRODUCTION PLANNING')}</p><h1>${bi('Mermer Plaka &amp; Blok Kesim Optimizasyonu', 'Marble Slab &amp; Stone Cutting Optimisation')}</h1><p>${bi('Hazır kesilmiş plakalarda sipariş yerleşimi. Damar yönünü koruyun, çatlak alanı dışarıda bırakın ve ustaya ölçülü kesim föyü verin.', 'Nest cut orders on stone slabs. Preserve vein direction, exclude defect zones, and export dimensioned shop sheets &amp; CNC DXF.')}</p></div>
  <div class="split marble-workspace"><form class="controls" id="marbleForm">
    <label class="field"><span>${bi('Mermer hazır ölçüsü', 'Standard slab preset')}</span><select id="marblePreset">${Object.entries(MARBLE_PRESETS).map(([key, p]) => `<option value="${key}">${p.label}</option>`).join('')}</select></label>
    <div class="grid2">${input('marbleW', bi('Plaka eni (cm)', 'Slab width (cm)'), 280, 1, 2000, .1)}${input('marbleH', bi('Plaka boyu (cm)', 'Slab height (cm)'), 160, 1, 2000, .1)}${input('marbleKerf', bi('Elmas bıçak payı (mm)', 'Diamond blade kerf (mm)'), 5, 4, 6, .1)}${input('marbleTrim', bi('Kenar tıraşı (mm)', 'Edge trim (mm)'), 20, 0, 500, .1)}</div>
    ${input('marblePrice', bi('Plaka birim fiyatı (TL/m²)', 'Slab unit price (per m²)'), 2400, 0, 10000000, .01)}
    <label class="check-row"><input type="checkbox" id="marbleLock"><span>${bi('Tüm parçalarda damar yönü kilidi', 'Lock vein direction on all parts')}</span></label>
    <label class="check-row"><input type="checkbox" id="marbleDefect"><span>${bi('Çatlak / kusur bölgesini dışla', 'Exclude crack / defect zone')}</span></label>
    <div id="marbleDefectFields" hidden><p class="hint">Her plakada aynı kusur dikdörtgeni; sol üstten cm.</p><div class="grid2">${input('defectX', 'Kusur X (cm)', 120, 0, 2000, .1)}${input('defectY', 'Kusur Y (cm)', 60, 0, 2000, .1)}${input('defectW', 'Kusur eni (cm)', 20, .1, 2000, .1)}${input('defectH', 'Kusur boyu (cm)', 30, .1, 2000, .1)}</div></div>
    <button class="btn primary" type="submit" id="marbleRun"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 4 12 8-12 8z"/></svg>${bi('Kesim Planını Hesapla', 'Compute Cutting Plan')}</button>
    <p class="hint">2B giyotin yerleşimi. Damar kilidi döndürmeyi engeller; fotoğraftan damar eşleştirme veya bloktan plaka dilimleme yapmaz.</p>
  </form><div class="stage">
    <div class="metrics" id="marbleMetrics" aria-live="polite"></div>
    <section class="marble-orders"><div class="drivers-head"><h2>${bi('Sipariş parça listesi', 'Order part list')}</h2><button type="button" id="marbleAdd" class="btn small">${bi('Parça ekle', 'Add part')}</button></div><div class="table-wrap"><table class="data"><thead><tr><th>${bi('Parça', 'Part')}</th><th>${bi('En cm', 'Width cm')}</th><th>${bi('Boy cm', 'Height cm')}</th><th>${bi('Adet', 'Qty')}</th><th>${bi('Damar kilidi', 'Vein lock')}</th><th>${bi('İşlem', 'Action')}</th></tr></thead><tbody id="marbleParts"></tbody></table></div>
    <details class="drawer" id="marbleImport"><summary>${bi('Excel / CSV / TSV parça listesi yükle', 'Import Excel / CSV / TSV part list')}</summary><div class="drawer-body drop-zone" id="marbleDrop"><label class="field">Dosyayı buraya bırakın veya seçin (.xlsx, .csv, .tsv)<input type="file" id="marbleFile" accept=".xlsx,.csv,.tsv,.txt"></label><p class="hint">Sıra: Parça; En (cm); Boy (cm); Adet; Damar kilidi (1/0). XLSX dosyasının ilk sayfası okunur.</p><textarea id="marbleCsv" rows="4" aria-label="Mermer sipariş verisi"></textarea><div class="btn-row"><button type="button" class="btn small" id="marbleApply">${bi('Listeyi uygula', 'Apply list')}</button><button type="button" class="btn small" id="marbleSample">${icon}${bi('Örnek şablon indir', 'Download sample template')}</button></div></div></details></section>
    <p class="note" id="marbleError" role="alert" hidden></p>
    <section class="marble-output"><div class="drivers-head"><label class="field">Yerleşim plakası<select id="marbleSlab" aria-label="Yerleşim plakası"></select></label><div class="btn-row"><button type="button" class="btn small" id="marbleDxf">${icon}CNC DXF (.dxf)</button><button type="button" class="btn small" id="marbleSheet">${icon}${bi('Usta Başı Kesim Föyü (.html)', 'Shop Cutting Sheet (.html)')}</button></div></div>
    <div class="slab-photo-controls"><label class="field"><span>${bi('Mermer Plaka Fotoğrafı Yükle (isteğe bağlı)', 'Upload Slab Photo (optional)')}</span><input type="file" id="marblePhoto" accept="image/*"></label><button type="button" class="btn small" id="marblePhotoClear" disabled><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>${bi('Fotoğrafı Kaldır', 'Remove Photo')}</button></div>
    <p class="hint" id="marblePhotoStatus" role="status">Fotoğraf yalnızca bu tarayıcıda kalır; sunucuya gönderilmez. Görsel plaka ölçüsüne esnetilir.</p>
    <p class="hint" id="marbleDrawHint">Çatlak / Kusur Bölgesi çizmek veya değiştirmek için plaka üzerinde sürükleyin. Ölçüler ve kesim planı anında güncellenir. Her plakada aynı kusur varsayılır.</p>
    <div id="marbleLayout" aria-describedby="marbleDrawHint"></div><p id="marblePieceInfo" class="note" aria-live="polite">${bi('Ölçü ve konum için bir parçaya dokunun.', 'Click any piece for dimensions and coordinates.')}</p><p class="hint" id="marbleBaseline"></p><p class="hint">DXF: mm, bitmiş kontur; bıçak telafisini CAM'de uygulayın. TL farkı plaka alım bedelidir; işçilik/enerji dahil değildir. Fiyatlar örnektir, teklifinizle güncelleyin.</p></section>
  </div></div>`;
  $('marbleCsv').value = MARBLE_SAMPLE;
  const report = message => { $('marbleError').hidden = !message; $('marbleError').textContent = message; };
  const invalidate = () => { result = null; $('marbleDxf').disabled = $('marbleSheet').disabled = true; $('marbleMetrics').innerHTML = ''; draw(); $('marbleBaseline').textContent = ''; $('marblePieceInfo').textContent = 'Girdi değişti. Kesim planını yeniden hesaplayın veya kusur çizin.'; };
  const renderParts = () => {
    $('marbleParts').innerHTML = parts.map((p, i) => `<tr data-marble-row="${i}"><td><input aria-label="Parça ${i + 1} adı" data-part="label" value="${esc(p.label)}"></td>${['w', 'h', 'qty'].map(k => `<td><input aria-label="${esc(p.label)} ${k === 'w' ? 'en cm' : k === 'h' ? 'boy cm' : 'adet'}" type="number" min="${k === 'qty' ? 1 : .1}" step="${k === 'qty' ? 1 : .1}" data-part="${k}" value="${p[k]}"></td>`).join('')}<td><input aria-label="${esc(p.label)} damar kilidi" type="checkbox" data-part="veinLock" ${p.veinLock ? 'checked' : ''}></td><td><button class="btn small" type="button" data-marble-delete="${i}">Sil</button></td></tr>`).join('');
  };
  const settings = () => ({ preset: $('marblePreset').value, w: Number($('marbleW').value), h: Number($('marbleH').value), kerfMm: Number($('marbleKerf').value), trimMm: Number($('marbleTrim').value), price: Number($('marblePrice').value), veinLock: $('marbleLock').checked,
    defect: $('marbleDefect').checked ? Object.fromEntries(['x','y','w','h'].map(k => [k, Number($('defect' + k.toUpperCase()).value)])) : null });
  const draw = () => {
    if (result) { $('marbleLayout').innerHTML = slabSvg(result, Number($('marbleSlab').value) || 0, true, photo); return; }
    const p = settings();
    if (!(p.w >= 1 && p.w <= 2000 && p.h >= 1 && p.h <= 2000)) { $('marbleLayout').innerHTML = '<p class="empty">Plaka ölçülerini kontrol edin.</p>'; return; }
    p.trim = Math.min(p.trimMm / 10 || 0, p.w / 2, p.h / 2);
    if (p.defect && !Object.values(p.defect).every(Number.isFinite)) p.defect = null;
    $('marbleLayout').innerHTML = slabSvg({ problem: p, sheets: [{ placements: [] }] }, 0, true, photo);
  };
  const run = () => {
    report('');
    try {
      const selected = Number($('marbleSlab').value) || 0;
      result = solveMarble({ ...settings(), parts: parts.map(p => ({ ...p, rotate: !p.veinLock })) });
      const remnant = result.finalSlabRemnant;
      $('marbleMetrics').innerHTML = kpi('Kullanılan plaka', result.sheetCount, `Sipariş sırası: ${result.baselineSlabs}`)
        + kpi('Toplam Boşluk / Fire (%)', `%${nf(result.wastePct)}`, `Artan stok dahil boşluk; kesim/kenar/kusur kaybı: ${nf(result.processLossAreaM2, 3)} m²`)
        + kpi('Kalan Kullanılabilir Artan Alan (m²)', `${nf(result.reusableRemnantM2, 3)} m²`, remnant ? `Son plaka · en büyük temiz dikdörtgen: ${nf(remnant.w, 2)} × ${nf(remnant.h, 2)} cm` : 'Son plakada temiz dikdörtgen artan yok')
        + kpi('Net plaka tasarrufu', `${nf(result.netSavingsTl, 2)} TL`, `Kazanılan alan: ${nf(result.savedAreaM2, 2)} m²`);
      $('marbleBaseline').textContent = `Karşılaştırma: ${result.baselineLabel}. ${result.baselineSlabs} → ${result.sheetCount} plaka. Sipariş: ${nf(result.usedAreaM2, 2)} m². Kullanılan plaka bedeli: ${nf(result.materialCostTl, 2)} TL. Küresel optimum garantisi yoktur.`;
      $('marbleSlab').innerHTML = result.sheets.map((s, i) => `<option value="${i}">Plaka ${i + 1} · ${s.placements.length} parça · Fire %${nf(s.wastePct)}</option>`).join('');
      $('marbleSlab').value = String(Math.min(selected, result.sheets.length - 1));
      $('marbleDxf').disabled = $('marbleSheet').disabled = false;
      $('marblePieceInfo').textContent = 'Ölçü ve konum için bir parçaya dokunun. Damar referansı: yatay ok.';
      draw();
    } catch (e) { invalidate(); report(e.message); }
  };
  const apply = text => {
    const parsed = parsePartsText(text);
    if (parsed.errors.length || !parsed.parts.length) throw new Error(parsed.errors.map(e => `Satır ${e.line}: ${e.message}`).join(' · ') || 'Parça bulunamadı.');
    parts = parsed.parts.map(p => ({ ...p, veinLock: p.rotate }));
    $('marbleCsv').value = text; renderParts(); invalidate(); report('Liste alındı. Kesim planını hesaplayın.');
  };
  bindFileDrop($('marbleDrop'), $('marbleFile'), apply, report);
  $('marbleApply').addEventListener('click', () => { try { apply($('marbleCsv').value); } catch (e) { report(e.message); } });
  $('marbleSample').addEventListener('click', () => download('o2io-mermer-sablon-cm.csv', '\uFEFF' + MARBLE_SAMPLE, 'text/csv;charset=utf-8'));
  $('marbleForm').addEventListener('submit', e => { e.preventDefault(); run(); });
  $('marbleForm').addEventListener('input', invalidate);
  const syncDefect = () => { $('marbleDefectFields').hidden = !$('marbleDefect').checked; for (const el of $('marbleDefectFields').querySelectorAll('input')) el.disabled = !$('marbleDefect').checked; };
  $('marbleDefect').addEventListener('change', syncDefect);
  $('marblePreset').addEventListener('change', () => { const p = MARBLE_PRESETS[$('marblePreset').value]; $('marbleW').value = p.w; $('marbleH').value = p.h; $('marblePrice').value = p.price; invalidate(); });
  $('marbleAdd').addEventListener('click', () => { parts.push({ id: `M${Date.now()}`, label: 'Yeni parça', w: 60, h: 40, qty: 1, veinLock: false }); renderParts(); invalidate(); });
  $('marbleParts').addEventListener('input', e => { const row = e.target.closest('[data-marble-row]'), k = e.target.dataset.part; if (!row || !k) return; parts[Number(row.dataset.marbleRow)][k] = k === 'veinLock' ? e.target.checked : e.target.value; invalidate(); });
  $('marbleParts').addEventListener('click', e => { const b = e.target.closest('[data-marble-delete]'); if (b) { parts.splice(Number(b.dataset.marbleDelete), 1); renderParts(); invalidate(); } });
  $('marbleSlab').addEventListener('change', draw);
  const layout = $('marbleLayout');
  const finishFrame = () => { if (solveFrame !== null) { cancelAnimationFrame(solveFrame); solveFrame = null; } };
  layout.addEventListener('pointerdown', e => {
    if (gesture || e.isPrimary === false || (e.button != null && e.button !== 0)) return;
    const svg = e.target.closest('.marble-svg');
    if (!svg) return;
    const ctm = svg.getScreenCTM();
    if (!ctm) return;
    const matrix = ctm.inverse(), point = svg.createSVGPoint();
    const toSlab = event => { point.x = event.clientX; point.y = event.clientY; return point.matrixTransform(matrix); };
    gesture = { id: e.pointerId, start: toSlab(e), clientX: e.clientX, clientY: e.clientY, toSlab, slab: settings(), moved: false };
    layout.setPointerCapture(e.pointerId);
  });
  const moveDefect = e => {
    if (!gesture || e.pointerId !== gesture.id) return;
    if (!gesture.moved && Math.hypot(e.clientX - gesture.clientX, e.clientY - gesture.clientY) < 3) return;
    gesture.moved = true;
    e.preventDefault();
    const d = clampDefectRectangle(gesture.start, gesture.toSlab(e), gesture.slab);
    $('marbleDefect').checked = true; syncDefect();
    for (const k of ['x','y','w','h']) $('defect' + k.toUpperCase()).value = d[k];
    // Invalidate exports immediately, solve at most once per animation frame.
    $('marbleDxf').disabled = $('marbleSheet').disabled = true;
    if (solveFrame === null) solveFrame = requestAnimationFrame(() => { solveFrame = null; run(); });
  };
  layout.addEventListener('pointermove', moveDefect);
  const endDefect = e => {
    if (!gesture || e.pointerId !== gesture.id) return;
    if (e.type === 'pointerup') moveDefect(e);
    const { moved } = gesture; gesture = null; finishFrame();
    if (layout.hasPointerCapture(e.pointerId)) layout.releasePointerCapture(e.pointerId);
    if (moved) run();
  };
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) layout.addEventListener(name, endDefect);
  $('marblePhoto').addEventListener('change', e => {
    const file = e.target.files[0], seq = ++photoRead;
    if (!file) return;
    if (!file.type.startsWith('image/') || file.size > 20 * 1024 * 1024) { $('marblePhotoStatus').textContent = 'En fazla 20 MB boyutunda bir görsel seçin.'; e.target.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => {
      if (seq !== photoRead) return;
      photo = String(reader.result); $('marblePhotoClear').disabled = false;
      $('marblePhotoStatus').textContent = 'Fotoğraf bu tarayıcıda gösteriliyor; profile dahil edilmez ve sunucuya gönderilmez.';
      draw();
    };
    reader.onerror = () => { if (seq === photoRead) $('marblePhotoStatus').textContent = 'Fotoğraf okunamadı. Başka bir görsel seçin.'; };
    reader.readAsDataURL(file);
  });
  const clearPhoto = () => { photoRead++; photo = ''; $('marblePhoto').value = ''; $('marblePhotoClear').disabled = true; $('marblePhotoStatus').textContent = 'Fotoğraf kaldırıldı. Görsel yalnızca tarayıcıda tutulur.'; draw(); };
  $('marblePhotoClear').addEventListener('click', clearPhoto);
  const inspect = e => { const p = e.target.closest('[data-piece-info]'); if (p) $('marblePieceInfo').textContent = p.dataset.pieceInfo; };
  $('marbleLayout').addEventListener('click', inspect);
  $('marbleLayout').addEventListener('keydown', e => { if (['Enter', ' '].includes(e.key)) { e.preventDefault(); inspect(e); } });
  $('marbleDxf').addEventListener('click', () => { if (result) download('o2io-mermer-kesim-mm.dxf', marbleDxf(result), 'application/dxf'); });
  $('marbleSheet').addEventListener('click', () => { if (result) download('o2io-usta-basi-mermer-foyu.html', marbleSheetHtml(result), 'text/html;charset=utf-8'); });
  for (const el of $('marbleDefectFields').querySelectorAll('input')) el.disabled = true;
  renderParts(); run();
  return {
    snapshot: () => ({ ...settings(), parts: parts.map(p => ({ id: String(p.id), label: p.label, w: Number(p.w), h: Number(p.h), qty: Number(p.qty), veinLock: Boolean(p.veinLock) })) }),
    restore(m) {
      gesture = null; finishFrame();
      for (const [key, id] of Object.entries({ preset: 'marblePreset', w: 'marbleW', h: 'marbleH', kerfMm: 'marbleKerf', trimMm: 'marbleTrim', price: 'marblePrice' })) $(id).value = m[key];
      $('marbleLock').checked = m.veinLock; $('marbleDefect').checked = !!m.defect;
      if (m.defect) for (const k of ['x','y','w','h']) $('defect' + k.toUpperCase()).value = m.defect[k];
      parts = m.parts.map(p => ({ ...p })); syncDefect(); renderParts(); clearPhoto(); run();
    },
  };
}
export function renderHardware(data = globalThis.QUBOFORGE_HERON) {
  const isEn = typeof document !== 'undefined' && document.documentElement.lang !== 'tr';
  const a = data.problem_A_16q_3regular.qpu_p2, b = data.problem_B_20q_weighted_heavyhex.qpu_p2, bell = data.bell_qrng_16q;
  const shots = data.circuit_stats.length * data.shots_per_circuit;
  $('hardwareMetrics').innerHTML = kpi('IBM Heron r2', `${data.backend_qubits} qubits`, data.backend)
    + kpi(isEn ? 'Total shots' : 'Toplam ölçüm', nf(shots, 0), isEn ? `${data.circuit_stats.length} circuits × ${nf(data.shots_per_circuit, 0)} shots` : `${data.circuit_stats.length} devre × ${nf(data.shots_per_circuit, 0)} shot`)
    + kpi(isEn ? '16q · p=2 raw mean lift' : '16q · p=2 ham ortalama kazancı', `+${nf(a.gain_over_random_pct, 2)}%`, isEn ? `${a.exact_optimum_raw_hits} raw exact optimum hits` : `${a.exact_optimum_raw_hits} ham tam optimum isabeti`)
    + kpi(isEn ? '20q weighted · p=2 raw lift' : '20q ağırlıklı · p=2 ham kazanç', `+${nf(b.gain_over_random_pct, 2)}%`, isEn ? `${b.exact_optimum_raw_hits} raw optimum hits / 2²⁰ states` : `${b.exact_optimum_raw_hits} ham optimum isabeti / 2²⁰ durum`)
    + kpi(isEn ? 'Hybrid best / optimum' : 'Hibrit en iyi / optimum', `${nf(b.hybrid_refined_ratio * 100, 1)}%`, isEn ? 'After classical local polish' : 'Klasik yerel iyileştirme sonrası')
    + kpi(isEn ? '8 parallel Bell pairs' : '8 paralel Bell çifti', isEn ? `${nf(bell.mean_bell_fidelity * 100, 2)}%` : `%${nf(bell.mean_bell_fidelity * 100, 2)}`, isEn ? `Peak ${nf(bell.max_bell_fidelity * 100, 2)}%` : `En yüksek %${nf(bell.max_bell_fidelity * 100, 2)}`)
    + kpi(isEn ? 'Shannon entropy / bit' : 'Shannon entropisi / bit', nf(bell.mean_shannon_entropy_per_bit, 5));
  globalThis.QUBOFORGE_HERON = data;
  $('hardwareJob').textContent = data.job_id;
  $('hardwareTimestamp').textContent = isEn
    ? new Date(data.timestamp_utc).toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
    : new Date(data.timestamp_utc).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' }) + ' (Türkiye)';
  $('hardwareDownload').onclick = () => download('quboforge_ibm_heron_r2_results.json', JSON.stringify(data, null, 2), 'application/json');
  $('hardwareUtility').innerHTML = hardwareEvidenceHtml(data);
}

/** Recorded evidence only: no QPU submission, inferred measurements or mixed baselines. */
export function hardwareEvidenceHtml(data) {
  const u = data.utilityScaleAndZne;
  if (!u) return '<p class="note">Utility-scale ve ZNE kaynak dosyası bulunamadı.</p>';
  const row = (backend, problem, r, ref, shots, job, reference) => `<tr><th scope="row">${esc(backend)}</th><td>${esc(problem)}</td><td class="num">${nf(r.raw_qpu_mean_cut, 4)}</td><td class="num">${nf(r.raw_qpu_best_cut, 4)}</td><td class="num">+${nf(r.gain_over_random_pct, 2)}%</td><td class="num">${nf(r.hybrid_refined_best_cut, 4)}</td><td class="num">${nf(ref, 4)}<small>${esc(reference)}</small></td><td class="num">${nf(100 * (r.ratio_vs_classical_ref ?? r.hybrid_refined_ratio), 2)}%</td><td class="num">${nf(shots, 0)}</td><td><code>${esc(job)}</code></td></tr>`;
  let rows = row(data.backend, '16q · p=2', data.problem_A_16q_3regular.qpu_p2, data.problem_A_16q_3regular.exact_optimum, data.shots_per_circuit, data.job_id, 'Kesin optimum');
  rows += row(data.backend, '20q · p=2', data.problem_B_20q_weighted_heavyhex.qpu_p2, data.problem_B_20q_weighted_heavyhex.exact_optimum, data.shots_per_circuit, data.job_id, 'Kesin optimum');
  for (const key of ['utility_scale_40q', 'utility_scale_60q']) {
    const problem = u[key];
    for (const backend of ['ibm_fez', 'ibm_marrakesh']) rows += row(backend, `${problem.qubits}q · ${problem.edges} kenar`, problem[backend], problem.classical_ref_best, problem[backend].shots, u.jobs[backend + '_job_id'], 'Klasik en iyi referans');
  }
  const z = u.real_hardware_zne_12q_ibm_fez;
  const scales = [1, 3, 5].map(s => `<tr><th scope="row">${s}x</th><td class="num">${nf(z[`scale_${s}x`], 4)}</td></tr>`).join('');
  return `<article class="hardware-evidence"><h2>3-QPU karşılaştırması · Utility-Scale 40q / 60q</h2>
    <p>ibm_kingston: kaydedilmiş 16q/20q referansı. ibm_fez ve ibm_marrakesh: 40q/60q deneyleri. Farklı boyutlardaki problemler cihaz sıralaması değildir.</p>
    <div class="table-wrap" tabindex="0" aria-label="Üç QPU ölçümleri"><table class="data hardware-comparison"><caption>Ham QPU ve klasik iyileştirme sonrası hibrit sonuçlar</caption><thead><tr><th scope="col">QPU</th><th scope="col">Problem</th><th scope="col">Ham ortalama kesit</th><th scope="col">Ham en iyi</th><th scope="col">Rastgeleye göre kazanç</th><th scope="col">Hibrit en iyi</th><th scope="col">Referans kesit</th><th scope="col">Hibrit / referans</th><th scope="col">Shot</th><th scope="col">Job ID</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p>40q durum uzayı: <code>${esc(u.utility_scale_40q.state_space)}</code> · 60q: <code>${esc(u.utility_scale_60q.state_space)}</code>. 40q/60q yüzdeleri, kanıtlanmış optimum yerine dosyada kayıtlı klasik en iyi referansa göredir. Hibrit sonuçlar klasik yerel iyileştirme içerir.</p>
    <p>Ölçüm zamanı (UTC): <time>${esc(u.timestamp_utc)}</time> · Kaynak: <code>benchmarks/ibm-heron-r2-2026-12-06/quboforge_utility_scale_zne_results.json</code></p></article>
    <article class="hardware-evidence"><h2>Gerçek donanım ZNE · ibm_fez · ${z.qubits}q</h2>
    <p>Kapı katlama: <strong>1x → 3x → 5x</strong>. Aynı 12q deneyinin ham ölçümleri ve sıfır gürültü kestirimleri.</p>
    <div class="table-wrap"><table class="data"><caption>Gürültü ölçeği ve ham ortalama kesit</caption><thead><tr><th scope="col">Ölçek</th><th scope="col">Ortalama kesit</th></tr></thead><tbody>${scales}</tbody></table></div>
    <div class="metrics">${kpi('Doğrusal ZNE · sıfır gürültü', nf(z.zne_linear_extrapolated_zero_noise, 4))}${kpi('Richardson ZNE · sıfır gürültü', nf(z.zne_richardson_extrapolated_zero_noise, 4))}${kpi('Doğrusal ZNE kazanımı', '+' + z.zne_improvement_over_raw_1x.toFixed(4), '1x ham ortalamaya göre kesit puanı; yüzde değildir')}</div>
    <p>ZNE değeri ekstrapolasyon kestirimidir. +0.4117 doğrusal kestirimin 1x ham ölçüme göre artışıdır; 40q/60q deneylerine uygulanmış bir kazanç değildir. Job ID: <code>${esc(u.jobs.ibm_fez_job_id)}</code>. Kaynak yenileme yeni QPU işi çalıştırmaz.</p></article>`;
}

