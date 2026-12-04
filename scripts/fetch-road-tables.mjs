// SPDX-License-Identifier: Apache-2.0
// Embed measured road tables into src/compilers/cvrp_presets.mjs.
//
//   node scripts/fetch-road-tables.mjs              OSRM (router.project-osrm.org or OSRM_URL)
//   GOOGLE_MAPS_API_KEY=... node scripts/fetch-road-tables.mjs --google
//
// For every real-map recipe (kind 'geo') the depot + stop matrix of road
// distances (km) and durations (min) is requested once and written into the
// recipe's `roadTable` line, so the studio opens with real road numbers without
// any network call. Asymmetric entries (one-way streets, bridges) are kept as is.
// Run `npm run build` afterwards so the browser bundle picks the tables up.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CVRP_PRESETS } from '../src/compilers/cvrp_presets.mjs';
import { createMapServices } from '../server/maps.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'src', 'compilers', 'cvrp_presets.mjs');

async function main() {
  const useGoogle = process.argv.includes('--google');
  const env = { ...process.env };
  if (!useGoogle) delete env.GOOGLE_MAPS_API_KEY;
  const maps = createMapServices({ env, timeoutMs: 20000 });
  let text = await readFile(FILE, 'utf8');
  for (const preset of Object.values(CVRP_PRESETS)) {
    if (preset.kind !== 'geo') continue;
    const points = [preset.depot, ...preset.stops].map((p) => ({ lat: p.lat, lng: p.lng }));
    const out = await maps.routeMatrix({ points });
    if (out.provider === 'haversine') {
      throw new Error(`${preset.key}: no road router answered (${out.warnings.join('; ')}); nothing was written`);
    }
    if (out.warnings.length) console.warn(`${preset.key}: ${out.warnings.join('; ')}`);
    const table = {
      provider: out.provider,
      fetchedAt: new Date().toISOString().slice(0, 10),
      km: out.distanceMatrixKm.map((row) => row.map((v) => Math.round(v * 100) / 100)),
      min: out.durationMatrixMin.map((row) => row.map((v) => Math.round(v * 10) / 10)),
    };
    const start = text.indexOf(`  ${preset.key}: {`);
    const at = text.indexOf('    roadTable:', start);
    const end = text.indexOf('\n', at);
    if (start < 0 || at < 0 || end < 0) throw new Error(`${preset.key}: roadTable line not found`);
    text = `${text.slice(0, at)}    roadTable: ${JSON.stringify(table)},${text.slice(end)}`;
    console.log(`${preset.key}: ${points.length} x ${points.length} ${out.provider} table embedded`);
  }
  await writeFile(FILE, text, 'utf8');
  console.log('done: run npm run build to refresh web/quboforge.bundle.js');
}

main().catch((err) => {
  console.error(err.message || err);
  process.exitCode = 1;
});
