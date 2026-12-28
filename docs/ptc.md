# PTC syntax and the DSML token prohibition

PTC accepts three syntaxes for a `run_code` call emitted by the model
(parsing lives in `packages/agent-core/src/pi-turn-runner/ptc-blocks.civet`):

1. A fenced block with an optional `title` and `timeout_ms` on the fence line:

   ```ptc title="Query host name & current user"
   return await tools.bash({ command: "hostname; id" })
   ```

2. XHTML semantic markup: `<output is="ptc" title="...">program</output>`.
3. The DeepSeek DSML tool-call form:
   `<｜｜DSML｜｜ invoke name="run_code"><parameter name="code">…</parameter></｜｜DSML｜｜ invoke>`.

## DSML tokens MUST NOT appear inside PTC content

A PTC block (fenced, XHTML, or DSML form) MUST NOT contain the exact DSML
token sequences — `<｜｜DSML｜｜ calls>`, `<｜｜DSML｜｜ invoke …>`,
`<parameter name="…">` and their closing tags — in its body or attributes.

`api.deepseek.com` strips those tokens from the model's streamed output
before delivery. A block that contains them arrives corrupted or truncated,
so the parser never sees the intended text and the program silently changes
meaning. When a program must mention DSML-shaped text, build the string from
escaped or concatenated pieces instead of a literal token.

The parser itself still accepts DSML tokens as the *delimiters* of a
`run_code` call, because they document the wire format DeepSeek emits; the
prohibition applies to the content a block carries, not to the delimiters the
parser matches.
