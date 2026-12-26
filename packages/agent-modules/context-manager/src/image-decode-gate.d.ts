/** Why the gate did not decode an image. */
export declare const IMAGE_DECODE_DEFER_REASONS: readonly [
  'image_too_large_to_decode',
  'image_decode_busy',
  'memory_pressure',
];
export type ImageDecodeDeferReason = (typeof IMAGE_DECODE_DEFER_REASONS)[number];

/** Why an image was not decoded: deferred by the gate, or past the per-input image limit. */
export declare const IMAGE_DECODE_SKIP_REASONS: readonly [
  ...typeof IMAGE_DECODE_DEFER_REASONS,
  'max_images_per_input',
];
export type ImageDecodeSkipReason = (typeof IMAGE_DECODE_SKIP_REASONS)[number];

export interface ImageDecodeDeferral {
  readonly deferred: ImageDecodeDeferReason;
  /** Source size from the image header, when it could be read. */
  readonly width?: number;
  readonly height?: number;
}

export interface ImageDecodeLease {
  /** Ends this decode; later calls do nothing. */
  release(): void;
}

export interface ImageDecodeLimits {
  /** Bytes of one source image; 0 is unlimited. */
  readonly maxSourceBytes: number;
  /** Pixels of one source image; 0 is unlimited. */
  readonly maxPixels: number;
  /** Decodes in flight; 0 is unlimited. */
  readonly maxConcurrent: number;
  /** Estimated memory of the decodes in flight, in bytes; 0 is unlimited. */
  readonly memoryBudgetBytes: number;
  /** How long a decode waits for its turn before it is deferred, in ms; 0 waits until its turn. */
  readonly queueTimeoutMs: number;
  /** Images of one user input decoded for inline media; 0 is unlimited. Read by the host. */
  readonly maxImagesPerInput: number;
  /** True while the process is short of memory; a probe that throws counts as false. */
  readonly underMemoryPressure?: () => boolean | Promise<boolean>;
}

export interface ImageDecodeStats {
  readonly active: number;
  readonly queued: number;
  /** Decodes started since the process started. */
  readonly decoded: number;
  /** Images not decoded since the process started, by reason. */
  readonly deferred: Readonly<Record<ImageDecodeSkipReason, number>>;
}

/** Replaces every limit; an absent or invalid one is off, so `{}` turns the gate off. */
export declare function configureImageDecoding(next: Partial<ImageDecodeLimits>): void;

export declare function imageDecodeLimits(): ImageDecodeLimits;

export declare function imageDecodeStats(): ImageDecodeStats;

/** Counts images a host left undecoded on its own, e.g. past `maxImagesPerInput`. */
export declare function recordImageDecodeSkipped(reason: ImageDecodeSkipReason, images?: number): void;

export declare function isImageDecodeDeferral(value: unknown): value is ImageDecodeDeferral;

/**
 * Waits for a turn to decode `bytes`; the caller must release the lease once
 * the decoded image is gone. A deferral means the image must not be decoded now.
 */
export declare function acquireImageDecode(
  bytes: Uint8Array,
): Promise<ImageDecodeLease | ImageDecodeDeferral>;
