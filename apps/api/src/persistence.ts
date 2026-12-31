import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { DEMO_CENTER_ID, createSeedStore, demoStore, runInCenter, type CenterHolder, type DemoStore } from './store';

// Where each center's records live, and how a request gets to them.
//
// Routes keep reading and mutating the in-memory store synchronously. Before a
// request, this layer loads the records of the requester's center (and only
// that center) and puts them in scope for store(); once the route has written
// its response, it saves every record the route added, changed or removed
// before the response leaves. Each record is one row (center + collection + id
// → JSON), so two API instances editing different records never overwrite each
// other. Requests to the same center are handled one at a time per instance,
// so a request's changes are never mixed with another's.

/** One record to write; json = null deletes it. */
export interface StorageRow { c: string; i: string; json: string | null }
export interface SyncResult { revision: number; rows: { c: string; i: string; d: unknown; x: boolean }[] }
export interface CommitResult { revision: number; previous: number; applied: boolean }
/** A Supabase Auth user's link to the center and app user they sign in as. */
export interface Member { authUserId: string; centerId: string; userId: string }

/** A sign-up from the sign-in page, waiting for its Square payment. */
export interface PendingSignup { centerName: string; directorName: string }

export interface StorageBackend {
  /** A center's rows written after `since` (deletions included once since > 0) and its latest revision; revision 0 means no such center. */
  sync(centerId: string, since: number): Promise<SyncResult>;
  /** Writes rows to a center as one new revision; with create, makes the center and writes only if it does not exist yet. */
  commit(centerId: string, rows: StorageRow[], create?: boolean): Promise<CommitResult>;
  member(authUserId: string): Promise<Member | undefined>;
  /** Links an auth user to a center's user; false if they are already linked elsewhere. */
  putMember(member: Member): Promise<boolean>;
  /** The center a Square subscription belongs to. */
  subscriptionCenter(subscriptionId: string): Promise<string | undefined>;
  /** Records a subscription's center unless one is recorded already; answers the center it belongs to. */
  claimSubscription(subscriptionId: string, centerId: string, customerId: string): Promise<string>;
  /** Remembers that a director at this email is subscribing an existing center. */
  putCheckout(email: string, centerId: string): Promise<void>;
  /** The center a director at this email asked to subscribe, if they asked in the last 30 days. */
  checkoutCenter(email: string): Promise<string | undefined>;
  /** Remembers what a new director typed on the sign-in page before going to Square's checkout. */
  putSignup(email: string, signup: PendingSignup): Promise<void>;
  /** What a director at this email typed when signing up, if they did in the last 30 days. */
  signupFor(email: string): Promise<PendingSignup | undefined>;
  /** A center's Square OAuth tokens (encrypted by the API before they reach storage). */
  squareTokens(centerId: string): Promise<StoredSquareTokens | undefined>;
  putSquareTokens(centerId: string, tokens: StoredSquareTokens): Promise<void>;
  /** Forgets a center's Square tokens; answers the merchant they were for and how many other centers still link it. */
  removeSquareTokens(centerId: string): Promise<{ merchantId?: string; sharedWith: number }>;
}

/**
 * A center's Square OAuth tokens as storage holds them. accessToken and
 * refreshToken are ciphertext (see squareConnect.ts): the database never holds
 * a usable token.
 */
export interface StoredSquareTokens { merchantId: string; accessToken: string; refreshToken: string; expiresAt: string; scopes: string }

/** Each center's Square tokens, kept apart from its records so they are never sent to a browser. */
export type SquareTokenStore = Pick<StorageBackend, 'squareTokens' | 'putSquareTokens' | 'removeSquareTokens'>;

/** Which center each Square subscription pays for, kept beside the centers. */
export type SubscriptionIndex = Pick<StorageBackend, 'subscriptionCenter' | 'claimSubscription' | 'putCheckout' | 'checkoutCenter' | 'putSignup' | 'signupFor'>;

/** The records of every center the API serves. */
export interface CenterData {
  kind: 'supabase' | 'memory';
  /** Runs the rest of the request against the center in res.locals.centerId, saving its changes before the response leaves. */
  middleware: RequestHandler;
  /** Runs fn against a center's records and saves what it changed. Rejects with CenterNotFound for an unknown center. */
  withCenter<T>(centerId: string, fn: () => T | Promise<T>): Promise<T>;
  /** Stores a brand-new center; false if a center with that id already exists. */
  createCenter(data: DemoStore): Promise<boolean>;
  member(authUserId: string): Promise<Member | undefined>;
  putMember(member: Member): Promise<boolean>;
  subscriptions: SubscriptionIndex;
  squareTokens: SquareTokenStore;
}

