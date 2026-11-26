/** In-memory implementations of the core ports, used by the unit tests. */
import { createHash } from 'node:crypto';
import { findDuplicate } from '../src/core/duplicate';
import { normalizeTitle, yearFromDate } from '../src/core/filename';
import { createEmptyState, sanitizeState } from '../src/core/ledger';
import { normalizeRelPath, collectionPathKey, extnameOf, basenameOf, dirnameOf } from '../src/core/paths';
import type {
  AttachmentInfo,
  CollectionInfo,
  ItemInfo,
  LedgerEntry,
  LibraryInfo,
  LocalFile,
  RecognizedMetadata,
  RunReport,
  Settings,
  SyncState,
} from '../src/core/types';
import type {
  AttachFileInput,
  CreateItemFromAttachmentInput,
  EngineDeps,
  EnsureCollectionInput,
  ImportFileInput,
  LibraryPort,
  MetadataPort,
  RecognizeInput,
  ScanOptions,
  StatePort,
} from '../src/core/ports';

export function md5(content: string): string {
  return createHash('md5').update(content).digest('hex');
}

export const DEFAULT_SETTINGS: Settings = {
  rootDir: '/library',
  libraryID: 1,
  targetMode: 'mirror',
  rootCollectionName: 'Imported',
  targetCollectionKey: '',
  attachmentMode: 'copy',
  extensions: ['pdf'],
  recursive: true,
  maxDepth: 12,
  ignoreExtensions: [],
  onDuplicate: 'skip',
  onModified: 'keepBoth',
  conflictPolicy: 'ask',
  fetchMetadata: true,
  dryRun: false,
  autoSyncEnabled: false,
  autoSyncIntervalMinutes: 60,
  autoSyncOnStartup: true,
  verifyLibraryItems: true,
  removeEmptyCollections: false,
};

export class FakeFs {
  rootDir = '/library';
  private files = new Map<string, { content: string; mtimeMs: number }>();

  addFile(relPath: string, content: string, mtimeMs = 1_700_000_000_000): string {
    const normalized = normalizeRelPath(relPath);
    this.files.set(normalized, { content, mtimeMs });
    return normalized;
  }

  removeFile(relPath: string): void {
    this.files.delete(normalizeRelPath(relPath));
  }

  moveFile(from: string, to: string): void {
    const data = this.files.get(normalizeRelPath(from));
    if (!data) throw new Error(`missing file ${from}`);
    this.files.delete(normalizeRelPath(from));
    this.files.set(normalizeRelPath(to), data);
  }

  setContent(relPath: string, content: string, mtimeMs: number): void {
    this.files.set(normalizeRelPath(relPath), { content, mtimeMs });
  }

  contentOf(relPath: string): string | undefined {
    return this.files.get(normalizeRelPath(relPath))?.content;
  }

  paths(): string[] {
    return [...this.files.keys()].sort();
  }

  joinPath(rootDir: string, relPath: string): string {
    return `${rootDir}/${normalizeRelPath(relPath)}`;
  }

  async exists(absPath: string): Promise<boolean> {
    return this.files.has(absPath.replace(`${this.rootDir}/`, ''));
  }

  async hashFile(absPath: string): Promise<string> {
    const relPath = absPath.replace(`${this.rootDir}/`, '');
    const data = this.files.get(relPath);
    if (!data) throw new Error(`NotFound: ${absPath}`);
    return md5(data.content);
  }

  async scan(options: ScanOptions): Promise<LocalFile[]> {
    const results: LocalFile[] = [];
    const ignoredExtensions = new Set(
      options.ignoreExtensions.map((ext) => ext.toLowerCase().replace(/^\./, '')),
    );
    for (const [relPath, data] of this.files) {
      const segments = relPath.split('/');
      if (!options.recursive && segments.length > 1) continue;
      if (options.maxDepth > 0 && segments.length - 1 > options.maxDepth) continue;
      if (segments.some((segment) => segment.startsWith('.'))) continue;
      const name = basenameOf(relPath);
      const ext = extnameOf(name);
      if (ignoredExtensions.has(ext)) continue;
      if (options.extensions.length && !options.extensions.includes(ext)) continue;
      results.push({
        relPath,
        dirRelPath: dirnameOf(relPath),
        name,
        ext,
        size: new TextEncoder().encode(data.content).length,
        mtimeMs: data.mtimeMs,
        absPath: this.joinPath(options.rootDir, relPath),
      });
    }
    results.sort((a, b) => a.relPath.localeCompare(b.relPath));
    options.onProgress?.(results.length);
    return results;
  }
}

