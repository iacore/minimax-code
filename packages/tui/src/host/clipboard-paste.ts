import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { MINIMAX_CODE_PASTED_TEXT_ATTACHMENT_THRESHOLD } from '../application/attachment-policy.js';

/** What one clipboard read offers, in paste preference order: image, HTML, plain text. */
export type TuiClipboardPasteContent =
  | { readonly kind: 'image'; readonly mimeType: string; readonly data: Uint8Array }
  | { readonly kind: 'html'; readonly html: string }
  | { readonly kind: 'text'; readonly text: string };

export interface TuiKittyClipboardReadResult {
  readonly mimeType: string;
  readonly data: Uint8Array;
}

export type TuiKittyClipboardReader = (
  mimeTypes: readonly string[],
  options?: { readonly password?: string; readonly primary?: boolean },
) => Promise<readonly TuiKittyClipboardReadResult[]>;

export type TuiClipboardCommandExecutor = (
  file: string,
  args: readonly string[],
) => Promise<{ readonly stdout: Buffer | string }>;

export interface ReadTuiClipboardPasteOptions {
  /** KiTTY / kitty OSC 5522 clipboard reader; tried before the X clipboard. */
  readonly readKittyClipboard?: TuiKittyClipboardReader;
  readonly executeFile?: TuiClipboardCommandExecutor;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  /** Plain-text fallback when no X clipboard command is available. */
  readonly readFallbackText?: () => Promise<string | null>;
}

const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
const HTML_MIME_TYPES = ['text/html'] as const;
const TEXT_MIME_TYPES = [
  'text/plain;charset=utf-8',
  'text/plain',
  'UTF8_STRING',
  'STRING',
] as const;
const ALL_REQUESTED_MIME_TYPES = [...IMAGE_MIME_TYPES, ...HTML_MIME_TYPES, ...TEXT_MIME_TYPES];

function preferredResult(
  results: readonly TuiKittyClipboardReadResult[],
): TuiClipboardPasteContent | undefined {
  for (const mimeType of IMAGE_MIME_TYPES) {
    const image = results.find((result) => normalizeMime(result.mimeType) === mimeType);
    if (image) return { kind: 'image', mimeType, data: image.data };
  }
  const html = results.find((result) => normalizeMime(result.mimeType).startsWith('text/html'));
  if (html) return { kind: 'html', html: new TextDecoder().decode(html.data) };
  const text = results.find((result) => {
    const normalized = normalizeMime(result.mimeType);
    return normalized.startsWith('text/plain') || normalized === 'utf8_string' || normalized === 'string';
  });
  if (text) return { kind: 'text', text: new TextDecoder().decode(text.data) };
  return undefined;
}

function normalizeMime(mimeType: string): string {
  return mimeType.trim().toLowerCase();
}

async function defaultExecuteFile(file: string, args: readonly string[]) {
  return await new Promise<{ stdout: Buffer }>((resolve, reject) => {
    execFile(
      file,
      [...args],
      { encoding: 'buffer', maxBuffer: 50 * 1024 * 1024 },
      (error, stdout) => {
        if (error) reject(error);
        else resolve({ stdout });
      },
    );
  });
}

/**
 * Reads the clipboard in preference order [image, text/html, plain text].
 * KiTTY's OSC 5522 protocol is tried first; the X clipboard selection is the fallback.
 */
export async function readTuiClipboardPaste(
  options: ReadTuiClipboardPasteOptions = {},
): Promise<TuiClipboardPasteContent | undefined> {
  if (options.readKittyClipboard) {
    try {
      const results = await options.readKittyClipboard(ALL_REQUESTED_MIME_TYPES);
      const selected = preferredResult(results);
      if (selected) return selected;
    } catch {
      // A terminal without KiTTY clipboard support falls back to the X selection.
    }
  }
  const platform = options.platform ?? process.platform;
  const execute = options.executeFile ?? defaultExecuteFile;
  if (platform !== 'win32' && platform !== 'darwin') {
    const x = await readXClipboardSelection(execute);
    if (x) return x;
  }
  const fallback = await options.readFallbackText?.().catch(() => null);
  return fallback ? { kind: 'text', text: fallback } : undefined;
}

