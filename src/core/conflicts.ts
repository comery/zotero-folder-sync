/** Conflict records and their allowed resolutions. */
import type { ConflictAction, ConflictType, LocalFile, PendingConflict } from './types';

export const CONFLICT_OPTIONS: Record<ConflictType, ConflictAction[]> = {
  file_modified: ['keepBoth', 'replace', 'skip'],
  item_file_mismatch: ['attachSecond', 'createNew', 'skip'],
  possible_duplicate: [],
};

export const CONFLICT_RECOMMENDED: Record<ConflictType, ConflictAction> = {
  file_modified: 'keepBoth',
  item_file_mismatch: 'attachSecond',
  possible_duplicate: 'skip',
};

/** i18n keys for conflict titles, descriptions and action labels. */
export function conflictTypeLabelKey(type: ConflictType): string {
  return `conflict.type.${type}`;
}

export function conflictActionLabelKey(action: ConflictAction): string {
  return `conflict.action.${action}`;
}

export function conflictId(type: ConflictType, relPath: string, suffix = ''): string {
  return `${type}:${encodeURIComponent(relPath)}${suffix ? ':' + suffix : ''}`;
}

export function isAllowedAction(type: ConflictType, action: ConflictAction): boolean {
  return CONFLICT_OPTIONS[type].includes(action);
}

export interface ConflictInput {
  type: ConflictType;
  file: LocalFile;
  collectionPath: string[];
  hash: string;
  createdAt: number;
  itemKey?: string;
  attachmentKey?: string;
  title?: string;
  doi?: string | null;
  previousHash?: string;
  recommended?: ConflictAction;
}

export function createConflict(input: ConflictInput): PendingConflict {
  const options = CONFLICT_OPTIONS[input.type];
  const recommended =
    input.recommended && options.includes(input.recommended)
      ? input.recommended
      : CONFLICT_RECOMMENDED[input.type];
  return {
    id: conflictId(input.type, input.file.relPath),
    type: input.type,
    relPath: input.file.relPath,
    collectionPath: input.collectionPath,
    itemKey: input.itemKey,
    attachmentKey: input.attachmentKey,
    title: input.title,
    doi: input.doi ?? null,
    hash: input.hash,
    previousHash: input.previousHash,
    size: input.file.size,
    mtimeMs: input.file.mtimeMs,
    recommended,
    options,
    createdAt: input.createdAt,
  };
}

/**
 * Merge freshly detected conflicts with conflicts persisted from a previous run.
 * Existing conflicts keep their original creation time so the review UI stays stable.
 */
export function mergePendingConflicts(
  previous: PendingConflict[],
  detected: PendingConflict[],
): PendingConflict[] {
  const byId = new Map(previous.map((conflict) => [conflict.id, conflict]));
  const result: PendingConflict[] = [];
  for (const conflict of detected) {
    const old = byId.get(conflict.id);
    result.push(old ? { ...conflict, createdAt: old.createdAt } : conflict);
    byId.delete(conflict.id);
  }
  // Conflicts that are no longer detected are dropped; the underlying situation changed.
  return result;
}
