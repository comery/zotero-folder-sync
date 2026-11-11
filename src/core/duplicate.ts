/** Shared duplicate-matching logic used by the planner and the apply phase. */
import { normalizeTitle, titleSimilarity } from './filename';
import type { LibraryPort } from './ports';
import type { ItemInfo } from './types';

export interface DuplicateMatch {
  item: ItemInfo;
  /** True when one of the existing item's attachments has exactly the same content hash. */
  sameHash: boolean;
  matchedBy: 'doi' | 'title';
  similarity: number;
}

export interface DuplicateQuery {
  doi?: string | null;
  title?: string;
  year?: string | null;
  hash: string;
}

async function attachmentHashMatches(
  library: LibraryPort,
  item: ItemInfo,
  hash: string,
): Promise<boolean> {
  for (const attachment of item.attachments) {
    let attachmentHash: string | null = null;
    try {
      attachmentHash = await library.getAttachmentHash(attachment.key);
    } catch {
      attachmentHash = null;
    }
    if (attachmentHash && attachmentHash === hash) return true;
  }
  return false;
}

export async function findDuplicate(
  library: LibraryPort,
  libraryID: number,
  query: DuplicateQuery,
): Promise<DuplicateMatch | null> {
  if (query.doi) {
    const item = await library.findItemByDOI(libraryID, query.doi);
    if (item) {
      return {
        item,
        sameHash: await attachmentHashMatches(library, item, query.hash),
        matchedBy: 'doi',
        similarity: 1,
      };
    }
  }

  const title = query.title ?? '';
  const normalized = normalizeTitle(title);
  // Guard against generic filenames such as "paper" or "untitled" producing false matches.
  if (normalized.length < 8 || normalized.split(' ').length < 2) {
    return null;
  }

  let candidates: ItemInfo[] = [];
  try {
    candidates = await library.findItemsByTitle(libraryID, title, query.year);
  } catch {
    return null;
  }

  const scored = candidates
    .map((item) => ({ item, similarity: titleSimilarity(title, item.title) }))
    .filter(({ item, similarity }) => {
      if (similarity < 0.95) return false;
      if (query.year && item.year && item.year !== query.year) return false;
      return true;
    })
    .sort((a, b) => b.similarity - a.similarity);

  for (const { item, similarity } of scored) {
    if (await attachmentHashMatches(library, item, query.hash)) {
      return { item, sameHash: true, matchedBy: 'title', similarity };
    }
  }
  return scored.length ? { ...scored[0], sameHash: false, matchedBy: 'title' } : null;
}
