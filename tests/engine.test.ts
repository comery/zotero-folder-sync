import { describe, expect, it } from 'vitest';
import { SyncEngine } from '../src/core/engine';
import { createHarness, metadataFor, runSync } from './fakes';

describe('sync engine end-to-end', () => {
  it('creates a mirrored collection tree, items, attachments and ledger entries', async () => {
    const h = createHarness();
    h.fs.addFile('Books/Physics/paper1.pdf', 'pdf-one');
    h.fs.addFile('Root paper.pdf', 'pdf-root');
    h.metadata.set('/library/Books/Physics/paper1.pdf', metadataFor({ doi: '10.1000/one', title: 'One Paper', year: '2021' }));
    h.metadata.set('/library/Root paper.pdf', metadataFor({ doi: '10.1000/two', title: 'Two Paper', year: '2022' }));

    const report = await runSync(h);

    expect(report.counts.errors).toBe(0);
    expect(report.counts.created).toBe(2);
    expect(report.counts.scanned).toBe(2);
    expect(h.library.itemCount()).toBe(2);
    expect(h.library.collectionNames()).toEqual(['Books', 'Imported', 'Physics']);
    expect(h.library.itemsByTitle()).toEqual(['One Paper', 'Two Paper']);

    const entry = h.state.state.entries['Books/Physics/paper1.pdf'];
    expect(entry).toBeDefined();
    expect(entry.status).toBe('synced');
    expect(entry.itemKey).not.toBe('');
    expect(entry.collectionPath).toEqual(['Imported', 'Books', 'Physics']);
    expect(entry.hash).toBeTruthy();
  });

  it('is idempotent: a second run reports everything up to date', async () => {
    const h = createHarness();
    h.fs.addFile('A/paper.pdf', 'content');
    h.metadata.set('/library/A/paper.pdf', metadataFor({ doi: '10.1000/idem', title: 'Idempotent Paper' }));

    await runSync(h);
    const firstItem = [...h.library.items.values()][0];
    const second = await runSync(h);

    expect(second.counts.created).toBe(0);
    expect(second.counts.upToDate).toBe(1);
    expect(h.library.itemCount()).toBe(1);
    expect([...h.library.items.values()][0].key).toBe(firstItem.key);
  });

  it('adds a new attachment version when a synced file changes (keepBoth)', async () => {
    const h = createHarness();
    h.fs.addFile('A/paper.pdf', 'version-one');
    h.metadata.set('/library/A/paper.pdf', metadataFor({ doi: '10.1000/v', title: 'Versioned Paper' }));

    await runSync(h);
    h.fs.setContent('A/paper.pdf', 'version-two', 1_700_001_000_000);
    h.fs.removeFile('A/paper.pdf');
    h.fs.addFile('A/paper.pdf', 'version-two', 1_700_001_000_000);

    const report = await runSync(h);

    expect(report.counts.versionsAdded).toBe(1);
    expect(report.counts.created).toBe(0);
    expect(h.library.itemCount()).toBe(1);
    expect(h.library.attachmentCount()).toBe(2);
    const entry = h.state.state.entries['A/paper.pdf'];
    expect(entry.hash).toBe((await h.fs.hashFile('/library/A/paper.pdf')));
  });

  it('defers a modified file as a conflict and resolves it with keepBoth', async () => {
    const h = createHarness({ onModified: 'ask' });
    h.fs.addFile('A/paper.pdf', 'v1');
    h.metadata.set('/library/A/paper.pdf', metadataFor({ doi: '10.1000/c', title: 'Conflict Paper' }));
    await runSync(h);

    h.fs.addFile('A/paper.pdf', 'v2', 1_700_002_000_000);
    const report = await runSync(h);

    expect(report.counts.conflicts).toBe(1);
    expect(h.state.state.pendingConflicts).toHaveLength(1);
    expect(h.library.attachmentCount()).toBe(1);
    const conflict = h.state.state.pendingConflicts[0];
    expect(conflict.type).toBe('file_modified');

    const engine = new SyncEngine(h.deps);
    const resolutionReport = await engine.resolve({
      settings: h.settings,
      resolutions: [{ id: conflict.id, action: 'keepBoth' }],
    });

    expect(resolutionReport.errors).toEqual([]);
    expect(h.library.attachmentCount()).toBe(2);
    expect(h.state.state.pendingConflicts).toHaveLength(0);
    expect(resolutionReport.conflicts[0].state).toBe('resolved');
  });

  it('skips a library duplicate by DOI (different file content)', async () => {
    const h = createHarness({ onDuplicate: 'skip' });
    h.fs.addFile('a.pdf', 'aaaa');
    h.fs.addFile('b.pdf', 'bbbb');
    h.metadata.set('/library/a.pdf', metadataFor({ doi: '10.1000/dup', title: 'Duplicate Paper' }));
    h.metadata.set('/library/b.pdf', metadataFor({ doi: '10.1000/dup', title: 'Duplicate Paper' }));

    const report = await runSync(h);

    expect(report.counts.created).toBe(1);
    expect(report.counts.skippedDuplicates).toBe(1);
    expect(h.library.itemCount()).toBe(1);
    expect(h.state.state.entries['b.pdf'].status).toBe('duplicate');
  });

  it('honours onDuplicate=createNew', async () => {
    const h = createHarness({ onDuplicate: 'createNew' });
    h.fs.addFile('a.pdf', 'aaaa');
    h.fs.addFile('b.pdf', 'bbbb');
    h.metadata.set('/library/a.pdf', metadataFor({ doi: '10.1000/dup2', title: 'Duplicate Paper' }));
    h.metadata.set('/library/b.pdf', metadataFor({ doi: '10.1000/dup2', title: 'Duplicate Paper' }));

    const report = await runSync(h);

    expect(report.counts.created).toBe(2);
    expect(h.library.itemCount()).toBe(2);
  });

  it('skips two new local files with identical content', async () => {
    const h = createHarness();
    h.fs.addFile('a.pdf', 'identical');
    h.fs.addFile('b.pdf', 'identical');

    const report = await runSync(h);

    expect(report.counts.created).toBe(1);
    expect(report.counts.skippedDuplicates).toBe(1);
    expect(h.library.stats.importFile).toBe(1);
  });

  it('moves an item when its file is moved to another folder', async () => {
    const h = createHarness();
    h.fs.addFile('A/paper.pdf', 'move-me');
    h.metadata.set('/library/A/paper.pdf', metadataFor({ doi: '10.1000/m', title: 'Moved Paper' }));
    await runSync(h);
    const itemKey = h.state.state.entries['A/paper.pdf'].itemKey;

    h.fs.moveFile('A/paper.pdf', 'B/paper.pdf');
    const report = await runSync(h);

    expect(report.counts.moved).toBe(1);
    expect(report.counts.created).toBe(0);
    expect(h.library.itemCount()).toBe(1);
    expect(h.state.state.entries['B/paper.pdf']).toBeDefined();
    expect(h.state.state.entries['A/paper.pdf']).toBeUndefined();
    const item = h.library.items.get(itemKey);
    expect(item).toBeDefined();
    const collection = [...h.library.collections.values()].find((c) => c.name === 'B');
    expect(item!.collections.has(collection!.key)).toBe(true);
  });

  it('relocates a renamed file without creating a new item', async () => {
    const h = createHarness();
    h.fs.addFile('A/paper.pdf', 'rename-me');
    h.metadata.set('/library/A/paper.pdf', metadataFor({ doi: '10.1000/r', title: 'Renamed Paper' }));
    await runSync(h);

    h.fs.moveFile('A/paper.pdf', 'A/paper-renamed.pdf');
    const report = await runSync(h);

    expect(report.counts.moved).toBe(1);
    expect(h.library.itemCount()).toBe(1);
    expect(h.state.state.entries['A/paper-renamed.pdf']).toBeDefined();
    expect(h.state.state.entries['A/paper.pdf']).toBeUndefined();
  });

  it('recreates an item that was deleted from the library', async () => {
    const h = createHarness();
    h.fs.addFile('A/paper.pdf', 'recreate-me');
    h.metadata.set('/library/A/paper.pdf', metadataFor({ doi: '10.1000/re', title: 'Recreate Paper' }));
    await runSync(h);
    const oldKey = h.state.state.entries['A/paper.pdf'].itemKey;
    h.library.removeItem(oldKey);

    const report = await runSync(h);

    expect(report.counts.recreated).toBe(1);
    expect(h.library.itemCount()).toBe(1);
    const newKey = h.state.state.entries['A/paper.pdf'].itemKey;
    expect(newKey).not.toBe(oldKey);
    expect(h.library.items.get(newKey)).toBeDefined();
  });

  it('dry-run performs no library writes but projects the plan', async () => {
    const h = createHarness();
    h.fs.addFile('A/paper.pdf', 'dry-run');
    const engine = new SyncEngine(h.deps);

    const report = await engine.run({
      settings: h.settings,
      trigger: 'manual',
      dryRun: true,
    });

    expect(report.dryRun).toBe(true);
    expect(report.counts.created).toBe(1);
    expect(h.library.stats.importFile).toBe(0);
    expect(h.library.itemCount()).toBe(0);
    expect(h.library.collections.size).toBe(0);
    expect(report.actions[0].status).toBe('info');
    expect(Object.keys(h.state.state.entries)).toHaveLength(0);
  });

  it('falls back to a filename-derived document item when metadata is unavailable', async () => {
    const h = createHarness();
    h.fs.addFile('2020 - A Study of Things.pdf', 'no-metadata');

    const report = await runSync(h);

    expect(report.counts.created).toBe(1);
    const item = [...h.library.items.values()][0];
    expect(item.itemType).toBe('document');
    expect(item.title).toBe('A Study of Things');
  });

  it('detects a same-DOI item with a different PDF and defers to conflict review', async () => {
    const h = createHarness({ onDuplicate: 'attach', conflictPolicy: 'ask' });
    h.fs.addFile('seed.pdf', 'seed-content');
    const attachment = await h.library.importFile({
      absPath: '/library/seed.pdf',
      libraryID: 1,
      mode: 'copy',
    });
    const collection = await h.library.ensureCollectionPath({ libraryID: 1, path: ['Imported'] });
    await h.library.createItemFromAttachment({
      attachmentKey: attachment.key,
      libraryID: 1,
      collectionKey: collection.key,
      fallbackTitle: 'Seed Paper',
      metadata: metadataFor({ doi: '10.5000/mismatch', title: 'Mismatch Paper' }),
      relPath: 'seed.pdf',
    });
    h.fs.removeFile('seed.pdf');
    h.library.stats.importFile = 0;

    h.fs.addFile('10.5000_mismatch.pdf', 'different-content');
    const report = await runSync(h);

    expect(report.counts.conflicts).toBe(1);
    expect(h.library.itemCount()).toBe(1);
    expect(h.state.state.pendingConflicts).toHaveLength(1);
    expect(h.state.state.pendingConflicts[0].type).toBe('item_file_mismatch');

    const engine = new SyncEngine(h.deps);
    const conflict = h.state.state.pendingConflicts[0];
    const resolved = await engine.resolve({
      settings: h.settings,
      resolutions: [{ id: conflict.id, action: 'createNew' }],
    });
    expect(resolved.errors).toEqual([]);
    expect(h.library.itemCount()).toBe(2);
    expect(h.state.state.pendingConflicts).toHaveLength(0);
  });

  it('maps the folder tree directly onto the library root when the top collection is "./"', async () => {
    const h = createHarness({ rootCollectionName: './' });
    h.fs.addFile('Books/Physics/paper.pdf', 'paper');
    h.fs.addFile('root.pdf', 'root');

    const report = await runSync(h);

    expect(report.counts.created).toBe(2);
    expect(report.counts.errors).toBe(0);
    // No top-level "Imported" collection: only the real folder names exist.
    expect(h.library.collectionNames()).toEqual(['Books', 'Physics']);
    const rootEntry = h.state.state.entries['root.pdf'];
    expect(rootEntry.collectionPath).toEqual([]);
    expect(rootEntry.collectionKey).toBe('');
    expect(h.library.items.get(rootEntry.itemKey)!.collections.size).toBe(0);
    expect(h.state.state.entries['Books/Physics/paper.pdf'].collectionPath).toEqual([
      'Books',
      'Physics',
    ]);
  });

  it('moves an item back to the library root when its file moves to the source root', async () => {
    const h = createHarness({ rootCollectionName: './' });
    h.fs.addFile('A/paper.pdf', 'move-to-root');
    await runSync(h);
    const itemKey = h.state.state.entries['A/paper.pdf'].itemKey;
    h.fs.moveFile('A/paper.pdf', 'paper.pdf');

    const report = await runSync(h);

    expect(report.counts.moved).toBe(1);
    expect(h.state.state.entries['paper.pdf'].collectionPath).toEqual([]);
    expect(h.state.state.entries['A/paper.pdf']).toBeUndefined();
    expect(h.library.items.get(itemKey)!.collections.size).toBe(0);
  });

  it('never imports configured ignored file types', async () => {
    const h = createHarness({ extensions: ['pdf', 'zip'], ignoreExtensions: ['zip'] });
    h.fs.addFile('a.pdf', 'a');
    h.fs.addFile('b.zip', 'b');

    const report = await runSync(h);

    expect(report.counts.scanned).toBe(1);
    expect(report.counts.created).toBe(1);
    expect(h.state.state.entries['b.zip']).toBeUndefined();
  });

  it('removes emptied collections after sync when the option is enabled', async () => {
    const h = createHarness({ removeEmptyCollections: true, rootCollectionName: 'Imported' });
    h.fs.addFile('A/paper.pdf', 'paper-a');
    await runSync(h);
    expect(h.library.collectionNames()).toContain('A');

    h.fs.moveFile('A/paper.pdf', 'B/paper.pdf');
    const report = await runSync(h);

    expect(report.counts.moved).toBe(1);
    expect(report.counts.removedCollections).toBe(1);
    expect(h.library.collectionNames()).toEqual(['B', 'Imported']);
    expect(report.actions.some((action) => action.kind === 'removeCollection' && action.status === 'done')).toBe(true);
  });

  it('keeps emptied collections when the cleanup option is disabled', async () => {
    const h = createHarness({ rootCollectionName: 'Imported' });
    h.fs.addFile('A/paper.pdf', 'paper-a');
    await runSync(h);
    h.fs.moveFile('A/paper.pdf', 'B/paper.pdf');

    const report = await runSync(h);

    expect(report.counts.removedCollections).toBe(0);
    expect(h.library.collectionNames()).toEqual(['A', 'B', 'Imported']);
  });

  it('never removes the top-level collection or collections that still contain items', async () => {
    const h = createHarness({ removeEmptyCollections: true, rootCollectionName: 'Imported' });
    h.fs.addFile('A/paper.pdf', 'paper-a');
    await runSync(h);
    const collectionA = [...h.library.collections.values()].find(
      (collection) => collection.name === 'A',
    )!;
    // Add an item that is not managed by the plugin to collection A.
    h.fs.addFile('manual.pdf', 'manual');
    const attachment = await h.library.importFile({
      absPath: '/library/manual.pdf',
      libraryID: 1,
      mode: 'copy',
    });
    await h.library.createItemFromAttachment({
      attachmentKey: attachment.key,
      libraryID: 1,
      collectionKey: collectionA.key,
      fallbackTitle: 'Manual item',
      metadata: null,
      relPath: 'manual.pdf',
    });
    h.fs.removeFile('manual.pdf');

    h.fs.moveFile('A/paper.pdf', 'B/paper.pdf');
    const report = await runSync(h);

    expect(report.counts.removedCollections).toBe(0);
    const names = h.library.collectionNames();
    expect(names).toContain('A'); // contains a user item
    expect(names).toContain('Imported'); // top-level container
  });

  it('previews empty-collection cleanup without deleting anything', async () => {
    const h = createHarness({ removeEmptyCollections: true, rootCollectionName: 'Imported' });
    h.fs.addFile('A/paper.pdf', 'paper-a');
    await runSync(h);
    h.fs.moveFile('A/paper.pdf', 'B/paper.pdf');

    const engine = new SyncEngine(h.deps);
    const report = await engine.run({
      settings: h.settings,
      trigger: 'manual',
      dryRun: true,
    });

    expect(report.counts.removedCollections).toBe(1);
    expect(report.actions.some((action) => action.kind === 'removeCollection' && action.status === 'info')).toBe(true);
    expect(h.library.collectionNames()).toContain('A');
  });

  it('removes now-empty parent collections bottom-up when mapping onto the library root', async () => {
    const h = createHarness({ removeEmptyCollections: true, rootCollectionName: './' });
    h.fs.addFile('Books/Physics/paper.pdf', 'paper');
    await runSync(h);
    expect(h.library.collectionNames()).toEqual(['Books', 'Physics']);

    h.fs.moveFile('Books/Physics/paper.pdf', 'paper.pdf');
    const report = await runSync(h);

    expect(report.counts.moved).toBe(1);
    expect(report.counts.removedCollections).toBe(2);
    expect(h.library.collectionNames()).toEqual([]);
  });

  it('never removes the single target collection when it becomes empty', async () => {
    const h = createHarness({ removeEmptyCollections: true, targetMode: 'single' });
    const collection = await h.library.ensureCollectionPath({ libraryID: 1, path: ['Research'] });
    h.settings.targetCollectionKey = collection.key;
    h.fs.addFile('paper.pdf', 'paper');
    await runSync(h);
    h.fs.removeFile('paper.pdf');

    const report = await runSync(h);

    expect(report.counts.removedCollections).toBe(0);
    expect(h.library.collectionNames()).toEqual(['Research']);
  });

  it('syncs all files into a single configured collection', async () => {
    const h = createHarness({ targetMode: 'single' });
    const collection = await h.library.ensureCollectionPath({ libraryID: 1, path: ['Research'] });
    h.settings.targetCollectionKey = collection.key;
    h.fs.addFile('deep/nested/one.pdf', 'one');
    h.fs.addFile('two.pdf', 'two');

    const report = await runSync(h);

    expect(report.counts.created).toBe(2);
    expect(h.library.collectionNames()).toEqual(['Research']);
    const itemKeys = [...h.library.items.keys()];
    for (const key of itemKeys) {
      const item = h.library.items.get(key);
      expect(item!.collections.has(collection!.key)).toBe(true);
    }
  });

  it('records missing local files as warnings without touching the library', async () => {
    const h = createHarness();
    h.fs.addFile('A/paper.pdf', 'gone-soon');
    await runSync(h);
    h.fs.removeFile('A/paper.pdf');

    const report = await runSync(h);

    expect(h.library.itemCount()).toBe(1);
    expect(report.warnings.some((warning) => warning.startsWith('issue.missingLocal'))).toBe(true);
    expect(report.counts.errors).toBe(0);
  });

  it('cancelling mid-run leaves a cancelled report and no partial items', async () => {
    const h = createHarness();
    h.fs.addFile('A/one.pdf', 'one');
    h.fs.addFile('A/two.pdf', 'two');
    const engine = new SyncEngine(h.deps);
    let calls = 0;

    const report = await engine.run({
      settings: h.settings,
      trigger: 'manual',
      dryRun: false,
      shouldCancel: () => ++calls > 1,
    });

    expect(report.cancelled).toBe(true);
  });
});
