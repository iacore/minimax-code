import { afterAll } from "vitest";

import {
  installMockEnvironment,
  resetMockEnvironment,
} from "../../packages/shared/src/effect-environment.js";

if (process.env.MCODE_VIRTUAL_TEST_ENV === "1") {
  installMockEnvironment();
  afterAll(() => {
    resetMockEnvironment();
  });
}