export class CenterNotFound extends Error {
  constructor(centerId: string) { super(`Center ${centerId} does not exist.`); }
}

/** Old name, kept for callers that only need the request middleware. */
export type Persistence = CenterData;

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


interface Partition extends CenterHolder {
  baseline: Map<string, string>; // what the database holds, as far as this instance knows
  since: number;
  loaded: boolean;
  queue: Promise<void>;
}

function unavailable(res: Response, end: (body: string) => void, status = 503, error = 'storage_unavailable', message = 'The center database could not be reached. Please try again in a moment.') {
  const body = JSON.stringify({ error, message });
  res.statusCode = status;
  res.removeHeader('ETag');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(body)));
  end(body);
}

function signedOut(res: Response) {
  unavailable(res, body => res.end(body), 401, 'unauthorized', 'Your session has expired. Please sign in again.');
}

const toRows = (rows: Map<string, string>): StorageRow[] => [...rows].map(([key, json]) => { const [c, i] = splitKey(key); return { c, i, json }; });

/**
 * Database-backed centers. With seedDemo, the demo center is created from the
 * seed the first time anyone opens it; otherwise only centers made through
 * createCenter exist.
 */
export function createPersistence(backend: StorageBackend, options: { seedDemo?: boolean } = {}): CenterData {
  const partitions = new Map<string, Partition>();
  const partition = (centerId: string): Partition => {
    let found = partitions.get(centerId);
    if (!found) {
      found = { data: undefined as unknown as DemoStore, baseline: new Map(), since: 0, loaded: false, queue: Promise.resolve() };
      partitions.set(centerId, found);
    }
    return found;
  };

  function adopt(part: Partition, rows: Map<string, string>, revision: number, data: DemoStore) {
    part.baseline = rows;
    part.since = revision;
    part.loaded = true;
    part.data = data;
  }

  async function seedDemo(part: Partition): Promise<void> {
    const data = createSeedStore();
    const rows = snapshot(data);
    const result = await backend.commit(DEMO_CENTER_ID, toRows(rows), true);
    if (!result.applied) return pull(DEMO_CENTER_ID, part); // another instance seeded first — load theirs
    adopt(part, rows, result.revision, data);
  }

  async function pull(centerId: string, part: Partition): Promise<void> {
    const { revision, rows } = await backend.sync(centerId, part.since);
    if (revision === 0) {
      if (centerId === DEMO_CENTER_ID && options.seedDemo && !part.loaded) return seedDemo(part);
      partitions.delete(centerId);
      throw new CenterNotFound(centerId);
    }
    if (rows.length) {
      const next = part.loaded ? new Map(part.baseline) : new Map<string, string>();
      for (const row of rows) {
        const key = rowKey(row.c, row.i);
        if (row.x) next.delete(key); else next.set(key, JSON.stringify(row.d));
      }
      part.data = restore(next);
      part.baseline = next;
    }
    part.since = revision;
    part.loaded = true;
  }

  async function push(centerId: string, part: Partition): Promise<void> {
    const current = snapshot(part.data);
    const changes: StorageRow[] = [];
    for (const [key, json] of current) {
      if (part.baseline.get(key) !== json) { const [c, i] = splitKey(key); changes.push({ c, i, json }); }
    }
    for (const key of part.baseline.keys()) {
      if (!current.has(key)) { const [c, i] = splitKey(key); changes.push({ c, i, json: null }); }
    }
    if (!changes.length) return;
    try {
      const result = await backend.commit(centerId, changes);
      part.baseline = current;
      // If another instance committed in between, keep `since` where it was so
      // the next pull fetches its rows too (ours come back unchanged).
      if (result.previous === part.since) part.since = result.revision;
    } catch (error) {
      part.data = restore(part.baseline); // drop the unsaved changes
      throw error;
    }
  }

  /** Queues work for one center so its requests run one at a time. */
  function enqueue(centerId: string, work: (part: Partition) => Promise<void>): Promise<void> {
    const part = partition(centerId);
    const run = () => work(part);
    const next = part.queue.then(run, run);
    part.queue = next.catch(() => undefined);
    return next;
  }

  async function handle(centerId: string, part: Partition, req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      await pull(centerId, part);
    } catch (error) {
      if (error instanceof CenterNotFound) { signedOut(res); return; }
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
        push(centerId, part).then(() => end(...args), error => {
          console.error('Database save failed:', error);
          if (res.headersSent) end(...args); else unavailable(res, body => end(body));
        }).finally(resolve);
        return res;
      }) as Response['end'];
      runInCenter(part, next);
    });
  }

  return {
    kind: 'supabase',
    middleware: (req, res, next) => {
      const centerId = String(res.locals.centerId ?? '');
      if (!centerId) { signedOut(res); return; }
      void enqueue(centerId, part => handle(centerId, part, req, res, next)).catch(next);
    },
    async withCenter<T>(centerId: string, fn: () => T | Promise<T>): Promise<T> {
      let result: T;
      await enqueue(centerId, async part => {
        await pull(centerId, part);
        try {
          result = await runInCenter(part, fn);
        } catch (error) {
          part.data = restore(part.baseline);
          throw error;
        }
        await push(centerId, part);
      });
      return result!;
    },
    async createCenter(data: DemoStore): Promise<boolean> {
      const rows = snapshot(data);
      const result = await backend.commit(data.center.id, toRows(rows), true);
      if (result.applied) adopt(partition(data.center.id), rows, result.revision, data);
      return result.applied;
    },
    member: authUserId => backend.member(authUserId),
    putMember: member => backend.putMember(member),
    subscriptions: {
      subscriptionCenter: id => backend.subscriptionCenter(id),
      claimSubscription: (id, centerId, customerId) => backend.claimSubscription(id, centerId, customerId),
      putCheckout: (email, centerId) => backend.putCheckout(email, centerId),
      checkoutCenter: email => backend.checkoutCenter(email),
      putSignup: (email, signup) => backend.putSignup(email, signup),
      signupFor: email => backend.signupFor(email),
    },
    squareTokens: {
      squareTokens: centerId => backend.squareTokens(centerId),
      putSquareTokens: (centerId, tokens) => backend.putSquareTokens(centerId, tokens),
      removeSquareTokens: centerId => backend.removeSquareTokens(centerId),
    },
  };
}

