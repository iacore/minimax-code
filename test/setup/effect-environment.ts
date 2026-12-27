import { afterAll } from "vitest";

import {
  installMockEnvironment,
  resetMockEnvironment,
} from "../../packages/shared/src/effect-environment.js";

const globals = globalThis as { __mavisSqliteDatabase?: unknown };

if (process.env.MCODE_VIRTUAL_TEST_ENV !== "0") {
  installMockEnvironment();
  const { Database } = await import("../../packages/shared/src/effect-sqlite.js");
  globals.__mavisSqliteDatabase = Database;
  afterAll(() => {
    delete globals.__mavisSqliteDatabase;
    resetMockEnvironment();
  });
}
