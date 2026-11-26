/**
 * Sync engine: scans, plans, applies and resolves conflicts.
 *
 * The engine only talks to the ports in `ports.ts`; all Zotero specifics are in
 * `src/zotero/*`. This keeps the whole sync workflow testable in Node.
 */
import { mergePendingConflicts, isAllowedAction } from './conflicts';
import { findDuplicate, type DuplicateMatch } from './duplicate';
import { CancelledError, PlanError } from './errors';
import { yearFromDate } from './filename';
import {
  createEmptyState,
  forgetKnownCollection,
  prepareStateForRun,
  recordHistory,
  recordKnownCollection,
} from './ledger';
import {
  basenameOf,
  buildMirrorPath,
  collectionPathKey,
  dirnameOf,
  extnameOf,
  isLibraryRootCollection,
  normalizeRelPath,
} from './paths';
import { buildPlan } from './planner';
import { actionKindLabelKey, createReport, finalizeReport, issueToMessage } from './report';
import type { ConflictRunOptions, EngineDeps, RunOptions } from './ports';
import type {
  ActionKind,
  ActionResult,
  AutoResolvedConflict,
  ConflictAction,
  LedgerEntry,
  LocalFile,
  PlannedAction,
  PendingConflict,
  Progress,
  RecognizedMetadata,
  RunReport,
  Settings,
  SyncPlan,
  SyncState,
} from './types';

const SAVE_EVERY_ACTIONS = 25;
const REPORTED_ACTION_LIMIT = 3000;

interface RunContext {
  deps: EngineDeps;
  settings: Settings;
  libraryID: number;
  state: SyncState;
  report: RunReport;
  collectionKeys: Map<string, string>;
  shouldCancel: () => boolean;
  cancelled: boolean;
  reportedActions: number;
}

function metadataString(metadata: RecognizedMetadata | null, field: string): string {
  const value = metadata?.itemJSON?.[field];
  return typeof value === 'string' ? value : '';
}

export class SyncEngine {
  private deps: EngineDeps;

  constructor(deps: EngineDeps) {
    this.deps = deps;
  }

  // ---------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------

  async run(options: RunOptions): Promise<RunReport> {
    const deps = this.deps;
    const t = deps.t;
    const startedAt = deps.clock.now();
    const settings: Settings = { ...options.settings, dryRun: options.dryRun };
    const report = createReport({
      trigger: options.trigger,
      settings,
      libraryID: settings.libraryID,
      startedAt,
      dryRun: options.dryRun,
    });
    let cancelled = false;
    const shouldCancel = (): boolean => {
      if (!cancelled && options.shouldCancel?.()) cancelled = true;
      return cancelled;
    };

    const state = await this.loadState(settings, report);
    let ctx: RunContext | null = null;

    try {
      if (!settings.libraryID || settings.libraryID <= 0) {
        throw new PlanError('validation.libraryMissing');
      }
      if (!settings.rootDir) throw new PlanError('validation.rootDirMissing');

      options.onProgress?.({ phase: 'scan', done: 0, total: 0 });
      const files = await deps.fs.scan({
        rootDir: settings.rootDir,
        recursive: settings.recursive,
        maxDepth: settings.maxDepth,
        extensions: settings.extensions,
        ignoreExtensions: settings.ignoreExtensions,
        shouldCancel,
        onProgress: (visited) => {
          report.counts.scanned = visited;
          options.onProgress?.({ phase: 'scan', done: visited, total: 0 });
          this.notify((notifier) => notifier.progress(visited, 0));
        },
      });
      report.counts.scanned = files.length;
      this.notify((notifier) => notifier.start(Math.max(files.length, 1)));

      const collections = await deps.library.listCollections(settings.libraryID);
      const plan = await buildPlan({
        settings,
        state,
        libraryID: settings.libraryID,
        collections,
        files,
        fs: deps.fs,
        library: deps.library,
        now: startedAt,
        shouldCancel,
        onProgress: options.onProgress,
      });

      state.pendingConflicts = mergePendingConflicts(state.pendingConflicts, plan.conflicts);
      this.applyPlanToReport(report, plan);

      if (cancelled) {
        throw new CancelledError();
      }

      ctx = {
        deps,
        settings,
        libraryID: settings.libraryID,
        state,
        report,
        collectionKeys: new Map(),
        shouldCancel,
        cancelled: false,
        reportedActions: 0,
      };
      if (options.dryRun) {
        this.projectPlan(report, plan);
      } else {
        await this.ensureCollectionsForActions(ctx, plan.actions);
        await this.applyActions(ctx, plan.actions, options.onProgress);
      }
      await this.cleanupEmptyCollections(ctx, plan, options.dryRun);
      cancelled = ctx.cancelled;
    } catch (error) {
      cancelled = this.recordFatalError(report, error, cancelled);
    }

    finalizeReport(report, deps.clock.now(), cancelled);
    state.lastAttemptAt = report.startedAt;
    if (!report.cancelled && report.errors.length === 0) {
      state.lastSuccessAt = report.finishedAt;
    }
    recordHistory(state, report);
    await this.persist(state, report);
    this.notify((notifier) => notifier.finish(report), true);
    options.onProgress?.({ phase: 'done', done: report.counts.scanned, total: report.counts.scanned });
    return report;
  }

