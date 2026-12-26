export declare const WORD_PREVIEW_MAX_BYTES: number;
export declare const WORKBOOK_PREVIEW_MAX_BYTES: number;
export declare const PDF_PREVIEW_MAX_BYTES: number;
export declare const OFFICE_PREVIEW_TOO_LARGE: 'OFFICE_PREVIEW_TOO_LARGE';
export declare function officePreviewByteLimit(fileName: string, mimeType?: string): number | undefined;
export declare function base64ByteLength(content: string): number;