async function readXClipboardSelection(
  execute: TuiClipboardCommandExecutor,
): Promise<TuiClipboardPasteContent | undefined> {
  let targets: string[];
  try {
    const listed = await execute('xclip', ['-selection', 'clipboard', '-t', 'TARGETS', '-o']);
    targets = bufferText(listed.stdout)
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return undefined;
  }
  const normalized = new Map(targets.map((target) => [normalizeMime(target), target]));
  for (const mimeType of IMAGE_MIME_TYPES) {
    const target = normalized.get(mimeType);
    if (!target) continue;
    const data = await readXTarget(execute, target);
    if (data) { const bytes = toBytes(data); if (bytes.byteLength > 0) return { kind: 'image', mimeType, data: bytes }; }
  }
  const htmlTarget = targets.find((target) => normalizeMime(target).startsWith('text/html'));
  if (htmlTarget) {
    const html = await readXTarget(execute, htmlTarget);
    if (html) return { kind: 'html', html: bufferText(html) };
  }
  for (const mimeType of TEXT_MIME_TYPES) {
    const target = normalized.get(mimeType.toLowerCase());
    if (!target) continue;
    const text = await readXTarget(execute, target);
    if (text) return { kind: 'text', text: bufferText(text) };
  }
  return undefined;
}

async function readXTarget(
  execute: TuiClipboardCommandExecutor,
  target: string,
): Promise<Buffer | string | undefined> {
  try {
    const result = await execute('xclip', ['-selection', 'clipboard', '-t', target, '-o']);
    return result.stdout;
  } catch {
    return undefined;
  }
}

function bufferText(value: Buffer | string): string {
  return typeof value === 'string' ? value : value.toString('utf8');
}

function toBytes(value: Buffer | string): Uint8Array {
  return typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
}

function imageExtension(mimeType: string): string {
  switch (normalizeMime(mimeType)) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    default:
      return 'bin';
  }
}

/**
 * Saves a multi-line paste (or an image) verbatim under
 * the attachments directory and returns its `@` reference.
 */
export async function saveTuiClipboardPasteFile(
  content: TuiClipboardPasteContent,
  options: {
    readonly dataDir?: string;
    readonly now?: () => number;
  } = {},
): Promise<{ readonly filePath: string; readonly displayPath: string }> {
  const base = options.dataDir ?? join(homedir(), '.minimax');
  const directory = join(base, 'attachments');
  await mkdir(directory, { recursive: true });
  const extension =
    content.kind === 'image' ? imageExtension(content.mimeType) : content.kind === 'html' ? 'md' : 'txt';
  const fileName = `${(options.now ?? Date.now)()}.${extension}`;
  const filePath = join(directory, fileName);
  const data =
    content.kind === 'image'
      ? content.data
      : content.kind === 'html'
        ? htmlToGfm(content.html)
        : content.text;
  await writeFile(filePath, data, { mode: 0o600 });
  return { filePath, displayPath: `~/.minimax/attachments/${fileName}` };
}

/**
 * What Ctrl+V inserts at the cursor: a one-line text paste verbatim (without
 * its trailing newline); otherwise the content is saved to an attachments file
 * and referenced with `@` + the attachments path.
 */
export async function clipboardPasteInsertion(
  content: TuiClipboardPasteContent,
  options: { readonly dataDir?: string; readonly now?: () => number } = {},
): Promise<string> {
  if (content.kind === 'text') {
    const oneLine = stripOneTrailingNewline(content.text);
    if (!/[\r\n]/u.test(oneLine)) return oneLine;
  } else if (content.kind === 'html') {
    // Converted Markdown short enough for the draft inserts inline, newlines
    // and all (two links selected on separate lines paste on two lines); only
    // a long conversion becomes a `pasted-text.txt` attachment.
    const gfm = stripOneTrailingNewline(htmlToGfm(content.html));
    if (gfm.length < MINIMAX_CODE_PASTED_TEXT_ATTACHMENT_THRESHOLD) return gfm;
  }
  const saved = await saveTuiClipboardPasteFile(content, options);
  return `@${saved.displayPath} `;
}

function stripOneTrailingNewline(text: string): string {
  return text.replace(/\r?\n$/u, '');
}