  async resolve(options: ConflictRunOptions): Promise<RunReport> {
    const deps = this.deps;
    const t = deps.t;
    const startedAt = deps.clock.now();
    const settings: Settings = { ...options.settings };
    const report = createReport({
      trigger: 'resolve',
      settings,
      libraryID: settings.libraryID,
      startedAt,
      dryRun: false,
    });
    let cancelled = false;
    const shouldCancel = (): boolean => {
      if (!cancelled && options.shouldCancel?.()) cancelled = true;
      return cancelled;
    };

    const state = await this.loadState(settings, report);
    const ctx: RunContext = {
      deps,
      settings,
      libraryID: settings.libraryID,
      state,
      report,
      collectionKeys: new Map(),
      shouldCancel,
      cancelled: false,
      reportedActions: 0,
    };

    const resolved: { conflict: PendingConflict; action: ConflictAction }[] = [];
    try {
      if (!settings.libraryID || settings.libraryID <= 0) throw new PlanError('validation.libraryMissing');
      const actions: PlannedAction[] = [];
      for (const resolution of options.resolutions) {
        const conflict = state.pendingConflicts.find((entry) => entry.id === resolution.id);
        if (!conflict) continue;
        if (!isAllowedAction(conflict.type, resolution.action)) {
          report.errors.push(
            t('error.invalidConflictResolution', {
              conflict: conflict.relPath,
              action: resolution.action,
            }),
          );
          continue;
        }
        const absPath = deps.fs.joinPath(settings.rootDir, conflict.relPath);
        if (!(await deps.fs.exists(absPath))) {
          report.errors.push(t('error.conflictFileMissing', { file: conflict.relPath }));
          continue;
        }
        let currentHash: string;
        try {
          currentHash = await deps.fs.hashFile(absPath);
        } catch (error) {
          report.errors.push(
            t('error.conflictFileUnreadable', {
              file: conflict.relPath,
              error: String((error as Error)?.message || error),
            }),
          );
          continue;
        }
        if (currentHash !== conflict.hash) {
          report.errors.push(t('error.conflictFileChanged', { file: conflict.relPath }));
          continue;
        }
        const file = localFileFromConflict(conflict, absPath);
        actions.push(resolutionAction(conflict, resolution.action, file));
        resolved.push({ conflict, action: resolution.action });
      }

      await this.ensureCollectionsForActions(ctx, actions);
      await this.applyActions(ctx, actions, options.onProgress);
    } catch (error) {
      cancelled = this.recordFatalError(report, error, cancelled);
    }

    // Keep conflicts that failed (or were never attempted) for the next review.
    const failedPaths = new Set(
      report.actions.filter((action) => action.status === 'failed').map((action) => action.relPath),
    );
    const resolvedIds = new Set(
      resolved.filter((entry) => !failedPaths.has(entry.conflict.relPath)).map((entry) => entry.conflict.id),
    );
    state.pendingConflicts = state.pendingConflicts.filter((conflict) => !resolvedIds.has(conflict.id));

    report.conflicts = [
      ...resolved.map(({ conflict, action }) => ({
        id: conflict.id,
        type: conflict.type,
        relPath: conflict.relPath,
        title: conflict.title,
        itemKey: conflict.itemKey,
        state: resolvedIds.has(conflict.id) ? ('resolved' as const) : ('pending' as const),
        resolution: action,
      })),
      ...state.pendingConflicts
        .filter((conflict) => !resolved.some((entry) => entry.conflict.id === conflict.id))
        .map((conflict) => ({
          id: conflict.id,
          type: conflict.type,
          relPath: conflict.relPath,
          title: conflict.title,
          itemKey: conflict.itemKey,
          state: 'pending' as const,
        })),
    ];

    finalizeReport(report, deps.clock.now(), cancelled);
    state.lastAttemptAt = report.startedAt;
    if (!report.cancelled && report.errors.length === 0) state.lastSuccessAt = report.finishedAt;
    recordHistory(state, report);
    await this.persist(state, report);
    this.notify((notifier) => notifier.finish(report), true);
    return report;
  }

  // ---------------------------------------------------------------------
  // Setup helpers
  // ---------------------------------------------------------------------

  private async loadState(settings: Settings, report: RunReport): Promise<SyncState> {
    let state: SyncState;
    try {
      state = await this.deps.state.load();
    } catch (error) {
      report.warnings.push(
        this.deps.t('warning.stateLoadFailed', { error: String((error as Error)?.message || error) }),
      );
      state = createEmptyState(settings.rootDir, settings.libraryID);
    }
    const prepared = prepareStateForRun(state, settings.rootDir, settings.libraryID);
    if (prepared.resetReason) {
      report.warnings.push(this.deps.t(`warning.ledgerReset.${prepared.resetReason}`));
    }
    return prepared.state;
  }

  private async persist(state: SyncState, report: RunReport): Promise<void> {
    try {
      await this.deps.state.save(state);
    } catch (error) {
      report.errors.push(
        this.deps.t('error.stateSaveFailed', { error: String((error as Error)?.message || error) }),
      );
    }
    try {
      await this.deps.state.saveReport(report);
    } catch (error) {
      this.deps.log?.(`report save failed: ${String((error as Error)?.message || error)}`);
    }
  }

  private notify(fn: (notifier: NonNullable<EngineDeps['notifier']>) => void, required = false): void {
    const notifier = this.deps.notifier;
    if (!notifier) {
      if (required) return;
      return;
    }
    try {
      fn(notifier);
    } catch {
      // A broken progress window must never break a sync.
    }
  }

  private recordFatalError(report: RunReport, error: unknown, cancelled: boolean): boolean {
    if (error instanceof CancelledError || cancelled) {
      report.cancelled = true;
      return true;
    }
    if (error instanceof PlanError) {
      report.errors.push(issueToMessage({ code: error.code, args: error.args }, this.deps.t));
    } else {
      const message = String((error as Error)?.message || error);
      report.errors.push(this.deps.t('error.unexpected', { error: message }));
      this.deps.log?.(String((error as Error)?.stack || error));
    }
    return cancelled;
  }

  // ---------------------------------------------------------------------
  // Planning -> report
  // ---------------------------------------------------------------------

