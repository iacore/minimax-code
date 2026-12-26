export interface RetiredCronFileStore {
  listAgentNames(agentsDir: string): string[];
  removeCronConfig(agentsDir: string, agentName: string, cronName: string): boolean;
  removeLegacyCronDir(agentsDir: string, agentName: string, cronName: string): boolean;
}

/**
 * Remove retired cron task configs from ALL agents' crons/ directories.
 *
 * Called once at daemon startup, before CronRegistry.start().
 * Idempotent: missing files are silently ignored.
 */
export declare function cleanupRetiredCronTasks(agentsDir: string, fileStore?: RetiredCronFileStore): Promise<void>;
