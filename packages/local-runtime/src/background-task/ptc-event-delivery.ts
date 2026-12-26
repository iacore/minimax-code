import { createHash } from 'node:crypto';
import {
  ConversationTurnRejectedError,
  type RuntimeConversation,
  type ConversationSteerInput,
} from '@mavis/conversation-contract';

import { makeId } from '../api/host-helpers.js';
import { observeSteerCompletion } from '../api/conversation-steer.js';
import type { LocalTaskRunnerHostWithSessionLookup } from '../api/local-task-host.js';

/** One detached PTC program that reached a terminal state. */
export interface FinishedPtcRun {
  readonly runId: string;
  readonly status: 'completed' | 'failed' | 'cancelled';
  readonly description?: string;
  readonly endedAtMs?: number;
}

/**
 * Re-enters a hung-up loop the way background-task delivery does: one steer
 * carrying a <ptc-finished> notice. The turn hangs up after scheduling PTC;
 * only this event brings the results back.
 */
export async function startConversationPtcDeliveryTurn(input: {
  readonly host: LocalTaskRunnerHostWithSessionLookup;
  readonly conversation: RuntimeConversation;
  readonly ownerSessionId: string;
  readonly runs: readonly FinishedPtcRun[];
}): Promise<'delivered' | 'busy' | 'skipped' | 'failed'> {
  const { host, conversation, ownerSessionId, runs } = input;
  try {
    const requestedTurnId = makeId('turn_ptc_delivery');
    const steered = await conversation.ingress.steer({
      ...buildPtcDeliveryInput({ ownerSessionId, runs, requestedTurnId }),
    });
    observeSteerCompletion(steered, {
      sessionId: ownerSessionId,
      producer: 'Local PTC event delivery',
      ...(host.matrixLogger ? { matrixLogger: host.matrixLogger } : {}),
    });
    return 'delivered';
  } catch (error) {
    if (error instanceof ConversationTurnRejectedError) return 'busy';
    try {
      host.matrixLogger?.warn(
        { sessionId: ownerSessionId, turnId: ptcDeliveryIdentity(input.runs) },
        `Local PTC event delivery failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } catch {
      // Diagnostic failures must not change the transport result.
    }
    return 'failed';
  }
}

export function buildPtcDeliveryInput(input: {
  readonly ownerSessionId: string;
  readonly runs: readonly FinishedPtcRun[];
  readonly requestedTurnId: string;
}): ConversationSteerInput {
  return {
    sessionId: input.ownerSessionId,
    source: 'ptc-event',
    requestedTurnId: input.requestedTurnId,
    producerId: 'ptc-event-delivery',
    idempotencyKey: ptcDeliveryIdentity(input.runs),
    receiptAliases: input.runs.map((run) => ptcFinishedReceiptId(run.runId)),
    message: {
      content: buildPtcFinishedPrompt(input.runs),
      attachments: [],
      hideUserMessage: true,
      origin: {
        kind: 'ptc-finished',
        runIds: input.runs.map((run) => run.runId),
      },
    },
  };
}

export function ptcFinishedReceiptId(runId: string): string {
  return `ptc-finished-notification:${runId}`;
}

function ptcDeliveryIdentity(runs: readonly FinishedPtcRun[]): string {
  const ids = runs.map((run) => run.runId).sort();
  if (ids.length === 1 && ids[0]) return ids[0];
  return (
    'ptc-batch:' +
    createHash('sha256').update(JSON.stringify(ids)).digest('hex')
  );
}

export function buildPtcFinishedPrompt(runs: readonly FinishedPtcRun[]): string {
  return [
    '<ptc-finished>',
    'PTC programs scheduled earlier have finished in this conversation.',
    ...runs.map((run) => {
      const description = run.description
        ? ` description="${escapeXmlAttribute(run.description)}"`
        : '';
      const endedAt = run.endedAtMs === undefined ? '' : ` ended_at_ms="${run.endedAtMs}"`;
      return `  <run run_id="${escapeXmlAttribute(run.runId)}" status="${run.status}"${description}${endedAt}/>`;
    }),
    'Use each run_id to read the delivered result, then report what matters to the user as a normal assistant reply in this conversation.',
    'Do not mention this internal notice unless it is necessary to explain the results.',
    '</ptc-finished>',
  ].join('\n');
}

function escapeXmlAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
