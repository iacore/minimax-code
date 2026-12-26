export declare function resolveSourceProvenanceEnabled(_input: {
  platform?: string;
  internalBuild?: boolean;
  insideBuild?: boolean;
  /** Renderer MODE for Web/Native; INFRA_ENV for Cloud Runtime. */
  environment?: string;
}): boolean;
export declare function omitManagedSourceCitationInstructions(prompt: string): string;
export declare function restoreLegacyFileReferenceInstructions(prompt: string): string;
