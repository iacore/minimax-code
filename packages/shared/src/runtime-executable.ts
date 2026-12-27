/**
 * The executable that can run JavaScript helper scripts for this process.
 * A compiled AOT CLI sets the global override because process.execPath is the
 * CLI itself rather than a Bun/Node runtime.
 */
export function scriptRuntimeExecutable(): string {
  const override = (globalThis as { __mavisScriptRuntimeExecutable?: unknown })
    .__mavisScriptRuntimeExecutable;
  return typeof override === "string" && override.length > 0 ? override : process.execPath;
}
