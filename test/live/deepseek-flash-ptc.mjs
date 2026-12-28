// One-shot live check against the real DeepSeek API. Not part of `bun run verify`
// or any suite in test/vitest-suites.json: run manually after `bun run build`:
//   bun test/live/deepseek-flash-ptc.mjs
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { Type } from "typebox";
import { getModel } from "../../third_party/pi-mono/packages/ai/src/models.ts";
import { stream } from "../../third_party/pi-mono/packages/ai/src/stream.ts";

const root = resolve(import.meta.dir, "../..");
const configPath = process.env.MCODE_LIVE_CONFIG ?? join(homedir(), ".minimax", "config.yaml");
const config = YAML.parse(readFileSync(configPath, "utf8"));
const apiKey = config.custom_provider?.deepseek?.options?.apiKey;
if (typeof apiKey !== "string" || apiKey.length === 0) {
  throw new Error(`No custom_provider deepseek apiKey in ${configPath}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// 1) Native streamed tool calls stay structured and complete under both
//    sync and async PTC closing for deepseek-flash.
async function probeNativeTools(asyncPtc) {
  const base = getModel("deepseek", "deepseek-v4-flash");
  assert(base !== undefined, "deepseek-v4-flash model is missing");
  const model = {
    ...base,
    id: "deepseek-flash",
    name: "DeepSeek V4.1 Flash 1214",
    provider: "custom_provider:deepseek",
    baseUrl: "https://api.deepseek.com",
    compat: { ...(base.compat ?? {}), supportsAsyncPtc: asyncPtc },
  };
  const events = [];
  const s = stream(
    model,
    {
      systemPrompt: "PTC is enabled for this turn. Use the run_code tool for external I/O.",
      messages: [
        {
          role: "user",
          content:
            "Call run_code twice in one assistant message: first with code 'return 1', second with code 'return 2'. Do not call anything else.",
          timestamp: Date.now(),
        },
      ],
      tools: [
        {
          name: "run_code",
          description: "Run a PTC program",
          parameters: Type.Object({
            code: Type.String(),
            description: Type.Optional(Type.String()),
          }),
        },
      ],
    },
    { apiKey },
  );
  for await (const event of s) events.push(event);
  const final = await s.result();
  const calls = final.content.filter((block) => block.type === "toolCall");
  const text = final.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
  assert(final.stopReason === "toolUse", `native asyncPtc=${asyncPtc}: stopReason ${final.stopReason}`);
  assert(calls.length === 2, `native asyncPtc=${asyncPtc}: expected 2 tool calls, got ${calls.length}`);
  assert(!text.includes("DSML"), `native asyncPtc=${asyncPtc}: DSML leaked into text`);
  return { asyncPtc, calls: calls.map((call) => call.arguments.code), events: events.length };
}

// 2) Built CLI PTC turn using explicit DSML syntax across two dependent turns.
async function probeBuiltCliDsml() {
  const cli = join(root, "dist", "cli.js");
  assert(existsSync(cli), "dist/cli.js is missing; run bun run build first");
  const workspace = mkdtempSync(join(tmpdir(), "mcode-live-deepseek-"));
  try {
    const prompt =
      'Use the DeepSeek DSML tool-call form for every tool call in this task (NOT a fenced ```ptc block): write <｜｜DSML｜｜ calls>, then <｜｜DSML｜｜ invoke name="run_code"> containing a parameter with name="code" whose value is the JavaScript program, and close the invoke and calls tags.\n\n' +
      "Step 1: run the shell command `hostname` via DSML and return its output.\n\n" +
      "Step 2: only after you receive the hostname from step 1, run the shell command `echo dsml-<the hostname you saw>` via DSML in a new turn and return its output.\n\n" +
      "Then report both outputs.";
    const child = Bun.spawn(
      [
        process.execPath,
        cli,
        "exec",
        "--model",
        "custom_provider:deepseek/deepseek-flash",
        "--ptc",
        "--permission",
        "full",
        "--cwd",
        workspace,
        "--max-steps",
        "6",
        "--timeout",
        "100s",
        "--output-format",
        "stream-json",
        prompt,
      ],
      { cwd: root, stdout: "pipe", stderr: "pipe", stdin: "ignore" },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    assert(exitCode === 0, `built CLI exit ${exitCode}: ${stderr.slice(-500)}`);
    const lines = stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const items = new Map();
    for (const event of lines) if (event.item) items.set(event.item.id, event.item);
    const result = lines.at(-1)?.result;
    assert(result?.status === "succeeded", `built CLI result status ${result?.status}`);
    const messages = [...items.values()].filter((item) => item.type === "agent_message");
    assert(
      messages.some((item) => item.content.includes("DSML")),
      "deepseek-flash did not emit the requested DSML form",
    );
    const runCalls = [...items.values()]
      .filter((item) => item.type === "tool_call" && item.toolCall?.name === "run_code")
      .map((item) => JSON.stringify(item.toolCall.input));
    assert(runCalls.length > 0, "no run_code call was parsed from DSML");
    assert(new Set(runCalls).size === runCalls.length, "duplicate run_code calls were executed");
    assert(runCalls.length <= 4, `run_code looped: ${runCalls.length} calls`);
    assert(!stdout.includes("runaway guard"), "runaway guard fired");
    return { status: result.status, runCodeCalls: runCalls.length, dsmlMessages: messages.length };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

const nativeSync = await probeNativeTools(false);
const nativeAsync = await probeNativeTools(true);
const built = await probeBuiltCliDsml();
const builtIn = getModel("deepseek", "deepseek-v4-flash");
console.log(JSON.stringify({ nativeSync, nativeAsync, built, officialDeepseekAsyncPtc: builtIn?.compat?.supportsAsyncPtc }, null, 2));
