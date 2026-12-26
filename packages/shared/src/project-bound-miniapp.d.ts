export interface ProjectBoundMiniAppValue {
  readonly pluginId: string;
  readonly displayName: string;
}
export declare const PROJECT_BOUND_MINIAPP_MAX_LENGTH: 128;
export declare function parseProjectBoundMiniApp(value: unknown): ProjectBoundMiniAppValue | null;
export declare function parseProjectBoundMiniAppMetadata(json: string | undefined): ProjectBoundMiniAppValue | null | undefined;
export declare function serializeProjectBoundMiniAppPatch(value: ProjectBoundMiniAppValue | null): string;