/** Converts clipboard HTML to GitHub Flavored Markdown. */
export function htmlToGfm(html: string): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/gu, '')
    .replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, '');
  const tokens = cleaned.match(/<[^>]+>|[^<]+/gu) ?? [];
  const out: string[] = [];
  const lists: Array<{ ordered: boolean; counter: number }> = [];
  const links: Array<{ href: string }> = [];
  let pre = false;

  const push = (text: string) => out.push(text);
  const breakBlock = () => {
    if (out.length > 0 && !out.join('').endsWith('\n\n')) {
      const current = out.join('');
      if (!current.endsWith('\n')) push('\n\n');
      else push('\n');
    }
  };
  const decode = decodeHtmlEntities;

  for (const token of tokens) {
    if (!token.startsWith('<')) {
      const text = decode(token);
      if (pre) push(text);
      else {
        // A whitespace run that had a line break in the source keeps that
        // break: two links the clipboard separated by a newline paste as two
        // lines, not one line joined with a space. Horizontal whitespace
        // still collapses to a single space.
        const collapsed = text.replace(/[ \t\r\n\f]+/gu, (run) => (/[\r\n]/u.test(run) ? '\n' : ' '));
        if (collapsed) push(collapsed);
      }
      continue;
    }
    if (/^<!|^<\?/u.test(token)) continue;
    const closing = token.startsWith('</');
    const selfClosing = token.endsWith('/>');
    const nameMatch = /^<\/?\s*([a-zA-Z][a-zA-Z0-9]*)/u.exec(token);
    if (!nameMatch) continue;
    const name = nameMatch[1]!.toLowerCase();
    const attrs = parseHtmlAttributes(token);

    if (name === 'br') {
      push(pre ? '\n' : '  \n');
      continue;
    }
    if (name === 'hr') {
      breakBlock();
      push('---\n\n');
      continue;
    }
    if (name === 'img') {
      const src = attrs.src ?? '';
      const alt = attrs.alt ?? '';
      if (src) push(`![${alt}](${src})`);
      continue;
    }
    if (name === 'a') {
      if (!closing) {
        links.push({ href: attrs.href ?? '' });
        if (attrs.href) push('[');
      } else {
        const link = links.pop();
        if (link?.href) push(`](${link.href})`);
      }
      continue;
    }
    if (name === 'pre') {
      if (!closing) {
        pre = true;
        breakBlock();
        push('```\n');
      } else {
        pre = false;
        if (!out.join('').endsWith('\n')) push('\n');
        push('```\n\n');
      }
      continue;
    }
    if (name === 'code') {
      if (pre) continue;
      push('`');
      continue;
    }
    if (name === 'strong' || name === 'b') {
      push('**');
      continue;
    }
    if (name === 'em' || name === 'i') {
      push('*');
      continue;
    }
    if (name === 'del' || name === 's' || name === 'strike') {
      push('~~');
      continue;
    }
    if (/^h[1-6]$/u.test(name)) {
      if (!closing) {
        breakBlock();
        push(`${'#'.repeat(Number(name[1]))} `);
      } else {
        push('\n\n');
      }
      continue;
    }
    if (name === 'blockquote') {
      if (!closing) breakBlock();
      else push('\n\n');
      continue;
    }
    if (name === 'ul' || name === 'ol') {
      if (!closing) {
        breakBlock();
        lists.push({ ordered: name === 'ol', counter: 0 });
      } else {
        lists.pop();
        push('\n');
        if (lists.length === 0) push('\n');
      }
      continue;
    }
    if (name === 'li') {
      if (!closing) {
        const list = lists.at(-1) ?? { ordered: false, counter: 0 };
        if (!out.join('').endsWith('\n')) push('\n');
        const indent = '  '.repeat(Math.max(0, lists.length - 1));
        if (list.ordered) {
          list.counter += 1;
          push(`${indent}${list.counter}. `);
        } else {
          push(`${indent}- `);
        }
      } else {
        push('\n');
      }
      continue;
    }
    if (name === 'tr') {
      if (closing) push('\n');
      continue;
    }
    if (name === 'td' || name === 'th') {
      if (closing) push(' | ');
      continue;
    }
    if (
      name === 'p' ||
      name === 'div' ||
      name === 'section' ||
      name === 'article' ||
      name === 'header' ||
      name === 'footer' ||
      name === 'main' ||
      name === 'table' ||
      name === 'thead' ||
      name === 'tbody'
    ) {
      if (!closing && !selfClosing) breakBlock();
      else if (closing) push('\n\n');
      continue;
    }
  }
  return out
    .join('')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

function parseHtmlAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const body = tag.replace(/^<\/?\s*[a-zA-Z][a-zA-Z0-9]*/u, '').replace(/\/?>$/u, '');
  const pattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;
  for (const match of body.matchAll(pattern)) {
    const key = match[1]!.toLowerCase();
    attrs[key] = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|nbsp|amp|lt|gt|quot|apos|#39);/gu, (entity, body) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    switch (body) {
      case 'nbsp':
        return ' ';
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
      case '#39':
        return "'";
      default:
        return entity;
    }
  });
}
