export declare const BYOK_UPSTREAM_ERROR_PREFIX: 'BYOK upstream error';
export declare const BYOK_UPSTREAM_ERROR_SOURCE: 'byok_upstream';
export interface ByokErrorAttribution {
  readonly errorCode?: number;
  readonly message: string;
  readonly errorDetail: string;
  readonly errorProviderId: string;
}
export declare function formatByokErrorAttribution(input: {
  readonly errorCode: number;
  readonly providerId: string;
  readonly detail: string;
}): string;
export declare function isByokErrorAttribution(text: string): boolean;
export declare function parseByokErrorAttribution(text: string | undefined): ByokErrorAttribution | undefined;
export declare function byokProviderErrorDetail(text: string): string | undefined;
