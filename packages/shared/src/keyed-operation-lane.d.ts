/** Serializes operations per key without coupling unrelated keys. */
export declare class KeyedOperationLane<Key> {
  acquire(key: Key): Promise<() => void>;
  run<T>(key: Key, operation: () => Promise<T>): Promise<T>;
}
