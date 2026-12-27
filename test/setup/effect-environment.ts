import { afterAll } from "vitest";

import {
  installMockEnvironment,
  resetMockEnvironment,
} from "../../packages/shared/src/effect-environment.js";

installMockEnvironment();

afterAll(() => {
  resetMockEnvironment();
});
