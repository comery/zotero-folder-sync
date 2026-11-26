import { describe, expect, it } from 'vitest';
import { PlanError } from '../src/core/errors';
import { buildHashIndex, createEmptyState, findEntryByHash, prepareStateForRun, recordHistory, sanitizeState } from '../src/core/ledger';
import { buildPlan } from '../src/core/planner';
import type { LedgerEntry, LocalFile, SyncState } from '../src/core/types';
import { createHarness, fakeT, md5, metadataFor, runSync } from './fakes';

function entry(overrides: Partial<LedgerEntry> & { relPath: string; hash: string }): LedgerEntry {
  return {
    size: 3,
    mtimeMs: 1_700_000_000_000,
    libraryID: 1,
    collectionKey: 'COL00002',
    collectionPath: ['Imported', 'A'],
    itemKey: 'ITEM00001',
    attachmentKey: 'ATT00001',
    title: 'Paper',
    doi: null,
    status: 'synced',
    syncedAt: 1_700_000_000_000,
    lastSeenAt: 1_700_000_000_000,
    ...overrides,
  };
}

async function planFor(
  h: ReturnType<typeof createHarness>,
  options: { state?: SyncState } = {},
) {
  const files: LocalFile[] = await h.fs.scan({
    rootDir: h.settings.rootDir,
    recursive: h.settings.recursive,
    maxDepth: h.settings.maxDepth,
    extensions: h.settings.extensions,
    ignoreExtensions: h.settings.ignoreExtensions,
  });
  const collections = await h.library.listCollections(1);
  return buildPlan({
    settings: h.settings,
    state: options.state ?? h.state.state,
    libraryID: 1,
    collections,
    files,
    fs: h.fs,
    library: h.library,
    now: h.clock.now(),
  });
}

describe('planner', () => {
  it('plans creates and the collections that must be ensured', async () => {
    const h = createHarness();
    h.fs.addFile('A/one.pdf', 'one');
    h.fs.addFile('two.pdf', 'two');

    const plan = await planFor(h);

    expect(plan.actions.map((action) => action.kind)).toEqual(['create', 'create']);
    expect(plan.collectionsToEnsure).toEqual([
      ['Imported', 'A'],
      ['Imported'],
    ]);
    expect(plan.warnings).toEqual([]);
  });

  it('marks unchanged ledger files as up to date without rehashing', async () => {
    const h = createHarness({ verifyLibraryItems: false });
    h.fs.addFile('A/one.pdf', 'one');
    const file = (await h.fs.scan({
      rootDir: h.settings.rootDir,
      recursive: true,
      maxDepth: 12,
      extensions: ['pdf'],
      ignoreExtensions: [],
    }))[0];
    const state = createEmptyState('/library', 1);
    state.entries['A/one.pdf'] = entry({
      relPath: 'A/one.pdf',
      hash: md5('one'),
      size: file.size,
      mtimeMs: file.mtimeMs,
    });

    const plan = await planFor(h, { state });

    expect(plan.actions[0].kind).toBe('skipUpToDate');
    expect(plan.stats.hashed).toBe(0);
    expect(plan.stats.hashReused).toBe(1);
  });

  it('defers modified files when onModified=ask', async () => {
    const h = createHarness({ onModified: 'ask', verifyLibraryItems: false });
    h.fs.addFile('A/one.pdf', 'new content');
    const file = (await h.fs.scan({
      rootDir: h.settings.rootDir,
      recursive: true,
      maxDepth: 12,
      extensions: ['pdf'],
      ignoreExtensions: [],
    }))[0];
    const state = createEmptyState('/library', 1);
    state.entries['A/one.pdf'] = entry({
      relPath: 'A/one.pdf',
      hash: md5('old content'),
      size: file.size,
      mtimeMs: file.mtimeMs - 1,
    });

    const plan = await planFor(h, { state });

    expect(plan.actions[0].kind).toBe('conflict');
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0].previousHash).toBe(md5('old content'));
  });

  it('auto-skips modified files when onModified=skip and records it', async () => {
    const h = createHarness({ onModified: 'skip', verifyLibraryItems: false });
    h.fs.addFile('A/one.pdf', 'new content');
    const state = createEmptyState('/library', 1);
    state.entries['A/one.pdf'] = entry({
      relPath: 'A/one.pdf',
      hash: md5('old content'),
      size: 99,
      mtimeMs: 1,
    });

    const plan = await planFor(h, { state });

    expect(plan.actions[0].kind).toBe('skipDuplicate');
    expect(plan.autoResolved[0].resolution).toBe('skip');
  });

  it('warns about ledger files missing from disk', async () => {
    const h = createHarness({ verifyLibraryItems: false });
    const state = createEmptyState('/library', 1);
    state.entries['A/gone.pdf'] = entry({ relPath: 'A/gone.pdf', hash: md5('x') });

    const plan = await planFor(h, { state });

    expect(plan.warnings.some((warning) => warning.code === 'issue.missingLocal')).toBe(true);
  });

  it('warns when two new files would create items with the same title', async () => {
    const h = createHarness();
    h.fs.addFile('A/Paper.pdf', 'one');
    h.fs.addFile('A/Paper.PDF', 'two');

    const plan = await planFor(h);

    expect(plan.warnings.some((warning) => warning.code === 'issue.possibleDuplicateName')).toBe(true);
  });

  it('fails when single mode points to a missing collection', async () => {
    const h = createHarness({ targetMode: 'single', targetCollectionKey: 'missing' });
    h.fs.addFile('A/one.pdf', 'one');

    await expect(planFor(h)).rejects.toBeInstanceOf(PlanError);
  });

  it('uses PDF-derived metadata at apply time to avoid DOI duplicates', async () => {
    const h = createHarness({ onDuplicate: 'skip' });
    h.fs.addFile('first.pdf', 'first');
    h.fs.addFile('second.pdf', 'second');
    h.metadata.set('/library/first.pdf', metadataFor({ doi: '10.1000/same', title: 'Same Paper' }));
    h.metadata.set('/library/second.pdf', metadataFor({ doi: '10.1000/same', title: 'Same Paper' }));

    const report = await runSync(h);

    expect(report.counts.created).toBe(1);
    expect(report.counts.skippedDuplicates).toBe(1);
    expect(h.library.itemCount()).toBe(1);
  });
});

