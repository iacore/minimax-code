#!/usr/bin/env node
// Verify that every prompt template is well-formed XHTML: only standard HTML
// elements, custom elements denoted by an `is="name"` attribute, balanced tags,
// quoted attributes, and explicit self-closing void elements.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = new URL('../packages', import.meta.url).pathname
const VOID = new Set([
  'area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr',
])
const HTML = new Set([
  'html','head','body','title','meta','link','script','style','base','div','span','p','a','b','i','u','em','strong','small','sub','sup','br','hr','img','picture','source','video','audio','track','map','area','ul','ol','li','dl','dt','dd','table','caption','colgroup','col','thead','tbody','tfoot','tr','td','th','pre','code','samp','kbd','var','output','input','textarea','button','select','optgroup','option','form','label','fieldset','legend','dialog','menu','nav','header','footer','main','article','section','aside','h1','h2','h3','h4','h5','h6','blockquote','q','cite','time','data','mark','abbr','address','template','slot','canvas','svg','math','iframe','object','embed','param','progress','meter','ruby','rt','rp','wbr','del','ins','bdi','bdo','s','details','summary','figure','figcaption',
])
const files = []
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      walk(p)
    } else if (entry.name.endsWith('.hbs')) files.push(p)
  }
}
walk(root)

function stripNonMarkup(text) {
  let s = text.replace(/\{\{!--[\s\S]*?--\}\}/g, '')
  // Drop fenced code blocks and inline code spans: examples/placeholders there are prose.
  s = s.replace(/^\s*```[\s\S]*?^\s*```[^\n]*$/gm, '')
  // An inline triple-backtick mention must not shift single-backtick pairing.
  s = s.replace(/```/g, '')
  s = s.replace(/`[^`\n]*`/g, '')
  s = s.replace(/<!--[\s\S]*?-->/g, '')
  s = s.replace(/\{\{\{?[\s\S]*?\}\}\}?/g, 'x')
  return s
}

const errors = []
for (const file of files) {
  const rel = relative(root, file)
  const source = readFileSync(file, 'utf8')
  const text = stripNonMarkup(source)
  const stack = []
  const tagRe = /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^<>]*?)?)\s*(\/?)>/g
  let match
  while ((match = tagRe.exec(text))) {
    const closing = match[1] === '/'
    const name = match[2].toLowerCase()
    const attrText = match[3] ?? ''
    const selfClosing = match[4] === '/'
    const line = text.slice(0, match.index).split('\n').length
    if (!HTML.has(name)) {
      errors.push(`${rel}:${line}: custom element <${match[2]}> must be a standard HTML tag with is="${match[2]}"`)
      continue
    }
    if (!closing) {
      const attrRe = /([^\s=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g
      let attr
      while ((attr = attrRe.exec(attrText))) {
        const attrName = attr[1]
        const value = attr[2]
        if (value === undefined) {
          errors.push(`${rel}:${line}: attribute ${attrName} on <${name}> has no quoted value`)
        } else if (!/^"[^"]*"$/.test(value) && !/^'[^']*'$/.test(value)) {
          errors.push(`${rel}:${line}: attribute ${attrName} on <${name}> must be quoted`)
        }
        if (attrName.toLowerCase() === 'is') {
          const custom = value?.replace(/^["']|["']$/g, '') ?? ''
          if (!/^[a-z][a-z0-9-]*$/.test(custom)) {
            errors.push(`${rel}:${line}: is attribute on <${name}> must be a custom element name`)
          }
        }
      }
    }
    if (VOID.has(name)) {
      if (closing) errors.push(`${rel}:${line}: void element </${name}> has no closing tag`)
      else if (!selfClosing) errors.push(`${rel}:${line}: void element <${name}> must be self-closed (<${name} ... />)`)
      continue
    }
    if (selfClosing) continue
    if (closing) {
      const open = stack.pop()
      if (!open) errors.push(`${rel}:${line}: closing </${name}> has no open tag`)
      else if (open.name !== name) errors.push(`${rel}:${line}: closing </${name}> does not match <${open.name}> opened at line ${open.line}`)
    } else {
      stack.push({ name, line })
    }
  }
  for (const open of stack) {
    errors.push(`${rel}:${open.line}: <${open.name}> is never closed`)
  }
}

if (errors.length > 0) {
  console.error(errors.join('\n'))
  console.error(`check:xhtml: ${errors.length} error(s) in ${files.length} template(s)`)
  process.exit(1)
}
console.log(`check:xhtml: ${files.length} template(s) are well-formed XHTML`)

