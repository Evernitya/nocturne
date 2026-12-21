// 极简 ESM 打包：把项目内模块打成一个 Worker 单文件（零依赖）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function modId(abs) {
  return path.relative(ROOT, abs).replace(/\\/g, '/').replace(/\.mjs$/, '').replace(/[^a-zA-Z0-9]/g, '_');
}

function parseImports(code) {
  const deps = [];
  const externals = new Set();
  let rest = code.replace(/import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"];?/g, (m, clause, spec) => {
    clause = clause.trim();
    if (!spec.startsWith('.')) {
      externals.add(m.trim().endsWith(';') ? m.trim() : `${m.trim()};`);
      return '';
    }
    const abs = path.resolve(path.dirname(currentFile), spec);
    if (clause.startsWith('* as ')) {
      deps.push({ abs, kind: 'namespace', name: clause.slice(5).trim() });
    } else {
      const inner = clause.replace(/^\{|\}$/g, '');
      const items = inner
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => s.replace(/\s+as\s+/, ': '));
      deps.push({ abs, kind: 'named', items });
    }
    return '';
  });
  return { deps, rest, externals };
}

let currentFile = '';
const modules = new Map();
const externals = new Set();

function load(abs) {
  if (modules.has(abs)) return abs;
  currentFile = abs;
  const raw = fs.readFileSync(abs, 'utf8');
  const { deps, rest, externals: ext } = parseImports(raw);
  for (const e of ext) externals.add(e);
  const exports = new Set();
  let code = rest;
  code = code.replace(/export\s+(async\s+)?function\s+([A-Za-z0-9_$]+)/g, (m, a, name) => {
    exports.add(name);
    return `${a || ''}function ${name}`;
  });
  code = code.replace(/export\s+const\s+([A-Za-z0-9_$]+)/g, (m, name) => {
    exports.add(name);
    return `const ${name}`;
  });
  code = code.replace(/export\s+class\s+([A-Za-z0-9_$]+)/g, (m, name) => {
    exports.add(name);
    return `class ${name}`;
  });
  const isEntry = path.basename(abs) === entryName;
  const depsResolved = deps.map((d) => ({ ...d, id: modId(d.abs) }));
  modules.set(abs, { abs, id: modId(abs), code, exports, deps: depsResolved, isEntry });
  for (const d of depsResolved) load(d.abs);
  return abs;
}

let entryName = '';
const [entryRel, outRel] = process.argv.slice(2);
entryName = path.basename(entryRel);
const entryAbs = path.resolve(ROOT, entryRel);
load(entryAbs);

const parts = [];
for (const e of externals) parts.push(e);
parts.push('');

for (const [abs, m] of modules) {
  if (m.isEntry) continue;
  const imports = m.deps
    .map((d) => (d.kind === 'namespace' ? `  const ${d.name} = __init_${d.id}();` : `  const { ${d.items.join(', ')} } = __init_${d.id}();`))
    .join('\n');
  const body = m.code
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
  parts.push(`let __mod_${m.id};\nfunction __init_${m.id}() {\n  if (__mod_${m.id}) return __mod_${m.id};\n  __mod_${m.id} = {};\n${imports}\n${body}\n  return (__mod_${m.id} = { ${[...m.exports].join(', ')} });\n}\n`);
}

const entry = modules.get(entryAbs);
const entryImports = entry.deps
  .map((d) => (d.kind === 'namespace' ? `const ${d.name} = __init_${d.id}();` : `const { ${d.items.join(', ')} } = __init_${d.id}();`))
  .join('\n');
parts.push(`${entryImports}\n${entry.code}`);

fs.mkdirSync(path.dirname(path.resolve(ROOT, outRel)), { recursive: true });
fs.writeFileSync(path.resolve(ROOT, outRel), parts.join('\n'));
console.log(`built ${outRel} (${fs.statSync(path.resolve(ROOT, outRel)).size} bytes, ${modules.size} modules)`);
