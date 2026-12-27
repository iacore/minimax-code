// The compiled executable's build generates this module's contents (the
// embedded dist payload); every other build resolves it to an empty payload.
declare module "standalone:payload" {
  export const standaloneFiles: {
    readonly path: string;
    readonly sha256: string;
    readonly mode: number;
    readonly file: string;
  }[];
}
