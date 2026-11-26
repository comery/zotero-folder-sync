/**
 * Ports (interfaces) that isolate the sync engine from Zotero.
 * `src/zotero/*` provides real implementations; tests provide in-memory fakes.
 */
import type {
  AttachmentInfo,
  CollectionInfo,
  ItemInfo,
  LibraryInfo,
  LocalFile,
  PendingConflict,
  RecognizedMetadata,
  RunReport,
  Settings,
  SyncState,
} from './types';

export interface ScanOptions {
  rootDir: string;
  recursive: boolean;
  maxDepth: number;
  extensions: string[];
  ignoreExtensions: string[];
  onProgress?: (visited: number) => void;
  shouldCancel?: () => boolean;
}

export interface FsPort {
  scan(options: ScanOptions): Promise<LocalFile[]>;
  /** Content hash (MD5 is fine — used for identity, not security). */
  hashFile(absPath: string): Promise<string>;
  exists(absPath: string): Promise<boolean>;
  /** Join the configured root with a POSIX-style relative path. */
  joinPath(rootDir: string, relPath: string): string;
}

export interface ImportFileInput {
  absPath: string;
  libraryID: number;
  mode: 'copy' | 'link';
}

export interface CreateItemFromAttachmentInput {
  attachmentKey: string;
  libraryID: number;
  collectionKey: string;
  fallbackTitle: string;
  metadata: RecognizedMetadata | null;
  /** Original relative path, stored as a tag-free note on the item? Not used by core. */
  relPath: string;
}

export interface AttachFileInput {
  absPath: string;
  itemKey: string;
  mode: 'copy' | 'link';
  /** Display title for the new attachment, e.g. the file name. */
  title: string;
}

export interface EnsureCollectionInput {
  libraryID: number;
  path: string[];
}

export interface LibraryPort {
  listLibraries(): Promise<LibraryInfo[]>;
  listCollections(libraryID: number): Promise<CollectionInfo[]>;
  getItem(itemKey: string): Promise<ItemInfo | null>;
  findItemByDOI(libraryID: number, doi: string): Promise<ItemInfo | null>;
  /**
   * Find items whose title matches the given (normalized) title.
   * Implementations may be fuzzy on the DB side but must filter strictly here.
   */
  findItemsByTitle(libraryID: number, title: string, year?: string | null): Promise<ItemInfo[]>;
  ensureCollectionPath(input: EnsureCollectionInput): Promise<CollectionInfo>;
  /** Import or link a file as a standalone attachment (no parent item yet). */
  importFile(input: ImportFileInput): Promise<AttachmentInfo>;
  /** Turn a standalone attachment into a child of a newly created parent item. */
  createItemFromAttachment(input: CreateItemFromAttachmentInput): Promise<ItemInfo>;
  /** Attach a file to an existing item as an extra attachment. */
  attachFileToItem(input: AttachFileInput): Promise<AttachmentInfo>;
  /** Reparent an already-imported standalone attachment to an existing item and add it to a collection. */
  attachStandaloneToItem(input: {
    attachmentKey: string;
    itemKey: string;
    collectionKey: string;
  }): Promise<AttachmentInfo>;
  /** Move an item between collections (only removes collections we manage). */
  moveItemCollections(itemKey: string, removeCollectionKeys: string[], addCollectionKey: string): Promise<void>;
  /** Replace the file of an existing attachment: trash it and attach the new file to the same parent. */
  replaceAttachment(input: {
    attachmentKey: string;
    parentItemKey: string;
    absPath: string;
    mode: 'copy' | 'link';
  }): Promise<AttachmentInfo>;
  /** Remove an attachment (used to roll back failed creates and to replace files). */
  trashAttachments(attachmentKeys: string[]): Promise<void>;
  /** Hash of the file behind an attachment, or null when the attachment has no local file. */
  getAttachmentHash(attachmentKey: string): Promise<string | null>;
  /**
   * Update the path of a linked-file attachment after the source file was moved
   * or renamed. Copy-mode attachments ignore this.
   */
  relinkAttachment(attachmentKey: string, absPath: string): Promise<void>;
  /** Collection path label for a key, if it still exists. */
  getCollection(key: string): Promise<CollectionInfo | null>;
  /**
   * Number of direct items in a collection (trashed items included), or -1 if
   * the collection no longer exists.
   */
  countCollectionItems(collectionKey: string): Promise<number>;
  /** Permanently delete a collection. Callers must ensure it is empty. */
  deleteCollection(collectionKey: string): Promise<void>;
}

export interface RecognizeInput {
  attachmentKey: string;
  absPath: string;
  filename: string;
}

export interface MetadataPort {
  recognize(input: RecognizeInput): Promise<RecognizedMetadata | null>;
}

export interface StatePort {
  load(): Promise<SyncState>;
  save(state: SyncState): Promise<void>;
  /** Persist a full report and return its path (or an empty string if unsupported). */
  saveReport(report: RunReport): Promise<string>;
}

export interface NotifierPort {
  start(total: number): void;
  progress(done: number, total: number, message?: string): void;
  finish(report: RunReport): void;
  error(message: string): void;
}

export interface Clock {
  now(): number;
}

export interface EngineDeps {
  fs: FsPort;
  library: LibraryPort;
  metadata: MetadataPort;
  state: StatePort;
  clock: Clock;
  /** Localize a message key with optional `{placeholders}`. */
  t: (key: string, args?: Record<string, string | number>) => string;
  notifier?: NotifierPort;
  log?: (message: string) => void;
}

export interface RunOptions {
  settings: Settings;
  trigger: 'manual' | 'auto';
  dryRun: boolean;
  onProgress?: (progress: import('./types').Progress) => void;
  shouldCancel?: () => boolean;
}

export interface ConflictRunOptions {
  settings: Settings;
  resolutions: { id: string; action: import('./types').ConflictAction }[];
  onProgress?: (progress: import('./types').Progress) => void;
  shouldCancel?: () => boolean;
}

/** Convenience helper used by imports above. */
export type ResolveConflictFn = (conflict: PendingConflict) => import('./types').ConflictAction;