  private applyPlanToReport(report: RunReport, plan: SyncPlan): void {
    const t = this.deps.t;
    report.warnings.push(...plan.warnings.map((issue) => issueToMessage(issue, t)));
    report.conflicts = [
      ...plan.conflicts.map((conflict) => ({
        id: conflict.id,
        type: conflict.type,
        relPath: conflict.relPath,
        title: conflict.title,
        itemKey: conflict.itemKey,
        state: 'pending' as const,
      })),
      ...plan.autoResolved.map((conflict) => ({
        id: `${conflict.type}:${conflict.relPath}`,
        type: conflict.type,
        relPath: conflict.relPath,
        title: conflict.title,
        itemKey: conflict.itemKey,
        state: 'auto-resolved' as const,
        resolution: conflict.resolution,
      })),
    ];
    report.counts.conflicts = plan.conflicts.length;
  }

  /**
   * Optional post-sync cleanup: remove collections we manage that no longer map
   * to a folder with syncable files and are empty (no direct items, no child
   * collections). Runs bottom-up so parent folders can be cleaned after their
   * last child was removed. Deleting a collection never deletes items.
   */
  private async cleanupEmptyCollections(
    ctx: RunContext,
    plan: SyncPlan,
    dryRun: boolean,
  ): Promise<void> {
    const settings = ctx.settings;
    if (!settings.removeEmptyCollections) return;

    let collections;
    try {
      collections = await ctx.deps.library.listCollections(ctx.libraryID);
    } catch (error) {
      ctx.report.warnings.push(
        ctx.deps.t('warning.cleanupFailed', { error: String((error as Error)?.message || error) }),
      );
      return;
    }
    const byKey = new Map(collections.map((collection) => [collection.key, collection]));

    // Forget collections that disappeared outside the plugin.
    for (const key of Object.keys(ctx.state.knownCollections)) {
      if (!byKey.has(key)) forgetKnownCollection(ctx.state, key);
    }

    const active = new Set(plan.activeCollectionPaths.map((path) => collectionPathKey(path)));
    const excludedKeys = new Set<string>();
    const excludedPathKeys = new Set<string>();
    if (settings.targetMode === 'single') {
      if (settings.targetCollectionKey) excludedKeys.add(settings.targetCollectionKey);
      const target = collections.find((collection) => collection.key === settings.targetCollectionKey);
      if (target) excludedPathKeys.add(collectionPathKey(target.path));
    } else if (!isLibraryRootCollection(settings.rootCollectionName)) {
      // Keep the configured top-level container even when it is temporarily empty.
      excludedPathKeys.add(
        collectionPathKey(buildMirrorPath(settings.rootCollectionName, [])),
      );
    }

    const childCounts = new Map<string, number>();
    for (const collection of collections) {
      if (!collection.parentKey) continue;
      childCounts.set(collection.parentKey, (childCounts.get(collection.parentKey) ?? 0) + 1);
    }

    // In a dry run the planned moves have not been applied yet, so subtract the
    // items that this run would move out of each collection to predict cleanup.
    const plannedOutgoing = new Map<string, number>();
    if (dryRun) {
      for (const action of plan.actions) {
        if (action.kind !== 'move' || !action.fromCollectionKey) continue;
        plannedOutgoing.set(
          action.fromCollectionKey,
          (plannedOutgoing.get(action.fromCollectionKey) ?? 0) + 1,
        );
      }
    }

    const removedKeys = new Set<string>();
    let changed = true;
    while (changed) {
      if (ctx.shouldCancel()) {
        ctx.cancelled = true;
        return;
      }
      changed = false;
      const candidates = Object.values(ctx.state.knownCollections)
        .filter((known) => known.path.length > 0 && byKey.has(known.key))
        .filter((known) => !removedKeys.has(known.key))
        .filter((known) => !excludedKeys.has(known.key))
        .filter((known) => !excludedPathKeys.has(collectionPathKey(known.path)))
        .filter((known) => !active.has(collectionPathKey(known.path)))
        .filter((known) => (childCounts.get(known.key) ?? 0) === 0)
        .sort((a, b) => b.path.length - a.path.length);

      for (const known of candidates) {
        if (ctx.shouldCancel()) {
          ctx.cancelled = true;
          return;
        }
        const pathLabel = known.path.join(' / ');
        let itemCount: number;
        try {
          itemCount = await ctx.deps.library.countCollectionItems(known.key);
        } catch (error) {
          ctx.report.errors.push(
            ctx.deps.t('error.removeCollection', {
              path: pathLabel,
              error: String((error as Error)?.message || error),
            }),
          );
          continue;
        }
        if (itemCount < 0) {
          forgetKnownCollection(ctx.state, known.key);
          changed = true;
          continue;
        }
        const effectiveCount = dryRun
          ? itemCount - (plannedOutgoing.get(known.key) ?? 0)
          : itemCount;
        if (effectiveCount > 0) continue;

        if (!dryRun) {
          try {
            await ctx.deps.library.deleteCollection(known.key);
          } catch (error) {
            ctx.report.errors.push(
              ctx.deps.t('error.removeCollection', {
                path: pathLabel,
                error: String((error as Error)?.message || error),
              }),
            );
            continue;
          }
          forgetKnownCollection(ctx.state, known.key);
          byKey.delete(known.key);
        }
        removedKeys.add(known.key);
        const parentKey = known.parentKey;
        if (parentKey) {
          childCounts.set(parentKey, Math.max(0, (childCounts.get(parentKey) ?? 1) - 1));
        }
        ctx.report.counts.removedCollections++;
        this.pushResult(ctx, {
          kind: 'removeCollection',
          status: dryRun ? 'info' : 'done',
          collectionPath: known.path,
          detail: dryRun
            ? ctx.deps.t('report.planned')
            : ctx.deps.t('action.detail.collectionRemoved'),
        });
        changed = true;
      }
    }
  }

