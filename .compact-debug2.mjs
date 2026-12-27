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
    toks.push({ kind: ts.SyntaxKind[node.kind], start: s, end: e, text: text.slice(s, e) });
    return;
  }
  for (const c of children) visit(c);
};
visit(sf);
for (const t of toks.slice(0, 25)) console.log(JSON.stringify(t.kind), t.start, t.end, JSON.stringify(t.text.slice(0, 80)));
