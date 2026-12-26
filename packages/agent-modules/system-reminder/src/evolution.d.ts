import type { MemoryDirSnapshot } from './types.js';

export declare function boundMap<K, V>(map: Map<K, V>, max?: number): void;

export interface EvolutionState {
  memorySnapshots: Map<string, MemoryDirSnapshot>;
  /** @deprecated v3: skill in-turn reminder removed. Field kept so existing
   * SystemReminderService field declarations compile; not read by
   * `getEvolutionReminder` anymore. */
  lastSkillReminderAt: Map<string, number>;
  /** Next turn at which to fire memory reminder (exponential back-off). */
  nextMemoryReminderAt: Map<string, number>;
  /** Current back-off gap for memory reminder (doubles on each miss). */
  memoryReminderGap: Map<string, number>;
  /** @deprecated v3: skill in-turn reminder removed. */
  nextSkillReminderAt: Map<string, number>;
  /** @deprecated v3: skill in-turn reminder removed. */
  skillReminderGap: Map<string, number>;
}

export declare function getEvolutionReminder(
  currentMemorySnapshot: MemoryDirSnapshot | undefined,
  sessionId: string,
  _agentName: string,
  turnCount: number,
  state: EvolutionState,
): string | undefined;
