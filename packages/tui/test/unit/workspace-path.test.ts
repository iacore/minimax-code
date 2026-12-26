/**
 * Workspace display identity: a workspace reached through a symlink shows and
 * compares as the real directory (~/cairn/act -> ~/cairn/mcode), so the status
 * bar never displays an alias while the Session works in the real folder.
 */

import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { canonicalWorkspaceDir, isSameWorkspacePath } from "../../src/runtime/workspace-path.js";
import { normalizeSessionInfoView } from "../../src/runtime/adapters/normalizers.js";

const roots: string[] = [];

function workspaceWithAlias(): { real: string; alias: string } {
  const root = fs.mkdtempSync(join(os.tmpdir(), "mcode-workspace-path-"));
  roots.push(root);
  const real = join(root, "mcode");
  const alias = join(root, "act");
  fs.mkdirSync(real);
  fs.symlinkSync(real, alias);
  return { real: fs.realpathSync(real), alias };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("canonicalWorkspaceDir", () => {
  it("resolves a symlinked workspace to its real directory", () => {
    const { real, alias } = workspaceWithAlias();
    expect(canonicalWorkspaceDir(alias)).toBe(real);
  });

  it("keeps an unresolvable path as written", () => {
    expect(canonicalWorkspaceDir("/definitely/missing/workspace")).toBe(
      "/definitely/missing/workspace",
    );
    expect(canonicalWorkspaceDir(undefined)).toBeUndefined();
  });

  it("makes the alias and the real directory compare equal", () => {
    const { real, alias } = workspaceWithAlias();
    expect(
      isSameWorkspacePath(canonicalWorkspaceDir(alias), canonicalWorkspaceDir(real)),
    ).toBe(true);
  });
});

describe("normalizeSessionInfoView workspaceDir", () => {
  it("normalizes a symlinked workspace path for display", () => {
    const { real, alias } = workspaceWithAlias();
    const session = normalizeSessionInfoView({
      sessionId: "session-1",
      agentName: "mavis",
      workspaceDir: alias,
    });
    expect(session.workspaceDir).toBe(real);
  });
});
