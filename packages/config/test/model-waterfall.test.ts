/**
 * The /model waterfall: each default-model selection pushes the replaced
 * default onto defaultModelFallbacks, so the last three picks stay primary,
 * second, third — and parsing degrades malformed waterfalls safely.
 */

import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getConfig, getConfigPath, resetConfig } from "../src/config.js";
import { updateLocalModelSelection } from "../src/local-model-provider-write.js";

let root: string;
let dataDir: string;

beforeEach(() => {
  root = fs.mkdtempSync(join(os.tmpdir(), "mcode-model-waterfall-"));
  dataDir = join(root, "profile");
  fs.mkdirSync(dataDir);
  vi.spyOn(os, "homedir").mockReturnValue(root);
  vi.stubEnv("MINIMAX_DATA_DIR", dataDir);
  vi.stubEnv("__MAVIS_RUNTIME_MANAGED", "0");
  resetConfig();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetConfig();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("default-model waterfall", () => {
  it("keeps the last three picks: primary, second, third", async () => {
    await updateLocalModelSelection({ modelKey: "minimax/first" });
    await updateLocalModelSelection({ modelKey: "minimax/second" });
    await updateLocalModelSelection({ modelKey: "minimax/third" });

    const config = getConfig();
    expect(config.defaultModel).toBe("minimax/third");
    expect(config.defaultModelFallbacks).toEqual(["minimax/second", "minimax/first"]);
  });

  it("re-selecting the primary keeps the waterfall unchanged", async () => {
    await updateLocalModelSelection({ modelKey: "minimax/first" });
    await updateLocalModelSelection({ modelKey: "minimax/second" });
    await updateLocalModelSelection({ modelKey: "minimax/second" });

    expect(getConfig()).toMatchObject({
      defaultModel: "minimax/second",
      defaultModelFallbacks: ["minimax/first"],
    });
  });

  it("drops a pick that falls out of the three-slot window", async () => {
    for (const model of ["a", "b", "c", "d"].map((id) => `minimax/${id}`)) {
      await updateLocalModelSelection({ modelKey: model });
    }
    expect(getConfig()).toMatchObject({
      defaultModel: "minimax/d",
      defaultModelFallbacks: ["minimax/c", "minimax/b"],
    });
  });

  it("re-adding an older pick moves it back to the front", async () => {
    await updateLocalModelSelection({ modelKey: "minimax/a" });
    await updateLocalModelSelection({ modelKey: "minimax/b" });
    await updateLocalModelSelection({ modelKey: "minimax/a" });

    expect(getConfig()).toMatchObject({
      defaultModel: "minimax/a",
      defaultModelFallbacks: ["minimax/b"],
    });
  });

  it("survives a malformed stored waterfall", async () => {
    fs.writeFileSync(
      getConfigPath(),
      `defaultModel: minimax/a\ndefaultModelFallbacks: [42, "", "minimax/b", "minimax/b", "minimax/c"]\n`,
    );
    await updateLocalModelSelection({ modelKey: "minimax/d" });

    expect(getConfig()).toMatchObject({
      defaultModel: "minimax/d",
      defaultModelFallbacks: ["minimax/a", "minimax/b"],
    });
  });

  it("parses at most two entries and drops an empty waterfall", async () => {
    fs.writeFileSync(
      getConfigPath(),
      `defaultModelFallbacks: ["minimax/a", "minimax/b", "minimax/c"]\ndefaultModel: minimax/d\n`,
    );
    expect(getConfig().defaultModelFallbacks).toEqual(["minimax/a", "minimax/b"]);

    fs.writeFileSync(getConfigPath(), "permissionMode: auto\n");
    expect(getConfig().defaultModelFallbacks).toBeUndefined();
  });
});
