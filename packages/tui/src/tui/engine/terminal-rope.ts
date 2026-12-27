import { Atom, AtomRegistry } from 'effect/reactivity';

/** The CRLF separator between consecutive document rows, encoded once. */
const ROW_SEPARATOR = Buffer.from('\r\n', 'utf8');
/** Zero-length view: a consumed iovec slot stays in place, contributing no bytes. */
const EMPTY = Buffer.alloc(0);
const MAX_CACHED_LINES = 4096;

/**
 * A rope of terminal output chunks that IS the iovec array of one `writev(2)`.
 *
 * The backing `Buffer[]` is allocated once and grown by doubling; appending a
 * chunk writes a Buffer view into the next slot. `iovecs()` returns that same
 * array object, never a copy: the single writev syscall reads the slot list in
 * place. A short write (EAGAIN, partial tty buffer) calls `consume(n)`, which
 * zeroes finished slots and re-slices the head slot in place, so the next
 * writev sends the same array again with no list or byte copy.
 */
export class TerminalRope {
  private slots: Buffer[] = new Array<Buffer>(256).fill(EMPTY);
  private count = 0;
  private head = 0;
  private bytes = 0;

  constructor(private readonly lines?: TerminalLineCache) {}

  append(text: string): void {
    if (text.length === 0) return;
    this.appendView(Buffer.from(text, 'utf8'));
  }

  /** Append one document row, reusing the cached encoding of `line` when available. */
  appendRow(line: string, first: boolean): void {
    if (!first) this.appendView(ROW_SEPARATOR);
    const view = this.lines ? this.lines.buffer(line) : Buffer.from(line, 'utf8');
    this.appendView(view);
  }

  appendView(view: Buffer): void {
    if (view.length === 0) return;
    if (this.count === this.slots.length) {
      const old = this.slots.length;
      this.slots.length = old * 2;
      this.slots.fill(EMPTY, old);
    }
    this.slots[this.count++] = view;
    this.bytes += view.length;
  }

  /**
   * The live iovec array for writev: the same array object, trimmed to the
   * occupied slots by adjusting its length (no element copy).
   */
  iovecs(): Buffer[] {
    this.slots.length = this.count;
    return this.slots;
  }

  get byteLength(): number {
    return this.bytes;
  }

  get empty(): boolean {
    return this.bytes === 0;
  }

  /**
   * Account for `written` bytes accepted by the tty. Finished slots are set to
   * EMPTY in place and the partially written head slot is re-sliced as a view,
   * so `iovecs()` keeps addressing the same array for the next writev.
   */
  consume(written: number): void {
    let remaining = written;
    while (remaining > 0 && this.head < this.count) {
      const slot = this.slots[this.head]!;
      if (slot.length <= remaining) {
        remaining -= slot.length;
        this.slots[this.head] = EMPTY;
        this.head += 1;
      } else {
        this.slots[this.head] = slot.subarray(remaining);
        remaining = 0;
      }
    }
    this.bytes -= written;
  }

  /** Fallback for terminals without `writeRope`: one concatenated string. */
  toString(): string {
    if (this.bytes === 0) return '';
    const parts: Buffer[] = [];
    for (let i = this.head; i < this.count; i++) {
      const slot = this.slots[i]!;
      if (slot.length > 0) parts.push(slot);
    }
    return Buffer.concat(parts, this.bytes).toString('utf8');
  }
}

/**
 * Effect Signal cache of UTF-8 encoded rows. The Atom holds the immutable
 * map from row text to its Buffer; unchanged rows reuse the same Buffer, and
 * `writev` sends those Buffers to the tty without copying them again.
 */
export class TerminalLineCache {
  private readonly registry = AtomRegistry.make();
  private readonly linesSignal = Atom.make<ReadonlyMap<string, Buffer>>(new Map());

  buffer(line: string): Buffer {
    const map = this.registry.get(this.linesSignal);
    const cached = map.get(line);
    if (cached) return cached;
    const encoded = Buffer.from(line, 'utf8');
    const next = map.size >= MAX_CACHED_LINES ? new Map<string, Buffer>() : new Map(map);
    next.set(line, encoded);
    this.registry.set(this.linesSignal, next);
    return encoded;
  }

  clear(): void {
    this.registry.set(this.linesSignal, new Map());
  }
}

/**
 * Effect Signal cache of a whole document blit. When the same rows are
 * written again at the same width and origin, the previously assembled rope
 * is reused instead of rebuilding it.
 */
export class ScrollbackRopeCache {
  private readonly registry = AtomRegistry.make();
  private readonly ropeSignal = Atom.make<
    { readonly width: number; readonly start: number; readonly rows: readonly string[]; readonly rope: TerminalRope } | undefined
  >(undefined);

  lookup(width: number, start: number, rows: readonly string[]): TerminalRope | undefined {
    const cached = this.registry.get(this.ropeSignal);
    if (!cached || cached.width !== width || cached.start !== start || cached.rows.length !== rows.length) {
      return undefined;
    }
    for (let i = 0; i < rows.length; i++) {
      if (cached.rows[i] !== rows[i]) return undefined;
    }
    return cached.rope;
  }

  store(width: number, start: number, rows: readonly string[], rope: TerminalRope): void {
    this.registry.set(this.ropeSignal, { width, start, rows: rows.slice(), rope });
  }

  clear(): void {
    this.registry.set(this.ropeSignal, undefined);
  }
}
