/**
 * Process-local identifiers derived from one monotonic counter — no randomness.
 *
 * - `sequentialId()` — the agent-facing form `2026-12-26T21:08Z/id=0`: the UTC
 *   minute, `/id=`, and the counter, optionally followed by `&key=value`
 *   metadata. Only for ids an agent commonly sees (tool-call, message and
 *   turn ids); never put it in a file path.
 * - `sequentialUuid()` — the same counter shaped as a v4-style UUID, for ids
 *   that live in files, paths or formats other programs read.
 * - `sequentialHex32()` — 32 hex characters for `mvs_` Session ids, whose
 *   stored shape (`mvs_` + 32 hex) other readers depend on.
 */
let sequence = 0;

function nextCount(): number {
  const count = sequence;
  sequence += 1;
  return count;
}

export function sequentialId(metadata?: Readonly<Record<string, string | number>>): string {
  const minute = new Date().toISOString().slice(0, 16);
  const extra = metadata
    ? Object.entries(metadata)
        .map(([key, value]) => `&${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
        .join('')
    : '';
  return `${minute}Z/id=${nextCount()}${extra}`;
}

export function sequentialUuid(): string {
  // 12 hex of epoch ms, 12 of the counter and 8 of the pid (when available),
  // laid out as a version-4/variant-8 UUID that UUID-shape validators accept.
  const time = Date.now().toString(16).padStart(12, '0');
  const count = nextCount().toString(16).padStart(12, '0');
  const tail =
    typeof process !== 'undefined' && typeof process.pid === 'number'
      ? process.pid.toString(16).padStart(8, '0')
      : '00000000';
  const hex = `${time}${count}${tail}`;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function sequentialHex32(): string {
  const time = Date.now().toString(16).padStart(12, '0');
  const count = nextCount().toString(16).padStart(8, '0').slice(-8);
  return `${time}${count}`.slice(0, 32).padEnd(32, '0');
}

export interface ParsedSequentialId {
  /** The sequence number of the id. */
  id: number;
  /** Extra `key=value` metadata, in the order written. */
  params: Readonly<Record<string, string>>;
}

/**
 * Reads an agent-facing id written as `/id=0`, `id=0`, `0`, the full
 * `2026-12-26T21:08Z/id=0`, or any of those with extra `&key=value` metadata.
 * Returns the sequence number and metadata, else undefined.
 */
export function parseSequentialId(value: string): ParsedSequentialId | undefined {
  const text = value.trim();
  const full = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z\/id=?(\d+)(?:[&?](.*))?$/.exec(text);
  const short = full ? undefined : /^(?:\/)?(?:id=|id)?(\d+)(?:[&?](.*))?$/.exec(text);
  const match = full ?? short;
  if (!match) return undefined;
  const raw = match[2] ?? '';
  const params: Record<string, string> = {};
  for (const pair of raw.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq > 0) params[pair.slice(0, eq)] = decodeURIComponent(pair.slice(eq + 1));
  }
  return { id: Number(match[1]), params };
}
