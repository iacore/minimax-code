import { createRequire } from "node:module";
import path from "node:path";

import { currentFileSystem, isMockEnvironmentActive } from "./effect-environment.js";

const require = createRequire(import.meta.url);
const real = require("bun:sqlite") as { Database: any };
const RealDatabase = real.Database;

type Options = Record<string, unknown>;

function wrapStatement<T extends object>(statement: T, persist: () => void): T {
  return new Proxy(statement, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const result = value.apply(target, args);
        if (property === "run" || property === "exec" || property === "finalize") persist();
        return result;
      };
    },
  });
}

/** In-memory bun:sqlite Database that persists to the virtual filesystem in tests. */
export class Database {
  #db: any;
  #path: string | undefined;
  #virtual = false;

  constructor(filename: string | Uint8Array = ":memory:", options: Options = {}) {
    if (typeof filename === "string" && filename !== ":memory:" && filename !== "" && isMockEnvironmentActive()) {
      this.#path = filename;
      this.#virtual = true;
      const fs = currentFileSystem();
      let bytes: Uint8Array | undefined;
      try {
        const data = fs.readFileSync(filename);
        bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
      } catch {
        if (options.fileMustExist === true) throw new Error("unable to open database file");
      }
      if (bytes && bytes.byteLength > 0) {
        this.#db = RealDatabase.deserialize(bytes, options as never);
      } else {
        const parent = path.dirname(filename);
        if (parent && parent !== "/" && !fs.existsSync(parent)) {
          if (options.fileMustExist === true) throw new Error("unable to open database file");
          fs.mkdirSync(parent, { recursive: true });
        }
        this.#db = new RealDatabase(":memory:", options as never);
        this.#persist();
      }
    } else {
      this.#db = new RealDatabase(filename as never, options as never);
    }
  }

  #persist(): void {
    if (!this.#virtual || !this.#path || !isMockEnvironmentActive()) return;
    try {
      currentFileSystem().writeFileSync(this.#path, this.#db.serialize());
    } catch {
      /* the database may already be closed */
    }
  }

  get filename() {
    return this.#path ?? ":memory:";
  }
  get handle() {
    return this.#db.handle;
  }
  get inTransaction() {
    return this.#db.inTransaction;
  }
  prepare(...args: any[]): any {
    return wrapStatement(this.#db.prepare(...args), () => this.#persist());
  }
  query(...args: any[]): any {
    return wrapStatement(this.#db.query(...args), () => this.#persist());
  }
  run(...args: any[]): any {
    const result = this.#db.run(...args);
    this.#persist();
    return result;
  }
  exec(...args: any[]): any {
    const sql = args[0];
    if (this.#virtual && typeof sql === "string" && isMockEnvironmentActive()) {
      const vacuumInto = /^\s*VACUUM\s+INTO\s+'((?:[^']|'')*)'\s*;?\s*$/iu.exec(sql);
      if (vacuumInto) {
        const target = (vacuumInto[1] ?? "").replaceAll("''", "'");
        const fs = currentFileSystem();
        const parent = path.dirname(target);
        if (parent && parent !== "/") fs.mkdirSync(parent, { recursive: true });
        fs.writeFileSync(target, this.#db.serialize());
        this.#persist();
        return this;
      }
    }
    const result = this.#db.exec(...args);
    this.#persist();
    return result;
  }
  transaction(...args: any[]): any {
    const transaction = this.#db.transaction(...args);
    const persist = () => this.#persist();
    const wrapped: any = (...callArgs: unknown[]) => {
      const result = transaction(...callArgs);
      persist();
      return result;
    };
    for (const variant of ["immediate", "deferred", "exclusive"] as const) {
      if (typeof transaction[variant] === "function") {
        wrapped[variant] = (...callArgs: unknown[]) => {
          const result = transaction[variant](...callArgs);
          persist();
          return result;
        };
      }
    }
    return wrapped;
  }
  close(...args: any[]): any {
    this.#persist();
    return this.#db.close(...args);
  }
  serialize(...args: any[]): any {
    return this.#db.serialize(...args);
  }
  loadExtension(...args: any[]): any {
    return this.#db.loadExtension(...args);
  }
  fileControl(...args: any[]): any {
    return this.#db.fileControl(...args);
  }
  clearQueryCache(...args: any[]): any {
    return this.#db.clearQueryCache(...args);
  }
  function(...args: any[]): any {
    return this.#db.function(...args);
  }
  aggregate(...args: any[]): any {
    return this.#db.aggregate(...args);
  }
  onInsert(...args: any[]): any {
    return this.#db.onInsert(...args);
  }
  onUpdate(...args: any[]): any {
    return this.#db.onUpdate(...args);
  }
  onDelete(...args: any[]): any {
    return this.#db.onDelete(...args);
  }
  static deserialize(...args: any[]): any {
    return RealDatabase.deserialize(...args);
  }
}

export default { Database };
