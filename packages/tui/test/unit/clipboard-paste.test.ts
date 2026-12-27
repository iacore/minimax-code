import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  clipboardPasteInsertion,
  htmlToGfm,
  readTuiClipboardPaste,
  saveTuiClipboardPasteFile,
} from '../../src/host/clipboard-paste.js';

describe('clipboard paste', () => {
  it('prefers an image over HTML and plain text from KiTTY', async () => {
    const image = new Uint8Array([1, 2, 3]);
    const content = await readTuiClipboardPaste({
      readKittyClipboard: async () => [
        { mimeType: 'text/plain', data: new TextEncoder().encode('hi') },
        { mimeType: 'text/html', data: new TextEncoder().encode('<b>hi</b>') },
        { mimeType: 'image/png', data: image },
      ],
    });
    expect(content).toEqual({ kind: 'image', mimeType: 'image/png', data: image });
  });

  it('prefers HTML over plain text when there is no image', async () => {
    const content = await readTuiClipboardPaste({
      readKittyClipboard: async () => [
        { mimeType: 'text/plain', data: new TextEncoder().encode('hi') },
        { mimeType: 'text/html', data: new TextEncoder().encode('<strong>hi</strong>') },
      ],
    });
    expect(content).toEqual({ kind: 'html', html: '<strong>hi</strong>' });
  });

  it('falls back to the X clipboard selection when KiTTY has nothing', async () => {
    const content = await readTuiClipboardPaste({
      platform: 'linux',
      readKittyClipboard: async () => [],
      executeFile: async (file, args) => {
        expect(file).toBe('xclip');
        if (args.includes('TARGETS')) return { stdout: Buffer.from('TARGETS\nUTF8_STRING\ntext/plain\n') };
        return { stdout: Buffer.from('hello from X') };
      },
    });
    expect(content).toEqual({ kind: 'text', text: 'hello from X' });
  });

  it('inserts a one-line paste verbatim without the trailing newline', async () => {
    expect(await clipboardPasteInsertion({ kind: 'text', text: 'single line\n' })).toBe(
      'single line',
    );
  });

  it('writes multi-line text verbatim to an attachments file and inserts its @ path', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'mcode-paste-'));
    try {
      const text = 'first\nsecond\n';
      const insertion = await clipboardPasteInsertion(
        { kind: 'text', text },
        { dataDir, now: () => 1700000000000 },
      );
      expect(insertion).toBe('@~/.minimax/attachments/1700000000000.txt ');
      expect(await readFile(join(dataDir, 'attachments', '1700000000000.txt'), 'utf8')).toBe(text);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it('saves image bytes with their extension', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'mcode-paste-'));
    try {
      const saved = await saveTuiClipboardPasteFile(
        { kind: 'image', mimeType: 'image/png', data: new Uint8Array([9, 8, 7]) },
        { dataDir, now: () => 42 },
      );
      expect(saved.displayPath).toBe('~/.minimax/attachments/42.png');
      expect([...(await readFile(saved.filePath))]).toEqual([9, 8, 7]);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it('converts clipboard HTML to GFM', () => {
    expect(
      htmlToGfm(
        '<h2>Title</h2><p>Hello <strong>bold</strong> and <a href="https://example.test">link</a>.</p><ul><li>one</li><li>two</li></ul><ol><li>first</li></ol><pre>code\nline</pre>',
      ),
    ).toBe(
      '## Title\n\nHello **bold** and [link](https://example.test).\n\n- one\n- two\n\n1. first\n\n```\ncode\nline\n```',
    );
  });
});
