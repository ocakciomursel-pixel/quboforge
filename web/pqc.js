// SPDX-License-Identifier: Apache-2.0
import { benchmarkLatticeSvp, latticePreset, latticeScaling } from '../src/compilers/lattice_svp.mjs';

export function createPqcPanel({ $, t, nf, esc, metric, withBusy, withBusyAsync, postJson, downloadText, isFile }) {
  let lattice, audit, latticeError, auditError, clipboardMessage;
  const field = (label, value) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
  const unknown = (value) => value ?? t('auditUnknown');
  const status = { default: 'auditDefault', confirmed: 'auditConfirmed', 'not-observed': 'auditUnseen',
    unavailable: 'auditUnavailable', inconclusive: 'auditInconclusive' };
  const errors = { invalid_domain: 'auditInvalid', blocked_target: 'auditBlocked', dns_failed: 'auditDns',
    audit_timeout: 'auditTimeout', handshake_failed: 'auditHandshake', audit_busy: 'auditBusy', 429: 'auditBusy' };

  function setError(id, key) {
    $(id).hidden = !key;
    $(id).textContent = key ? t(key) : '';
  }

  function vectorChart(dsb, lll) {
    const vectors = [dsb.feasible ? dsb.vector : null, lll.vector];
    const max = Math.max(1, ...vectors.flatMap((v) => (v ?? []).map((x) => Math.abs(Number(x)))));
    const lines = lll.vector.map((_, i) => `<div class="pqc-vector-row"><span>v<sub>${i + 1}</sub></span>
      ${vectors.map((v, j) => {
        const x = Number(v?.[i] ?? 0), width = 50 * Math.abs(x) / max;
        return `<span class="pqc-vector-value"><span class="pqc-track" aria-hidden="true">
          <i class="${j === 0 ? 'pqc-dsb' : 'pqc-lll'}" style="width:${width}%;left:${x < 0 ? 50 - width : 50}%"></i>
          </span><span>${v ? esc(v[i]) : '—'}</span></span>`;
      }).join('')}</div>`).join('');
    return `<figure class="pqc-vectors"><figcaption><strong>${t('svpVectorTitle')}</strong>
      <p class="hint">${t('svpVectorNote')}</p></figcaption>
      <div class="pqc-vector-row" aria-hidden="true"><span></span><strong>dSB</strong><strong>LLL</strong></div>${lines}</figure>`;
  }

  function renderLattice() {
    setError('svpError', latticeError);
    const match = { dsb: 'dSB', bsb: 'bSB', sa: 'SA', tabu: 'Tabu', qaoa: 'QAOA', lll: 'LLL', reference: t('svpExact') };
    if (!lattice) {
      $('svpResults').replaceChildren();
      $('svpQasm').textContent = '';
      $('svpQaoaStatus').textContent = '';
      $('svpScale').replaceChildren();
      $('svpDownload').disabled = true;
      return;
    }
    const { report: r, basis } = lattice;
    const rows = [ ...r.results, { ...r.lll, solver: 'lll', feasible: true } ];
    if (r.reference) rows.push({ ...r.reference, solver: 'reference', feasible: true });
    const table = rows.map((s) => `<tr><th scope="row">${esc(match[s.solver])}
      ${s.solver === 'lll' && !s.inBox ? `<small>${t('svpOutOfBox')}</small>` : ''}</th>
      <td>${s.feasible ? nf(s.norm, 3) : t('svpInfeasible')}</td>
      <td>${s.feasible ? nf(s.hermiteFactor, 4) : '—'}</td><td>${nf(s.elapsedMs, 2)}</td></tr>`).join('');
    const barrier = r.barrier?.exact ?? r.barrier?.lowerBound ?? null;
    $('svpResults').innerHTML = `<div class="pqc-stats">
      ${metric(t('svpQubits'), nf(r.n))}${metric(t('svpDet'), r.determinant)}${metric(t('svpPenalty'), nf(r.penalty))}
      ${metric(t('svpBarrier'), barrier === null ? '—' : nf(barrier), barrier !== null && r.barrier.exact === null ? t('svpBarrierLower') : '')}
      </div>${barrier === null ? '' : `<p class="hint">${t('svpBarrierNote')}</p>`}
      <div class="table-wrap" tabindex="0" aria-label="${t('svpResultTitle')}"><table class="data pqc-table">
        <caption>${t('svpResultTitle')}</caption><thead><tr>${['svpSolver', 'svpNorm', 'svpHermite', 'svpTime'].map((key) => `<th scope="col">${t(key)}</th>`).join('')}</tr></thead>
        <tbody>${table}</tbody></table></div>
      <p class="hint">${t('svpLllNote')}</p>
      ${vectorChart(r.results[0], r.lll)}
      <details><summary>${t('svpMatrix')}</summary><pre class="pqc-code">${esc(basis.map((row) => row.join('  ')).join('\n'))}
\n${rows.map((s) => `${esc(match[s.solver])}  z = [${esc(s.z.join(', '))}]   Bz = [${esc(s.vector.join(', '))}]`).join('\n')}</pre></details>`;
    $('svpQasm').textContent = r.qasm;
    $('svpDownload').disabled = false;
    $('svpQaoaStatus').textContent = r.qaoa.status === 'sampled'
      ? t('svpSampled', { n: r.n, shots: r.qaoa.shots, energy: nf(r.qaoa.expectation, 3) })
      : t('svpCircuitOnly', { n: r.n, limit: r.qaoa.limit });
    $('svpScale').innerHTML = latticeScaling(r.M).map((row) => `<article class="pqc-scale">
      <h3>${esc(t(row.profile))}</h3><p class="hint">d = ${nf(row.d)} · q = ${nf(row.q)}</p><dl class="pqc-dl">
      ${field(t('svpQubits'), nf(row.qubits))}${field(t('svpStates'), nf(row.log10States, 1))}
      ${field(t('svpCouplings'), nf(row.maxZzTerms))}${field(t('svpEnergyFixed'), nf(row.log10EnergyScale, 2))}
      ${field(t('svpGrowQubits'), nf(row.growingBoundQubits))}${field(t('svpEnergyGrow'), nf(row.log10GrowingEnergyScale, 1))}
      </dl></article>`).join('');
  }

  function runLattice() {
    try {
      const family = $('svpFamily').value, seed = Number($('svpSeed').value);
      const basis = family === 'custom' ? JSON.parse($('svpBasis').value) : latticePreset(family, Number($('svpDimension').value), seed).basis;
      const report = benchmarkLatticeSvp(basis, { M: Number($('svpBound').value), seed, p: Number($('svpDepth').value) });
      lattice = { basis, report };
      latticeError = null;
    } catch {
      lattice = null;
      latticeError = 'svpInvalid';
    }
    renderLattice();
  }

  function renderRecipe() {
    if (!audit) return;
    const platform = $('auditPlatform').value;
    const { snippet, verify } = audit.recipes[platform];
    $('auditRecipeNote').textContent = t(`auditRecipe_${platform}`);
    $('auditRecipe').textContent = snippet === verify ? snippet : `${snippet}\n\n${verify}`;
    $('auditCopyStatus').textContent = clipboardMessage ? t(clipboardMessage) : '';
  }

  function renderAudit() {
    setError('auditError', auditError);
    $('auditMigration').hidden = !audit;
    if (!audit) { $('auditResults').replaceChildren(); return; }
    const c = audit.certificate;
    const yesNo = (v) => t(v ? 'auditYes' : 'auditNo');
    const mode = { hybrid: t('auditHybridKey'), 'legacy-hybrid': t('auditLegacyKey'), 'pqc-only': 'ML-KEM', ecdhe: 'ECDHE', dhe: 'DHE', rsa: 'RSA' };
    const exchange = (ke) => [mode[ke.mode], ke.group].filter(Boolean).join(' · ') || t('auditUnknown');
    const risk = { mitigated: 'auditMitigated', exposed: 'auditExposed', unknown: 'auditUnknown' };
    const probe = t(status[audit.hybridProbe.status]);
    $('auditResults').innerHTML = `<div class="pqc-score">
      <div><strong>${nf(audit.score)}<small> / 100</small></strong><span>${t('auditScore')}</span></div>
      <meter min="0" max="100" value="${audit.score}" aria-label="${t('auditScore')}"></meter>
      </div><b class="pqc-host">${esc(audit.domain)} · ${esc(audit.ip)}:${audit.port}</b>
      <dl class="pqc-dl">
      ${field(t('auditProtocol'), unknown(audit.protocol))}${field(t('auditTls13'), yesNo(audit.tls13))}
      ${field(t('auditKey'), exchange(audit.keyExchange))}
      ${field(t('auditHybrid'), audit.hybridProbe.keyExchange ? `${probe} · ${audit.hybridProbe.keyExchange.group}` : probe)}
      ${field(t('auditCert'), unknown(c?.certificateSignature))}
      ${field(t('auditPublicKey'), unknown(c ? [c.publicKey, c.curve || c.keyBits].filter(Boolean).join(' · ') || null : null))}
      ${field(t('auditTrust'), t(c?.trusted ? 'auditTrusted' : 'auditUntrusted'))}
      ${field(t('auditHostMatch'), c ? yesNo(c.hostnameMatches) : t('auditUnknown'))}
      ${field(t('auditHndl'), t(risk[audit.hnDlRisk]))}</dl>
      <p class="hint">${t('auditRiskNote')}</p>
      <details><summary>${t('auditBreakdown')}</summary><dl class="pqc-dl">
      ${field(t('auditTlsPoints'), audit.breakdown.tls13)}${field(t('auditHybridPoints'), audit.breakdown.hybrid)}
      ${field(t('auditCertPoints'), audit.breakdown.trustedCertificate)}${field(t('auditPqPoints'), audit.breakdown.pqAuthentication)}
      </dl></details>
      <details><summary>${t('auditDetails')}</summary><pre class="pqc-code">${esc([
        audit.tested, audit.cipher, c?.subject, c?.issuer, c?.validFrom, c?.validTo, c?.fingerprint256, c?.trustError,
        ...((c?.chain ?? []).map((entry) => [entry.algorithm, entry.oid].filter(Boolean).join(' · '))),
      ].filter(Boolean).join('\n'))}</pre></details>`;
    renderRecipe();
  }

  function bind() {
    $('svpFamily').addEventListener('change', () => {
      const custom = $('svpFamily').value === 'custom';
      $('svpBasisField').hidden = !custom;
      $('svpBasis').disabled = !custom;
      $('svpBasis').required = custom;
      $('svpDimension').disabled = custom;
    });
    $('svpForm').addEventListener('submit', (event) => {
      event.preventDefault();
      withBusy($('svpRun'), runLattice);
    });
    $('svpDownload').addEventListener('click', () => downloadText('lattice-svp-qaoa.qasm', lattice.report.qasm));
    $('auditOffline').hidden = !isFile;
    $('auditRun').disabled = isFile;
    $('auditForm').addEventListener('submit', (event) => {
      event.preventDefault();
      if (isFile || $('auditRun').disabled) return;
      withBusyAsync($('auditRun'), async () => {
        audit = null;
        auditError = null;
        clipboardMessage = null;
        renderAudit();
        try { audit = await postJson('/api/pqc-audit', { domain: $('auditDomain').value }); }
        catch (error) { auditError = errors[error.code ?? error.status] ?? 'auditFailure'; }
        renderAudit();
      }, 'audit');
    });
    $('auditPlatform').addEventListener('change', () => { clipboardMessage = null; renderRecipe(); });
    for (const [id, key] of [['auditCopy', 'snippet'], ['auditCopyVerify', 'verify']]) {
      $(id).addEventListener('click', async () => {
        const text = audit.recipes[$('auditPlatform').value][key];
        try { await navigator.clipboard.writeText(text); clipboardMessage = 'auditCopied'; }
        catch { clipboardMessage = 'auditCopyFailed'; }
        renderRecipe();
      });
    }
  }

  return { bind, render() { renderLattice(); renderAudit(); }, open() {
    if (!lattice && !latticeError) runLattice();
    else { renderLattice(); renderAudit(); }
  } };
}
