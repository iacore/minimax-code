import { sequentialUuid } from '@mavis/shared/sequential-id';


export type IdGenerator = () => string;

export function createBackgroundTaskId(): string {
  return `bg_${sequentialUuid()}`;
}

export function createTaskLifecycleEventId(): string {
  return `bge_${sequentialUuid()}`;
}
