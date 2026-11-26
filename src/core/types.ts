/**
 * Domain types for the Folder Sync engine.
 *
 * Everything in `src/core` is free of Zotero APIs so it can be unit-tested with
 * plain Node.js. Zotero-specific behaviour lives behind the ports defined in
 * `ports.ts` and is implemented in `src/zotero/*`.
 */

export type TargetMode = 'mirror' | 'single';
export type AttachmentMode = 'copy' | 'link';
export type OnDuplicate = 'skip' | 'attach' | 'createNew';
export type OnModified = 'keepBoth' | 'replace' | 'skip' | 'ask';
export type ConflictPolicy = 'ask' | 'auto';
export type RunTrigger = 'manual' | 'auto' | 'resolve';

/** User-configurable plugin settings (persisted in Zotero prefs). */
export interface Settings {
  /** Absolute path of the local folder that contains the PDF tree. */
  rootDir: string;
  /** Zotero library ID. `0` means "resolve to the user library at runtime". */
  libraryID: number;
  /** `mirror` recreates the folder tree as nested collections; `single` puts everything in one collection. */
  targetMode: TargetMode;
  /** Name of the top-level collection created in mirror mode. */
  rootCollectionName: string;
  /** Existing collection key used in single mode. */
  targetCollectionKey: string;
  /** `copy` stores files in Zotero storage; `link` only links to the local file. */
  attachmentMode: AttachmentMode;
  /** File extensions to sync (lowercase, without dots). */
  extensions: string[];
  recursive: boolean;
  maxDepth: number;
  /** File types (extensions) that must never be imported, e.g. ['djvu', 'zip']. */
  ignoreExtensions: string[];
  /** What to do when a file matches an item that already exists in the library. */
  onDuplicate: OnDuplicate;
  /** What to do when a previously synced file changed on disk. */
  onModified: OnModified;
  /** `ask` defers ambiguous conflicts to the review UI; `auto` resolves with the configured policies. */
  conflictPolicy: ConflictPolicy;
  /** Use the PDF's DOI / arXiv / ISBN to fetch real metadata instead of filename-only items. */
  fetchMetadata: boolean;
  /** Plan only, perform no writes. */
  dryRun: boolean;
  autoSyncEnabled: boolean;
  autoSyncIntervalMinutes: number;
  autoSyncOnStartup: boolean;
  /** Check that ledger items still exist in Zotero before treating files as up to date. */
  verifyLibraryItems: boolean;
  /**
   * After a sync, remove managed collections that no longer correspond to a
   * folder containing syncable files and contain no items/child collections.
   * The top-level (or single target) collection is never removed.
   */
  removeEmptyCollections: boolean;
}

/** A file discovered by the scanner. */
export interface LocalFile {
  /** POSIX-style path relative to the sync root, e.g. `Books/Physics/a.pdf`. */
  relPath: string;
  /** POSIX-style parent directory relative to the root ('' for files at the root). */
  dirRelPath: string;
  name: string;
  /** Lowercase extension without the dot. */
  ext: string;
  size: number;
  mtimeMs: number;
  absPath: string;
}

export interface LibraryInfo {
  id: number;
  name: string;
  type: string;
  editable: boolean;
  filesEditable: boolean;
}

export interface CollectionInfo {
  key: string;
  id: number;
  name: string;
  parentKey: string | null;
  libraryID: number;
  /** Human-readable path from the library root, e.g. `['Folder Sync', 'Books']`. */
  path: string[];
}

export interface AttachmentInfo {
  key: string;
  id: number;
  title: string;
  contentType: string;
}

export interface ItemInfo {
  key: string;
  id: number;
  itemType: string;
  title: string;
  doi: string;
  year: string;
  /** Collection keys the item belongs to. */
  collections: string[];
  attachments: AttachmentInfo[];
}

/**
 * Metadata fetched from a DOI / arXiv / ISBN / the PDF itself.
 * `itemJSON` is a Zotero item JSON object (as produced by Zotero's translators).
 */
export interface RecognizedMetadata {
  source: 'doi' | 'arxiv' | 'isbn' | 'pdf';
  identifier?: string;
  itemJSON: Record<string, unknown>;
  /** A title extracted from the PDF file itself, used only if filename title is poor. */
  pdfTitle?: string;
}

export type ConflictType = 'file_modified' | 'item_file_mismatch' | 'possible_duplicate';
export type ConflictAction = 'keepBoth' | 'replace' | 'skip' | 'attachSecond' | 'createNew';

/** A conflict that needs a user decision (or one that was auto-resolved and kept for the report). */
export interface PendingConflict {
  id: string;
  type: ConflictType;
  relPath: string;
  collectionPath: string[];
  itemKey?: string;
  attachmentKey?: string;
  title?: string;
  doi?: string | null;
  /** Hash of the file on disk at the time the conflict was detected. */
  hash: string;
  previousHash?: string;
  size: number;
  mtimeMs: number;
  recommended: ConflictAction;
  options: ConflictAction[];
  createdAt: number;
}

export interface ConflictResolution {
  id: string;
  action: ConflictAction;
}

