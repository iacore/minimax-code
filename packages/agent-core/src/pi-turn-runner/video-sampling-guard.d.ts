import type { Api, Message, Model } from '@earendil-works/pi-ai';
import type { VideoContainerProblem } from './video-container.js';

export declare const PROVIDER_VIDEO_SAMPLE_FPS: 2;
export declare const PROVIDER_MAX_VIDEO_SECONDS: number;
export declare const PROVIDER_MAX_VIDEO_ASPECT_RATIO: 200;
export declare const PROVIDER_MAX_VIDEO_PIXELS: number;
export declare const PROVIDER_MAX_VIDEOS_PER_REQUEST: 20;

export interface VideoFrameStats {
  readonly frameCount: number;
  readonly averageFrameRate: number;
}

export interface VideoStats extends VideoFrameStats {
  readonly width: number;
  readonly height: number;
}

export type VideoRuleViolation =
  | { readonly rule: 'aspect_ratio' }
  | { readonly rule: 'too_long'; readonly seconds: number }
  | { readonly rule: 'too_short'; readonly seconds: number }
  | { readonly rule: 'too_few_frames' }
  | {
      readonly rule: 'too_many_pixels';
      readonly seconds: number;
      readonly scaledWidth: number;
      readonly scaledHeight: number;
      readonly maxSeconds: number;
    };

export type ProviderVideoProblem =
  | {
      readonly kind: 'container';
      readonly problem: VideoContainerProblem;
      readonly reason: string;
    }
  | {
      readonly kind: 'rule';
      readonly rule: VideoRuleViolation['rule'];
      readonly reason: string;
    };

export interface UnsampleableVideoResult {
  readonly messages: Message[];
  readonly omittedCount: number;
  readonly brokenCount: number;
  readonly limitedCount: number;
  readonly ruleViolations: Readonly<Partial<Record<VideoRuleViolation['rule'], number>>>;
  readonly containerProblems: Readonly<Partial<Record<VideoContainerProblem, number>>>;
}

export declare function providerRejectsVideo(stats: VideoFrameStats): boolean;
export declare function providerSampledFrameCount(stats: VideoFrameStats): number;
export declare function providerVideoRuleViolation(stats: VideoStats): VideoRuleViolation | undefined;
export declare function omitUnsampleableVideosForModel(
  messages: readonly Message[],
  _model: Model<Api>,
): Promise<UnsampleableVideoResult>;
export declare function findProviderVideoProblem(data: string): Promise<ProviderVideoProblem | undefined>;
export declare function readVideoFrameStats(data: string): Promise<VideoStats | null>;
