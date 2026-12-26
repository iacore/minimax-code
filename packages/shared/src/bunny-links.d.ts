export declare const BUNNY_LINK_KINDS: readonly ['task', 'space', 'cron'];
export declare const BUNNY_LINK_ID_SOURCE: string;
export type BunnyLinkTarget = { kind: (typeof BUNNY_LINK_KINDS)[number]; id: string };
export declare const BUNNY_MARKDOWN_LINK_SOURCE: string;
export declare function formatBunnyLink(target: BunnyLinkTarget): string;
export declare function parseBunnyLink(href?: string): BunnyLinkTarget | undefined;
export declare function stripBunnyLinks(text: string): string;
export declare function bunnyLinksInText(text: string): BunnyLinkTarget[];
