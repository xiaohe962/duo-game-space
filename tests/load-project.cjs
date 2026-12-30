const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const seen = new Map();
function load(name) {
  if (name.startsWith('@/')) name = 'src/' + name.slice(2);
  if (name === 'src/lib/supabase/client') return { isSupabaseConfigured: false };
  let file = path.resolve(root, name);
  if (!path.extname(file)) file += '.ts';
  if (seen.has(file)) return seen.get(file);
  assert(file.startsWith(root + path.sep));
  const source = fs.readFileSync(file,'utf8');
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
  }}).outputText;
  const exports = {};
  seen.set(file, exports);
  new Function('exports','require',js)(exports, dep =>
    load(dep.startsWith('@/') ? dep : path.resolve(path.dirname(file),dep)));
  return exports;
}
module.exports = load;