export type ActionKind =
  | 'create'
  | 'attachExisting'
  | 'move'
  | 'addVersion'
  | 'replaceFile'
  | 'skipDuplicate'
  | 'skipUpToDate'
  | 'skipIgnored'
  | 'recreate'
  | 'touch'
  | 'conflict'
  | 'removeCollection';

export interface PlannedAction {
  kind: ActionKind;
  relPath: string;
  file: LocalFile;
  hash: string;
  title?: string;
  doi?: string | null;
  collectionPath?: string[];
  itemKey?: string;
  attachmentKey?: string;
  fromCollectionKey?: string;
  /** Previous ledger path when the file was moved/renamed on disk. */
  fromRelPath?: string;
  conflict?: PendingConflict;
  /** Create a new item even if the library already contains a matching DOI/title. */
  forceCreate?: boolean;
  /** Reason code for skip actions, e.g. `content_duplicate`. */
  reason?: string;
}

export interface AutoResolvedConflict {
  type: ConflictType;
  relPath: string;
  title?: string;
  itemKey?: string;
  resolution: ConflictAction;
}

export interface SyncPlan {
  generatedAt: number;
  rootDir: string;
  libraryID: number;
  dryRun: boolean;
  actions: PlannedAction[];
  /** Collection paths that must exist before applying the plan. */
  collectionsToEnsure: string[][];
  /** Collection paths that currently contain at least one syncable local file. */
  activeCollectionPaths: string[][];
  /** Unresolved conflicts that need a decision before their files can be synced. */
  conflicts: PendingConflict[];
  /** Conflicts detected and decided by policy without user interaction. */
  autoResolved: AutoResolvedConflict[];
  warnings: Issue[];
  stats: {
    files: number;
    hashed: number;
    hashReused: number;
    upToDate: number;
    duplicates: number;
    conflicts: number;
  };
}

/** Structured, localized-on-render diagnostic. */
export interface Issue {
  code: string;
  args?: Record<string, string | number>;
  relPath?: string;
}

export type LedgerStatus = 'synced' | 'duplicate' | 'attached' | 'ignored' | 'error';

export interface LedgerEntry {
  relPath: string;
  hash: string;
  size: number;
  mtimeMs: number;
  libraryID: number;
  collectionKey: string;
  collectionPath: string[];
  /** Key of the parent item (`''` for duplicate entries that we never created). */
  itemKey: string;
  attachmentKey: string;
  title: string;
  doi: string | null;
  status: LedgerStatus;
  syncedAt: number;
  lastSeenAt: number;
  lastError?: string;
}

/** A Zotero collection this plugin has created or used for the folder mapping. */
export interface KnownCollection {
  key: string;
  path: string[];
  parentKey: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
}

export interface SyncState {
  schemaVersion: number;
  rootDir: string;
  libraryID: number;
  entries: Record<string, LedgerEntry>;
  /** Collections managed by this plugin (used for optional empty-collection cleanup). */
  knownCollections: Record<string, KnownCollection>;
  pendingConflicts: PendingConflict[];
  lastReport: RunReport | null;
  history: RunSummary[];
  lastAttemptAt: number;
  lastSuccessAt: number;
}

export type ActionStatus = 'done' | 'skipped' | 'failed' | 'info';

export interface ActionResult {
  kind: ActionKind | 'ensureCollection';
  status: ActionStatus;
  relPath?: string;
  title?: string;
  itemKey?: string;
  attachmentKey?: string;
  collectionPath?: string[];
  /** Localized human-readable detail. */
  detail?: string;
  error?: string;
}

export interface ConflictResult {
  id: string;
  type: ConflictType;
  relPath: string;
  title?: string;
  itemKey?: string;
  state: 'pending' | 'auto-resolved' | 'resolved';
  resolution?: ConflictAction;
  detail?: string;
}

export interface RunCounts {
  scanned: number;
  upToDate: number;
  created: number;
  attached: number;
  moved: number;
  versionsAdded: number;
  replaced: number;
  skippedDuplicates: number;
  skippedIgnored: number;
  recreated: number;
  conflicts: number;
  removedCollections: number;
  errors: number;
}

export function emptyCounts(): RunCounts {
  return {
    scanned: 0,
    upToDate: 0,
    created: 0,
    attached: 0,
    moved: 0,
    versionsAdded: 0,
    replaced: 0,
    skippedDuplicates: 0,
    skippedIgnored: 0,
    recreated: 0,
    conflicts: 0,
    removedCollections: 0,
    errors: 0,
  };
}

export interface RunReport {
  schemaVersion: number;
  id: string;
  trigger: RunTrigger;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  dryRun: boolean;
  cancelled: boolean;
  rootDir: string;
  libraryID: number;
  counts: RunCounts;
  actions: ActionResult[];
  conflicts: ConflictResult[];
  warnings: string[];
  errors: string[];
}

export interface RunSummary {
  id: string;
  trigger: RunTrigger;
  startedAt: number;
  finishedAt: number;
  dryRun: boolean;
  cancelled: boolean;
  counts: RunCounts;
}

export type ProgressPhase = 'scan' | 'plan' | 'apply' | 'done';

export interface Progress {
  phase: ProgressPhase;
  done: number;
  total: number;
  message?: string;
}

export const STATE_SCHEMA_VERSION = 1;
export const REPORT_SCHEMA_VERSION = 1;
