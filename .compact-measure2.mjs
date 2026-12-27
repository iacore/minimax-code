import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const ts = require('typescript');

function tokens(sf, text) {
  const out = [];
  const visit = (node) => {
    if (ts.isJSDoc(node)) return;
    const children = node.getChildren(sf);
    if (children.length === 0) {
      const s = node.getStart(sf), e = node.getEnd();
      out.push({ start: s, end: e, text: text.slice(s, e) });
      return;
    }
    for (const c of children) visit(c);
  };
  visit(sf);
  return out;
}
const wordChar = (c) => /[A-Za-z0-9_$]/.test(c);
const NL = String.fromCharCode(10);
function compact(file, text) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const toks = tokens(sf, text);
  let out = '';
  if (text.startsWith('#!')) out = text.slice(0, text.indexOf(NL)) + NL;
  let prev = null;
  for (const t of toks) {
    if (prev) {
      const gap = text.slice(prev.end, t.start);
      if (gap.includes(NL)) out += NL;
      else {
        const a = prev.text.at(-1) ?? '';
        const b = t.text[0] ?? '';
        const needSpace = (wordChar(a) && wordChar(b)) || (a === '/' && (b === '/' || b === '*')) || (a === '+' && b === '+') || (a === '-' && b === '-') || (a === '<' && b === '=') || (a === '>' && b === '=') || (a === '=' && b === '>') || (a === '!' && b === '=') || (a === '=' && b === '=') || (wordChar(a) && (b === '/' || b === '*'));
        if (needSpace) out += ' ';
      }
    }
    out += t.text;
    prev = t;
  }
  return out;
}
const root = process.argv[2] ?? '/home/user/cairn/mcode/packages';
let before = 0, after = 0, files = 0, bad = 0;
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (['test', 'tests', '__tests__', 'node_modules', 'dist'].includes(entry)) continue;
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) { walk(p); continue; }
    if (!p.endsWith('.ts') || p.endsWith('.d.ts') || p.endsWith('.test.ts')) continue;
    const text = readFileSync(p, 'utf8');
    const out = compact(p, text);
    const sf2 = ts.createSourceFile(p, out, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    if (sf2.parseDiagnostics && sf2.parseDiagnostics.length) { bad++; if (bad <= 8) console.log('DIAG', p, sf2.parseDiagnostics[0].messageText); }
    const w1 = text.split(/\s+/).filter(Boolean).length;
    const w2 = out.split(/\s+/).filter(Boolean).length;
    before += w1; after += w2; files++;
  }
}
walk(root);
console.log('files', files, 'before', before, 'after', after, 'reduction', ((1 - after / before) * 100).toFixed(1) + '%', 'bad', bad);
