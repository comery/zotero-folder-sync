/**
 * Preferences pane controller ("dashboard").
 *
 * The pane markup is a XUL fragment with HTML children, so every dynamically
 * created node must use the XHTML namespace to render correctly inside the
 * Zotero preferences window.
 */
import { isLibraryRootCollection } from '../core/paths';
import { countLabelKeys } from '../core/report';
import type { ConflictResolution, PendingConflict, RunReport } from '../core/types';
import type { ViewState } from '../plugin';

const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const MAX_VISIBLE_ACTIONS = 40;

interface FolderSyncApi {
  t(key: string, args?: Record<string, string | number>): string;
  subscribe(listener: (event: any) => void): () => void;
  getViewState(): Promise<ViewState>;
  saveSettings(patch: Record<string, unknown>): Promise<unknown>;
  runSync(options: { trigger: 'manual' | 'auto'; dryRun?: boolean }): Promise<RunReport>;
  cancelSync(): void;
  resolveConflicts(resolutions: ConflictResolution[]): Promise<RunReport>;
  resetLedger(): Promise<void>;
  openDataDir(): Promise<void>;
  pickFolder(parentWindow: any): Promise<string | null>;
  exportReport(parentWindow: any): Promise<string | null>;
  summarize(report: RunReport): string;
  labelForActionKind(kind: string): string;
}

function api(): FolderSyncApi {
  return (Zotero as any).FolderSync as FolderSyncApi;
}

function create(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElementNS(XHTML_NS, tag) as HTMLElement;
  if (className) node.setAttribute('class', className);
  if (text !== undefined) node.textContent = text;
  return node;
}

function clear(node: HTMLElement | null): void {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function formatDate(ms: number): string {
  if (!ms) return '';
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return String(ms);
  }
}

class Dashboard {
  private root: HTMLElement;
  private view: ViewState | null = null;
  private unsubscribe: (() => void) | null = null;
  private showAllActions = false;
  private messageTimer: any = null;
  private refreshToken = 0;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  init(): void {
    this.applyStaticLabels();
    this.bindEvents();
    this.unsubscribe = api().subscribe((event) => this.onEvent(event));
    this.refresh()
      .then(() => Zotero.debug('Folder Sync: dashboard initialised'))
      .catch((error) => Zotero.logError(error as any));
  }

  destroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.messageTimer) clearTimeout(this.messageTimer);
  }

  // ---------------------------------------------------------------------
  // Lookup helpers
  // ---------------------------------------------------------------------

  private id<T extends HTMLElement = HTMLElement>(id: string): T | null {
    return this.root.querySelector(`#${id}`) as T | null;
  }

  private applyStaticLabels(): void {
    const t = api().t;
    for (const node of Array.from(this.root.querySelectorAll('[data-i18n]'))) {
      const key = node.getAttribute('data-i18n');
      if (key) node.textContent = t(key);
    }
    for (const node of Array.from(this.root.querySelectorAll('[data-i18n-placeholder]'))) {
      const key = node.getAttribute('data-i18n-placeholder');
      if (key) node.setAttribute('placeholder', t(key));
    }
  }

  // ---------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------

  private bindEvents(): void {
    const on = (id: string, event: string, handler: () => void): void => {
      const element = this.id(id);
      if (element) element.addEventListener(event, () => handler());
    };

    on('fs-btn-sync', 'click', () => void this.runSync(false));
    on('fs-btn-preview', 'click', () => void this.runSync(true));
    on('fs-btn-cancel', 'click', () => api().cancelSync());
    on('fs-btn-choose', 'click', () => void this.chooseFolder());
    on('fs-btn-export', 'click', () => void this.exportReport());
    on('fs-btn-open-data', 'click', () => void this.openDataDir());
    on('fs-btn-reset', 'click', () => void this.resetLedger());
    on('fs-btn-apply', 'click', () => void this.applyResolutions());
    on('fs-btn-toggle-actions', 'click', () => {
      this.showAllActions = !this.showAllActions;
      this.renderReport(this.view?.lastReport ?? null);
    });

    // Settings fields ------------------------------------------------
    this.bindText('fs-input-rootdir', 'rootDir', (value) => value.trim());
    this.bindText('fs-input-rootname', 'rootCollectionName', (value) => value.trim());
    this.bindText('fs-input-extensions', 'extensions', (value) => splitList(value).map((item) => item.replace(/^\./, '').toLowerCase()));
    this.bindText('fs-input-ignore', 'ignoreExtensions', (value) => splitList(value));
    this.bindNumber('fs-input-depth', 'maxDepth', 1, 50);
    this.bindNumber('fs-input-interval', 'autoSyncIntervalMinutes', 5, 24 * 60);
    this.bindCheckbox('fs-check-recursive', 'recursive');
    this.bindCheckbox('fs-check-fetch', 'fetchMetadata');
    this.bindCheckbox('fs-check-verify', 'verifyLibraryItems');
    this.bindCheckbox('fs-check-removeempty', 'removeEmptyCollections');
    this.bindCheckbox('fs-check-dryrun', 'dryRun');
    this.bindCheckbox('fs-check-autosync', 'autoSyncEnabled');
    this.bindCheckbox('fs-check-autostartup', 'autoSyncOnStartup');
    this.bindSelect('fs-select-mode', 'targetMode');
    this.bindSelect('fs-select-attachment', 'attachmentMode');
    this.bindSelect('fs-select-onduplicate', 'onDuplicate');
    this.bindSelect('fs-select-onmodified', 'onModified');
    this.bindSelect('fs-select-conflictpolicy', 'conflictPolicy');
    this.bindSelect('fs-select-library', 'libraryID', (value) => Number(value));
    this.bindSelect('fs-select-collection', 'targetCollectionKey');
  }

  private bindText(
    id: string,
    key: string,
    transform: (value: string) => unknown,
  ): void {
    const element = this.id<HTMLInputElement>(id);
    if (!element) return;
    element.addEventListener('change', () => {
      void this.save({ [key]: transform(element.value) });
    });
  }

  private bindNumber(id: string, key: string, min: number, max: number): void {
    const element = this.id<HTMLInputElement>(id);
    if (!element) return;
    element.addEventListener('change', () => {
      let value = Number.parseInt(element.value, 10);
      if (!Number.isFinite(value)) value = min;
      value = Math.min(max, Math.max(min, value));
      element.value = String(value);
      void this.save({ [key]: value });
    });
  }

  private bindCheckbox(id: string, key: string): void {
    const element = this.id<HTMLInputElement>(id);
    if (!element) return;
    element.addEventListener('change', () => {
      void this.save({ [key]: !!element.checked });
    });
  }

  private bindSelect(
    id: string,
    key: string,
    transform: (value: string) => unknown = (value) => value,
  ): void {
    const element = this.id<HTMLSelectElement>(id);
    if (!element) return;
    element.addEventListener('change', () => {
      void this.save({ [key]: transform(element.value) }, true);
    });
  }

  private async save(patch: Record<string, unknown>, refreshCollections = false): Promise<void> {
    try {
      await api().saveSettings(patch);
      await this.refresh(refreshCollections);
    } catch (error) {
      this.showMessage(String((error as Error)?.message || error), 'error');
    }
  }

  private onEvent(event: any): void {
    if (event.type === 'progress') {
      if (this.view) {
        this.view.running = true;
        this.view.progress = event.progress ?? null;
        this.renderProgress(this.view);
        this.renderRunningState(this.view);
      }
      return;
    }
    if (event.type === 'run-started') {
      if (this.view) {
        this.view.running = true;
        this.renderRunningState(this.view);
        this.renderProgress(this.view);
      }
      return;
    }
    if (event.type === 'run-finished') {
      this.refresh().then(() => {
        const report = event.report as RunReport | undefined;
        if (report?.errors?.length) {
          this.showMessage(report.errors[0], 'error');
        } else if (report) {
          this.showMessage(api().summarize(report), 'ok');
        }
      });
      return;
    }
    void this.refresh();
  }

  // ---------------------------------------------------------------------
  // Data loading / rendering
  // ---------------------------------------------------------------------

  async refresh(refreshCollections = false): Promise<void> {
    const token = ++this.refreshToken;
    const view = await api().getViewState();
    if (token !== this.refreshToken) return;
    this.view = view;
    this.render(view, refreshCollections);
  }

  private render(view: ViewState, forceCollections = false): void {
    const t = api().t;

    const version = this.id('fs-version');
    if (version) version.textContent = t('ui.version', { version: view.version });

    // Issues ---------------------------------------------------------
    const issues = this.id('fs-issues');
    if (issues) {
      clear(issues);
      if (view.issues.length) {
        issues.hidden = false;
        for (const issue of view.issues) {
          issues.appendChild(
            create('div', 'fs-issue', t(issue.code, issue.args as Record<string, string | number>)),
          );
        }
      } else {
        issues.hidden = true;
      }
    }

    // Status ---------------------------------------------------------
    const badge = this.id('fs-status-badge');
    if (badge) {
      badge.textContent = view.running ? t('ui.status.running') : t('ui.status.idle');
      badge.className = `fs-badge ${view.running ? 'fs-badge-running' : 'fs-badge-idle'}`;
    }
    this.setText('fs-val-rootdir', view.settings.rootDir || t('ui.status.notConfigured'));
    const library = view.libraries.find((item) => item.id === view.libraryID);
    this.setText('fs-val-library', library ? library.name : `#${view.libraryID}`);
    this.setText(
      'fs-val-mode',
      view.settings.targetMode === 'mirror'
        ? isLibraryRootCollection(view.settings.rootCollectionName)
          ? t('ui.mode.mirrorRoot')
          : t('ui.mode.mirror')
        : `${t('ui.mode.single')} — ${this.collectionLabel(view, view.settings.targetCollectionKey)}`,
    );
    this.setText('fs-val-last', view.lastAttemptAt ? formatDate(view.lastAttemptAt) : t('ui.status.never'));
    this.setText('fs-val-next', this.nextSyncLabel(view));
    this.setText('fs-val-tracked', String(view.ledgerCount));
    this.setText('fs-val-conflicts', String(view.pendingConflicts));
    this.setText('fs-val-metadata', view.settings.fetchMetadata ? t('ui.status.enabled') : t('ui.status.disabled'));

    // Settings inputs -----------------------------------------------
    this.setValue('fs-input-rootdir', view.settings.rootDir);
    this.setValue('fs-input-rootname', view.settings.rootCollectionName);
    this.setValue('fs-input-extensions', view.settings.extensions.join(', '));
    this.setValue('fs-input-ignore', view.settings.ignoreExtensions.join(', '));
    this.setValue('fs-input-depth', String(view.settings.maxDepth));
    this.setValue('fs-input-interval', String(view.settings.autoSyncIntervalMinutes));
    this.setChecked('fs-check-recursive', view.settings.recursive);
    this.setChecked('fs-check-fetch', view.settings.fetchMetadata);
    this.setChecked('fs-check-verify', view.settings.verifyLibraryItems);
    this.setChecked('fs-check-removeempty', view.settings.removeEmptyCollections);
    this.setChecked('fs-check-dryrun', view.settings.dryRun);
    this.setChecked('fs-check-autosync', view.settings.autoSyncEnabled);
    this.setChecked('fs-check-autostartup', view.settings.autoSyncOnStartup);
    this.setSelect('fs-select-mode', view.settings.targetMode);
    this.setSelect('fs-select-attachment', view.settings.attachmentMode);
    this.setSelect('fs-select-onduplicate', view.settings.onDuplicate);
    this.setSelect('fs-select-onmodified', view.settings.onModified);
    this.setSelect('fs-select-conflictpolicy', view.settings.conflictPolicy);

    this.renderLibraries(view);
    if (forceCollections) {
      this.renderCollections(view, true);
    } else {
      this.renderCollections(view);
    }
    this.setSelect('fs-select-library', String(view.libraryID));
    this.setSelect('fs-select-collection', view.settings.targetCollectionKey);

    const collectionField = this.id('fs-field-collection');
    if (collectionField) collectionField.hidden = view.settings.targetMode !== 'single';
    const rootField = this.id('fs-field-rootname');
    if (rootField) rootField.hidden = view.settings.targetMode === 'single';
    const singleHint = this.id('fs-hint-single');
    if (singleHint) singleHint.hidden = view.settings.targetMode !== 'single';

    // Progress / running state --------------------------------------
    this.renderRunningState(view);
    this.renderProgress(view);

    // Report and conflicts ------------------------------------------
    this.renderReport(view.lastReport);
    this.renderConflicts(view.pendingConflictList ?? []);

    // Maintenance ---------------------------------------------------
    this.setText('fs-data-dir', view.dataDir);
    this.setText('fs-ledger-count', t('ui.label.ledgerCount') + ': ' + view.ledgerCount);
    this.setText('fs-autosync-state', view.settings.autoSyncEnabled ? t('ui.status.enabled') : t('ui.status.disabled'));
  }

  private collectionLabel(view: ViewState, key: string): string {
    const collection = view.collections.find((item) => item.key === key);
    return collection ? collection.label : '—';
  }

  private nextSyncLabel(view: ViewState): string {
    const t = api().t;
    if (!view.settings.autoSyncEnabled) return t('ui.status.autoDisabled');
    if (!view.nextSyncAt) return t('ui.status.never');
    return formatDate(view.nextSyncAt);
  }

  private renderRunningState(view: ViewState): void {
    const sync = this.id<HTMLButtonElement>('fs-btn-sync');
    const preview = this.id<HTMLButtonElement>('fs-btn-preview');
    const cancel = this.id<HTMLButtonElement>('fs-btn-cancel');
    if (sync) sync.disabled = view.running;
    if (preview) preview.disabled = view.running;
    if (cancel) cancel.hidden = !view.running;
  }

  private renderProgress(view: ViewState): void {
    const wrap = this.id('fs-progress');
    if (!wrap) return;
    const progress = view.running ? view.progress : null;
    if (!progress) {
      wrap.hidden = true;
      return;
    }
    const t = api().t;
    wrap.hidden = false;
    const fill = this.id('fs-progress-fill');
    const text = this.id('fs-progress-text');
    let percent = 0;
    let label = '';
    switch (progress.phase) {
      case 'scan':
        label = t('ui.progress.scan', { count: progress.done });
        percent = 5;
        break;
      case 'plan':
        label = t('ui.progress.plan', { done: progress.done, total: progress.total });
        percent = progress.total ? Math.round((progress.done / progress.total) * 90) : 0;
        break;
      case 'apply':
        label = t('ui.progress.apply', { done: progress.done, total: progress.total });
        percent = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
        break;
      default:
        label = t('ui.progress.done');
        percent = 100;
        break;
    }
    if (fill) {
      fill.style.width = `${Math.max(4, percent)}%`;
      fill.classList.toggle('fs-indeterminate', progress.phase === 'scan');
    }
    if (text) {
      text.textContent = progress.message ? `${label} · ${progress.message}` : label;
    }
  }

  private renderLibraries(view: ViewState): void {
    const select = this.id<HTMLSelectElement>('fs-select-library');
    if (!select) return;
    const signature = view.libraries.map((item) => `${item.id}:${item.name}`).join('|');
    if (select.getAttribute('data-signature') === signature) return;
    select.setAttribute('data-signature', signature);
    clear(select);
    for (const library of view.libraries) {
      const option = create('option', undefined, library.name) as HTMLOptionElement;
      option.value = String(library.id);
      select.appendChild(option);
    }
  }

  private renderCollections(view: ViewState, force = false): void {
    const select = this.id<HTMLSelectElement>('fs-select-collection');
    if (!select) return;
    const signature = view.collections.map((item) => `${item.key}:${item.label}`).join('|');
    if (!force && select.getAttribute('data-signature') === signature) return;
    select.setAttribute('data-signature', signature);
    clear(select);
    for (const collection of view.collections) {
      const option = create('option', undefined, `${'\u00a0'.repeat(collection.depth * 2)}${collection.label}`) as HTMLOptionElement;
      option.value = collection.key;
      select.appendChild(option);
    }
  }

  // ---------------------------------------------------------------------
  // Report rendering
  // ---------------------------------------------------------------------

  private renderReport(report: RunReport | null): void {
    const t = api().t;
    const empty = this.id('fs-report-empty');
    const body = this.id('fs-report-body');
    if (!empty || !body) return;
    if (!report) {
      empty.hidden = false;
      body.hidden = true;
      return;
    }
    empty.hidden = true;
    body.hidden = false;

    const chips = this.id('fs-report-chips');
    if (chips) {
      clear(chips);
      for (const { key, label } of countLabelKeys()) {
        const chip = create('div', 'fs-chip');
        chip.appendChild(create('span', 'fs-chip-value', String(report.counts[key])));
        chip.appendChild(create('span', 'fs-chip-label', t(label)));
        chips.appendChild(chip);
      }
    }

    const meta = this.id('fs-report-meta');
    if (meta) {
      clear(meta);
      meta.appendChild(
        create(
          'span',
          undefined,
          `${formatDate(report.startedAt)} · ${t('report.trigger')}: ${t(`trigger.${report.trigger}`)} · ${t('report.duration')}: ${(report.durationMs / 1000).toFixed(1)} s`,
        ),
      );
      if (report.dryRun) meta.appendChild(create('span', 'fs-tag', t('ui.report.dryRun')));
      if (report.cancelled) meta.appendChild(create('span', 'fs-tag fs-tag-warn', t('ui.report.cancelled')));
    }

    const container = this.id('fs-report-actions');
    if (container) {
      clear(container);
      const actions = report.actions;
      const visible = this.showAllActions ? actions : actions.slice(0, MAX_VISIBLE_ACTIONS);
      if (visible.length) {
        const table = create('table', 'fs-table') as HTMLTableElement;
        const head = create('thead') as HTMLTableSectionElement;
        const headRow = create('tr') as HTMLTableRowElement;
        for (const label of [
          t('ui.report.status'),
          t('ui.report.action'),
          t('ui.report.title'),
          t('ui.report.collection'),
          t('ui.report.detail'),
        ]) {
          const th = create('th', undefined, label) as HTMLTableCellElement;
          headRow.appendChild(th);
        }
        head.appendChild(headRow);
        table.appendChild(head);

        const tbody = create('tbody') as HTMLTableSectionElement;
        for (const action of visible) {
          const row = create('tr') as HTMLTableRowElement;
          const statusCell = create('td') as HTMLTableCellElement;
          statusCell.appendChild(create('span', `fs-st fs-st-${action.status}`, t(`status.${action.status}`)));
          row.appendChild(statusCell);
          row.appendChild(create('td', undefined, api().labelForActionKind(action.kind)) as HTMLTableCellElement);
          const title = action.title || action.relPath || '';
          row.appendChild(create('td', undefined, title) as HTMLTableCellElement);
          row.appendChild(
            create('td', undefined, (action.collectionPath || []).join(' / ')) as HTMLTableCellElement,
          );
          row.appendChild(
            create('td', 'fs-detail', action.error || action.detail || '') as HTMLTableCellElement,
          );
          tbody.appendChild(row);
        }
        table.appendChild(tbody);
        container.appendChild(table);
      }

      const toggle = this.id<HTMLButtonElement>('fs-btn-toggle-actions');
      if (toggle) {
        toggle.hidden = actions.length <= MAX_VISIBLE_ACTIONS;
        toggle.textContent = t(this.showAllActions ? 'ui.button.showFewerActions' : 'ui.button.showAllActions');
      }
      if (!this.showAllActions && actions.length > MAX_VISIBLE_ACTIONS) {
        container.appendChild(
          create('div', 'fs-muted', t('ui.report.moreActions', { count: actions.length - MAX_VISIBLE_ACTIONS })),
        );
      }
    }

    this.renderMessageList('fs-report-warnings', report.warnings, 'fs-warn');
    this.renderMessageList('fs-report-errors', report.errors, 'fs-error');
  }

  private renderMessageList(id: string, messages: string[], className: string): void {
    const container = this.id(id);
    if (!container) return;
    clear(container);
    container.hidden = messages.length === 0;
    if (!messages.length) return;
    container.classList.add(className);
    for (const message of messages.slice(0, 20)) {
      container.appendChild(create('div', className, message));
    }
    if (messages.length > 20) {
      container.appendChild(create('div', 'fs-muted', `+${messages.length - 20}`));
    }
  }

  // ---------------------------------------------------------------------
  // Conflict review
  // ---------------------------------------------------------------------

  private renderConflicts(conflicts: PendingConflict[]): void {
    const t = api().t;
    const list = this.id('fs-conflicts-list');
    const applyButton = this.id<HTMLButtonElement>('fs-btn-apply');
    const intro = this.id('fs-conflicts-intro');
    const badge = this.id('fs-conflict-badge');
    if (!list) return;

    clear(list);
    const pending = conflicts.filter((conflict) => conflict.type !== 'possible_duplicate');
    if (badge) badge.textContent = String(pending.length);
    if (applyButton) applyButton.hidden = pending.length === 0;
    if (intro) intro.hidden = pending.length === 0;
    if (!pending.length) {
      list.appendChild(create('div', 'fs-muted', t('ui.conflicts.empty')));
      return;
    }

    for (const conflict of pending) {
      const row = create('div', 'fs-conflict');
      const head = create('div', 'fs-conflict-head');
      head.appendChild(create('span', `fs-tag fs-tag-${conflict.type}`, t(`conflict.type.${conflict.type}`)));
      const title = conflict.title || conflict.relPath;
      head.appendChild(create('span', 'fs-conflict-title', title));
      row.appendChild(head);

      const details = create('div', 'fs-conflict-details');
      details.appendChild(this.kv(t('ui.conflicts.local'), conflict.relPath));
      if (conflict.itemKey) details.appendChild(this.kv(t('ui.conflicts.existing'), conflict.itemKey));
      details.appendChild(this.kv(t('ui.conflicts.recommended'), t(`conflict.action.${conflict.recommended}`)));
      row.appendChild(details);

      const resolution = create('div', 'fs-conflict-resolution');
      resolution.appendChild(create('span', 'fs-k', t('ui.conflicts.resolution')));
      const select = create('select', 'fs-select') as HTMLSelectElement;
      select.setAttribute('data-conflict-id', conflict.id);
      for (const action of conflict.options) {
        const option = create('option', undefined, t(`conflict.action.${action}`)) as HTMLOptionElement;
        option.value = action;
        select.appendChild(option);
      }
      select.value = conflict.recommended;
      resolution.appendChild(select);
      row.appendChild(resolution);
      list.appendChild(row);
    }
  }

  private kv(key: string, value: string): HTMLElement {
    const row = create('div', 'fs-kv');
    row.appendChild(create('span', 'fs-k', key));
    row.appendChild(create('span', 'fs-v', value));
    return row;
  }

  // ---------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------

  private async runSync(dryRun: boolean): Promise<void> {
    try {
      this.clearMessage();
      this.showMessage(api().t('ui.toast.syncStarted'), 'info');
      const report = await api().runSync({ trigger: 'manual', dryRun });
      await this.refresh();
      if (report.errors.length) this.showMessage(report.errors[0], 'error');
      else this.showMessage(api().summarize(report), 'ok');
    } catch (error) {
      this.showMessage(String((error as Error)?.message || error), 'error');
    }
  }

  private async chooseFolder(): Promise<void> {
    try {
      const path = await api().pickFolder(window);
      if (!path) return;
      await api().saveSettings({ rootDir: path });
      await this.refresh();
    } catch (error) {
      this.showMessage(String((error as Error)?.message || error), 'error');
    }
  }

  private async exportReport(): Promise<void> {
    try {
      const path = await api().exportReport(window);
      if (path) this.showMessage(api().t('ui.toast.exported', { path }), 'ok');
    } catch (error) {
      this.showMessage(String((error as Error)?.message || error), 'error');
    }
  }

  private async openDataDir(): Promise<void> {
    await api().openDataDir();
  }

  private async resetLedger(): Promise<void> {
    const t = api().t;
    const confirm = (Zotero as any).Prompt?.confirm
      ? (Zotero as any).Prompt.confirm({
          title: t('ui.confirm.title'),
          text: t('ui.confirm.resetLedger'),
          button0: t('ui.confirm.ok'),
          button1: t('ui.confirm.cancel'),
        })
      : 0;
    if (confirm !== 0) return;
    try {
      await api().resetLedger();
      await this.refresh();
      this.showMessage(t('ui.toast.reset'), 'ok');
    } catch (error) {
      this.showMessage(String((error as Error)?.message || error), 'error');
    }
  }

  private async applyResolutions(): Promise<void> {
    const t = api().t;
    const selects = Array.from(
      this.root.querySelectorAll('select[data-conflict-id]'),
    ) as HTMLSelectElement[];
    const resolutions: ConflictResolution[] = selects.map((select) => ({
      id: select.getAttribute('data-conflict-id') || '',
      action: select.value as ConflictResolution['action'],
    })).filter((resolution) => resolution.id);
    if (!resolutions.length) return;
    try {
      const report = await api().resolveConflicts(resolutions);
      await this.refresh();
      if (report.errors.length) this.showMessage(t('ui.conflicts.applyFailed', { error: report.errors[0] }), 'error');
      else this.showMessage(t('ui.conflicts.applied'), 'ok');
    } catch (error) {
      this.showMessage(String((error as Error)?.message || error), 'error');
    }
  }

  // ---------------------------------------------------------------------
  // Small DOM helpers
  // ---------------------------------------------------------------------

  private setText(id: string, text: string): void {
    const node = this.id(id);
    if (node) node.textContent = text;
  }

  private setValue(id: string, value: string): void {
    const node = this.id<HTMLInputElement>(id);
    if (!node) return;
    if (document.activeElement === node) return;
    if (node.value !== value) node.value = value;
  }

  private setChecked(id: string, value: boolean): void {
    const node = this.id<HTMLInputElement>(id);
    if (node && node.checked !== value) node.checked = value;
  }

  private setSelect(id: string, value: string): void {
    const node = this.id<HTMLSelectElement>(id);
    if (!node) return;
    if (node.value !== value) node.value = value;
  }

  private showMessage(text: string, kind: 'ok' | 'error' | 'info'): void {
    const node = this.id('fs-inline-msg');
    if (!node) return;
    if (this.messageTimer) clearTimeout(this.messageTimer);
    node.hidden = false;
    node.textContent = text;
    node.className = `fs-inline-msg fs-msg-${kind}`;
    this.messageTimer = setTimeout(() => {
      node.hidden = true;
    }, kind === 'error' ? 12000 : 6000);
  }

  private clearMessage(): void {
    const node = this.id('fs-inline-msg');
    if (node) node.hidden = true;
    if (this.messageTimer) clearTimeout(this.messageTimer);
    this.messageTimer = null;
  }
}

let dashboard: Dashboard | null = null;

function bootstrapDashboard(): boolean {
  const root = document.getElementById('foldersync-pane') as HTMLElement | null;
  if (!root) return false;
  const app = root.querySelector('#fs-app') as HTMLElement | null;
  if (!app) return false;
  app.hidden = false;
  if (!dashboard) {
    try {
      dashboard = new Dashboard(root);
      dashboard.init();
      (Zotero as any).FolderSyncUI = dashboard;
    } catch (error) {
      dashboard = null;
      Zotero.logError(`Folder Sync: dashboard failed to initialise: ${error}`);
      throw error;
    }
  }
  return true;
}

if (!bootstrapDashboard()) {
  const observer = new MutationObserver(() => {
    if (bootstrapDashboard()) observer.disconnect();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  setTimeout(() => observer.disconnect(), 20000);
}