  /** Dry-run: project what the plan would do without touching the library. */
  private projectPlan(report: RunReport, plan: SyncPlan): void {
    const t = this.deps.t;
    const counts = report.counts;
    for (const action of plan.actions) {
      this.countAction(report, action.kind);
      if (
        action.kind === 'skipUpToDate' ||
        action.kind === 'skipIgnored' ||
        action.kind === 'touch' ||
        action.kind === 'conflict'
      ) {
        continue;
      }
      report.actions.push({
        kind: action.kind,
        status: 'info',
        relPath: action.relPath,
        title: action.title,
        itemKey: action.itemKey,
        collectionPath: action.collectionPath,
        detail: t('report.planned'),
      });
    }
  }

  private countAction(report: RunReport, kind: ActionKind): void {
    const counts = report.counts;
    switch (kind) {
      case 'create':
        counts.created++;
        break;
      case 'attachExisting':
        counts.attached++;
        break;
      case 'move':
        counts.moved++;
        break;
      case 'addVersion':
        counts.versionsAdded++;
        break;
      case 'replaceFile':
        counts.replaced++;
        break;
      case 'recreate':
        counts.recreated++;
        break;
      case 'skipDuplicate':
        counts.skippedDuplicates++;
        break;
      case 'skipIgnored':
        counts.skippedIgnored++;
        break;
      case 'skipUpToDate':
      case 'touch':
        counts.upToDate++;
        break;
      case 'removeCollection':
        counts.removedCollections++;
        break;
      case 'conflict':
        break;
    }
  }

  // ---------------------------------------------------------------------
  // Apply
  // ---------------------------------------------------------------------

  private async ensureCollectionsForActions(ctx: RunContext, actions: PlannedAction[]): Promise<void> {
    const paths = new Map<string, string[]>();
    for (const action of actions) {
      if (!action.collectionPath || action.collectionPath.length === 0) continue;
      if (
        action.kind === 'skipUpToDate' ||
        action.kind === 'skipIgnored' ||
        action.kind === 'skipDuplicate' ||
        action.kind === 'touch' ||
        action.kind === 'conflict'
      ) {
        continue;
      }
      const key = collectionPathKey(action.collectionPath);
      if (!paths.has(key)) paths.set(key, action.collectionPath);
    }
    for (const path of paths.values()) {
      const key = collectionPathKey(path);
      if (ctx.collectionKeys.has(key)) continue;
      try {
        const collection = await ctx.deps.library.ensureCollectionPath({
          libraryID: ctx.libraryID,
          path,
        });
        ctx.collectionKeys.set(key, collection.key);
        // Remember the collection and all of its ancestors, so cleanup can also
        // remove parent collections that become empty later.
        let ancestor: typeof collection | null = collection;
        const seenAncestors = new Set<string>();
        while (ancestor && !seenAncestors.has(ancestor.key)) {
          seenAncestors.add(ancestor.key);
          recordKnownCollection(ctx.state, ancestor, ctx.deps.clock.now());
          if (!ancestor.parentKey) break;
          ancestor = await ctx.deps.library.getCollection(ancestor.parentKey);
        }
      } catch (error) {
        ctx.report.errors.push(
          ctx.deps.t('error.ensureCollection', {
            path: path.join(' / '),
            error: String((error as Error)?.message || error),
          }),
        );
      }
    }
  }

  private collectionKeyFor(ctx: RunContext, path: string[] | undefined): string {
    if (!path) throw new Error('collection path missing');
    // An empty path means "library root" (no collection membership).
    if (path.length === 0) return '';
    const key = ctx.collectionKeys.get(collectionPathKey(path));
    if (!key) throw new Error(`collection not available: ${path.join(' / ')}`);
    return key;
  }

  private async applyActions(
    ctx: RunContext,
    actions: PlannedAction[],
    onProgress?: (progress: Progress) => void,
  ): Promise<void> {
    const total = actions.length;
    let index = 0;
    let sinceSave = 0;
    for (const action of actions) {
      if (ctx.shouldCancel()) {
        ctx.cancelled = true;
        break;
      }
      index++;
      onProgress?.({ phase: 'apply', done: index, total, message: action.relPath });
      this.notify((notifier) => notifier.progress(index, total, action.relPath));
      try {
        await this.applyOne(ctx, action);
      } catch (error) {
        if (error instanceof CancelledError) {
          ctx.cancelled = true;
          break;
        }
        this.recordActionError(ctx, action, error);
      }
      sinceSave++;
      if (sinceSave >= SAVE_EVERY_ACTIONS) {
        sinceSave = 0;
        try {
          await ctx.deps.state.save(ctx.state);
        } catch {
          // Ignore intermittent state write failures; the final save will retry.
        }
      }
    }
  }

  private async applyOne(ctx: RunContext, action: PlannedAction): Promise<void> {
    const now = ctx.deps.clock.now();
    const counts = ctx.report.counts;
    switch (action.kind) {
      case 'skipUpToDate': {
        counts.upToDate++;
        this.touchEntry(ctx, action, now);
        return;
      }
      case 'skipIgnored': {
        counts.skippedIgnored++;
        this.touchEntry(ctx, action, now);
        return;
      }
      case 'touch': {
        counts.upToDate++;
        this.touchEntry(ctx, action, now);
        return;
      }
      case 'conflict': {
        this.pushResult(ctx, {
          kind: 'conflict',
          status: 'info',
          relPath: action.relPath,
          title: action.title,
          itemKey: action.itemKey,
          collectionPath: action.collectionPath,
          detail: ctx.deps.t('report.conflictDeferred'),
        });
        return;
      }
      case 'skipDuplicate': {
        counts.skippedDuplicates++;
        const status = action.reason === 'modified_skipped' ? 'ignored' : 'duplicate';
        this.markSkipped(ctx, action, status, now);
        this.pushResult(ctx, {
          kind: 'skipDuplicate',
          status: 'skipped',
          relPath: action.relPath,
          title: action.title,
          itemKey: action.itemKey,
          collectionPath: action.collectionPath,
          detail: action.reason ? ctx.deps.t(`action.reason.${action.reason}`) : undefined,
        });
        return;
      }
      case 'move': {
        await this.handleMove(ctx, action, now);
        return;
      }
      case 'create':
      case 'recreate': {
        await this.handleCreate(ctx, action, now);
        return;
      }
      case 'attachExisting': {
        await this.handleAttachExisting(ctx, action, now);
        return;
      }
      case 'addVersion': {
        await this.handleAddVersion(ctx, action, now);
        return;
      }
      case 'replaceFile': {
        await this.handleReplaceFile(ctx, action, now);
        return;
      }
      default:
        throw new Error(`Unknown action ${(action as PlannedAction).kind}`);
    }
  }

