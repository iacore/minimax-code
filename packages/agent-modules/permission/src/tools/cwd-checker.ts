import type { ToolPermissionChecker } from '../engine.js';
import type { ToolCheckResult } from '../types.js';

/**
 * `cd` widens what every later call can touch: the Session's working
 * directory becomes the new permission root. Ask by default; the ask is
 * bypass-mode-skippable, and the card's Allow Always writes a whole-tool rule.
 */
export class CwdToolPermissionChecker implements ToolPermissionChecker {
  checkPermissions(): ToolCheckResult {
    return {
      behavior: 'ask',
      reason: {
        type: 'safetyCheck',
        description: 'cd moves the Session working directory; confirm the target.',
      },
    };
  }
}