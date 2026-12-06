// SPDX-License-Identifier: Apache-2.0
// Zero-dependency bundler for the web lab.
//
//   node scripts/build-bundle.mjs           writes web/quboforge.bundle.js
//   node scripts/build-bundle.mjs --check   exits with code 1 if the file is stale
//
// Browsers refuse to load <script type="module"> imports from file:// URLs, so a
// double-clicked web/index.html could not reach src/*.mjs. This script packs the
// ES modules (src/**, web/i18n.js, web/app.js) into one classic IIFE script that
// works both from http:// and from file://. It understands exactly the module
// syntax used in this repository:
//   import { a, b as c } from './x.mjs';      import * as ns from './x.mjs';
//   export function / const / let / class name ...
//   export * from './x.mjs';   export * as ns from './x.mjs';
//   export { a, b as c } from './x.mjs';      export { a, b as c };
// Anything else (default exports, dynamic import, import.meta) is rejected.
// The library is also exposed as the global `QuboForge`.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ENTRY = 'web/app.js';
export const LIBRARY = 'src/index.mjs';
export const OUTPUT = 'web/quboforge.bundle.js';

const IDENT = '[A-Za-z_$][\\w$]*';
const IMPORT_RE = /^import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"];?[ \t]*$/gm;
const EXPORT_FROM_RE = /^export\s+(\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^}]*\})\s+from\s+['"]([^'"]+)['"];?[ \t]*$/gm;
const EXPORT_LIST_RE = /^export\s+\{([^}]*)\};?[ \t]*$/gm;
const EXPORT_DECL_RE = /^export\s+(async\s+function\*?|function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm;

function resolveId(from, spec) {
  if (!spec.startsWith('.')) throw new Error(`${from}: only relative imports can be bundled ("${spec}")`);
  return path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
}

function specifiers(list, from) {
  return list
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = new RegExp(`^(${IDENT})(?:\\s+as\\s+(${IDENT}))?$`).exec(s);
      if (!m) throw new Error(`${from}: cannot bundle specifier "${s}"`);
      return { imported: m[1], local: m[2] || m[1] };
    });
}

