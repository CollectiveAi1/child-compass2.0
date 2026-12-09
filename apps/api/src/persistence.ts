import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { createSeedStore, replaceStore, store, type DemoStore } from './store';

// Durable storage for the API's working store (store.ts).
//
// Routes keep reading and mutating the in-memory store synchronously; this
// middleware brings that store up to date from the database before a request
// and, once the route has written its response, saves every record the route
// added, changed or removed before the response leaves. Each record is one row
// (collection + id → JSON), so two API instances editing different records never
// overwrite each other. Requests are handled one at a time per instance, so a
// request's changes are never mixed with another's.

/** One record to write; json = null deletes it. */
export interface StorageRow { c: string; i: string; json: string | null }
export interface SyncResult { revision: number; rows: { c: string; i: string; d: unknown; x: boolean }[] }
export interface CommitResult { revision: number; previous: number; applied: boolean }

export interface StorageBackend {
  /** Rows written after `since` (deletions included once since > 0) and the latest revision. */
  sync(since: number): Promise<SyncResult>;
  /** Writes rows as one new revision; with seed, only into a store never written to. */
  commit(rows: StorageRow[], seed?: boolean): Promise<CommitResult>;
}

export interface Persistence { kind: 'supabase'; middleware: RequestHandler }

type CollectionKey = Exclude<keyof DemoStore, 'center'>;
type RecordList = { id: string }[];

const CENTER = 'center';
const ORDER = '__order';
// Every array in the store is a collection; read off the seed so a collection
// added to DemoStore later is persisted without touching this file.
const COLLECTIONS = (Object.keys(createSeedStore()) as (keyof DemoStore)[]).filter((key): key is CollectionKey => key !== CENTER);

const rowKey = (collection: string, id: string) => `${collection}\n${id}`;
const splitKey = (key: string) => { const at = key.indexOf('\n'); return [key.slice(0, at), key.slice(at + 1)] as const; };

/** Store → row key → JSON. Each collection's order is kept as its own row. */
function snapshot(data: DemoStore): Map<string, string> {
  const rows = new Map<string, string>();
  rows.set(rowKey(CENTER, data.center.id), JSON.stringify(data.center));
  for (const collection of COLLECTIONS) {
    const list = data[collection] as RecordList;
    rows.set(rowKey(ORDER, collection), JSON.stringify(list.map(record => record.id)));
    for (const record of list) rows.set(rowKey(collection, record.id), JSON.stringify(record));
  }
  return rows;
}

/** Row key → JSON → a fresh store, each collection in its saved order. */
function restore(rows: Map<string, string>): DemoStore {
  const grouped = new Map<string, Map<string, unknown>>();
  let center: DemoStore['center'] | undefined;
  for (const [key, json] of rows) {
    const [collection, id] = splitKey(key);
    if (collection === ORDER) continue;
    if (collection === CENTER) { center = JSON.parse(json); continue; }
    if (!grouped.has(collection)) grouped.set(collection, new Map());
    grouped.get(collection)!.set(id, JSON.parse(json));
  }
  if (!center) throw new Error('Stored data has no center record.');
  const data = { center } as DemoStore;
  for (const collection of COLLECTIONS) {
    const byId = grouped.get(collection) ?? new Map<string, unknown>();
    const order = rows.get(rowKey(ORDER, collection));
    const list: unknown[] = [];
    for (const id of order ? JSON.parse(order) as string[] : []) {
      if (!byId.has(id)) continue;
      list.push(byId.get(id));
      byId.delete(id);
    }
    // Records missing from the order row (another instance added them while
    // this one rewrote the order) still load, after the ordered ones.
    list.push(...byId.values());
    (data as unknown as Record<string, unknown[]>)[collection] = list;
  }
  return data;
}

