import type { ChannelPlatform } from './channel-route.js';

export interface ResponseFormatHint {
  /** Markup language the platform supports. */
  text_markup: string;
  /** Formatting rules the model should follow. */
  rules: string[];
}
/**
 * Get response format hints for a platform.
 * Returns undefined for platforms without specific formatting needs (e.g. 'api').
 */
export declare function getResponseFormatHint(platform: ChannelPlatform): ResponseFormatHint | undefined;