  // ---------------------------------------------------------------------
  // Action handlers
  // ---------------------------------------------------------------------

  private async handleMove(ctx: RunContext, action: PlannedAction, now: number): Promise<void> {
    const entry =
      (action.fromRelPath ? ctx.state.entries[action.fromRelPath] : undefined) ??
      ctx.state.entries[action.relPath];
    const counts = ctx.report.counts;
    const targetPath = action.collectionPath ?? entry?.collectionPath ?? [];
    let collectionKey = entry?.collectionKey ?? '';

    if (action.itemKey) {
      collectionKey = this.collectionKeyFor(ctx, targetPath);
      const fromKey = action.fromCollectionKey || '';
      if (fromKey !== collectionKey) {
        await ctx.deps.library.moveItemCollections(
          action.itemKey,
          fromKey ? [fromKey] : [],
          collectionKey,
        );
      }
    }

    if (action.fromRelPath && action.fromRelPath !== action.relPath) {
      delete ctx.state.entries[action.fromRelPath];
      if (action.itemKey && action.attachmentKey && ctx.settings.attachmentMode === 'link') {
        try {
          await ctx.deps.library.relinkAttachment(action.attachmentKey, action.file.absPath);
        } catch (error) {
          ctx.report.warnings.push(
            ctx.deps.t('warning.relinkFailed', {
              file: action.relPath,
              error: String((error as Error)?.message || error),
            }),
          );
        }
      }
    }
    const base: LedgerEntry = entry ?? {
      relPath: action.relPath,
      hash: action.hash,
      size: action.file.size,
      mtimeMs: action.file.mtimeMs,
      libraryID: ctx.libraryID,
      collectionKey: '',
      collectionPath: [],
      itemKey: '',
      attachmentKey: '',
      title: action.title || action.file.name,
      doi: action.doi ?? null,
      status: 'synced',
      syncedAt: now,
      lastSeenAt: now,
    };
    ctx.state.entries[action.relPath] = {
      ...base,
      relPath: action.relPath,
      hash: action.hash,
      size: action.file.size,
      mtimeMs: action.file.mtimeMs,
      collectionKey,
      collectionPath: targetPath,
      itemKey: action.itemKey || base.itemKey,
      attachmentKey: action.attachmentKey || base.attachmentKey,
      lastSeenAt: now,
    };
    counts.moved++;
    this.pushResult(ctx, {
      kind: 'move',
      status: 'done',
      relPath: action.relPath,
      title: action.title,
      itemKey: action.itemKey,
      collectionPath: targetPath,
      detail: ctx.deps.t('action.detail.moved'),
    });
  }

  private async handleCreate(ctx: RunContext, action: PlannedAction, now: number): Promise<void> {
    const isRecreate = action.kind === 'recreate';
    const targetPath = action.collectionPath ?? [];
    const collectionKey = this.collectionKeyFor(ctx, targetPath);
    const imported = await ctx.deps.library.importFile({
      absPath: action.file.absPath,
      libraryID: ctx.libraryID,
      mode: ctx.settings.attachmentMode,
    });
    let keepAttachment = false;
    try {
      let metadata: RecognizedMetadata | null = null;
      if (ctx.settings.fetchMetadata) {
        try {
          metadata = await ctx.deps.metadata.recognize({
            attachmentKey: imported.key,
            absPath: action.file.absPath,
            filename: action.file.name,
          });
        } catch (error) {
          ctx.report.warnings.push(
            ctx.deps.t('warning.metadataFailed', {
              file: action.relPath,
              error: String((error as Error)?.message || error),
            }),
          );
        }
      }

      if (!action.forceCreate) {
        const duplicate = await this.findDuplicateAfterImport(ctx, action, metadata);
        if (duplicate) {
          const decision = await this.decideDuplicateAtApply(ctx, action, metadata, duplicate, now, imported.key);
          if (decision === 'handled') {
            // Attachment was either attached to the existing item or trashed.
            return;
          }
          if (decision === 'create-new') {
            // Fall through and create a separate item.
          }
        }
      }

      const item = await ctx.deps.library.createItemFromAttachment({
        attachmentKey: imported.key,
        libraryID: ctx.libraryID,
        collectionKey,
        fallbackTitle: action.title || action.file.name,
        metadata,
        relPath: action.relPath,
      });
      keepAttachment = true;

      const entry: LedgerEntry = {
        relPath: action.relPath,
        hash: action.hash,
        size: action.file.size,
        mtimeMs: action.file.mtimeMs,
        libraryID: ctx.libraryID,
        collectionKey,
        collectionPath: targetPath,
        itemKey: item.key,
        attachmentKey: imported.key,
        title: item.title || action.title || action.file.name,
        doi: metadataString(metadata, 'DOI') || action.doi || null,
        status: 'synced',
        syncedAt: now,
        lastSeenAt: now,
      };
      ctx.state.entries[action.relPath] = entry;
      if (isRecreate) ctx.report.counts.recreated++;
      else ctx.report.counts.created++;
      this.pushResult(ctx, {
        kind: action.kind,
        status: 'done',
        relPath: action.relPath,
        title: entry.title,
        itemKey: item.key,
        attachmentKey: imported.key,
        collectionPath: targetPath,
        detail: metadata ? ctx.deps.t('action.detail.metadataFetched') : undefined,
      });
    } catch (error) {
      if (!keepAttachment) {
        try {
          await ctx.deps.library.trashAttachments([imported.key]);
        } catch {
          // Best effort rollback.
        }
      }
      throw error;
    }
  }

