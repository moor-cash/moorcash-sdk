/**
 * The part of IndexedDB that @moor/shielded uses, on SQLite. The phone has no IndexedDB, and a second store would mean a
 * second copy of the code that seals and checks every note. With this, the web's IndexedDbStore and WithdrawalLog run
 * unchanged, and their own tests run against it (vitest.config.ts).
 *
 * Kept from IndexedDB: keys in order with numbers before strings, transactions that apply fully or not at all and commit
 * once no request is left, and upgrades from one version to the next. Left out: indexes, cursors and key ranges.
 */

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

/** expo-sqlite's async calls, which node:sqlite can also provide. */
export interface SqlDatabase {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params: SqlValue[]): Promise<unknown>;
  getAllAsync<T>(sql: string, params: SqlValue[]): Promise<T[]>;
}
export type SqlValue = string | number | Uint8Array;

type Key = string | number;
type Mode = 'readonly' | 'readwrite' | 'versionchange';
type Handler<E = unknown> = ((event: E) => void) | null;

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS idb_databases (name TEXT PRIMARY KEY, version INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS idb_stores (db TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (db, name));
  CREATE TABLE IF NOT EXISTS idb_records (
    db TEXT NOT NULL, store TEXT NOT NULL, key BLOB NOT NULL, value BLOB NOT NULL,
    PRIMARY KEY (db, store, key)
  ) WITHOUT ROWID;
`;

const BYTES = '$bytes';

/** Bytes stay a BLOB; anything else is kept as JSON text, with the bytes in it as hex. A BLOB column converts neither. */
const encode = (value: unknown): SqlValue =>
  value instanceof Uint8Array
    ? value
    : JSON.stringify(value, (_, part: unknown) =>
        part instanceof Uint8Array ? { [BYTES]: bytesToHex(part) } : part,
      );
const decode = (value: unknown): unknown =>
  typeof value === 'string'
    ? JSON.parse(value, (_, part: unknown) =>
        typeof part === 'object' && part !== null && BYTES in part
          ? hexToBytes(part[BYTES] as string)
          : part,
      )
    : Uint8Array.from(value as Uint8Array);

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

class Request<T> {
  result!: T;
  error: Error | null = null;
  transaction: Transaction | null = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onblocked: Handler = null;
  onupgradeneeded: Handler<{ oldVersion: number; newVersion: number }> = null;

  succeed(result: T) {
    this.result = result;
    this.onsuccess?.({ target: this });
  }

  fail(error: unknown) {
    this.error = error instanceof Error ? error : new Error(String(error));
    this.onerror?.({ target: this });
  }
}

function named(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

class Transaction {
  error: Error | null = null;
  oncomplete: Handler = null;
  onabort: Handler = null;
  onerror: Handler = null;
  private queue: (() => Promise<void>)[] = [];
  private state: 'waiting' | 'running' | 'finished' = 'waiting';
  private aborted = false;

  constructor(
    readonly db: Database,
    readonly mode: Mode,
    private readonly scope: readonly string[] | null,
  ) {}

  objectStore(name: string): ObjectStore {
    if ((this.scope && !this.scope.includes(name)) || !this.db.names.includes(name)) {
      throw named('NotFoundError', `no store ${name} in this transaction`);
    }
    return new ObjectStore(this, name);
  }

  abort() {
    if (this.state === 'finished') throw named('InvalidStateError', 'the transaction has ended');
    this.aborted = true;
    this.queue = [];
    this.start();
  }

  request<T>(work: (sql: SqlDatabase) => Promise<T>): Request<T> {
    if (this.aborted || this.state === 'finished') {
      throw named('TransactionInactiveError', 'the transaction has ended');
    }
    const request = new Request<T>();
    request.transaction = this;
    this.queue.push(async () => {
      try {
        const result = await work(this.db.sql);
        if (!this.aborted) request.succeed(result);
      } catch (e) {
        request.fail(e);
        throw e;
      }
    });
    this.start();
    return request;
  }

  /** An upgrade runs inside the open that asked for it, which already holds the lock. */
  private start() {
    if (this.state !== 'waiting' || this.mode === 'versionchange') return;
    this.state = 'running';
    void this.db
      .lock(() => this.run())
      .then(
        () => (this.aborted ? this.onabort : this.oncomplete)?.({ target: this }),
        (e: unknown) => {
          this.error = e instanceof Error ? e : new Error(String(e));
          this.onabort?.({ target: this });
        },
      );
  }

  /** Runs every request, and the ones their answers lead to, as one SQLite transaction. */
  async run(beforeCommit?: () => Promise<void>) {
    const { sql } = this.db;
    await sql.execAsync(this.mode === 'readonly' ? 'BEGIN' : 'BEGIN IMMEDIATE');
    try {
      do {
        for (let next = this.queue.shift(); next; next = this.queue.shift()) await next();
        await nextTask();
      } while (this.queue.length > 0);
      if (!this.aborted) await beforeCommit?.();
      this.state = 'finished';
      await sql.execAsync(this.aborted ? 'ROLLBACK' : 'COMMIT');
    } catch (e) {
      this.state = 'finished';
      this.queue = [];
      await sql.execAsync('ROLLBACK').catch(() => undefined);
      throw e;
    }
  }

  get wasAborted() {
    return this.aborted;
  }
}

class ObjectStore {
  constructor(
    private readonly tx: Transaction,
    readonly name: string,
  ) {}

  private get slot() {
    return [this.tx.db.name, this.name];
  }

  private write(sql: string, params: SqlValue[]) {
    if (this.tx.mode === 'readonly') throw named('ReadOnlyError', 'the transaction is read-only');
    return this.tx.request(async (db) => {
      await db.runAsync(sql, params);
    });
  }

  private column(column: 'key' | 'value') {
    return this.tx.request(async (db) =>
      (
        await db.getAllAsync<{ found: unknown }>(
          `SELECT ${column} AS found FROM idb_records WHERE db = ? AND store = ? ORDER BY key`,
          this.slot,
        )
      ).map((row) => row.found),
    );
  }

  get(key: Key) {
    return this.tx.request(async (db) => {
      const [row] = await db.getAllAsync<{ value: unknown }>(
        'SELECT value FROM idb_records WHERE db = ? AND store = ? AND key = ?',
        [...this.slot, key],
      );
      return row && decode(row.value);
    });
  }

  getAll() {
    return this.tx.request(async (db) =>
      (
        await db.getAllAsync<{ value: unknown }>(
          'SELECT value FROM idb_records WHERE db = ? AND store = ? ORDER BY key',
          this.slot,
        )
      ).map((row) => decode(row.value)),
    );
  }

  getAllKeys() {
    return this.column('key');
  }

  put(value: unknown, key: Key) {
    return this.write(
      'INSERT OR REPLACE INTO idb_records (db, store, key, value) VALUES (?, ?, ?, ?)',
      [...this.slot, key, encode(value)],
    );
  }

  delete(key: Key) {
    return this.write('DELETE FROM idb_records WHERE db = ? AND store = ? AND key = ?', [
      ...this.slot,
      key,
    ]);
  }

  clear() {
    return this.write('DELETE FROM idb_records WHERE db = ? AND store = ?', this.slot);
  }

  count() {
    return this.tx.request(async (db) => {
      const [row] = await db.getAllAsync<{ found: number }>(
        'SELECT COUNT(*) AS found FROM idb_records WHERE db = ? AND store = ?',
        this.slot,
      );
      return row?.found ?? 0;
    });
  }
}

class Database {
  onversionchange: Handler = null;
  onclose: Handler = null;
  /** The upgrade in progress, the only time stores can be added or removed. */
  upgrade: Transaction | null = null;
  private closed = false;

  constructor(
    readonly name: string,
    readonly version: number,
    readonly names: string[],
    readonly sql: SqlDatabase,
    readonly lock: <T>(work: () => Promise<T>) => Promise<T>,
    private readonly onClosed: (db: Database) => void,
  ) {}

  get objectStoreNames(): readonly string[] {
    return [...this.names].sort();
  }

  transaction(stores: string | string[], mode: Mode = 'readonly') {
    if (this.closed) throw named('InvalidStateError', 'the database is closed');
    const scope = typeof stores === 'string' ? [stores] : stores;
    const missing = scope.find((name) => !this.names.includes(name));
    if (missing !== undefined) throw named('NotFoundError', `no store ${missing}`);
    return new Transaction(this, mode, scope);
  }

  createObjectStore(name: string) {
    const upgrade = this.upgrading();
    if (this.names.includes(name)) throw named('ConstraintError', `store ${name} exists already`);
    this.names.push(name);
    upgrade.request((sql) =>
      sql.runAsync('INSERT INTO idb_stores (db, name) VALUES (?, ?)', [this.name, name]),
    );
    return upgrade.objectStore(name);
  }

  deleteObjectStore(name: string) {
    const upgrade = this.upgrading();
    const at = this.names.indexOf(name);
    if (at < 0) throw named('NotFoundError', `no store ${name}`);
    this.names.splice(at, 1);
    upgrade.request(async (sql) => {
      await sql.runAsync('DELETE FROM idb_records WHERE db = ? AND store = ?', [this.name, name]);
      await sql.runAsync('DELETE FROM idb_stores WHERE db = ? AND name = ?', [this.name, name]);
    });
  }

  close() {
    this.closed = true;
    this.onClosed(this);
  }

  private upgrading() {
    if (!this.upgrade) throw named('InvalidStateError', 'stores change only during an upgrade');
    return this.upgrade;
  }
}

class Factory {
  /** One connection, so one transaction at a time. */
  private last: Promise<unknown>;
  private readonly connections = new Set<Database>();

  constructor(private readonly sql: SqlDatabase) {
    this.last = sql.execAsync(SCHEMA);
    this.last.catch(() => undefined);
  }

  private readonly lock = <T>(work: () => Promise<T>): Promise<T> => {
    const turn = this.last.then(work, work);
    this.last = turn.catch(() => undefined);
    return turn;
  };

  /** Tells every open connection that its database is about to change, so that it can let go of it. */
  private announce(name: string) {
    for (const db of [...this.connections])
      if (db.name === name) db.onversionchange?.({ target: db });
  }

  async databases(): Promise<{ name: string; version: number }[]> {
    return this.lock(() =>
      this.sql.getAllAsync<{ name: string; version: number }>(
        'SELECT name, version FROM idb_databases ORDER BY name',
        [],
      ),
    );
  }

  open(name: string, version?: number): Request<Database> {
    if (version !== undefined && !(Number.isInteger(version) && version > 0)) {
      throw new TypeError('a version is a positive integer');
    }
    const request = new Request<Database>();
    void this.lock(() => this.openNow(request, name, version)).then(
      (db) => {
        request.transaction = null;
        request.succeed(db);
      },
      (e: unknown) => request.fail(e),
    );
    return request;
  }

  private async openNow(request: Request<Database>, name: string, wanted?: number) {
    const { sql, lock } = this;
    const [row] = await sql.getAllAsync<{ version: number }>(
      'SELECT version FROM idb_databases WHERE name = ?',
      [name],
    );
    const oldVersion = row?.version ?? 0;
    const version = wanted ?? (oldVersion || 1);
    if (version < oldVersion) {
      throw named('VersionError', `the database is at version ${oldVersion}, not ${version}`);
    }
    const stores = await sql.getAllAsync<{ name: string }>(
      'SELECT name FROM idb_stores WHERE db = ?',
      [name],
    );
    const db = new Database(
      name,
      version,
      stores.map((s) => s.name),
      sql,
      lock,
      (closed) => this.connections.delete(closed),
    );
    if (version > oldVersion) this.announce(name);
    this.connections.add(db);
    if (version === oldVersion) return db;

    const upgrade = new Transaction(db, 'versionchange', null);
    db.upgrade = upgrade;
    request.result = db;
    request.transaction = upgrade;
    request.onupgradeneeded?.({ oldVersion, newVersion: version });
    await upgrade.run(async () => {
      await sql.runAsync('INSERT OR REPLACE INTO idb_databases (name, version) VALUES (?, ?)', [
        name,
        version,
      ]);
    });
    db.upgrade = null;
    if (upgrade.wasAborted) throw named('AbortError', 'the upgrade was aborted');
    return db;
  }

  deleteDatabase(name: string): Request<undefined> {
    const request = new Request<undefined>();
    void this.lock(async () => {
      this.announce(name);
      await this.sql.execAsync('BEGIN IMMEDIATE');
      try {
        await this.sql.runAsync('DELETE FROM idb_records WHERE db = ?', [name]);
        await this.sql.runAsync('DELETE FROM idb_stores WHERE db = ?', [name]);
        await this.sql.runAsync('DELETE FROM idb_databases WHERE name = ?', [name]);
        await this.sql.execAsync('COMMIT');
      } catch (e) {
        await this.sql.execAsync('ROLLBACK').catch(() => undefined);
        throw e;
      }
    }).then(
      () => request.succeed(undefined),
      (e: unknown) => request.fail(e),
    );
    return request;
  }
}

/** Only what the class comment lists behaves like IndexedDB; the type is what @moor/shielded asks for. */
export const sqliteIndexedDB = (sql: SqlDatabase): IDBFactory =>
  new Factory(sql) as unknown as IDBFactory;