export function createPersistence(backend: StorageBackend): Persistence {
  let baseline = new Map<string, string>(); // what the database holds, as far as this instance knows
  let since = 0;
  let loaded = false;
  let queue: Promise<void> = Promise.resolve();

  async function seed(): Promise<void> {
    const data = createSeedStore();
    const rows = snapshot(data);
    const result = await backend.commit([...rows].map(([key, json]) => { const [c, i] = splitKey(key); return { c, i, json }; }), true);
    if (!result.applied) return pull(); // another instance seeded first — load theirs
    baseline = rows;
    since = result.revision;
    loaded = true;
    replaceStore(data);
  }

  async function pull(): Promise<void> {
    const { revision, rows } = await backend.sync(since);
    if (!loaded && revision === 0) return seed();
    if (rows.length) {
      const next = loaded ? new Map(baseline) : new Map<string, string>();
      for (const row of rows) {
        const key = rowKey(row.c, row.i);
        if (row.x) next.delete(key); else next.set(key, JSON.stringify(row.d));
      }
      replaceStore(restore(next));
      baseline = next;
    }
    since = revision;
    loaded = true;
  }

  async function push(): Promise<void> {
    const current = snapshot(store());
    const changes: StorageRow[] = [];
    for (const [key, json] of current) {
      if (baseline.get(key) !== json) { const [c, i] = splitKey(key); changes.push({ c, i, json }); }
    }
    for (const key of baseline.keys()) {
      if (!current.has(key)) { const [c, i] = splitKey(key); changes.push({ c, i, json: null }); }
    }
    if (!changes.length) return;
    try {
      const result = await backend.commit(changes);
      baseline = current;
      // If another instance committed in between, keep `since` where it was so
      // the next pull fetches its rows too (ours come back unchanged).
      if (result.previous === since) since = result.revision;
    } catch (error) {
      replaceStore(restore(baseline)); // drop the unsaved changes
      throw error;
    }
  }

  function unavailable(res: Response, end: (body: string) => void) {
    const body = JSON.stringify({ error: 'storage_unavailable', message: 'The center database could not be reached. Please try again in a moment.' });
    res.statusCode = 503;
    res.removeHeader('ETag');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', String(Buffer.byteLength(body)));
    end(body);
  }

  async function handle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      await pull();
    } catch (error) {
      console.error('Database sync failed:', error);
      unavailable(res, body => res.end(body));
      return;
    }
    await new Promise<void>(resolve => {
      let ending = false;
      // A client that hangs up before the route answers frees the queue; once
      // the route has answered, the queue waits for the save to finish instead.
      res.once('close', () => { if (!ending) resolve(); });
      const end = res.end.bind(res) as (...args: unknown[]) => Response;
      // Hold the response until the route's changes are saved, so a client never
      // sees success for something that was not stored.
      res.end = ((...args: unknown[]) => {
        ending = true;
        res.end = end as Response['end'];
        push().then(() => end(...args), error => {
          console.error('Database save failed:', error);
          if (res.headersSent) end(...args); else unavailable(res, body => end(body));
        }).finally(resolve);
        return res;
      }) as Response['end'];
      next();
    });
  }

  return {
    kind: 'supabase',
    middleware: (req, res, next) => {
      const run = () => handle(req, res, next).catch(next);
      queue = queue.then(run, run);
    },
  };
}

/** Supabase backend: two key-guarded RPCs (supabase/migrations) over HTTPS. */
export function supabaseBackend(url: string, publishableKey: string, storageKey: string, fetchImpl: typeof fetch = fetch): StorageBackend {
  async function rpc<T>(name: string, body: string): Promise<T> {
    const response = await fetchImpl(`${url}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`Supabase ${name} failed with ${response.status}: ${detail.slice(0, 200)}`);
    }
    return response.json() as Promise<T>;
  }
  const key = JSON.stringify(storageKey);
  return {
    sync: since => rpc<SyncResult>('compass_sync', `{"p_key":${key},"p_since":${since}}`),
    // Record JSON is spliced in as-is rather than parsed and re-serialized.
    commit: (rows, seed = false) => rpc<CommitResult>('compass_commit',
      `{"p_key":${key},"p_seed":${seed},"p_rows":[${rows.map(row => `{"c":${JSON.stringify(row.c)},"i":${JSON.stringify(row.i)},"d":${row.json ?? 'null'}}`).join(',')}]}`),
  };
}

/**
 * Persistence from SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and COMPASS_DB_KEY,
 * or undefined (in-memory demo data) when none of them is set.
 */
export function createSupabasePersistence(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): Persistence | undefined {
  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const publishableKey = env.SUPABASE_PUBLISHABLE_KEY?.trim();
  const storageKey = env.COMPASS_DB_KEY?.trim();
  if (!url && !publishableKey && !storageKey) return undefined;
  if (!url || !publishableKey || !storageKey || !/^https:\/\/[^/]+$/.test(url)) {
    throw new Error('Database settings are incomplete: set SUPABASE_URL (https://…), SUPABASE_PUBLISHABLE_KEY and COMPASS_DB_KEY together.');
  }
  return createPersistence(supabaseBackend(url, publishableKey, storageKey, fetchImpl));
}
