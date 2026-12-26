import type { EvaluatorRouteKind } from './evaluator-adapter.js';
import type { ThreadGoalVerification } from '../types.js';

export declare function verificationModeForRoute(
  kind: EvaluatorRouteKind | undefined,
): ThreadGoalVerification;
