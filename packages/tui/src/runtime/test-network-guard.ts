import { appendFileSync } from "node:fs";
import { Socket } from "node:net";

// Offline acceptance guard for the compiled CLI: the AOT executable cannot
// preload test code, so the guard is compiled in and only activates when the
// tests set MCODE_TEST_NETWORK_AUDIT.
const auditPath = process.env.MCODE_TEST_NETWORK_AUDIT;

if (auditPath) {
  const allowed = process.env.MCODE_TEST_ALLOWED_ORIGIN
    ? new URL(process.env.MCODE_TEST_ALLOWED_ORIGIN)
    : undefined;
  const originalFetch = globalThis.fetch;
  const originalConnect = Socket.prototype.connect;
  if (process.env.MCODE_TEST_PROCESS_PROBE === "1") {
    const startedAt = Date.now();
    const processInfo = process as unknown as {
      getActiveResourcesInfo?: () => string[];
    };
    const probe = setInterval(() => {
      process.stderr.write(
        `[test-process-probe] ${JSON.stringify({
          elapsedMs: Date.now() - startedAt,
          resources: processInfo.getActiveResourcesInfo?.() ?? [],
        })}\n`,
      );
    }, 10000);
    probe.unref();
  }
  function denied(): never {
    appendFileSync(auditPath!, new Error("network-attempt").stack + "\n");
    throw new Error("Unexpected network access during standalone validation");
  }
  function withOfflinePolicy(delegate: typeof fetch): typeof fetch {
    return function (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) {
      const url = new URL(
        typeof input === "string" || input instanceof URL ? input : input.url,
      );
      if (allowed && url.origin === allowed.origin) return delegate(input, init);
      if (
        process.env.MCODE_TEST_MANAGED_OFFLINE === "1" &&
        [
          "agent.minimax.cn",
          "agent.minimax.io",
          "agent.minimaxi.com",
          "www.minimaxi.com",
          "platform.minimax.io",
          "models.dev",
          "data.hailuo.ai",
          "data.hailuoai.com",
        ].includes(url.hostname) &&
        url.protocol === "https:"
      ) {
        appendFileSync(
          auditPath + ".managed",
          `${url.origin}${url.pathname}\n`,
        );
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: "Managed service offline fixture" }),
            { status: 503 },
          ),
        );
      }
      return denied();
    } as typeof fetch;
  }
  let installedFetch = withOfflinePolicy(originalFetch);
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    enumerable: true,
    get: () => installedFetch,
    set: (value) => {
      if (typeof value === "function" && value !== installedFetch)
        installedFetch = withOfflinePolicy(value);
    },
  });
  function isAllowed(options: unknown): boolean {
    if (!allowed) return false;
    const expectedPort = allowed.port || (allowed.protocol === "https:" ? "443" : "80");
    if (!options || typeof options !== "object") return false;
    const record = options as Record<string, unknown>;
    return (
      record.host === allowed.hostname &&
      String(record.port) === expectedPort
    );
  }
  (Socket.prototype as unknown as { connect: (...args: unknown[]) => unknown }).connect =
    function (this: Socket, ...args: unknown[]) {
      const first = Array.isArray(args[0]) ? args[0][0] : args[0];
      if (isAllowed(first)) {
        return (originalConnect as (...a: unknown[]) => unknown).apply(this, args);
      }
      return denied();
    };
  const bunGlobal = globalThis as typeof globalThis & {
    Bun?: { connect?: (options: unknown, ...rest: unknown[]) => unknown };
  };
  if (typeof bunGlobal.Bun?.connect === "function") {
    const originalBunConnect = bunGlobal.Bun.connect;
    bunGlobal.Bun.connect = function (options: unknown, ...rest: unknown[]) {
      if (
        options &&
        typeof options === "object" &&
        (options as Record<string, unknown>).hostname === allowed?.hostname &&
        String((options as Record<string, unknown>).port) ===
          (allowed?.port || (allowed?.protocol === "https:" ? "443" : "80"))
      ) {
        return originalBunConnect.call(this, options, ...rest);
      }
      return denied();
    };
  }
}