/** Square tokens kept in this process's memory (memory mode and tests). */
export function memorySquareTokens(): SquareTokenStore {
  const tokens = new Map<string, StoredSquareTokens>();
  return {
    async squareTokens(centerId) { const found = tokens.get(centerId); return found ? { ...found } : undefined; },
    async putSquareTokens(centerId, value) { tokens.set(centerId, { ...value }); },
    async removeSquareTokens(centerId) {
      const merchantId = tokens.get(centerId)?.merchantId;
      tokens.delete(centerId);
      return { merchantId, sharedWith: merchantId ? [...tokens.values()].filter(item => item.merchantId === merchantId).length : 0 };
    },
  };
}

/** Subscription index kept in this process's memory (memory mode and tests). */
export function memorySubscriptionIndex(): SubscriptionIndex {
  const subscriptions = new Map<string, string>();
  const checkouts = new Map<string, { centerId: string; at: number }>();
  const signups = new Map<string, PendingSignup & { at: number }>();
  return {
    async subscriptionCenter(id) { return subscriptions.get(id); },
    async claimSubscription(id, centerId) {
      if (!subscriptions.has(id)) subscriptions.set(id, centerId);
      return subscriptions.get(id)!;
    },
    async putCheckout(email, centerId) { checkouts.set(email.trim().toLowerCase(), { centerId, at: Date.now() }); },
    async checkoutCenter(email) {
      const found = checkouts.get(email.trim().toLowerCase());
      return found && Date.now() - found.at < 30 * 86_400_000 ? found.centerId : undefined;
    },
    async putSignup(email, signup) { signups.set(email.trim().toLowerCase(), { centerName: signup.centerName, directorName: signup.directorName, at: Date.now() }); },
    async signupFor(email) {
      const found = signups.get(email.trim().toLowerCase());
      return found && Date.now() - found.at < 30 * 86_400_000 ? { centerName: found.centerName, directorName: found.directorName } : undefined;
    },
  };
}

/**
 * Centers kept in this process's memory: the demo center (always present, from
 * store.ts) plus any created while the process runs. Nothing survives a restart.
 */
export function createMemoryCenters(): CenterData {
  const centers = new Map<string, DemoStore>();
  const members = new Map<string, Member>();
  const find = (centerId: string) => centerId === DEMO_CENTER_ID ? demoStore() : centers.get(centerId);
  return {
    kind: 'memory',
    middleware: (_req, res, next) => {
      const data = find(String(res.locals.centerId ?? ''));
      if (!data) { signedOut(res); return; }
      runInCenter({ data }, next);
    },
    async withCenter<T>(centerId: string, fn: () => T | Promise<T>): Promise<T> {
      const data = find(centerId);
      if (!data) throw new CenterNotFound(centerId);
      return runInCenter({ data }, fn);
    },
    async createCenter(data: DemoStore): Promise<boolean> {
      if (find(data.center.id)) return false;
      centers.set(data.center.id, data);
      return true;
    },
    async member(authUserId) { return members.get(authUserId); },
    async putMember(member) {
      const existing = members.get(member.authUserId);
      if (existing) return existing.centerId === member.centerId && existing.userId === member.userId;
      members.set(member.authUserId, member);
      return true;
    },
    subscriptions: memorySubscriptionIndex(),
    squareTokens: memorySquareTokens(),
  };
}

