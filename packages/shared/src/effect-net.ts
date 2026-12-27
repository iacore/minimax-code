import { createRequire } from "node:module";
import { Duplex } from "node:stream";
import { EventEmitter } from "node:events";

import { currentFileSystem, isMockEnvironmentActive } from "./effect-environment.js";

const require = createRequire(import.meta.url);
const realNet = require("node:net") as typeof import("node:net");

type ListenArgs = unknown[];

let nextPort = 41000;
const servers = new Map<string, VirtualServer>();

function normalizeAddress(args: ListenArgs): { key: string; port?: number; host?: string; path?: string } {
  const first = args[0];
  if (typeof first === "string") return { key: "unix:" + first, path: first };
  if (typeof first === "number") {
    const host = typeof args[1] === "string" ? args[1] : "127.0.0.1";
    const port = first === 0 ? nextPort++ : first;
    return { key: `tcp:${host}:${port}`, port, host };
  }
  if (first && typeof first === "object") {
    const options = first as { port?: number; host?: string; path?: string };
    if (typeof options.path === "string") return { key: "unix:" + options.path, path: options.path };
    const host = options.host ?? "127.0.0.1";
    const port = options.port === 0 ? nextPort++ : (options.port ?? nextPort++);
    return { key: `tcp:${host}:${port}`, port, host };
  }
  const port = nextPort++;
  return { key: `tcp:127.0.0.1:${port}`, port, host: "127.0.0.1" };
}

function normalizeConnect(args: unknown[]): { key: string; port?: number; host?: string; path?: string; cb?: () => void } {
  const last = args[args.length - 1];
  const cb = typeof last === "function" ? (last as () => void) : undefined;
  const values = cb ? args.slice(0, -1) : args;
  const normalized = normalizeAddress(values);
  return { ...normalized, cb };
}

class VirtualSocket extends Duplex {
  peer: VirtualSocket | undefined;
  destroyed = false;
  connecting = false;
  remoteAddress = "127.0.0.1";
  remotePort = 0;
  remoteFamily = "IPv4";
  localAddress = "127.0.0.1";
  localPort = 0;
  #timeout: ReturnType<typeof setTimeout> | undefined;
  #timeoutListener: (() => void) | undefined;
  bytesRead = 0;
  bytesWritten = 0;
  connecting_ = false;

  constructor() {
    super();
  }

  _read(): void {}
  _write(chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    const peer = this.peer;
    if (!peer || peer.destroyed) {
      callback(Object.assign(new Error("This socket has been ended by the other party"), { code: "EPIPE" }));
      return;
    }
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    this.bytesWritten += buffer.length;
    peer.bytesRead += buffer.length;
    peer.push(buffer);
    callback();
  }
  _final(callback: (error?: Error | null) => void): void {
    this.peer?.push(null);
    callback();
  }
  _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.destroyed = true;
    if (this.#timeout) clearTimeout(this.#timeout);
    const peer = this.peer;
    if (peer && !peer.destroyed) {
      peer.destroyed = true;
      peer.push(null);
      peer.emit("close", Boolean(error));
    }
    callback(error);
  }
  setTimeout(ms: number, listener?: () => void): this {
    if (this.#timeout) clearTimeout(this.#timeout);
    this.#timeoutListener = listener;
    if (ms > 0) {
      this.#timeout = setTimeout(() => {
        this.#timeoutListener?.();
        this.emit("timeout");
      }, ms);
      this.#timeout.unref?.();
    }
    return this;
  }
  setNoDelay(): this { return this; }
  setKeepAlive(): this { return this; }
  ref(): this { return this; }
  unref(): this { return this; }
  address(): { address: string; family: string; port: number } {
    return { address: this.localAddress, family: "IPv4", port: this.localPort };
  }
}

