/** Report construction and Markdown export. */
import type { ActionKind, ActionResult, Issue, RunCounts, RunReport, RunTrigger, Settings } from './types';
import { REPORT_SCHEMA_VERSION, emptyCounts } from './types';

export function newRunId(now: number): string {
  const date = new Date(now);
  const pad = (value: number): string => String(value).padStart(2, '0');
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  const random = Math.random().toString(36).slice(2, 6);
  return `run-${stamp}-${random}`;
}

export function createReport(params: {
  id?: string;
  trigger: RunTrigger;
  settings: Settings;
  libraryID: number;
  startedAt: number;
  dryRun: boolean;
}): RunReport {
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    id: params.id ?? newRunId(params.startedAt),
    trigger: params.trigger,
    startedAt: params.startedAt,
    finishedAt: params.startedAt,
    durationMs: 0,
    dryRun: params.dryRun,
    cancelled: false,
    rootDir: params.settings.rootDir,
    libraryID: params.libraryID,
    counts: emptyCounts(),
    actions: [],
    conflicts: [],
    warnings: [],
    errors: [],
  };
}

export function finalizeReport(report: RunReport, finishedAt: number, cancelled: boolean): RunReport {
  report.finishedAt = finishedAt;
  report.durationMs = Math.max(0, finishedAt - report.startedAt);
  report.cancelled = cancelled;
  return report;
}

export function issueToMessage(issue: Issue, t: (key: string, args?: Record<string, string | number>) => string): string {
  const args = { ...(issue.args || {}) };
  if (issue.relPath) args.path = issue.relPath;
  return t(issue.code, args);
}

export function actionKindLabelKey(kind: ActionKind | 'ensureCollection'): string {
  return `action.kind.${kind}`;
}

export function countLabelKeys(): { key: keyof RunCounts; label: string }[] {
  return [
    { key: 'scanned', label: 'counts.scanned' },
    { key: 'created', label: 'counts.created' },
    { key: 'attached', label: 'counts.attached' },
    { key: 'moved', label: 'counts.moved' },
    { key: 'versionsAdded', label: 'counts.versionsAdded' },
    { key: 'replaced', label: 'counts.replaced' },
    { key: 'recreated', label: 'counts.recreated' },
    { key: 'removedCollections', label: 'counts.removedCollections' },
    { key: 'skippedDuplicates', label: 'counts.skippedDuplicates' },
    { key: 'skippedIgnored', label: 'counts.skippedIgnored' },
    { key: 'upToDate', label: 'counts.upToDate' },
    { key: 'conflicts', label: 'counts.conflicts' },
    { key: 'errors', label: 'counts.errors' },
  ];
}

const MAX_EXPORTED_ROWS = 2000;

/** Export a run report as Markdown (used by the "Export report" button). */
export function reportToMarkdown(
  report: RunReport,
  t: (key: string, args?: Record<string, string | number>) => string,
): string {
  const lines: string[] = [];
  const date = new Date(report.startedAt).toLocaleString();
  lines.push(`# ${t('report.title')}`);
  lines.push('');
  lines.push(`- ${t('report.generatedAt')}: ${date}`);
  lines.push(`- ${t('report.trigger')}: ${t(`trigger.${report.trigger}`)}`);
  lines.push(`- ${t('report.rootDir')}: \`${report.rootDir}\``);
  lines.push(`- ${t('report.libraryID')}: ${report.libraryID}`);
  lines.push(`- ${t('report.duration')}: ${(report.durationMs / 1000).toFixed(1)} s`);
  if (report.dryRun) lines.push(`- ${t('report.dryRun')}`);
  if (report.cancelled) lines.push(`- ${t('report.cancelled')}`);
  lines.push('');
  lines.push(`## ${t('report.summary')}`);
  lines.push('');
  lines.push(`| ${t('report.metric')} | ${t('report.value')} |`);
  lines.push('| --- | ---: |');
  for (const { key, label } of countLabelKeys()) {
    lines.push(`| ${t(label)} | ${report.counts[key]} |`);
  }
  lines.push('');

  if (report.actions.length) {
    lines.push(`## ${t('report.actions')}`);
    lines.push('');
    lines.push(`| ${t('report.status')} | ${t('report.action')} | ${t('report.titleColumn')} | ${t('report.collection')} | ${t('report.detail')} |`);
    lines.push('| --- | --- | --- | --- | --- |');
    for (const action of report.actions.slice(0, MAX_EXPORTED_ROWS)) {
      lines.push(
        `| ${t(`status.${action.status}`)} | ${t(actionKindLabelKey(action.kind))} | ${escapeCell(action.title || action.relPath || '')} | ${escapeCell((action.collectionPath || []).join(' / '))} | ${escapeCell(action.error || action.detail || '')} |`,
      );
    }
    if (report.actions.length > MAX_EXPORTED_ROWS) {
      lines.push(`| … | … | … | … | ${t('report.truncated', { count: report.actions.length - MAX_EXPORTED_ROWS })} |`);
    }
    lines.push('');
  }

  if (report.conflicts.length) {
    lines.push(`## ${t('report.conflicts')}`);
    lines.push('');
    lines.push(`| ${t('report.status')} | ${t('report.conflict.typeColumn')} | ${t('report.titleColumn')} | ${t('report.resolution')} |`);
    lines.push('| --- | --- | --- | --- |');
    for (const conflict of report.conflicts) {
      lines.push(
        `| ${t(`conflict.state.${conflict.state}`)} | ${t(`conflict.type.${conflict.type}`)} | ${escapeCell(conflict.title || conflict.relPath)} | ${conflict.resolution ? t(`conflict.action.${conflict.resolution}`) : '—'} |`,
      );
    }
    lines.push('');
  }

  if (report.warnings.length) {
    lines.push(`## ${t('report.warnings')}`);
    lines.push('');
    for (const warning of report.warnings.slice(0, 500)) lines.push(`- ${warning}`);
    lines.push('');
  }
  if (report.errors.length) {
    lines.push(`## ${t('report.errors')}`);
    lines.push('');
    for (const error of report.errors.slice(0, 500)) lines.push(`- ${error}`);
    lines.push('');
  }
  return lines.join('\n');
}

function escapeCell(value: string): string {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function summarize(report: RunReport, t: (key: string, args?: Record<string, string | number>) => string): string {
  return t('notify.summary', {
    created: report.counts.created,
    attached: report.counts.attached,
    skipped: report.counts.skippedDuplicates + report.counts.skippedIgnored,
    conflicts: report.counts.conflicts,
    errors: report.counts.errors,
  });
}

export function totalActions(actions: ActionResult[]): number {
  return actions.filter((action) => action.status !== 'info').length;
}
