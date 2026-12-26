export interface ProactiveEvent {
  readonly at: string;
  readonly sessionId: string | undefined;
  readonly event: string;
  readonly payloadXml: string;
}

export interface ProactiveEventSubscription {
  /** Idempotent; resolves once the SSE listener is closed. */
  stop(): Promise<void>;
}

export declare function subscribeProactiveEvents(input: {
  /** cairnd's streamable-HTTP MCP endpoint; its GET upgrade is the SSE channel. */
  readonly endpoint?: string;
  /** Binds the re-entry: steer the session with the event's verbatim XML. */
  readonly onEvent: (event: ProactiveEvent) => void | Promise<void>;
  readonly signal?: AbortSignal;
}): Promise<ProactiveEventSubscription | undefined>;