class VirtualServer extends EventEmitter {
  listening = false;
  #handler: ((socket: VirtualSocket) => void) | undefined;
  #key: string | undefined;
  #address: { address: string; family: string; port: number } | string | null = null;
  #sockets = new Set<VirtualSocket>();
  maxConnections = Infinity;
  unref() { return this; }
  ref() { return this; }
  constructor(handler?: (socket: VirtualSocket) => void) {
    super();
    this.#handler = handler;
  }
  listen(...args: ListenArgs): this {
    const last = args[args.length - 1];
    const callback = typeof last === "function" ? (last as () => void) : undefined;
    const values = callback ? args.slice(0, -1) : args;
    const normalized = normalizeAddress(values);
    this.#key = normalized.key;
    if (normalized.path) {
      this.#address = normalized.path;
    } else {
      this.#address = { address: normalized.host ?? "127.0.0.1", family: "IPv4", port: normalized.port ?? 0 };
    }
    if (normalized.path && isMockEnvironmentActive()) {
      try {
        const fs = currentFileSystem();
        fs.mkdirSync(normalized.path.slice(0, normalized.path.lastIndexOf("/")) || "/", { recursive: true });
        fs.writeFileSync(normalized.path, "");
      } catch {}
    }
    servers.set(normalized.key, this);
    this.listening = true;
    process.nextTick(() => {
      callback?.();
      this.emit("listening");
    });
    return this;
  }
  address(): { address: string; family: string; port: number } | string | null {
    return this.#address;
  }
  close(callback?: (error?: Error) => void): this {
    const wasListening = this.listening;
    this.listening = false;
    if (this.#key) servers.delete(this.#key);
    if (this.#key?.startsWith("unix:") && isMockEnvironmentActive()) {
      try {
        currentFileSystem().rmSync(this.#key.slice(5), { force: true });
      } catch {}
    }
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
    process.nextTick(() => {
      if (!wasListening) callback?.(Object.assign(new Error("Server is not running"), { code: "ERR_SERVER_NOT_RUNNING" }));
      else callback?.();
      this.emit("close");
    });
    return this;
  }
  closeAllConnections(): void {
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
  }
  accept(client: VirtualSocket): void {
    const serverSocket = new VirtualSocket();
    client.peer = serverSocket;
    serverSocket.peer = client;
    this.#sockets.add(serverSocket);
    serverSocket.once("close", () => this.#sockets.delete(serverSocket));
    process.nextTick(() => {
      if (this.#handler) this.#handler(serverSocket);
      this.emit("connection", serverSocket);
    });
  }
}

export function createServer(
  optionsOrListener?: ((socket: VirtualSocket) => void) | Record<string, unknown>,
  maybeListener?: (socket: VirtualSocket) => void,
): unknown {
  if (!isMockEnvironmentActive()) return realNet.createServer(optionsOrListener as never, maybeListener as never);
  const listener = typeof optionsOrListener === "function" ? optionsOrListener : maybeListener;
  return new VirtualServer(listener);
}

export function createConnection(...args: unknown[]): unknown {
  if (!isMockEnvironmentActive()) return (realNet.createConnection as (...a: unknown[]) => unknown)(...args);
  const { key, cb } = normalizeConnect(args);
  const client = new VirtualSocket();
  const server = servers.get(key);
  if (!server || !server.listening) {
    process.nextTick(() => {
      client.destroyed = true;
      client.emit("error", Object.assign(new Error(`connect ENOENT ${key}`), { code: "ENOENT" }));
      client.emit("close");
    });
    return client;
  }
  server.accept(client);
  process.nextTick(() => {
    cb?.();
    client.emit("connect");
  });
  return client;
}

export const connect = createConnection;

export const Socket = realNet.Socket;
export const Server = realNet.Server;
export const isIP = realNet.isIP;
export const isIPv4 = realNet.isIPv4;
export const isIPv6 = realNet.isIPv6;

const net = {
  createServer,
  createConnection,
  connect,
  Socket,
  Server,
  isIP,
  isIPv4,
  isIPv6,
};
export default net;
