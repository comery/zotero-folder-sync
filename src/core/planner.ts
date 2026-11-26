/**
 * Planning phase.
 *
 * Read-only: scans the folder tree and the Zotero library to decide what a sync
 * would do. Nothing in this module writes to Zotero, which makes "Preview"
 * (dry run) and unit testing straightforward.
 */
import { createConflict } from './conflicts';
import { CancelledError, PlanError } from './errors';
import { findDuplicate } from './duplicate';
import { normalizeTitle, parseFilename } from './filename';
import type { ParsedFilename } from './filename';
import { buildHashIndex, findEntryByHash } from './ledger';
import { buildMirrorPath, collectionPathKey, splitDirSegments } from './paths';
import type { FsPort, LibraryPort } from './ports';
import type {
  AutoResolvedConflict,
  CollectionInfo,
  ItemInfo,
  Issue,
  LedgerEntry,
  LocalFile,
  PlannedAction,
  PendingConflict,
  Progress,
  Settings,
  SyncPlan,
  SyncState,
} from './types';

type ParsedName = ParsedFilename;

export interface PlannerInput {
  settings: Settings;
  state: SyncState;
  libraryID: number;
  collections: CollectionInfo[];
  files: LocalFile[];
  fs: FsPort;
  library: LibraryPort;
  now: number;
  shouldCancel?: () => boolean;
  onProgress?: (progress: Progress) => void;
}

interface CollectionIndex {
  byPathKey: Map<string, CollectionInfo>;
  byKey: Map<string, CollectionInfo>;
}

const MAX_ISSUES = 300;

function checkCancelled(shouldCancel?: () => boolean): void {
  if (shouldCancel?.()) throw new CancelledError();
}

function buildCollectionIndex(collections: CollectionInfo[]): CollectionIndex {
  const byPathKey = new Map<string, CollectionInfo>();
  const byKey = new Map<string, CollectionInfo>();
  for (const collection of collections) {
    byKey.set(collection.key, collection);
    const key = collectionPathKey(collection.path);
    if (!byPathKey.has(key)) byPathKey.set(key, collection);
  }
  return { byPathKey, byKey };
}

interface DuplicateDecision {
  action?: PlannedAction;
  conflict?: PendingConflict;
  autoResolved?: AutoResolvedConflict;
}

function decideDuplicate(
  input: PlannerInput,
  file: LocalFile,
  hash: string,
  targetPath: string[],
  parsed: ParsedName,
  match: import('./duplicate').DuplicateMatch,
): DuplicateDecision {
  const { settings, now } = input;
  const base = {
    relPath: file.relPath,
    file,
    hash,
    title: match.item.title || parsed.title,
    doi: parsed.doi,
    collectionPath: targetPath,
    itemKey: match.item.key,
  };

  if (match.sameHash) {
    return {
      action: { ...base, kind: 'skipDuplicate', reason: 'already_in_library' },
    };
  }

  switch (settings.onDuplicate) {
    case 'skip':
      return {
        action: { ...base, kind: 'skipDuplicate', reason: 'library_duplicate' },
        autoResolved: {
          type: 'item_file_mismatch',
          relPath: file.relPath,
          title: match.item.title,
          itemKey: match.item.key,
          resolution: 'skip',
        },
      };
    case 'createNew':
      return { action: { ...base, kind: 'create', forceCreate: true, title: parsed.title } };
    case 'attach':
    default:
      if (settings.conflictPolicy === 'ask') {
        const conflict = createConflict({
          type: 'item_file_mismatch',
          file,
          collectionPath: targetPath,
          hash,
          createdAt: now,
          itemKey: match.item.key,
          title: match.item.title,
          doi: parsed.doi,
          recommended: 'attachSecond',
        });
        return { conflict };
      }
      return { action: { ...base, kind: 'attachExisting' } };
  }
}

function planCreate(
  file: LocalFile,
  hash: string,
  targetPath: string[],
  parsed: ParsedName,
): PlannedAction {
  return {
    kind: 'create',
    relPath: file.relPath,
    file,
    hash,
    title: parsed.title,
    doi: parsed.doi,
    collectionPath: targetPath,
  };
}

/**
 * Compute the collection path a file should live in.
 * Throws PlanError when single-collection mode points at a missing collection.
 */
export function targetCollectionPathFor(
  settings: Settings,
  file: LocalFile,
  index: CollectionIndex,
): string[] {
  if (settings.targetMode === 'single') {
    const collection = index.byKey.get(settings.targetCollectionKey);
    if (!collection) {
      throw new PlanError('validation.targetCollectionMissing');
    }
    return collection.path;
  }
  return buildMirrorPath(settings.rootCollectionName, splitDirSegments(file.dirRelPath));
}