describe('ledger helpers', () => {
  it('sanitizes corrupt state', () => {
    const state = sanitizeState({
      entries: {
        'good.pdf': { relPath: 'good.pdf', hash: 'abc', status: 'synced' },
        bad: 'nope',
      },
      pendingConflicts: [{ id: 'x', relPath: 'a', type: 'file_modified' }, null],
      history: [{ id: 'run-1' }],
    });
    expect(Object.keys(state.entries)).toEqual(['good.pdf']);
    expect(state.pendingConflicts).toHaveLength(1);
    expect(state.history).toHaveLength(1);
  });

  it('resets the ledger when the root folder changes', () => {
    const state = createEmptyState('/old', 1);
    state.entries['a.pdf'] = entry({ relPath: 'a.pdf', hash: 'abc' });
    const result = prepareStateForRun(state, '/new', 1);
    expect(result.resetReason).toBe('root');
    expect(state.entries).toEqual({});
  });

  it('builds a content-hash index', () => {
    const state = createEmptyState('/library', 1);
    state.entries['a.pdf'] = entry({ relPath: 'a.pdf', hash: 'h1' });
    state.entries['b.pdf'] = entry({ relPath: 'b.pdf', hash: 'h2' });
    const index = buildHashIndex(state);
    expect(findEntryByHash(index, 'h1')).toBe('a.pdf');
    expect(findEntryByHash(index, 'h1', 'a.pdf')).toBeNull();
    expect(findEntryByHash(index, 'nope')).toBeNull();
  });

  it('seeds managed collections from existing ledger entries', () => {
    const state = createEmptyState('/library', 1);
    state.entries['A/paper.pdf'] = entry({
      relPath: 'A/paper.pdf',
      hash: 'abc',
      collectionKey: 'COL00042',
      collectionPath: ['Imported', 'A'],
    });
    prepareStateForRun(state, '/library', 1);
    expect(state.knownCollections.COL00042).toBeDefined();
    expect(state.knownCollections.COL00042.path).toEqual(['Imported', 'A']);
  });

  it('caps report history', () => {
    const state = createEmptyState('/library', 1);
    for (let i = 0; i < 30; i++) {
      recordHistory(state, {
        schemaVersion: 1,
        id: `run-${i}`,
        trigger: 'manual',
        startedAt: i,
        finishedAt: i,
        durationMs: 0,
        dryRun: false,
        cancelled: false,
        rootDir: '/library',
        libraryID: 1,
        counts: {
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
        },
        actions: [],
        conflicts: [],
        warnings: [],
        errors: [],
      });
    }
    expect(state.history).toHaveLength(20);
    expect(state.history[19].id).toBe('run-29');
  });
});