interface FakeItemRecord {
  key: string;
  id: number;
  itemType: string;
  title: string;
  doi: string;
  year: string;
  collections: Set<string>;
  attachmentKeys: string[];
}

interface FakeAttachmentRecord {
  key: string;
  id: number;
  title: string;
  contentType: string;
  absPath: string;
  hash: string;
  parentKey: string | null;
}

export class FakeLibrary implements LibraryPort {
  collections = new Map<string, CollectionInfo & { parentKey: string | null }>();
  items = new Map<string, FakeItemRecord>();
  attachments = new Map<string, FakeAttachmentRecord>();
  private nextId = 1;
  private fs: FakeFs;
  /** Counters for assertions. */
  stats = { importFile: 0, createItem: 0, attachStandalone: 0, trash: 0, createdCollections: 0 };

  constructor(fs: FakeFs) {
    this.fs = fs;
  }

  private newKey(prefix: string): string {
    return `${prefix}${String(this.nextId++).padStart(5, '0')}`;
  }

  async listLibraries(): Promise<LibraryInfo[]> {
    return [{ id: 1, name: 'My Library', type: 'user', editable: true, filesEditable: true }];
  }

  async listCollections(libraryID: number): Promise<CollectionInfo[]> {
    return [...this.collections.values()]
      .filter((collection) => collection.libraryID === libraryID)
      .map((collection) => {
        const path: string[] = [];
        let current: CollectionInfo | undefined = collection;
        while (current) {
          path.unshift(current.name);
          current = current.parentKey ? this.collections.get(current.parentKey) : undefined;
        }
        return { ...collection, path };
      });
  }

  async getItem(itemKey: string): Promise<ItemInfo | null> {
    const item = this.items.get(itemKey);
    return item ? this.toItemInfo(item) : null;
  }

  private toItemInfo(item: FakeItemRecord): ItemInfo {
    return {
      key: item.key,
      id: item.id,
      itemType: item.itemType,
      title: item.title,
      doi: item.doi,
      year: item.year,
      collections: [...item.collections],
      attachments: item.attachmentKeys
        .map((key) => this.attachments.get(key))
        .filter((attachment): attachment is FakeAttachmentRecord => !!attachment)
        .map((attachment) => ({
          key: attachment.key,
          id: attachment.id,
          title: attachment.title,
          contentType: attachment.contentType,
        })),
    };
  }

  async findItemByDOI(libraryID: number, doi: string): Promise<ItemInfo | null> {
    const target = doi.toLowerCase();
    for (const item of this.items.values()) {
      if (item.doi.toLowerCase() === target) return this.toItemInfo(item);
    }
    return null;
  }

  async findItemsByTitle(libraryID: number, title: string, year?: string | null): Promise<ItemInfo[]> {
    const target = normalizeTitle(title);
    const results: ItemInfo[] = [];
    for (const item of this.items.values()) {
      if (normalizeTitle(item.title) !== target) continue;
      if (year && item.year && year !== item.year) continue;
      results.push(this.toItemInfo(item));
    }
    return results;
  }

  async ensureCollectionPath(input: EnsureCollectionInput): Promise<CollectionInfo> {
    let parentKey: string | null = null;
    let path: string[] = [];
    let collection: CollectionInfo | undefined;
    for (const name of input.path) {
      path = [...path, name];
      const found = [...this.collections.values()].find(
        (candidate) =>
          candidate.libraryID === input.libraryID &&
          (candidate.parentKey ?? null) === parentKey &&
          candidate.name.toLowerCase() === name.toLowerCase(),
      );
      if (found) {
        collection = found;
        parentKey = found.key;
        continue;
      }
      const key = this.newKey('COL');
      collection = {
        key,
        id: this.nextId++,
        name,
        parentKey,
        libraryID: input.libraryID,
        path,
      };
      this.collections.set(key, { ...collection });
      this.stats.createdCollections++;
      parentKey = key;
    }
    if (!collection) throw new Error('empty collection path');
    return { ...collection };
  }

  async getCollection(key: string): Promise<CollectionInfo | null> {
    return this.collections.get(key) ?? null;
  }

  async countCollectionItems(collectionKey: string): Promise<number> {
    if (!this.collections.has(collectionKey)) return -1;
    let count = 0;
    for (const item of this.items.values()) {
      if (item.collections.has(collectionKey)) count++;
    }
    return count;
  }

  async deleteCollection(collectionKey: string): Promise<void> {
    if (!this.collections.has(collectionKey)) return;
    if ((await this.countCollectionItems(collectionKey)) > 0) {
      throw new Error('collection is not empty');
    }
    const hasChild = [...this.collections.values()].some(
      (collection) => collection.parentKey === collectionKey,
    );
    if (hasChild) throw new Error('collection has child collections');
    this.collections.delete(collectionKey);
  }