/** Rewrite one ES module into the body of a CommonJS-like factory. */
export function transformModule(id, source) {
  if (/\bimport\s*\(/.test(source.replace(/\/\/[^\n]*/g, ''))) throw new Error(`${id}: dynamic import() cannot be bundled`);
  if (/\bimport\.meta\b/.test(source)) throw new Error(`${id}: import.meta cannot be bundled`);
  if (/^export\s+default\b/m.test(source)) throw new Error(`${id}: default exports cannot be bundled`);
  const deps = [];
  const exported = [];
  let code = source.replace(IMPORT_RE, (_, clause, spec) => {
    const dep = resolveId(id, spec);
    deps.push(dep);
    const c = clause.trim();
    let m;
    if ((m = new RegExp(`^\\*\\s+as\\s+(${IDENT})$`).exec(c))) return `const ${m[1]} = __require(${JSON.stringify(dep)});`;
    if ((m = /^\{([\s\S]*)\}$/.exec(c))) {
      const parts = specifiers(m[1], id).map((s) => (s.imported === s.local ? s.local : `${s.imported}: ${s.local}`));
      return `const { ${parts.join(', ')} } = __require(${JSON.stringify(dep)});`;
    }
    throw new Error(`${id}: unsupported import clause "${c}"`);
  });
  code = code.replace(EXPORT_FROM_RE, (_, clause, spec) => {
    const dep = resolveId(id, spec);
    deps.push(dep);
    const c = clause.trim();
    if (c === '*') return `__exportStar(__exports, __require(${JSON.stringify(dep)}));`;
    let m;
    if ((m = new RegExp(`^\\*\\s+as\\s+(${IDENT})$`).exec(c))) return `__exports.${m[1]} = __require(${JSON.stringify(dep)});`;
    const list = specifiers(c.slice(1, -1), id);
    return `{ const __m = __require(${JSON.stringify(dep)}); ${list.map((s) => `__exports.${s.local} = __m.${s.imported};`).join(' ')} }`;
  });
  code = code.replace(EXPORT_LIST_RE, (_, list) => {
    for (const s of specifiers(list, id)) exported.push({ name: s.local, value: s.imported });
    return '';
  });
  code = code.replace(EXPORT_DECL_RE, (_, kind, name) => {
    exported.push({ name, value: name });
    return `${kind} ${name}`;
  });
  if (/^export\b/m.test(code)) throw new Error(`${id}: unsupported export statement`);
  if (/^import\b/m.test(code)) throw new Error(`${id}: unsupported import statement`);
  const tail = exported.map((e) => `__exports.${e.name} = ${e.value};`).join('\n');
  return { code: `${code.replace(/\s+$/, '')}\n${tail}\n`, deps };
}

async function collect(entry) {
  const order = [];
  const modules = new Map();
  const visit = async (id, stack) => {
    if (modules.has(id)) return;
    if (stack.includes(id)) throw new Error(`circular import: ${[...stack, id].join(' -> ')}`);
    const source = (await readFile(path.join(ROOT, ...id.split('/')), 'utf8')).replace(/\r\n/g, '\n');
    const out = transformModule(id, source);
    for (const dep of out.deps) await visit(dep, [...stack, id]);
    modules.set(id, out);
    order.push(id);
  };
  await visit(entry, []);
  return order.map((id) => ({ id, ...modules.get(id) }));
}

/** Build the bundle text (pure function of the sources). */
export async function buildBundle() {
  const list = await collect(ENTRY);
  if (!list.some((m) => m.id === LIBRARY)) throw new Error(`${ENTRY} does not import ${LIBRARY}`);
  const parts = [];
  parts.push('/* SPDX-License-Identifier: Apache-2.0 */');
  parts.push('/* quboforge web bundle: generated by scripts/build-bundle.mjs from src/, web/i18n.js and web/app.js. Do not edit by hand. */');
  parts.push('(function () {');
  parts.push("'use strict';");
  parts.push('var __factories = {};');
  parts.push('var __cache = {};');
  const heron = JSON.parse(await readFile(path.join(ROOT, 'benchmarks/ibm-heron-r2-2026-12-06/quboforge_ibm_heron_r2_results.json'), 'utf8'));
  heron.utilityScaleAndZne = JSON.parse(await readFile(path.join(ROOT, 'benchmarks/ibm-heron-r2-2026-12-06/quboforge_utility_scale_zne_results.json'), 'utf8'));
  parts.push(`globalThis.QUBOFORGE_HERON = ${JSON.stringify(heron)};`);
  parts.push('function __require(id) {');
  parts.push('  if (__cache[id]) return __cache[id];');
  parts.push('  var factory = __factories[id];');
  parts.push("  if (!factory) throw new Error('quboforge bundle: unknown module ' + id);");
  parts.push('  var exports = {};');
  parts.push('  __cache[id] = exports;');
  parts.push('  factory(exports, __require);');
  parts.push('  return exports;');
  parts.push('}');
  parts.push('function __exportStar(target, source) {');
  parts.push("  for (var key in source) if (key !== 'default' && !Object.prototype.hasOwnProperty.call(target, key)) target[key] = source[key];");
  parts.push('}');
  for (const m of list) {
    parts.push('');
    parts.push(`// ---- ${m.id}`);
    parts.push(`__factories[${JSON.stringify(m.id)}] = function (__exports, __require) {`);
    parts.push(m.code.replace(/\n$/, ''));
    parts.push('};');
  }
  parts.push('');
  parts.push(`var __lib = __require(${JSON.stringify(LIBRARY)});`);
  parts.push("var __global = typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this;");
  parts.push('__global.QuboForge = __lib;');
  parts.push(`if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.getElementById('main')) __require(${JSON.stringify(ENTRY)});`);
  parts.push('})();');
  return parts.join('\n') + '\n';
}

async function main() {
  const text = await buildBundle();
  const target = path.join(ROOT, ...OUTPUT.split('/'));
  if (process.argv.includes('--check')) {
    let current = '';
    try {
      current = await readFile(target, 'utf8');
    } catch {
      /* missing file counts as stale */
    }
    if (current !== text) {
      console.error(`${OUTPUT} is stale: run node scripts/build-bundle.mjs`);
      process.exitCode = 1;
      return;
    }
    console.log(`${OUTPUT} is up to date`);
    return;
  }
  await writeFile(target, text, 'utf8');
  console.log(`wrote ${OUTPUT} (${(text.length / 1024).toFixed(1)} KiB)`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exitCode = 1;
  });
}