/** Supabase backend: key-guarded RPCs (supabase/migrations) over HTTPS. */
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
    sync: (centerId, since) => rpc<SyncResult>('compass_center_sync', `{"p_key":${key},"p_center":${JSON.stringify(centerId)},"p_since":${since}}`),
    // Record JSON is spliced in as-is rather than parsed and re-serialized.
    commit: (centerId, rows, create = false) => rpc<CommitResult>('compass_center_commit',
      `{"p_key":${key},"p_center":${JSON.stringify(centerId)},"p_create":${create},"p_rows":[${rows.map(row => `{"c":${JSON.stringify(row.c)},"i":${JSON.stringify(row.i)},"d":${row.json ?? 'null'}}`).join(',')}]}`),
    member: async authUserId => (await rpc<Member | null>('compass_member_get', JSON.stringify({ p_key: storageKey, p_auth_user: authUserId }))) ?? undefined,
    putMember: async member => (await rpc<{ applied: boolean }>('compass_member_put', JSON.stringify({ p_key: storageKey, p_auth_user: member.authUserId, p_center: member.centerId, p_user: member.userId }))).applied,
    subscriptionCenter: async id => (await rpc<{ centerId: string | null }>('compass_subscription_get', JSON.stringify({ p_key: storageKey, p_subscription: id }))).centerId ?? undefined,
    claimSubscription: async (id, centerId, customerId) => (await rpc<{ centerId: string }>('compass_subscription_claim', JSON.stringify({ p_key: storageKey, p_subscription: id, p_center: centerId, p_customer: customerId }))).centerId,
    putCheckout: async (email, centerId) => { await rpc('compass_checkout_put', JSON.stringify({ p_key: storageKey, p_email: email, p_center: centerId })); },
    checkoutCenter: async email => (await rpc<{ centerId: string | null }>('compass_checkout_get', JSON.stringify({ p_key: storageKey, p_email: email }))).centerId ?? undefined,
    putSignup: async (email, signup) => { await rpc('compass_signup_put', JSON.stringify({ p_key: storageKey, p_email: email, p_center_name: signup.centerName, p_director_name: signup.directorName })); },
    signupFor: async email => {
      const found = await rpc<{ centerName: string | null; directorName: string | null }>('compass_signup_get', JSON.stringify({ p_key: storageKey, p_email: email }));
      return found.centerName && found.directorName ? { centerName: found.centerName, directorName: found.directorName } : undefined;
    },
    squareTokens: async centerId => (await rpc<StoredSquareTokens | null>('compass_square_tokens_get', JSON.stringify({ p_key: storageKey, p_center: centerId }))) ?? undefined,
    putSquareTokens: async (centerId, tokens) => {
      await rpc('compass_square_tokens_put', JSON.stringify({ p_key: storageKey, p_center: centerId, p_merchant: tokens.merchantId, p_access: tokens.accessToken, p_refresh: tokens.refreshToken, p_expires: tokens.expiresAt || null, p_scopes: tokens.scopes }));
    },
    removeSquareTokens: async centerId => {
      const result = await rpc<{ merchantId: string | null; sharedWith: number }>('compass_square_tokens_delete', JSON.stringify({ p_key: storageKey, p_center: centerId }));
      return { merchantId: result.merchantId ?? undefined, sharedWith: result.sharedWith ?? 0 };
    },
  };
}

/**
 * Database-backed centers from SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and
 * COMPASS_DB_KEY, or undefined (in-memory centers) when none of them is set.
 */
export function createSupabasePersistence(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch, options: { seedDemo?: boolean } = {}): CenterData | undefined {
  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const publishableKey = env.SUPABASE_PUBLISHABLE_KEY?.trim();
  const storageKey = env.COMPASS_DB_KEY?.trim();
  if (!url && !publishableKey && !storageKey) return undefined;
  if (!url || !publishableKey || !storageKey || !/^https:\/\/[^/]+$/.test(url)) {
    throw new Error('Database settings are incomplete: set SUPABASE_URL (https://…), SUPABASE_PUBLISHABLE_KEY and COMPASS_DB_KEY together.');
  }
  return createPersistence(supabaseBackend(url, publishableKey, storageKey, fetchImpl), options);
}
