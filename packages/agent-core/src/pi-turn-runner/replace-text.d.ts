import type { AssistantMessage } from '@earendil-works/pi-ai';

type AssistantContent = AssistantMessage['content'];

export declare function replaceAssistantText(content: AssistantContent, text: string): AssistantContent;
