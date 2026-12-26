export declare const PROJECT_ICON_IDS: readonly [
  'instruction', 'computer', 'attachment', 'website', 'education', 'stock', 'knowledge',
  'hermes', 'music', 'edit', 'subscribe', 'package', 'video', 'sheet', 'experts', 'web',
  'market', 'terminal', 'desktop', 'presentation', 'key', 'memory', 'research', 'media',
  'analysis', 'bot', 'data', 'code', 'browser', 'goal',
];
export declare const PROJECT_ICON_COLORS: readonly ['neutral', 'yellow', 'orange', 'green', 'blue', 'purple', 'pink', 'red'];
export type ProjectIconColor = (typeof PROJECT_ICON_COLORS)[number];
export type ProjectIconValue =
  | { type: 'emoji'; emoji: string }
  | { type: 'icon'; icon: (typeof PROJECT_ICON_IDS)[number]; color: ProjectIconColor };
export declare function isProjectIconText(value: unknown): value is string;
export declare function parseProjectIcon(value: unknown): ProjectIconValue | null;
export declare function parseProjectIconMetadata(json: string | undefined): ProjectIconValue | null | undefined;
