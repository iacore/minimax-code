import { sequentialId } from '@mavis/shared/sequential-id';


export type IdGenerator = () => string;

export function createBackgroundTaskId(): string {
  return `bg_${sequentialId()}`;
}

export function createTaskLifecycleEventId(): string {
  return `bge_${sequentialId()}`;
}
