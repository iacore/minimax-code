import { sql, type SqlFragment } from '../../../../infra/db/sql.js';
import { isPrimarySessionAgentName, PRIMARY_SESSION_AGENT_NAMES } from '../agent-name.js';

export function sessionAgentNamePredicate(agentName: string | undefined): SqlFragment | undefined {
  if (!agentName) return undefined;
  return isPrimarySessionAgentName(agentName)
    ? sql`local_runtime_sessions.agent_name IN ${sql.in([...PRIMARY_SESSION_AGENT_NAMES])}`
    : sql`local_runtime_sessions.agent_name = ${agentName}`;
}
