/**
 * Process-local identifier: the UTC minute plus a monotonic `/id=<n>` counter,
 * e.g. `2026-12-26T21:08Z/id=0`. The counter never resets.
 *
 * Extra `key=value` metadata may follow the id as query parameters:
 * `2026-12-26T21:08Z/id=3&role=tool`.
 */
let sequence = 0;

export function sequentialId(metadata?: Readonly<Record<string, string | number>>): string {
  const minute = new Date().toISOString().slice(0, 16);
  const extra = metadata
    ? Object.entries(metadata)
        .map(([key, value]) => `&${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
        .join('')
    : '';
  return `${minute}Z/id=${sequence++}${extra}`;
}

export interface ParsedSequentialId {
  /** The sequence number of the id. */
  id: number;
  /** Extra `key=value` metadata, in the order written. */
  params: Readonly<Record<string, string>>;
}

/**
 * Reads an identifier written as `/id=0`, `id=0`, `0`, `/id0`, the full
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