  private async handleAttachExisting(
    ctx: RunContext,
    action: PlannedAction,
    now: number,
  ): Promise<void> {
    if (!action.itemKey) throw new Error('item key missing for attachExisting');
    const targetPath = action.collectionPath ?? [];
    const collectionKey = this.collectionKeyFor(ctx, targetPath);
    const imported = await ctx.deps.library.importFile({
      absPath: action.file.absPath,
      libraryID: ctx.libraryID,
      mode: ctx.settings.attachmentMode,
    });
    let keepAttachment = false;
    try {
      await ctx.deps.library.attachStandaloneToItem({
        attachmentKey: imported.key,
        itemKey: action.itemKey,
        collectionKey,
      });
      keepAttachment = true;
      const previous = ctx.state.entries[action.relPath];
      ctx.state.entries[action.relPath] = {
        relPath: action.relPath,
        hash: action.hash,
        size: action.file.size,
        mtimeMs: action.file.mtimeMs,
        libraryID: ctx.libraryID,
        collectionKey,
        collectionPath: targetPath,
        itemKey: action.itemKey,
        attachmentKey: imported.key,
        title: action.title || previous?.title || action.file.name,
        doi: action.doi ?? previous?.doi ?? null,
        status: 'attached',
        syncedAt: now,
        lastSeenAt: now,
      };
      ctx.report.counts.attached++;
      this.pushResult(ctx, {
        kind: 'attachExisting',
        status: 'done',
        relPath: action.relPath,
        title: action.title,
        itemKey: action.itemKey,
        attachmentKey: imported.key,
        collectionPath: targetPath,
        detail: ctx.deps.t('action.detail.attachedToExisting'),
      });
    } catch (error) {
      if (!keepAttachment) {
        try {
          await ctx.deps.library.trashAttachments([imported.key]);
        } catch {
          // Best effort.
        }
      }
      throw error;
    }
  }

  private async handleAddVersion(ctx: RunContext, action: PlannedAction, now: number): Promise<void> {
    if (!action.itemKey) throw new Error('item key missing for addVersion');
    const targetPath = action.collectionPath ?? [];
    const collectionKey = this.collectionKeyFor(ctx, targetPath);
    const imported = await ctx.deps.library.importFile({
      absPath: action.file.absPath,
      libraryID: ctx.libraryID,
      mode: ctx.settings.attachmentMode,
    });
    let keepAttachment = false;
    try {
      await ctx.deps.library.attachStandaloneToItem({
        attachmentKey: imported.key,
        itemKey: action.itemKey,
        collectionKey,
      });
      keepAttachment = true;
      const previous = ctx.state.entries[action.relPath];
      const oldCollectionKey = previous?.collectionKey ?? '';
      if (oldCollectionKey && oldCollectionKey !== collectionKey) {
        await ctx.deps.library.moveItemCollections(
          action.itemKey,
          [oldCollectionKey],
          collectionKey,
        );
      }
      ctx.state.entries[action.relPath] = {
        relPath: action.relPath,
        hash: action.hash,
        size: action.file.size,
        mtimeMs: action.file.mtimeMs,
        libraryID: ctx.libraryID,
        collectionKey,
        collectionPath: targetPath,
        itemKey: action.itemKey,
        attachmentKey: imported.key,
        title: previous?.title || action.title || action.file.name,
        doi: previous?.doi ?? action.doi ?? null,
        status: 'synced',
        syncedAt: now,
        lastSeenAt: now,
      };
      ctx.report.counts.versionsAdded++;
      this.pushResult(ctx, {
        kind: 'addVersion',
        status: 'done',
        relPath: action.relPath,
        title: previous?.title || action.title,
        itemKey: action.itemKey,
        attachmentKey: imported.key,
        collectionPath: targetPath,
        detail: ctx.deps.t('action.detail.versionAdded'),
      });
    } catch (error) {
      if (!keepAttachment) {
        try {
          await ctx.deps.library.trashAttachments([imported.key]);
        } catch {
          // Best effort.
        }
      }
      throw error;
    }
  }

