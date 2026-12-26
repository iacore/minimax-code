/**
 * data: URL helpers. Moved verbatim from the UI's `utils/data-url.ts` so the
 * shared asset-markup parser can classify media sources without a UI
 * dependency. The UI module re-exports from here; do not fork another copy.
 */
export declare function isDataUrl(value: string): boolean;
export declare function parseDataUrlSource(value: string): { mimeType: string; content: string } | null;
