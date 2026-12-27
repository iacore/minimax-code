import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const file = process.argv[2];
const text = readFileSync(file, 'utf8');
const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const toks = [];
const visit = (node) => {
  const children = node.getChildren(sf);
  if (children.length === 0) {
    const s = node.getStart(sf), e = node.getEnd();
    toks.push({ start: s, end: e, text: text.slice(s, e) });
    return;
  }
  for (const c of children) visit(c);
};
visit(sf);
const wordChar = (c) => /[A-Za-z0-9_$]/.test(c);
const NL = String.fromCharCode(10);
let out = '';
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
const sf2 = ts.createSourceFile(file, out, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
for (const d of (sf2.parseDiagnostics ?? []).slice(0, 5)) {
  const pos = d.start ?? 0;
  console.log('DIAG', d.messageText, 'at', JSON.stringify(out.slice(Math.max(0, pos - 120), pos + 120)));
}