  private async handleReplaceFile(
    ctx: RunContext,
    action: PlannedAction,
    now: number,
  ): Promise<void> {
    if (!action.itemKey) throw new Error('item key missing for replaceFile');
    const targetPath = action.collectionPath ?? [];
    const collectionKey = this.collectionKeyFor(ctx, targetPath);
    const previous = ctx.state.entries[action.relPath];
    const oldAttachmentKey = action.attachmentKey || previous?.attachmentKey || '';

    let newAttachmentKey: string;
    if (oldAttachmentKey) {
      const replacement = await ctx.deps.library.replaceAttachment({
        attachmentKey: oldAttachmentKey,
        parentItemKey: action.itemKey,
        absPath: action.file.absPath,
        mode: ctx.settings.attachmentMode,
      });
      newAttachmentKey = replacement.key;
    } else {
      const imported = await ctx.deps.library.importFile({
        absPath: action.file.absPath,
        libraryID: ctx.libraryID,
        mode: ctx.settings.attachmentMode,
      });
      await ctx.deps.library.attachStandaloneToItem({
        attachmentKey: imported.key,
        itemKey: action.itemKey,
        collectionKey,
      });
      newAttachmentKey = imported.key;
    }

    const oldCollectionKey = previous?.collectionKey ?? '';
    if (oldCollectionKey && oldCollectionKey !== collectionKey) {
      await ctx.deps.library.moveItemCollections(action.itemKey, [oldCollectionKey], collectionKey);
    }
    ctx.state.entries[action.relPath] = {
      relPath: action.relPath,
      hash: action.hash,
      size: action.file.size,
      mtimeMs: action.file.mtimeMs,
      libraryID: ctx.libraryID,
      collectionKey,
      collectionPath: targetPath,
      itemKey: action.itemKey,
      attachmentKey: newAttachmentKey,
      title: previous?.title || action.title || action.file.name,
      doi: previous?.doi ?? action.doi ?? null,
      status: 'synced',
      syncedAt: now,
      lastSeenAt: now,
    };
    ctx.report.counts.replaced++;
    this.pushResult(ctx, {
      kind: 'replaceFile',
      status: 'done',
      relPath: action.relPath,
      title: previous?.title || action.title,
      itemKey: action.itemKey,
      attachmentKey: newAttachmentKey,
      collectionPath: targetPath,
      detail: ctx.deps.t('action.detail.fileReplaced'),
    });
  }

  // ---------------------------------------------------------------------
  // Duplicate handling during apply (after metadata recognition)
  // ---------------------------------------------------------------------

  private async findDuplicateAfterImport(
    ctx: RunContext,
    action: PlannedAction,
    metadata: RecognizedMetadata | null,
  ): Promise<DuplicateMatch | null> {
    const doi = metadataString(metadata, 'DOI') || action.doi || null;
    const title = metadataString(metadata, 'title') || action.title || action.file.name;
    const year = metadataString(metadata, 'date') ? yearFromDate(metadataString(metadata, 'date')) : '';
    try {
      return await findDuplicate(ctx.deps.library, ctx.libraryID, { doi, title, year: year || null, hash: action.hash });
    } catch (error) {
      ctx.report.warnings.push(
        ctx.deps.t('warning.duplicateCheckFailed', { error: String((error as Error)?.message || error) }),
      );
      return null;
    }
  }

  /**
   * Returns 'handled' when the file should not become a new item,
   * 'create-new' when a separate item may be created, or 'continue'.
   */
  private async decideDuplicateAtApply(
    ctx: RunContext,
    action: PlannedAction,
    metadata: RecognizedMetadata | null,
    match: DuplicateMatch,
    now: number,
    importedKey: string,
  ): Promise<'handled' | 'create-new'> {
    const t = ctx.deps.t;
    const cleanupImported = async (): Promise<void> => {
      try {
        await ctx.deps.library.trashAttachments([importedKey]);
      } catch {
        // Best effort.
      }
    };

    if (match.sameHash) {
      await cleanupImported();
      this.markSkipped(ctx, action, 'duplicate', now, match.item.key);
      ctx.report.counts.skippedDuplicates++;
      this.pushResult(ctx, {
        kind: 'skipDuplicate',
        status: 'skipped',
        relPath: action.relPath,
        title: action.title,
        itemKey: match.item.key,
        detail: t('action.reason.already_in_library'),
      });
      return 'handled';
    }

    switch (ctx.settings.onDuplicate) {
      case 'skip': {
        await cleanupImported();
        this.markSkipped(ctx, action, 'duplicate', now, match.item.key);
        ctx.report.counts.skippedDuplicates++;
        this.pushAutoResolved(ctx, {
          type: 'item_file_mismatch',
          relPath: action.relPath,
          title: match.item.title,
          itemKey: match.item.key,
          resolution: 'skip',
        });
        this.pushResult(ctx, {
          kind: 'skipDuplicate',
          status: 'skipped',
          relPath: action.relPath,
          title: action.title,
          itemKey: match.item.key,
          detail: t('action.reason.library_duplicate'),
        });
        return 'handled';
      }
      case 'createNew':
        return 'create-new';
      case 'attach':
      default: {
        if (ctx.settings.conflictPolicy === 'ask') {
          await cleanupImported();
          const conflict = this.buildConflict(
            action,
            match,
            now,
            'item_file_mismatch',
            metadata,
          );
          ctx.state.pendingConflicts.push(conflict);
          ctx.report.conflicts.push({
            id: conflict.id,
            type: conflict.type,
            relPath: conflict.relPath,
            title: conflict.title,
            itemKey: conflict.itemKey,
            state: 'pending',
          });
          ctx.report.counts.conflicts++;
          this.pushResult(ctx, {
            kind: 'conflict',
            status: 'info',
            relPath: action.relPath,
            title: match.item.title,
            itemKey: match.item.key,
            detail: t('report.conflictDeferred'),
          });
          return 'handled';
        }
        // Attach the already-imported file to the existing item.
        try {
          const collectionKey = this.collectionKeyFor(ctx, action.collectionPath);
          const attachmentKey = importedKey;
          await ctx.deps.library.attachStandaloneToItem({
            attachmentKey,
            itemKey: match.item.key,
            collectionKey,
          });
          ctx.state.entries[action.relPath] = {
            relPath: action.relPath,
            hash: action.hash,
            size: action.file.size,
            mtimeMs: action.file.mtimeMs,
            libraryID: ctx.libraryID,
            collectionKey,
            collectionPath: action.collectionPath ?? [],
            itemKey: match.item.key,
            attachmentKey,
            title: match.item.title || action.title || action.file.name,
            doi: action.doi ?? null,
            status: 'attached',
            syncedAt: now,
            lastSeenAt: now,
          };
          ctx.report.counts.attached++;
          this.pushResult(ctx, {
            kind: 'attachExisting',
            status: 'done',
            relPath: action.relPath,
            title: match.item.title,
            itemKey: match.item.key,
            attachmentKey,
            collectionPath: action.collectionPath,
            detail: t('action.detail.attachedToExisting'),
          });
        } catch (error) {
          await cleanupImported();
          throw error;
        }
        return 'handled';
      }
    }
  }

