
import type { SafetyTransportKind } from '@mavis/shared/safety-check-v2';
import { logger } from '@mavis/shared/local-runtime-logging';
import { sequentialUuid } from '@mavis/shared/sequential-id';

/** One bounded record per failed check, in every build. Never log raw upstream data. */
export function createSafetyFailureReporter(url: string, apiVersion: 'v1' | 'v2', scene: number) {
  const startedAt = Date.now();
  const reviewId = sequentialUuid();
  const endpointHost = new URL(url).hostname;
  return (failure: {
    failureKind: 'transport' | 'auth' | 'http' | 'response' | 'upstream' | 'internal';
    transportKind?: SafetyTransportKind;
    statusCode?: number;
  }): void => {
    logger.warn(
      {
        reviewId,
        endpointHost,
        apiVersion,
        scene,
        durationMs: Date.now() - startedAt,
        ...failure,
      },
      '[content-safety] review failed',
    );
  };
}
