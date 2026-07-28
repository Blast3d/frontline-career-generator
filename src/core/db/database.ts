import fs from "node:fs";
import path from "node:path";
import initSqlJs, { type Database as SqlJsDb, type SqlJsStatic } from "sql.js";
import { MIGRATIONS } from "./migrations.js";

/** Real SQLite compiled to WASM (sql.js): identical behavior in Electron main and in
 *  tests, zero native rebuilds. The DB lives in memory and is persisted atomically
 *  to disk after every mutating service call (write temp file, then rename). */

let sqlJs: SqlJsStatic | null = null;

async function ensureSqlJs(): Promise<SqlJsStatic> {
  if (sqlJs) return sqlJs;
  // Locate the wasm binary inside node_modules relative to this file at runtime.
  // Anchor for createRequire that works both as ESM (tests, vitest) and after
  // esbuild bundles the electron main to CommonJS (where import.meta is stubbed).
  const anchor = typeof __filename !== "undefined" ? __filename : import.meta.url;
  const require = (await import("node:module")).createRequire(anchor);
  const wasmPath = require.resolve("sql.js/dist/sql-wasm.wasm");
  const wasmBinary = fs.readFileSync(wasmPath);
  sqlJs = await initSqlJs({ wasmBinary: wasmBinary as unknown as ArrayBuffer });
  return sqlJs;
}

export type Row = Record<string, unknown>;

export class Db {
  private transactionDepth = 0;

  private constructor(private db: SqlJsDb, public readonly filePath: string | null) {}

  static async open(filePath: string | null): Promise<Db> {
    const SQL = await ensureSqlJs();
    let db: SqlJsDb;
    if (filePath && fs.existsSync(filePath)) {
      db = new SQL.Database(fs.readFileSync(filePath));
    } else {
      db = new SQL.Database();
    }
    const wrapped = new Db(db, filePath);
    wrapped.migrate();
    return wrapped;
  }

  migrate(): void {
    this.db.run("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    const appliedRows = this.all("SELECT version FROM schema_migrations");
    const applied = new Set(appliedRows.map((r) => Number(r.version)));
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) continue;
      this.db.run("BEGIN");
      try {
        this.db.run(m.sql);
        this.run("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)", [m.version, new Date().toISOString()]);
        this.db.run("COMMIT");
      } catch (e) {
        this.db.run("ROLLBACK");
        throw new Error(`Migration ${m.version} failed: ${(e as Error).message}`);
      }
    }
  }

  run(sql: string, params: unknown[] = []): void {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params as never[]);
      stmt.step();
    } finally {
      stmt.free();
    }
  }

  all(sql: string, params: unknown[] = []): Row[] {
    const stmt = this.db.prepare(sql);
    const rows: Row[] = [];
    try {
      stmt.bind(params as never[]);
      while (stmt.step()) rows.push(stmt.getAsObject() as Row);
    } finally {
      stmt.free();
    }
    return rows;
  }

  get(sql: string, params: unknown[] = []): Row | undefined {
    return this.all(sql, params)[0];
  }

  transaction<T>(fn: () => T): T {
    const depth = this.transactionDepth;
    const savepoint = `fcg_nested_${depth}`;
    this.db.run(depth === 0 ? "BEGIN" : `SAVEPOINT ${savepoint}`);
    this.transactionDepth++;
    try {
      const out = fn();
      this.db.run(depth === 0 ? "COMMIT" : `RELEASE SAVEPOINT ${savepoint}`);
      return out;
    } catch (e) {
      if (depth === 0) {
        this.db.run("ROLLBACK");
      } else {
        this.db.run(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        this.db.run(`RELEASE SAVEPOINT ${savepoint}`);
      }
      throw e;
    } finally {
      this.transactionDepth = depth;
    }
  }

  /** Atomic persist: export → temp file → rename over target. */
  save(): void {
    if (!this.filePath) return;
    const data = this.db.export();
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + ".tmp";
    fs.writeFileSync(tmp, Buffer.from(data));
    fs.renameSync(tmp, this.filePath);
  }

  /** Copy the on-disk db (post-save) to a timestamped backup. Returns backup path. */
  backup(backupDir: string, label: string): string | null {
    if (!this.filePath) return null;
    this.save();
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dest = path.join(backupDir, `${label}-${stamp}.sqlite`);
    fs.copyFileSync(this.filePath, dest);
    return dest;
  }

  close(): void {
    this.db.close();
  }
}
