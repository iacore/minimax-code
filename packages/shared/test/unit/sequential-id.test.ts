import { describe, expect, it } from 'vitest';
import {
  parseSequentialId,
  sequentialHex32,
  sequentialId,
  sequentialUuid,
} from '../../src/sequential-id.js';

const UUID_V4_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('sequential ids', () => {
  it('sequentialId is the UTC minute, /id= and a monotonic counter', () => {
    const first = sequentialId();
    const second = sequentialId();
    expect(first).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z\/id=\d+$/);
    const n1 = Number(first.split('/id=')[1]);
    const n2 = Number(second.split('/id=')[1]);
    expect(n2).toBe(n1 + 1);
  });

  it('sequentialId appends key=value metadata', () => {
    const id = sequentialId({ role: 'tool', note: 'a b' });
    expect(id).toMatch(/&role=tool&note=a%20b$/);
    expect(parseSequentialId(id)?.params).toEqual({ role: 'tool', note: 'a b' });
  });

  it.each([
    ['/id=0', 0, {}],
    ['id=0', 0, {}],
    ['0', 0, {}],
    ['/id=7', 7, {}],
    ['/id=3&foo=bar', 3, { foo: 'bar' }],
    ['2026-12-26T21:08Z/id=0', 0, {}],
    ['2026-12-26T21:08Z/id=3&role=tool', 3, { role: 'tool' }],
  ])('parseSequentialId reads %s', (text, id, params) => {
    expect(parseSequentialId(text)).toEqual({ id, params });
  });

  it.each(['', 'abc', '/id=', 'mvs_abc', '2026-12-26T21:08Z/id=x'])(
    'parseSequentialId rejects %j',
    (text) => {
      expect(parseSequentialId(text)).toBeUndefined();
    },
  );

  it('sequentialUuid is a unique v4-shaped uuid', () => {
    const a = sequentialUuid();
    const b = sequentialUuid();
    expect(a).toMatch(UUID_V4_SHAPE);
    expect(b).toMatch(UUID_V4_SHAPE);
    expect(a).not.toBe(b);
  });

  it('sequentialHex32 is 32 hex characters and unique', () => {
    const a = sequentialHex32();
    const b = sequentialHex32();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(b).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });
});
