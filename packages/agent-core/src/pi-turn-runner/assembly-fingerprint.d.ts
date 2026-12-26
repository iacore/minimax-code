export interface AssemblyFingerprintContext {
  readonly systemPrompt?: string;
  readonly tools?: readonly {
    readonly name: string;
    readonly description: string;
    readonly parameters: unknown;
  }[];
}

export interface AssemblyFingerprint {
  readonly systemPrompt: string;
  readonly tools: string;
}

export declare function fingerprintAssembly(context: AssemblyFingerprintContext): AssemblyFingerprint;
