import { readFileSync } from 'node:fs';

export const MINIMAX_CODE_MIN_NODE_VERSION = '22.19.0';
export const MINIMAX_CODE_SUPPORTED_NODE_VERSIONS = '22.19+, 24, 25, or 26';
export const TUI_BUILD_PROFILE = 'tui';
export const MINIMAX_CODE_PACKAGE_NAME = '@minimax-ai/code';

// Replaced at bundle time (scripts/build.mjs `define`); absent when running
// from source, where the package.json read below always succeeds.
declare const __CLI_VERSION__: string | undefined;

interface PackageManifest {
  name: string;
  version: string;
}

export function resolveTuiPackageVersion(moduleUrl: string | URL = import.meta.url): string {
  for (const relativePath of ['./package.json', '../package.json']) {
    try {
      const manifest = JSON.parse(
        readFileSync(new URL(relativePath, moduleUrl), 'utf8'),
      ) as Partial<PackageManifest>;
      if (
        (manifest.name === MINIMAX_CODE_PACKAGE_NAME || manifest.name === '@minimax/code') &&
        typeof manifest.version === 'string' &&
        manifest.version.length > 0
      ) {
        return manifest.version;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  // AOT binary: there is no package.json beside /$bunfs — the version was
  // baked in by the bundle's define.
  if (typeof __CLI_VERSION__ === 'string' && __CLI_VERSION__.length > 0) {
    return __CLI_VERSION__;
  }
  throw new Error(`Cannot resolve ${MINIMAX_CODE_PACKAGE_NAME} package version`);
}

function parseVersion(version: string): number[] | undefined {
  const parts = version.split('.');
  if (parts.length === 0 || parts.some((part) => !/^\d+$/.test(part))) return undefined;
  return parts.map((part) => Number.parseInt(part, 10));
}

export function supportsTuiNodeVersion(version = process.versions.node): boolean {
  const currentParts = parseVersion(version);
  if (!currentParts) return false;

  const [major = -1, minor = 0] = currentParts;
  return (major === 22 && minor >= 19) || (major >= 24 && major <= 26);
}

export const MINIMAX_CODE_VERSION = resolveTuiPackageVersion();
