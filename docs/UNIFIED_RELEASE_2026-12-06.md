# Unified Industrial + PQC release — 2026-12-06

Canonical target: `C:\Users\ocakc\bounty-hunter\projects\quantum-o2io-site-v5-industrial`.
The sibling `quboforge-v5-pqc-lattice` was read only. All 237 source files are covered by the SHA-256 manifest in `kontrol/pqc-source-sha256.json`.

## Included features

- Research workspace: `/studio/#pqc` and the link from ZNE open the full lattice lab and live domain scanner. Goldstein–Mayer, Ajtai, primal q-ary LWE and custom bases; exact LLL, bounded exact search and heuristic/QAOA comparisons; OpenQASM 3.0; ML-KEM-512/768/1024 and ML-DSA-65 projections. Projections describe model size, not a cryptanalytic break.
- JavaScript export: `qf.latticeSvp`; package subpath `quboforge/compilers/lattice-svp`. Python module: `quboforge.compilers.lattice_svp`.
- `POST /api/pqc-audit`, JSON body `{"domain":"example.com"}`: hostname normalization, all-address public DNS checks, local-interface rejection, pinned IP with original SNI, fixed TCP/443, deadline/concurrency controls, TLS 1.2/1.3 evidence, X25519MLKEM768/SecP384r1MLKEM1024 probing, certificate trust/signature, readiness score and HNDL assessment. Four migration recipes: Nginx, Caddy, Node.js, Cloudflare. Runtime group support is reported; unavailable support is not treated as a positive result.
- Scans inherit the shared global API budget, origin policy, security headers, body validation and a separate PQC bucket (`RATE_LIMIT_PQC`, default 12/min). `API_RATE_LIMIT_PER_MIN=0` retains its documented all-limits-disable behavior. The existing eight worker compute routes are unchanged.
- `GET /api/hardware-validation`: every old top-level key/value is preserved, with exact second-file contents added as `utilityScaleAndZne`. The classic bundle embeds the same combined object for offline use. Refresh/download includes the combined evidence; refresh only rereads files.

## Hardware evidence

| Backend | Circuits displayed | Evidence/job |
| --- | --- | --- |
| ibm_kingston | 16q/20q p=2, existing 156q Heron r2 evidence | dcacc306hquc73a7a3ag |
| ibm_fez | 40q/60q and separate 12q ZNE | dcafqkq47qes73bl10ug |
| ibm_marrakesh | 40q/60q | dcafql4aia7s73er9pvg |

The comparison lists raw mean/best cut, gain against random expectation, hybrid-refined best, exact optimum (16q/20q) or recorded classical best reference (40q/60q), ratio, shots and job ID. Different-size problems are not a backend ranking. Classical refinement is labeled separately from raw QPU measurements.

Fez 12q ZNE: raw mean cuts `9.7515 → 9.3252 → 8.4224` at `1x → 3x → 5x`; linear zero-noise estimate `10.1632`, Richardson estimate `9.7860`; linear improvement `+0.4117` cut-score points. This extrapolated value is not a directly measured zero-noise run or a mitigation gain for the 40q/60q experiments.

## Marble definitions

- **Toplam Boşluk / Fire (%)**: `(purchased slab area − finished part area) / purchased slab area × 100`. It includes reusable stock and is not labeled solely as irreversible waste.
- **Kalan Kullanılabilir Artan Alan (m²)**: area of the largest clean remaining guillotine rectangle on the **last slab**, not the sum of all gaps or all slabs. Dimensions appear in cm. `reusableRemnantM2` and `finalSlabRemnant` expose the same result; a fully used slab returns `0`/`null`.
- `freeRectangles` and `totalReusableAreaM2` retain clean stock after trim, defect isolation and blade clearance, including across adjacent defect partitions. `processLossAreaM2` reports the remaining geometric loss across all slabs. These are layout geometry estimates, not measured sawdust volumes.
- The four-card layout retains slab count, TL savings and saved purchased area. Existing placements and the baseline comparison are preserved.

## Verification

- Baseline `npm test`: **205 pass, 0 fail, 0 skip** (`kontrol/unified-baseline-tests.log`).
- Final `npm test`: **225 pass, 0 fail, 0 skip** (`kontrol/unified-tests.log`). All original test cases retained; 13 imported PQC tests plus seven integration tests added.
- Existing assertions were expanded only for deliberate contracts: sixth compiler, added `pqc` tab, additive evidence property, and replacement of the toy lattice with the full panel. Synthetic DOM fixture gained native `replaceChildren` and option-text value semantics.
- Imported local TLS tests exercise real TLS 1.2/1.3, both requested hybrid groups, pinned destination/SNI, certificate evidence, mixed-address SSRF rejection, untrusted certificates, probe scoring and silent-peer timeout. No hybrid cases skipped on Node 24.14.1.
- Integration tests cover global/dedicated rate limits, CORS/security headers, JSON errors, actual bundle HTTP/offline behavior, localized blocked-domain errors, all hardware rows, exact offline evidence, and independent remnant geometry across all marble presets.
- `npm run build:check`: generated `web/quboforge.bundle.js` matches source and both evidence files (`kontrol/unified-build-check.log`).
- Python: all three imported lattice tests pass; full existing Python suite reports **70 run, 0 failures, 3 optional-integration skips** (`kontrol/unified-python-tests.log`).
- `node kontrol/verify-unified-release.mjs` rechecks source hashes, retained original test cases and logs; writes `kontrol/unified-release-verification.json`.

Validation is local. The UI startup checks use a synthetic DOM; they do not claim a rendered-browser/device layout audit. Recorded QPU results are provided evidence; this merge does not resubmit hardware jobs or deploy the site.
