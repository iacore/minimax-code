import { isOrdinaryQuestionnaireResponseOrigin } from '@mavis/shared/questionnaire';
import type { V1ServiceCompatibility } from '../../compat/v1/runtime.js';
import { composeQueuedItemClassifier, type PlanService } from '../../service/plan/index.js';
import type { SessionSystemOwner } from '../../service/session-system/index.js';
import type { InitializeTurnSystemOptions } from '../../service/turn-system/index.js';

export function createRuntimeQueueSelection(input: {
  readonly questionnaires: V1ServiceCompatibility['peripherals']['questionnaires'];
  readonly queue: SessionSystemOwner['queue']['committed'];
  readonly lifecycleFence: PlanService['lifecycleFence'];
  readonly entryEnabled: () => boolean;
  /** Whether the Session still has a background Task that is not terminal. */
  readonly hasActiveTasks: (sessionId: string) => Promise<boolean>;
}): Pick<InitializeTurnSystemOptions, 'classifyQueuedItem' | 'shouldYieldFifoPosition'> {
  return {
    classifyQueuedItem: composeQueuedItemClassifier({
      existing: async (item) => {
        // A queued ordinary-questionnaire reply is the message that resolves
        // the very questionnaire the admission gates are waiting on, so it
        // must bypass them: after a crash between its enqueue and the
        // injected marker, deferring it would deadlock the whole queue.
        if (isOrdinaryQuestionnaireResponseOrigin(item.message.origin)) return 'ready';
        const pendingQuestionnaire = await input.questionnaires.getPending({
          agentName: item.agentName,
          sessionId: item.sessionId,
        });
        if (pendingQuestionnaire) return 'defer';
        // Remind (a queued user follow-up) runs at quiescence: while a
        // background Task is still running it waits, so it never cuts in ahead
        // of the Task's own terminal report. A background-task report itself is
        // never deferred here.
        if (
          item.source === 'api' &&
          (await input.hasActiveTasks(item.sessionId))
        ) {
          return 'defer';
        }
        return 'ready';
      },
      lifecycleFence: input.lifecycleFence,
      entryEnabled: input.entryEnabled,
    }),
    // A Remind deferred while background Tasks run yields its FIFO slot, so a
    // Task terminal report queued behind it can still be delivered.
    shouldYieldFifoPosition: async (item) =>
      item.source === 'api' && (await input.hasActiveTasks(item.sessionId)),
  };
}
