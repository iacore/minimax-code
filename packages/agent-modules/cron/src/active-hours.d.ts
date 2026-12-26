import type { ActiveHoursConfig } from './types.js';

export declare function getCurrentTime(timezone?: string): { hours: number; minutes: number };
export declare function parseTime(timeStr: string): { hours: number; minutes: number };
export declare function timeToMinutes(t: { hours: number; minutes: number }): number;
export declare function isWithinActiveHours(activeHours: ActiveHoursConfig | undefined, timezone?: string): boolean;
