export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

export declare function imageDimensions(data: unknown, mimeType?: unknown): ImageDimensions | undefined;
