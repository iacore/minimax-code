import { readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const suitesPath = "test/test-suites.json";

export function readSuites(root) {
  return JSON.parse(readFileSync(path.join(root, suitesPath), "utf8")).suites;
}

export function suiteFiles(root, name) {
  const suites = readSuites(root);
  const files = suites[name];
  if (!files)
    throw new Error(
      `Unknown test suite "${name}"; ${suitesPath} declares ${Object.keys(suites).join(", ")}`,
    );
  return files;
}

export function allSuiteFiles(root) {
  return Object.values(readSuites(root)).flat();
}

export const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

// Use the source inventory rather than Git so exported source archives enforce
// the same coverage contract. Vendored suites and repository node:test gates
// are deliberately outside the first-party suite discovery boundary.
export function suiteInventoryViolations(files, suites) {
  const actual = new Set(files);
  const declared = Object.values(suites).flat();
  const registered = new Set();
  const violations = [];
  for (const file of declared) {
    if (registered.has(file))
      violations.push(`${file}: duplicate test-suite registration`);
    registered.add(file);
    if (!actual.has(file))
      violations.push(`${file}: registered test-suite file is missing`);
  }
  for (const file of files) {
    if (
      file.startsWith("packages/") &&
      /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file) &&
      !registered.has(file)
    )
      violations.push(
        `${file}: first-party test is absent from test/test-suites.json`,
      );
  }
  return violations;
}

// The test runner pins locale and canonical Windows temp paths so tests behave
// the same on developer machines, CI shards and 8.3-path Windows runners.
export function suiteRunnerEnvironment(baseEnv, options = {}) {
  const platform = options.platform ?? process.platform;
  const env = {
    ...baseEnv,
    LANG: "C",
    LANGUAGE: "C",
    LC_ALL: "C",
    LC_MESSAGES: "C",
  };
  if (options.virtualize) env.MCODE_TEST_VIRTUALIZE = "1";
  else delete env.MCODE_TEST_VIRTUALIZE;
  if (platform === "win32") {
    const canonicalTemp = (options.canonicalTemp ?? (() => realpathSync.native(tmpdir())))();
    env.TEMP = canonicalTemp;
    env.TMP = canonicalTemp;
  }
  return env;
}

export function suiteRunnerArgs(files, options = {}) {
  const platform = options.platform ?? process.platform;
  return [
    "test",
    platform === "win32" ? "--parallel=1" : "--parallel",
    "--timeout",
    "30000",
    ...files,
  ];
}
