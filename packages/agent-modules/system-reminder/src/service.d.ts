import type { SystemReminderRegistry } from './registry.js';
import type { MemoryDirSnapshot, SessionInfo, MessageRequest } from './types.js';
import type {
  DataCollector,
  ModelSelector,
  Logger,
  LogContext,
  ReminderConfig,
  SystemReminderDiagnostic,
} from './dependencies.js';
import type { EvolutionState } from './evolution.js';

export declare class SystemReminderService implements EvolutionState {
  readonly memorySnapshots: Map<string, MemoryDirSnapshot>;
  readonly lastSkillReminderAt: Map<string, number>;
  readonly nextMemoryReminderAt: Map<string, number>;
  readonly memoryReminderGap: Map<string, number>;
  readonly nextSkillReminderAt: Map<string, number>;
  readonly skillReminderGap: Map<string, number>;

  constructor(
    collector: DataCollector,
    registry: SystemReminderRegistry,
    dataDir: string,
    logger: Logger,
    logCtx: () => LogContext,
    config: ReminderConfig,
    disableSrModels?: ReadonlySet<string>,
    modelSelectionService?: ModelSelector,
  );

  /**
   * Build the full <system-reminder> block for a message being sent to a session.
   * Returns undefined if no reminders are needed.
   */
  buildReminder(
    session: SessionInfo,
    msg: MessageRequest,
    options?: { withDiagnostic?: boolean },
  ): Promise<{ text: string | undefined; diagnostic?: SystemReminderDiagnostic }>;

  /** Get the current turn count for a session (used by debug store). */
  getTurnCount(sessionId: string): number;

  /** Clean up state when a session is removed. */
  onSessionRemoved(sessionId: string): void;
}