export async function buildPlan(input: PlannerInput): Promise<SyncPlan> {
  const { settings, state, fs, library, now } = input;
  const libraryID = input.libraryID;
  const index = buildCollectionIndex(input.collections);
  const issues: Issue[] = [];
  const actions: PlannedAction[] = [];
  const autoResolved: AutoResolvedConflict[] = [];
  const conflicts: PendingConflict[] = [];
  const collectionsToEnsure = new Map<string, string[]>();
  const activeCollectionPaths = new Map<string, string[]>();

  const pushIssue = (issue: Issue): void => {
    if (issues.length < MAX_ISSUES) issues.push(issue);
  };

  const files = [...input.files].sort((a, b) => a.relPath.localeCompare(b.relPath));
  const hashByPath = new Map<string, string>();
  const parsedByPath = new Map<string, ParsedName>();
  let hashed = 0;
  let hashReused = 0;

  const ensureCollection = (path: string[]): void => {
    const key = collectionPathKey(path);
    if (!index.byPathKey.has(key) && !collectionsToEnsure.has(key)) {
      collectionsToEnsure.set(key, path);
    }
  };

  // ---------------------------------------------------------------------
  // 1. Content hashes (reuse the ledger cache for untouched files)
  // ---------------------------------------------------------------------
  let processed = 0;
  for (const file of files) {
    checkCancelled(input.shouldCancel);
    const entry = state.entries[file.relPath];
    try {
      if (entry && entry.hash && entry.size === file.size && entry.mtimeMs === file.mtimeMs) {
        hashByPath.set(file.relPath, entry.hash);
        hashReused++;
      } else {
        hashByPath.set(file.relPath, await fs.hashFile(file.absPath));
        hashed++;
      }
      parsedByPath.set(file.relPath, parseFilename(file.name));
    } catch (error) {
      pushIssue({
        code: 'issue.hashFailed',
        args: { file: file.relPath, error: String((error as Error)?.message || error) },
        relPath: file.relPath,
      });
    }
    processed++;
    input.onProgress?.({ phase: 'plan', done: processed, total: files.length, message: file.relPath });
  }

  const hashIndex = buildHashIndex(state);

  // ---------------------------------------------------------------------
  // 2. Files whose content already exists in the ledger are duplicates.
  //    (New files only; a changed file is handled as a modification below.)
  // ---------------------------------------------------------------------
  const scannedRelPaths = new Set(files.map((file) => file.relPath));
  const preSkipped = new Map<string, { reason: string; itemKey?: string }>();
  /** New path -> ledger entry of a file that was moved/renamed on disk. */
  const moveCandidates = new Map<string, LedgerEntry>();
  const newFilesByHash = new Map<string, LocalFile[]>();
  for (const file of files) {
    const hash = hashByPath.get(file.relPath);
    if (!hash) continue;
    if (state.entries[file.relPath]) continue;
    const list = newFilesByHash.get(hash) ?? [];
    list.push(file);
    newFilesByHash.set(hash, list);
  }
  for (const [hash, group] of newFilesByHash) {
    const existingRelPath = findEntryByHash(hashIndex, hash);
    if (existingRelPath) {
      const existingEntry = state.entries[existingRelPath];
      // If the old path vanished from disk, this is the same file moved/renamed:
      // treat the first new path as a move instead of a duplicate.
      if (existingEntry && !scannedRelPaths.has(existingRelPath) && existingEntry.status !== 'error') {
        const [first, ...rest] = group;
        moveCandidates.set(first.relPath, existingEntry);
        for (const file of rest) {
          preSkipped.set(file.relPath, {
            reason: 'content_duplicate',
            itemKey: existingEntry.itemKey || undefined,
          });
        }
        continue;
      }
      for (const file of group) {
        preSkipped.set(file.relPath, {
          reason: 'content_duplicate',
          itemKey: existingEntry?.itemKey || undefined,
        });
      }
      continue;
    }
    // Two new local files with identical content: keep the first, skip the rest.
    const [first, ...rest] = group;
    for (const file of rest) {
      preSkipped.set(file.relPath, { reason: 'content_duplicate' });
    }
  }

  // ---------------------------------------------------------------------
  // 3. Decide an action per file
  // ---------------------------------------------------------------------
  let upToDate = 0;
  let duplicates = 0;
  processed = 0;

  for (const file of files) {
    checkCancelled(input.shouldCancel);
    processed++;
    input.onProgress?.({ phase: 'plan', done: processed, total: files.length, message: file.relPath });

    const hash = hashByPath.get(file.relPath);
    if (!hash) continue;
    const parsed = parsedByPath.get(file.relPath) ?? parseFilename(file.name);
    const targetPath = targetCollectionPathFor(settings, file, index);
    const activePathKey = collectionPathKey(targetPath);
    if (!activeCollectionPaths.has(activePathKey)) {
      activeCollectionPaths.set(activePathKey, targetPath);
    }
    const entry = state.entries[file.relPath];

    const preSkip = preSkipped.get(file.relPath);
    if (preSkip) {
      duplicates++;
      actions.push({
        kind: 'skipDuplicate',
        relPath: file.relPath,
        file,
        hash,
        itemKey: preSkip.itemKey,
        title: parsed.title,
        doi: parsed.doi,
        collectionPath: targetPath,
        reason: preSkip.reason,
      });
      continue;
    }

    // Same content found at a new path while the old path is gone: relocate.
    const moveFrom = moveCandidates.get(file.relPath);
    if (moveFrom) {
      let item: ItemInfo | null = null;
      if (settings.verifyLibraryItems && moveFrom.itemKey) {
        try {
          item = await library.getItem(moveFrom.itemKey);
        } catch {
          item = null;
        }
      }
      if (settings.verifyLibraryItems && moveFrom.itemKey && !item) {
        ensureCollection(targetPath);
        pushIssue({
          code: 'issue.itemMissingRecreate',
          args: { title: moveFrom.title },
          relPath: file.relPath,
        });
        actions.push({
          kind: 'recreate',
          relPath: file.relPath,
          file,
          hash,
          title: moveFrom.title || parsed.title,
          doi: moveFrom.doi || parsed.doi,
          collectionPath: targetPath,
        });
        continue;
      }
      if (moveFrom.itemKey) ensureCollection(targetPath);
      actions.push({
        kind: 'move',
        relPath: file.relPath,
        file,
        hash,
        title: moveFrom.title || parsed.title,
        doi: moveFrom.doi || parsed.doi,
        collectionPath: targetPath,
        itemKey: moveFrom.itemKey,
        attachmentKey: moveFrom.attachmentKey,
        fromCollectionKey: moveFrom.collectionKey,
        fromRelPath: moveFrom.relPath,
        reason: moveFrom.itemKey ? 'relocated' : 'relocated_ledger_only',
      });
      continue;
    }

    // Previously ignored / duplicated files are skipped until their content changes.
    if (entry && (entry.status === 'ignored' || entry.status === 'duplicate')) {
      if (entry.hash === hash) {
        actions.push({
          kind: 'skipIgnored',
          relPath: file.relPath,
          file,
          hash,
          title: entry.title,
          doi: entry.doi,
          collectionPath: targetPath,
          itemKey: entry.itemKey,
          reason: entry.status,
        });
        continue;
      }
      // Content changed: fall through and treat it as a new file.
    }

    const entryUsable =
      entry && entry.status !== 'ignored' && entry.status !== 'duplicate' && entry.status !== 'error';

    if (entry && entryUsable) {
      let item: ItemInfo | null = null;
      if (settings.verifyLibraryItems && entry.itemKey) {
        try {
          item = await library.getItem(entry.itemKey);
        } catch {
          item = null;
        }
      }

      if (settings.verifyLibraryItems && entry.itemKey && !item) {
        ensureCollection(targetPath);
        pushIssue({
          code: 'issue.itemMissingRecreate',
          args: { title: entry.title },
          relPath: file.relPath,
        });
        actions.push({
          kind: 'recreate',
          relPath: file.relPath,
          file,
          hash,
          title: parsed.title,
          doi: parsed.doi,
          collectionPath: targetPath,
        });
        continue;
      }

      if (hash !== entry.hash) {
        // The local file changed since the last sync.
        switch (settings.onModified) {
          case 'ask': {
            const conflict = createConflict({
              type: 'file_modified',
              file,
              collectionPath: targetPath,
              hash,
              previousHash: entry.hash,
              createdAt: now,
              itemKey: entry.itemKey,
              attachmentKey: entry.attachmentKey,
              title: entry.title,
              doi: entry.doi,
              recommended: 'keepBoth',
            });
            conflicts.push(conflict);
            actions.push({
              kind: 'conflict',
              relPath: file.relPath,
              file,
              hash,
              title: entry.title,
              doi: entry.doi,
              collectionPath: targetPath,
              itemKey: entry.itemKey,
              conflict,
            });
            break;
          }
          case 'replace':
            actions.push({
              kind: 'replaceFile',
              relPath: file.relPath,
              file,
              hash,
              title: entry.title,
              doi: entry.doi,
              collectionPath: targetPath,
              itemKey: entry.itemKey,
              attachmentKey: entry.attachmentKey,
            });
            break;
          case 'skip':
            actions.push({
              kind: 'skipDuplicate',
              relPath: file.relPath,
              file,
              hash,
              title: entry.title,
              doi: entry.doi,
              collectionPath: targetPath,
              itemKey: entry.itemKey,
              reason: 'modified_skipped',
            });
            autoResolved.push({
              type: 'file_modified',
              relPath: file.relPath,
              title: entry.title,
              itemKey: entry.itemKey,
              resolution: 'skip',
            });
            break;
          case 'keepBoth':
          default:
            actions.push({
              kind: 'addVersion',
              relPath: file.relPath,
              file,
              hash,
              title: entry.title,
              doi: entry.doi,
              collectionPath: targetPath,
              itemKey: entry.itemKey,
              attachmentKey: entry.attachmentKey,
            });
            break;
        }
        continue;
      }

      // Content unchanged: check collection membership, then timestamps.
      const pathChanged = collectionPathKey(entry.collectionPath) !== collectionPathKey(targetPath);
      const membershipLost =
        entry.status === 'synced' &&
        !!entry.collectionKey &&
        !!item &&
        !item.collections.includes(entry.collectionKey);
      if (pathChanged || membershipLost) {
        ensureCollection(targetPath);
        actions.push({
          kind: 'move',
          relPath: file.relPath,
          file,
          hash,
          title: entry.title,
          doi: entry.doi,
          collectionPath: targetPath,
          itemKey: entry.itemKey,
          fromCollectionKey: membershipLost ? '' : entry.collectionKey,
        });
        continue;
      }

      if (entry.size !== file.size || entry.mtimeMs !== file.mtimeMs) {
        actions.push({ kind: 'touch', relPath: file.relPath, file, hash });
        continue;
      }

      upToDate++;
      actions.push({
        kind: 'skipUpToDate',
        relPath: file.relPath,
        file,
        hash,
        title: entry.title,
        itemKey: entry.itemKey,
      });
      continue;
    }

    // ---------------------------------------------------------------
    // New file (or a previously ignored/failed one)
    // ---------------------------------------------------------------
    let match: import('./duplicate').DuplicateMatch | null = null;
    try {
      match = await findDuplicate(library, libraryID, {
        doi: parsed.doi,
        title: parsed.title,
        year: parsed.year,
        hash,
      });
    } catch (error) {
      pushIssue({
        code: 'issue.duplicateCheckFailed',
        args: { error: String((error as Error)?.message || error) },
        relPath: file.relPath,
      });
    }

    if (match) {
      const decision = decideDuplicate(input, file, hash, targetPath, parsed, match);
      if (decision.conflict) {
        conflicts.push(decision.conflict);
        actions.push({
          kind: 'conflict',
          relPath: file.relPath,
          file,
          hash,
          title: decision.conflict.title,
          doi: parsed.doi,
          collectionPath: targetPath,
          itemKey: match.item.key,
          conflict: decision.conflict,
        });
      }
      if (decision.action) {
        if (decision.action.kind === 'skipDuplicate') duplicates++;
        else ensureCollection(targetPath);
        actions.push(decision.action);
      }
      if (decision.autoResolved) autoResolved.push(decision.autoResolved);
      continue;
    }

    ensureCollection(targetPath);
    actions.push(planCreate(file, hash, targetPath, parsed));
  }

  // ---------------------------------------------------------------------
  // 4. Files in the ledger that disappeared from disk (informational only)
  // ---------------------------------------------------------------------
  const scanned = new Set(files.map((file) => file.relPath));
  const relocated = new Set([...moveCandidates.values()].map((entry) => entry.relPath));
  for (const entry of Object.values(state.entries)) {
    if (scanned.has(entry.relPath) || relocated.has(entry.relPath)) continue;
    pushIssue({ code: 'issue.missingLocal', args: { title: entry.title }, relPath: entry.relPath });
  }

  // ---------------------------------------------------------------------
  // 5. Possible duplicates among files that will create new items
  // ---------------------------------------------------------------------
  const createdByTitle = new Map<string, PlannedAction[]>();
  for (const action of actions) {
    if (action.kind !== 'create' || !action.collectionPath) continue;
    const titleKey = normalizeTitle(action.title || action.file.name);
    if (!titleKey) continue;
    const key = collectionPathKey(action.collectionPath) + '\u0000' + titleKey;
    const list = createdByTitle.get(key) ?? [];
    list.push(action);
    createdByTitle.set(key, list);
  }
  for (const group of createdByTitle.values()) {
    if (group.length < 2) continue;
    pushIssue({
      code: 'issue.possibleDuplicateName',
      args: { title: group[0].title || group[0].file.name, count: group.length },
      relPath: group[0].relPath,
    });
  }

  input.onProgress?.({ phase: 'plan', done: files.length, total: files.length });

  return {
    generatedAt: now,
    rootDir: settings.rootDir,
    libraryID,
    dryRun: settings.dryRun,
    actions,
    collectionsToEnsure: [...collectionsToEnsure.values()],
    activeCollectionPaths: [...activeCollectionPaths.values()],
    conflicts,
    autoResolved,
    warnings: issues,
    stats: {
      files: files.length,
      hashed,
      hashReused,
      upToDate,
      duplicates,
      conflicts: conflicts.length,
    },
  };
}