  private buildConflict(
    action: PlannedAction,
    match: DuplicateMatch,
    now: number,
    type: 'item_file_mismatch',
    metadata: RecognizedMetadata | null,
  ): PendingConflict {
    return {
      id: `${type}:${encodeURIComponent(action.relPath)}`,
      type,
      relPath: action.relPath,
      collectionPath: action.collectionPath ?? [],
      itemKey: match.item.key,
      title: match.item.title,
      doi: metadataString(metadata, 'DOI') || action.doi || null,
      hash: action.hash,
      size: action.file.size,
      mtimeMs: action.file.mtimeMs,
      recommended: 'attachSecond',
      options: ['attachSecond', 'createNew', 'skip'],
      createdAt: now,
    };
  }

  private pushAutoResolved(ctx: RunContext, conflict: AutoResolvedConflict): void {
    ctx.report.conflicts.push({
      id: `${conflict.type}:${conflict.relPath}`,
      type: conflict.type,
      relPath: conflict.relPath,
      title: conflict.title,
      itemKey: conflict.itemKey,
      state: 'auto-resolved',
      resolution: conflict.resolution,
    });
  }

  // ---------------------------------------------------------------------
  // Ledger helpers
  // ---------------------------------------------------------------------

  private touchEntry(ctx: RunContext, action: PlannedAction, now: number): void {
    const entry = ctx.state.entries[action.relPath];
    if (!entry) return;
    entry.lastSeenAt = now;
    if (action.kind === 'touch') {
      entry.size = action.file.size;
      entry.mtimeMs = action.file.mtimeMs;
    }
  }

  private markSkipped(
    ctx: RunContext,
    action: PlannedAction,
    status: 'duplicate' | 'ignored',
    now: number,
    itemKey?: string,
  ): void {
    const previous = ctx.state.entries[action.relPath];
    ctx.state.entries[action.relPath] = {
      relPath: action.relPath,
      hash: action.hash,
      size: action.file.size,
      mtimeMs: action.file.mtimeMs,
      libraryID: ctx.libraryID,
      collectionKey: previous?.collectionKey ?? '',
      collectionPath: action.collectionPath ?? previous?.collectionPath ?? [],
      itemKey: itemKey || action.itemKey || previous?.itemKey || '',
      attachmentKey: previous?.attachmentKey ?? '',
      title: action.title || previous?.title || action.file.name,
      doi: action.doi ?? previous?.doi ?? null,
      status,
      syncedAt: previous?.syncedAt ?? now,
      lastSeenAt: now,
    };
  }

  private pushResult(
    ctx: RunContext,
    result: Omit<ActionResult, 'kind'> & { kind: ActionKind | 'ensureCollection' },
  ): void {
    if (ctx.reportedActions >= REPORTED_ACTION_LIMIT) return;
    ctx.reportedActions++;
    ctx.report.actions.push(result);
  }

  private recordActionError(ctx: RunContext, action: PlannedAction, error: unknown): void {
    const message = String((error as Error)?.message || error);
    ctx.deps.log?.(`action ${action.kind} failed for ${action.relPath}: ${message}`);
    ctx.report.counts.errors++;
    ctx.report.errors.push(
      ctx.deps.t('error.actionFailed', {
        action: ctx.deps.t(actionKindLabelKey(action.kind)),
        file: action.relPath,
        error: message,
      }),
    );
    this.pushResult(ctx, {
      kind: action.kind,
      status: 'failed',
      relPath: action.relPath,
      title: action.title,
      itemKey: action.itemKey,
      collectionPath: action.collectionPath,
      error: message,
    });
  }
}

// -----------------------------------------------------------------------
// Conflict resolution helpers
// -----------------------------------------------------------------------

function localFileFromConflict(conflict: PendingConflict, absPath: string): LocalFile {
  const relPath = normalizeRelPath(conflict.relPath);
  const name = basenameOf(relPath);
  return {
    relPath,
    dirRelPath: dirnameOf(relPath),
    name,
    ext: extnameOf(name),
    size: conflict.size,
    mtimeMs: conflict.mtimeMs,
    absPath,
  };
}

function resolutionAction(
  conflict: PendingConflict,
  action: ConflictAction,
  file: LocalFile,
): PlannedAction {
  const base = {
    relPath: file.relPath,
    file,
    hash: conflict.hash,
    title: conflict.title || file.name,
    doi: conflict.doi ?? null,
    collectionPath: conflict.collectionPath,
  };
  if (conflict.type === 'file_modified') {
    switch (action) {
      case 'keepBoth':
        return { ...base, kind: 'addVersion', itemKey: conflict.itemKey, attachmentKey: conflict.attachmentKey };
      case 'replace':
        return { ...base, kind: 'replaceFile', itemKey: conflict.itemKey, attachmentKey: conflict.attachmentKey };
      case 'skip':
      default:
        return { ...base, kind: 'skipDuplicate', itemKey: conflict.itemKey, reason: 'modified_skipped' };
    }
  }
  switch (action) {
    case 'attachSecond':
      return { ...base, kind: 'attachExisting', itemKey: conflict.itemKey };
    case 'createNew':
      return { ...base, kind: 'create', forceCreate: true };
    case 'skip':
    default:
      return { ...base, kind: 'skipDuplicate', itemKey: conflict.itemKey, reason: 'library_duplicate' };
  }
}