  async importFile(input: ImportFileInput): Promise<AttachmentInfo> {
    this.stats.importFile++;
    const key = this.newKey('ATT');
    const hash = await this.fs.hashFile(input.absPath);
    const record: FakeAttachmentRecord = {
      key,
      id: this.nextId++,
      title: basenameOf(input.absPath),
      contentType: 'application/pdf',
      absPath: input.absPath,
      hash,
      parentKey: null,
    };
    this.attachments.set(key, record);
    return { key, id: record.id, title: record.title, contentType: record.contentType };
  }

  async createItemFromAttachment(input: CreateItemFromAttachmentInput): Promise<ItemInfo> {
    this.stats.createItem++;
    const attachment = this.attachments.get(input.attachmentKey);
    if (!attachment) throw new Error(`attachment ${input.attachmentKey} not found`);
    const itemType = (input.metadata?.itemJSON?.itemType as string) || 'document';
    const title = (input.metadata?.itemJSON?.title as string) || input.fallbackTitle;
    const date = (input.metadata?.itemJSON?.date as string) || '';
    const item: FakeItemRecord = {
      key: this.newKey('ITEM'),
      id: this.nextId++,
      itemType,
      title,
      doi: (input.metadata?.itemJSON?.DOI as string) || '',
      year: yearFromDate(date),
      collections: new Set(input.collectionKey ? [input.collectionKey] : []),
      attachmentKeys: [attachment.key],
    };
    attachment.parentKey = item.key;
    this.items.set(item.key, item);
    return this.toItemInfo(item);
  }

  async attachFileToItem(input: AttachFileInput): Promise<AttachmentInfo> {
    const item = this.items.get(input.itemKey);
    if (!item) throw new Error(`item ${input.itemKey} not found`);
    const key = this.newKey('ATT');
    const hash = await this.fs.hashFile(input.absPath);
    const record: FakeAttachmentRecord = {
      key,
      id: this.nextId++,
      title: input.title,
      contentType: 'application/pdf',
      absPath: input.absPath,
      hash,
      parentKey: item.key,
    };
    this.attachments.set(key, record);
    item.attachmentKeys.push(key);
    return { key, id: record.id, title: record.title, contentType: record.contentType };
  }

  async attachStandaloneToItem(input: {
    attachmentKey: string;
    itemKey: string;
    collectionKey: string;
  }): Promise<AttachmentInfo> {
    this.stats.attachStandalone++;
    const item = this.items.get(input.itemKey);
    if (!item) throw new Error(`item ${input.itemKey} not found`);
    const attachment = this.attachments.get(input.attachmentKey);
    if (!attachment) throw new Error(`attachment ${input.attachmentKey} not found`);
    attachment.parentKey = item.key;
    if (!item.attachmentKeys.includes(attachment.key)) item.attachmentKeys.push(attachment.key);
    if (input.collectionKey) item.collections.add(input.collectionKey);
    return {
      key: attachment.key,
      id: attachment.id,
      title: attachment.title,
      contentType: attachment.contentType,
    };
  }

  async moveItemCollections(
    itemKey: string,
    removeCollectionKeys: string[],
    addCollectionKey: string,
  ): Promise<void> {
    const item = this.items.get(itemKey);
    if (!item) throw new Error(`item ${itemKey} not found`);
    for (const key of removeCollectionKeys) item.collections.delete(key);
    if (addCollectionKey) item.collections.add(addCollectionKey);
  }

  async replaceAttachment(input: {
    attachmentKey: string;
    parentItemKey: string;
    absPath: string;
    mode: 'copy' | 'link';
  }): Promise<AttachmentInfo> {
    const item = this.items.get(input.parentItemKey);
    if (!item) throw new Error(`item ${input.parentItemKey} not found`);
    const old = this.attachments.get(input.attachmentKey);
    const key = this.newKey('ATT');
    const hash = await this.fs.hashFile(input.absPath);
    const record: FakeAttachmentRecord = {
      key,
      id: this.nextId++,
      title: basenameOf(input.absPath),
      contentType: 'application/pdf',
      absPath: input.absPath,
      hash,
      parentKey: item.key,
    };
    this.attachments.set(key, record);
    item.attachmentKeys = item.attachmentKeys.filter((existing) => existing !== input.attachmentKey);
    item.attachmentKeys.push(key);
    if (old) this.attachments.delete(old.key);
    return { key, id: record.id, title: record.title, contentType: record.contentType };
  }

