/**
 * STUB: host-side subscriber for cairnd's proactive events.
 *
 * cairnd (MCP server, http://127.0.0.1:4780/mcp) journals pushes via its
 * `session_event` tool (tools/events.ts) and streams MCP notifications on
 * its SSE listener. When a host wants a hung-up loop re-entered by an
 * external event, it binds `onEvent` to the same steer path background
 * tasks use (see local-runtime's background-task delivery and the
 * <ptc-finished> module); the event text is already verbatim XML.
 *
 * No consumer binds this yet, so nothing here runs in production; the
 * SSE parsing is the part that needs a live assertion before use.
 */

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

const SESSION_EVENT_NOTIFICATION = 'notifications/cairnd/session_event';

export async function subscribeProactiveEvents(input: {
  /** cairnd's streamable-HTTP MCP endpoint; its GET upgrade is the SSE channel. */
  readonly endpoint?: string;
  /** Binds the re-entry: steer the session with the event's verbatim XML. */
  readonly onEvent: (event: ProactiveEvent) => void | Promise<void>;
  readonly signal?: AbortSignal;
}): Promise<ProactiveEventSubscription | undefined> {
  const endpoint = input.endpoint ?? 'http://127.0.0.1:4780/mcp';
  // Streamable HTTP: GET with Accept: text/event-stream opens the server->client
  // channel. No notification has ever been sent, so this path is unproven;
  // the journal tool (session_event_journal) is the fallback replay source.
  const response = await fetch(endpoint, {
    headers: { Accept: 'text/event-stream' },
    signal: input.signal,
  });
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const pump = async (): Promise<void> => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      for (const frame of buffer.split('\n\n').slice(0, -1)) {
        buffer = buffer.slice(frame.length + 2);
        const event = parseEventFrame(frame);
        if (event) await input.onEvent(event);
      }
    }
  };
  const pumping = pump();
  return {
    async stop() {
      await reader.cancel();
      await pumping.catch(() => undefined);
    },
  };
}

function parseEventFrame(frame: string): ProactiveEvent | undefined {
  const lines = frame.split('\n');
  if (!lines.some((line) => line.startsWith('event:' + SESSION_EVENT_NOTIFICATION))) return undefined;
  const data = lines
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .join('\n');
  const match = /^<session-event ([^>]*)>([\s\S]*)<\/session-event>$/.exec(data);
  if (!match) return undefined;
  const attributes = Object.fromEntries(
    [...match[1].matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]),
  );
  return {
    at: attributes['at'] ?? '',
    sessionId: attributes['session_id'],
    event: attributes['event'] ?? '',
    payloadXml: match[2],
  };
}
