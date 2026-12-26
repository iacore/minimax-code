/**
 * Target arguments of an `mcp_invoke` call, whichever transport the model used:
 * the `arguments` object or the `arguments_json` string that encodes it.
 */
export declare function readMcpInvokeArguments(args: unknown): Record<string, unknown> | undefined;
