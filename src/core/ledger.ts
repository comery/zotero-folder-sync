/** Ledger / persisted state helpers (pure functions). */
import type { CollectionInfo, KnownCollection, LedgerEntry, RunReport, SyncState } from './types';
import { STATE_SCHEMA_VERSION } from './types';

export const MAX_HISTORY = 20;

export function createEmptyState(rootDir = '', libraryID = 0): SyncState {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    rootDir,
    libraryID,
    entries: {},
    knownCollections: {},
    pendingConflicts: [],
    lastReport: null,
    history: [],
    lastAttemptAt: 0,
    lastSuccessAt: 0,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function sanitizeEntry(raw: unknown): LedgerEntry | null {
  if (!isObject(raw)) return null;
  const relPath = asString(raw.relPath);
  const hash = asString(raw.hash);
  if (!relPath || !hash) return null;
  const status = raw.status;
  const allowedStatus = ['synced', 'duplicate', 'attached', 'ignored', 'error'];
  return {
    relPath,
    hash,
    size: asNumber(raw.size),
    mtimeMs: asNumber(raw.mtimeMs),
    libraryID: asNumber(raw.libraryID),
    collectionKey: asString(raw.collectionKey),
    collectionPath: Array.isArray(raw.collectionPath)
      ? raw.collectionPath.filter((v): v is string => typeof v === 'string')
      : [],
    itemKey: asString(raw.itemKey),
    attachmentKey: asString(raw.attachmentKey),
    title: asString(raw.title),
    doi: typeof raw.doi === 'string' && raw.doi ? raw.doi : null,
    status: allowedStatus.includes(asString(status)) ? (status as LedgerEntry['status']) : 'synced',
    syncedAt: asNumber(raw.syncedAt),
    lastSeenAt: asNumber(raw.lastSeenAt),
    lastError: typeof raw.lastError === 'string' ? raw.lastError : undefined,
  };
}

/** Defensive load: a corrupt or half-written state file must never break Zotero. */
export function sanitizeState(raw: unknown): SyncState {
  const state = createEmptyState();
  if (!isObject(raw)) return state;
  state.rootDir = asString(raw.rootDir);
  state.libraryID = asNumber(raw.libraryID);
  state.lastAttemptAt = asNumber(raw.lastAttemptAt);
  state.lastSuccessAt = asNumber(raw.lastSuccessAt);
  if (isObject(raw.entries)) {
    for (const [relPath, value] of Object.entries(raw.entries)) {
      const entry = sanitizeEntry(value);
      if (entry) {
        entry.relPath = relPath;
        state.entries[relPath] = entry;
      }
    }
  }
  if (isObject(raw.knownCollections)) {
    for (const [key, value] of Object.entries(raw.knownCollections)) {
      if (!isObject(value) || !key) continue;
      const path = Array.isArray(value.path)
        ? value.path.filter((v): v is string => typeof v === 'string')
        : [];
      const known: KnownCollection = {
        key,
        path,
        parentKey: typeof value.parentKey === 'string' ? value.parentKey : null,
        firstSeenAt: asNumber(value.firstSeenAt),
        lastSeenAt: asNumber(value.lastSeenAt),
      };
      state.knownCollections[key] = known;
    }
  }
  if (Array.isArray(raw.pendingConflicts)) {
    state.pendingConflicts = raw.pendingConflicts.filter(
      (c): c is SyncState['pendingConflicts'][number] =>
        isObject(c) && typeof c.id === 'string' && typeof c.relPath === 'string' && typeof c.type === 'string',
    );
  }
  if (isObject(raw.lastReport)) {
    state.lastReport = raw.lastReport as unknown as RunReport;
  }
  if (Array.isArray(raw.history)) {
    state.history = raw.history
      .filter((h): h is SyncState['history'][number] => isObject(h) && typeof h.id === 'string')
      .slice(-MAX_HISTORY);
  }
  return state;
}

/** Remember a collection created or used by the folder mapping. */
export function recordKnownCollection(
  state: SyncState,
  collection: CollectionInfo,
  now: number,
): void {
  if (!collection.key) return;
  const previous = state.knownCollections[collection.key];
  state.knownCollections[collection.key] = {
    key: collection.key,
    path: collection.path.filter(Boolean),
    parentKey: collection.parentKey ?? null,
    firstSeenAt: previous?.firstSeenAt ?? now,
    lastSeenAt: now,
  };
}

export function forgetKnownCollection(state: SyncState, key: string): void {
  delete state.knownCollections[key];
}

/** Seed ownership information from ledger entries (migration / recovery path). */
export function seedKnownCollectionsFromEntries(state: SyncState): void {
  for (const entry of Object.values(state.entries)) {
    if (!entry.collectionKey || !entry.collectionPath || entry.collectionPath.length === 0) continue;
    if (state.knownCollections[entry.collectionKey]) continue;
    state.knownCollections[entry.collectionKey] = {
      key: entry.collectionKey,
      path: [...entry.collectionPath],
      parentKey: null,
      firstSeenAt: entry.syncedAt || 0,
      lastSeenAt: entry.lastSeenAt || 0,
    };
  }
}

/**
 * Reset environment-specific parts of the ledger when the source folder or the
 * target library changed. History and pending conflicts for the old environment
 * are meaningless, so they are dropped too.
 */
export function prepareStateForRun(
  state: SyncState,
  rootDir: string,
  libraryID: number,
): { state: SyncState; resetReason: 'root' | 'library' | null } {
  let resetReason: 'root' | 'library' | null = null;
  if (state.rootDir && rootDir && state.rootDir !== rootDir) {
    resetReason = 'root';
  } else if (state.libraryID && libraryID && state.libraryID !== libraryID) {
    resetReason = 'library';
  }
  if (resetReason) {
    state.entries = {};
    state.knownCollections = {};
    state.pendingConflicts = [];
    state.lastReport = null;
  }
  state.rootDir = rootDir;
  state.libraryID = libraryID;
  // Migrate ledgers written before `knownCollections` existed: any collection
  // referenced by a synced file is considered managed by the plugin.
  seedKnownCollectionsFromEntries(state);
  return { state, resetReason };
}

export type HashIndex = Map<string, string[]>;

/** Map content hash -> relative paths that produced it. */
export function buildHashIndex(state: SyncState): HashIndex {
  const index: HashIndex = new Map();
  for (const entry of Object.values(state.entries)) {
    if (!entry.hash) continue;
    const list = index.get(entry.hash) ?? [];
    list.push(entry.relPath);
    index.set(entry.hash, list);
  }
  for (const list of index.values()) list.sort();
  return index;
}

export function findEntryByHash(index: HashIndex, hash: string, excludeRelPath?: string): string | null {
  const list = index.get(hash);
  if (!list) return null;
  for (const relPath of list) {
    if (relPath !== excludeRelPath) return relPath;
  }
  return null;
}

export function entryFor(
  relPath: string,
  hash: string,
  size: number,
  mtimeMs: number,
  libraryID: number,
  now: number,
): LedgerEntry {
  return {
    relPath,
    hash,
    size,
    mtimeMs,
    libraryID,
    collectionKey: '',
    collectionPath: [],
    itemKey: '',
    attachmentKey: '',
    title: '',
    doi: null,
    status: 'synced',
    syncedAt: now,
    lastSeenAt: now,
  };
}

export function recordHistory(state: SyncState, report: RunReport): void {
  state.lastReport = report;
  state.history.push({
    id: report.id,
    trigger: report.trigger,
    startedAt: report.startedAt,
    finishedAt: report.finishedAt,
    dryRun: report.dryRun,
    cancelled: report.cancelled,
    counts: report.counts,
  });
  if (state.history.length > MAX_HISTORY) {
    state.history = state.history.slice(-MAX_HISTORY);
  }
}

/** Number of files in the ledger that are inside the configured root. */
export function ledgerSize(state: SyncState): number {
  return Object.keys(state.entries).length;
}