  async trashAttachments(attachmentKeys: string[]): Promise<void> {
    this.stats.trash += attachmentKeys.length;
    for (const key of attachmentKeys) {
      const attachment = this.attachments.get(key);
      if (!attachment) continue;
      if (attachment.parentKey) {
        const item = this.items.get(attachment.parentKey);
        if (item) item.attachmentKeys = item.attachmentKeys.filter((existing) => existing !== key);
      }
      this.attachments.delete(key);
    }
  }

  async getAttachmentHash(attachmentKey: string): Promise<string | null> {
    return this.attachments.get(attachmentKey)?.hash ?? null;
  }

  async relinkAttachment(attachmentKey: string, absPath: string): Promise<void> {
    const attachment = this.attachments.get(attachmentKey);
    if (attachment) attachment.absPath = absPath;
  }

  // Test helpers ---------------------------------------------------------

  removeItem(itemKey: string): void {
    const item = this.items.get(itemKey);
    if (!item) return;
    for (const attachmentKey of item.attachmentKeys) this.attachments.delete(attachmentKey);
    this.items.delete(itemKey);
  }

  itemCount(): number {
    return this.items.size;
  }

  attachmentCount(): number {
    return this.attachments.size;
  }

  itemsByTitle(): string[] {
    return [...this.items.values()].map((item) => item.title).sort();
  }

  findItemBySourcePath(absPath: string): FakeItemRecord | undefined {
    for (const item of this.items.values()) {
      if (item.attachmentKeys.some((key) => this.attachments.get(key)?.absPath === absPath)) return item;
    }
    return undefined;
  }

  collectionNames(): string[] {
    return [...this.collections.values()].map((collection) => collection.name).sort();
  }
}

export class FakeMetadata implements MetadataPort {
  private byPath = new Map<string, RecognizedMetadata>();
  calls: RecognizeInput[] = [];

  set(absPath: string, metadata: RecognizedMetadata): void {
    this.byPath.set(absPath, metadata);
  }

  async recognize(input: RecognizeInput): Promise<RecognizedMetadata | null> {
    this.calls.push(input);
    return this.byPath.get(input.absPath) ?? null;
  }
}

export function metadataFor(params: {
  doi?: string;
  title: string;
  year?: string;
  itemType?: string;
}): RecognizedMetadata {
  return {
    source: 'doi',
    identifier: params.doi,
    itemJSON: {
      itemType: params.itemType || 'journalArticle',
      title: params.title,
      DOI: params.doi || '',
      date: params.year || '',
    },
  };
}

export class FakeState implements StatePort {
  state: SyncState;
  saved = 0;
  reports: RunReport[] = [];

  constructor(initial?: SyncState) {
    this.state = initial ?? createEmptyState();
  }

  async load(): Promise<SyncState> {
    return sanitizeState(JSON.parse(JSON.stringify(this.state)));
  }

  async save(state: SyncState): Promise<void> {
    this.saved++;
    this.state = sanitizeState(JSON.parse(JSON.stringify(state)));
  }

  async saveReport(report: RunReport): Promise<string> {
    this.reports.push(JSON.parse(JSON.stringify(report)));
    return `/reports/${report.id}.json`;
  }
}

export class FakeClock {
  current = 1_700_000_000_000;
  now(): number {
    return this.current;
  }
  advance(ms: number): number {
    this.current += ms;
    return this.current;
  }
}

export function fakeT(key: string, args?: Record<string, string | number>): string {
  return args && Object.keys(args).length ? `${key}(${JSON.stringify(args)})` : key;
}

export interface Harness {
  fs: FakeFs;
  library: FakeLibrary;
  metadata: FakeMetadata;
  state: FakeState;
  clock: FakeClock;
  deps: EngineDeps;
  settings: Settings;
}

export function createHarness(settingsOverrides: Partial<Settings> = {}): Harness {
  const fs = new FakeFs();
  const library = new FakeLibrary(fs);
  const metadata = new FakeMetadata();
  const state = new FakeState(createEmptyState());
  const clock = new FakeClock();
  const settings: Settings = { ...DEFAULT_SETTINGS, ...settingsOverrides };
  fs.rootDir = settings.rootDir;
  const deps: EngineDeps = {
    fs,
    library,
    metadata,
    state,
    clock,
    t: fakeT,
  };
  return { fs, library, metadata, state, clock, deps, settings };
}

/** Convenience: run one sync and return the report. */
export async function runSync(harness: Harness, overrides: Partial<Settings> = {}) {
  const { SyncEngine } = await import('../src/core/engine');
  const engine = new SyncEngine(harness.deps);
  return engine.run({
    settings: { ...harness.settings, ...overrides },
    trigger: 'manual',
    dryRun: false,
  });
}

export { findDuplicate };
