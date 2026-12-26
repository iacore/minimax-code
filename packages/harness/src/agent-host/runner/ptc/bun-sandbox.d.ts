export interface BunSandboxWorkerPort<Inbound, Outbound> {
  postMessage(message: Inbound): void;
  terminate(): Promise<number>;
  on(event: 'message', listener: (message: Outbound) => void): BunSandboxWorkerPort<Inbound, Outbound>;
  on(event: 'error', listener: (error: Error) => void): BunSandboxWorkerPort<Inbound, Outbound>;
  on(event: 'exit', listener: (code: number) => void): BunSandboxWorkerPort<Inbound, Outbound>;
}
export interface BunSandboxSpawnOptions<Inbound, Outbound> {
  readonly entryUrl: URL;
  readonly bindDirectories?: readonly string[];
  readonly label: string;
}
export declare function createBunSandboxSpawnError(message: string, detail?: string): Error;
export declare function createBwrapBunWorkerPort<Inbound, Outbound>(
  options: BunSandboxSpawnOptions<Inbound, Outbound>,
): BunSandboxWorkerPort<Inbound, Outbound>;
