export type ProductBuildEnvironment = 'dev' | 'test' | 'staging' | 'prod';
export type ProductBuildVariant = 'standard' | 'internal' | 'inside';
export interface ProductBuildIdentity {
  readonly buildEnv: ProductBuildEnvironment | undefined;
  readonly variant: ProductBuildVariant;
  readonly isDev: boolean;
  readonly isTest: boolean;
  readonly isStaging: boolean;
  readonly isProd: boolean;
  readonly isInternalBuild: boolean;
  readonly isInsideBuild: boolean;
}
export interface ResolveProductBuildIdentityOptions {
  readonly buildEnv?: string;
  readonly internalBuild?: boolean;
  readonly insideBuild?: boolean;
}
export declare function resolveProductBuildIdentity(options?: ResolveProductBuildIdentityOptions): ProductBuildIdentity;
export declare function normalizeProductBuildEnvironment(buildEnv: string | undefined): ProductBuildEnvironment | undefined;
