/**
 * Minimal dependency-free i18n for the plugin.
 *
 * Zotero's own Fluent setup is only available inside the preferences window,
 * while the plugin also shows messages from the background sandbox (menus,
 * progress windows, automatic sync). A tiny dictionary keeps every surface
 * consistent and lets the core engine be unit-tested with a fake `t`.
 */

export type PluginLocale = 'zh-CN' | 'en-US';

const EN: Record<string, string> = {
  // ---- plugin / pane chrome -------------------------------------------
  'pane.label': 'Folder Sync',
  'ui.subtitle': 'Keep a Zotero library in sync with a local PDF folder tree.',
  'ui.version': 'Version {version}',

  // ---- status ---------------------------------------------------------
  'ui.section.status': 'Status',
  'ui.status.rootDir': 'Source folder',
  'ui.status.notConfigured': 'Not configured yet — choose a source folder below.',
  'ui.status.library': 'Target library',
  'ui.status.mode': 'Structure',
  'ui.status.lastSync': 'Last sync',
  'ui.status.nextSync': 'Next automatic sync',
  'ui.status.never': 'Never',
  'ui.status.autoDisabled': 'Automatic sync is off',
  'ui.status.running': 'Sync in progress…',
  'ui.status.idle': 'Idle',
  'ui.status.trackedFiles': 'Tracked files',
  'ui.status.pendingConflicts': 'Pending conflicts',
  'ui.status.metadata': 'Metadata lookup',
  'ui.status.enabled': 'On',
  'ui.status.disabled': 'Off',
  'ui.button.syncNow': 'Sync now',
  'ui.button.preview': 'Preview changes',
  'ui.button.cancel': 'Cancel sync',
  'ui.button.exportReport': 'Export report',
  'ui.button.openDataDir': 'Open data folder',
  'ui.button.resetLedger': 'Reset sync ledger',
  'ui.button.chooseFolder': 'Choose…',
  'ui.button.applyResolutions': 'Apply decisions',
  'ui.button.showAllActions': 'Show all actions',
  'ui.button.showFewerActions': 'Show fewer',

  // ---- source ---------------------------------------------------------
  'ui.section.source': 'Source',
  'ui.field.rootDir': 'Folder to sync',
  'ui.field.rootDir.hint':
    'Each subfolder becomes a collection, and supported files become items with the file attached.',
  'ui.field.recursive': 'Include subfolders',
  'ui.field.extensions': 'File types',
  'ui.field.extensions.hint': 'Comma-separated extensions, for example: pdf, epub',
  'ui.field.ignoreExtensions': 'Ignored file types',
  'ui.field.ignoreExtensions.hint':
    'Comma-separated extensions that are never imported, for example: djvu, zip',
  'ui.field.maxDepth': 'Maximum folder depth',

  // ---- target ---------------------------------------------------------
  'ui.section.target': 'Target',
  'ui.field.library': 'Library',
  'ui.field.targetMode': 'Collection structure',
  'ui.mode.mirror': 'Mirror the folder tree',
  'ui.mode.mirrorRoot': 'Mirror the folder tree (library root)',
  'ui.mode.single': 'Put everything in one collection',
  'ui.field.rootCollectionName': 'Top-level collection name',
  'ui.field.rootCollectionName.hint':
    'Use "./" (default) to place the folders directly in the library root. Any other value creates a top-level collection with that name.',
  'ui.field.targetCollection': 'Target collection',
  'ui.field.attachmentMode': 'Attachment type',
  'ui.attach.copy': 'Copy files into Zotero storage',
  'ui.attach.link': 'Link to the files in place',
  'ui.attach.hint':
    'Copied files are managed by Zotero. Linked files stay where they are, so keep the source folder in place.',

  // ---- behaviour ------------------------------------------------------
  'ui.section.behavior': 'Behaviour',
  'ui.field.fetchMetadata': 'Fetch metadata from DOI / arXiv / ISBN',
  'ui.field.fetchMetadata.hint':
    'Uses the PDF content and the internet. When nothing is found, a document item is created from the filename.',
  'ui.field.onDuplicate': 'When a matching item already exists',
  'ui.field.onDuplicate.hint':
    'Matching uses DOI first, then the title and year. Identical files are always skipped.',
  'ui.dup.skip': 'Skip the file',
  'ui.dup.attach': 'Attach the PDF to the existing item',
  'ui.dup.createNew': 'Create a separate new item',
  'ui.field.onModified': 'When a tracked file changes on disk',
  'ui.field.onModified.hint':
    'Zotero annotations belong to the attachment, so keeping both versions is the safest option.',
  'ui.mod.keepBoth': 'Keep both versions (add an attachment)',
  'ui.mod.replace': 'Replace the existing attachment',
  'ui.mod.skip': 'Ignore the change',
  'ui.mod.ask': 'Ask me in the conflict review',
  'ui.field.conflictPolicy': 'Ambiguous conflicts',
  'ui.conflict.ask': 'Defer to the conflict review',
  'ui.conflict.auto': 'Resolve automatically with the policy above',
  'ui.field.conflictPolicy.hint':
    '"Defer" means nothing is written for an ambiguous file until you choose an action.',
  'ui.field.verifyLibraryItems': 'Verify that tracked items still exist',
  'ui.field.verifyLibraryItems.hint': 'Recreates items that were deleted from the library.',
  'ui.field.dryRun': 'Preview only — never modify the library',
  'ui.field.dryRun.hint': 'A manual "Sync now" is also treated as a preview while this is on.',

  // ---- automatic sync -------------------------------------------------
  'ui.section.autosync': 'Automatic sync',
  'ui.field.autoSyncEnabled': 'Enable automatic periodic sync',
  'ui.field.autoSyncInterval': 'Interval (minutes)',
  'ui.field.autoSyncOnStartup': 'Run on startup when a sync is due',
  'ui.autosync.hint':
    'Zotero checks the interval in the background. Missed runs (for example while Zotero was closed) happen on the next start.',

  // ---- report ---------------------------------------------------------
  'ui.section.report': 'Last run',
  'ui.report.empty': 'No sync has run yet.',
  'ui.report.summary':
    '{created} created · {attached} attached · {skipped} skipped · {conflicts} conflicts · {errors} errors',
  'ui.report.details': 'Details',
  'ui.report.action': 'Action',
  'ui.report.title': 'Title',
  'ui.report.collection': 'Collection',
  'ui.report.detail': 'Detail',
  'ui.report.status': 'Status',
  'ui.report.duration': 'Duration',
  'ui.report.trigger': 'Trigger',
  'ui.report.dryRun': 'Preview run',
  'ui.report.cancelled': 'Cancelled',
  'ui.report.warnings': 'Warnings',
  'ui.report.errors': 'Errors',
  'ui.report.actionsShown': 'Showing {shown} of {total} actions',
  'ui.report.moreActions': '…and {count} more actions',

  // ---- conflicts ------------------------------------------------------
  'ui.section.conflicts': 'Conflict review',
  'ui.conflicts.empty': 'No pending conflicts. Everything in the source folder is synced.',
  'ui.conflicts.intro': 'These files need a decision. Nothing is changed until you apply the decisions.',
  'ui.conflicts.local': 'Local file',
  'ui.conflicts.existing': 'Library item',
  'ui.conflicts.recommended': 'Recommended',
  'ui.conflicts.resolution': 'Resolution',
  'ui.conflicts.applied': 'Decisions applied.',
  'ui.conflicts.applyFailed': 'Some decisions could not be applied: {error}',

  // ---- maintenance ----------------------------------------------------
  'ui.section.maintenance': 'Maintenance',
  'ui.label.dataDir': 'Plugin data folder',
  'ui.label.ledgerCount': 'Tracked files',
  'ui.label.autoSyncState': 'Automatic sync',
  'ui.confirm.title': 'Please confirm',
  'ui.confirm.resetLedger':
    'Reset the sync ledger? The Zotero library is not modified, but the next sync will treat every file as new and match it against the library again.',
  'ui.confirm.ok': 'Continue',
  'ui.confirm.cancel': 'Cancel',
  'ui.error.settingsInvalid': 'Please fix these settings first: {errors}',
  'ui.error.busy': 'A sync is already running.',
  'ui.error.folderPickerFailed': 'Could not open the folder picker.',
  'ui.error.noReport': 'There is no report to export yet.',
  'ui.toast.saved': 'Saved',
  'ui.toast.syncStarted': 'Sync started',
  'ui.toast.syncFinished': 'Sync finished',
  'ui.toast.exported': 'Report exported to {path}',
  'ui.toast.reset': 'Sync ledger reset',
  'ui.toast.ledgerEmpty': 'The ledger is already empty.',
  'ui.progress.scan': 'Scanning files… {count} found',
  'ui.progress.plan': 'Planning… {done}/{total}',
  'ui.progress.apply': 'Syncing… {done}/{total}',
  'ui.progress.done': 'Done',
  'ui.progress.cancelled': 'Cancelled',

  // ---- menu / notifications ------------------------------------------
  'menu.syncNow': 'Folder Sync: Sync now',
  'menu.preview': 'Folder Sync: Preview changes',
  'menu.dashboard': 'Folder Sync: Open dashboard',
  'menu.cancel': 'Folder Sync: Cancel sync',
  'notify.running': 'Folder Sync',
  'notify.autoStarted': 'Automatic sync started',
  'notify.finished': 'Sync complete: {created} created, {skipped} skipped, {conflicts} conflicts',
  'notify.failed': 'Folder Sync failed: {error}',
  'notify.cancelled': 'Sync cancelled',
  'notify.dashboardHint': 'Open the Folder Sync dashboard for details.',

  // ---- validation -----------------------------------------------------
  'validation.rootDirMissing': 'Choose a folder to sync.',
  'validation.rootDirNotFound': 'The source folder does not exist: {path}',
  'validation.libraryMissing': 'Choose a target library.',
  'validation.libraryNotFound': 'The selected library is not available.',
  'validation.libraryNotEditable': 'The selected library is read-only.',
  'validation.targetCollectionMissing': 'Choose a target collection.',
  'validation.extensionsEmpty': 'Add at least one file extension.',
  'validation.interval': 'The automatic sync interval must be at least 5 minutes.',
  'validation.maxDepth': 'The maximum folder depth must be between 1 and 50.',

  // ---- engine issues / warnings / errors ------------------------------
  'issue.hashFailed': 'Could not read {file}: {error}',
  'issue.itemMissingRecreate': 'The library item "{title}" was deleted; it will be recreated.',
  'issue.duplicateCheckFailed': 'Duplicate check failed for {path}: {error}',
  'issue.missingLocal': 'The file for "{title}" is no longer on disk. The library item is left untouched.',
  'issue.possibleDuplicateName': '{count} new files in the same folder share the title "{title}".',
  'warning.stateLoadFailed': 'The sync ledger could not be read ({error}); starting with an empty ledger.',
  'warning.ledgerReset.root': 'The source folder changed, so the sync ledger was reset.',
  'warning.ledgerReset.library': 'The target library changed, so the sync ledger was reset.',
  'warning.metadataFailed': 'Metadata lookup failed for {file}: {error}',
  'warning.duplicateCheckFailed': 'Duplicate check failed: {error}',
  'error.stateSaveFailed': 'The sync ledger could not be saved: {error}',
  'error.unexpected': 'Unexpected error: {error}',
  'error.ensureCollection': 'Could not create the collection "{path}": {error}',
  'error.actionFailed': 'Could not {action} for {file}: {error}',
  'error.invalidConflictResolution': 'The chosen resolution "{action}" is not valid for {conflict}.',
  'error.conflictFileMissing': 'The local file for {file} no longer exists. Run a preview to refresh the conflicts.',
  'error.conflictFileUnreadable': 'The local file {file} could not be read: {error}',
  'error.conflictFileChanged': 'The local file {file} changed after the conflict was detected. Run a preview to refresh it.',
  'warning.targetMissing': 'The previous target collection no longer exists; using the folder tree instead.',
  'warning.relinkFailed': 'The linked file for {file} could not be relinked: {error}',

  // ---- report export ---------------------------------------------------
  'report.title': 'Folder Sync report',
  'report.generatedAt': 'Generated',
  'report.trigger': 'Trigger',
  'report.rootDir': 'Source folder',
  'report.libraryID': 'Library ID',
  'report.duration': 'Duration',
  'report.dryRun': 'Preview run — the library was not modified',
  'report.cancelled': 'The run was cancelled',
  'report.summary': 'Summary',
  'report.metric': 'Metric',
  'report.value': 'Value',
  'report.actions': 'Actions',
  'report.status': 'Status',
  'report.action': 'Action',
  'report.titleColumn': 'Title',
  'report.collection': 'Collection',
  'report.detail': 'Detail',
  'report.truncated': '…and {count} more',
  'report.conflicts': 'Conflicts',
  'report.conflict.typeColumn': 'Conflict',
  'report.resolution': 'Resolution',
  'report.warnings': 'Warnings',
  'report.errors': 'Errors',
  'report.planned': 'Planned — preview only',
  'report.conflictDeferred': 'Waiting for your decision in the conflict review',

  // ---- dynamic enums ---------------------------------------------------
  'trigger.manual': 'Manual',
  'trigger.auto': 'Automatic',
  'trigger.resolve': 'Conflict review',
  'status.done': 'Done',
  'status.skipped': 'Skipped',
  'status.failed': 'Failed',
  'status.info': 'Info',
  'action.kind.create': 'Create item',
  'action.kind.attachExisting': 'Attach to existing item',
  'action.kind.move': 'Move item',
  'action.kind.addVersion': 'Add new attachment version',
  'action.kind.replaceFile': 'Replace attachment file',
  'action.kind.skipDuplicate': 'Skip duplicate',
  'action.kind.skipUpToDate': 'Up to date',
  'action.kind.skipIgnored': 'Ignored',
  'action.kind.recreate': 'Recreate item',
  'action.kind.touch': 'Update timestamps',
  'action.kind.conflict': 'Conflict',
  'action.kind.ensureCollection': 'Create collection',
  'action.reason.content_duplicate': 'Identical content already exists in the source folder',
  'action.reason.already_in_library': 'The library already contains an identical PDF',
  'action.reason.library_duplicate': 'A matching item already exists in the library',
  'action.reason.modified_skipped': 'The file changed, but the change was ignored by policy',
  'action.detail.moved': 'Moved to the new collection',
  'action.detail.metadataFetched': 'Metadata fetched',
  'action.detail.attachedToExisting': 'PDF attached to the existing item',
  'action.detail.versionAdded': 'New version added as an extra attachment',
  'action.detail.fileReplaced': 'Attachment file replaced',
  'conflict.type.file_modified': 'Local file changed',
  'conflict.type.item_file_mismatch': 'Different PDF for the same item',
  'conflict.type.possible_duplicate': 'Possible duplicate',
  'conflict.action.keepBoth': 'Keep both versions',
  'conflict.action.replace': 'Replace the attachment',
  'conflict.action.skip': 'Skip this file',
  'conflict.action.attachSecond': 'Add as an extra attachment',
  'conflict.action.createNew': 'Create a separate item',
  'conflict.state.pending': 'Pending',
  'conflict.state.auto-resolved': 'Resolved automatically',
  'conflict.state.resolved': 'Resolved',
  'counts.scanned': 'Scanned',
  'counts.created': 'Created',
  'counts.attached': 'Attached',
  'counts.moved': 'Moved',
  'counts.versionsAdded': 'Versions added',
  'counts.replaced': 'Files replaced',
  'counts.recreated': 'Recreated',
  'counts.skippedDuplicates': 'Duplicates skipped',
  'counts.skippedIgnored': 'Ignored',
  'counts.upToDate': 'Up to date',
  'counts.conflicts': 'Conflicts',
  'counts.errors': 'Errors',
  'notify.summary': '{created} created, {attached} attached, {skipped} skipped, {conflicts} conflicts, {errors} errors',
};

const ZH: Record<string, string> = {
  // ---- plugin / pane chrome -------------------------------------------
  'pane.label': '目录同步',
  'ui.subtitle': '把本地 PDF 目录树同步到 Zotero 文库，并保持后续更新。',
  'ui.version': '版本 {version}',

  // ---- status ---------------------------------------------------------
  'ui.section.status': '状态',
  'ui.status.rootDir': '源目录',
  'ui.status.notConfigured': '尚未配置，请先在下方选择要同步的目录。',
  'ui.status.library': '目标文库',
  'ui.status.mode': '目录结构',
  'ui.status.lastSync': '上次同步',
  'ui.status.nextSync': '下次自动同步',
  'ui.status.never': '从未',
  'ui.status.autoDisabled': '自动同步已关闭',
  'ui.status.running': '正在同步…',
  'ui.status.idle': '空闲',
  'ui.status.trackedFiles': '已跟踪文件',
  'ui.status.pendingConflicts': '待处理冲突',
  'ui.status.metadata': '元数据识别',
  'ui.status.enabled': '已开启',
  'ui.status.disabled': '已关闭',
  'ui.button.syncNow': '立即同步',
  'ui.button.preview': '预览变更',
  'ui.button.cancel': '取消同步',
  'ui.button.exportReport': '导出报告',
  'ui.button.openDataDir': '打开数据目录',
  'ui.button.resetLedger': '重置同步记录',
  'ui.button.chooseFolder': '选择…',
  'ui.button.applyResolutions': '应用处理方式',
  'ui.button.showAllActions': '显示全部操作',
  'ui.button.showFewerActions': '收起',

  // ---- source ---------------------------------------------------------
  'ui.section.source': '源目录',
  'ui.field.rootDir': '要同步的目录',
  'ui.field.rootDir.hint': '每个子文件夹会对应一个 Zotero 分类，支持的文件会生成条目并附上文件。',
  'ui.field.recursive': '包含子文件夹',
  'ui.field.extensions': '文件类型',
  'ui.field.extensions.hint': '扩展名用逗号分隔，例如：pdf, epub',
  'ui.field.ignoreExtensions': '忽略的文件类型',
  'ui.field.ignoreExtensions.hint': '不导入这些扩展名，用逗号分隔，例如：djvu, zip',
  'ui.field.maxDepth': '最大目录深度',

  // ---- target ---------------------------------------------------------
  'ui.section.target': '目标文库',
  'ui.field.library': '文库',
  'ui.field.targetMode': '分类结构',
  'ui.mode.mirror': '镜像本地目录树',
  'ui.mode.mirrorRoot': '镜像本地目录树（文库根目录）',
  'ui.mode.single': '全部放入同一个分类',
  'ui.field.rootCollectionName': '顶级分类名称',
  'ui.field.rootCollectionName.hint':
    '填 “./”（默认）表示直接放在文库根目录；填其他名称会自动创建同名顶级分类。',
  'ui.field.targetCollection': '目标分类',
  'ui.field.attachmentMode': '附件方式',
  'ui.attach.copy': '复制文件到 Zotero 存储目录',
  'ui.attach.link': '以链接方式指向原文件',
  'ui.attach.hint': '复制后的文件由 Zotero 管理；链接方式文件仍留在原目录，请不要移动源目录。',

  // ---- behaviour ------------------------------------------------------
  'ui.section.behavior': '同步行为',
  'ui.field.fetchMetadata': '通过 DOI / arXiv / ISBN 识别元数据',
  'ui.field.fetchMetadata.hint': '会读取 PDF 内容并联网查询；识别失败时用文件名生成普通文档条目。',
  'ui.field.onDuplicate': '文库中已存在匹配条目时',
  'ui.field.onDuplicate.hint': '匹配时优先使用 DOI，其次使用标题和年份；内容完全相同的文件始终跳过。',
  'ui.dup.skip': '跳过该文件',
  'ui.dup.attach': '把 PDF 附加到已有条目',
  'ui.dup.createNew': '另外创建一个新条目',
  'ui.field.onModified': '已跟踪的文件在磁盘上发生变化时',
  'ui.field.onModified.hint': 'Zotero 批注依附于附件，因此保留两个版本最安全。',
  'ui.mod.keepBoth': '保留两个版本（新增附件）',
  'ui.mod.replace': '替换现有附件文件',
  'ui.mod.skip': '忽略这次变化',
  'ui.mod.ask': '放到冲突审核中让我选择',
  'ui.field.conflictPolicy': '存在歧义的冲突',
  'ui.conflict.ask': '推迟到冲突审核',
  'ui.conflict.auto': '按上面的策略自动处理',
  'ui.field.conflictPolicy.hint': '选择“推迟”时，有歧义的文件在你做出选择前不会被写入文库。',
  'ui.field.verifyLibraryItems': '校验已跟踪条目是否仍存在',
  'ui.field.verifyLibraryItems.hint': '如果条目在文库中被删除，会自动重新创建。',
  'ui.field.dryRun': '仅预览，不修改文库',
  'ui.field.dryRun.hint': '开启后，手动点击“立即同步”也只做预览。',

  // ---- automatic sync -------------------------------------------------
  'ui.section.autosync': '自动同步',
  'ui.field.autoSyncEnabled': '启用周期性自动同步',
  'ui.field.autoSyncInterval': '间隔（分钟）',
  'ui.field.autoSyncOnStartup': '启动时若已到期则立即同步',
  'ui.autosync.hint': 'Zotero 会在后台按间隔检查；关闭 Zotero 期间错过的同步会在下次启动时补上。',

  // ---- report ---------------------------------------------------------
  'ui.section.report': '上次运行',
  'ui.report.empty': '还没有运行过同步。',
  'ui.report.summary': '新建 {created} · 附加 {attached} · 跳过 {skipped} · 冲突 {conflicts} · 错误 {errors}',
  'ui.report.details': '详情',
  'ui.report.action': '操作',
  'ui.report.title': '标题',
  'ui.report.collection': '分类',
  'ui.report.detail': '说明',
  'ui.report.status': '状态',
  'ui.report.duration': '耗时',
  'ui.report.trigger': '触发方式',
  'ui.report.dryRun': '预览运行',
  'ui.report.cancelled': '已取消',
  'ui.report.warnings': '警告',
  'ui.report.errors': '错误',
  'ui.report.actionsShown': '显示 {shown} / {total} 条操作',
  'ui.report.moreActions': '……另有 {count} 条操作',

  // ---- conflicts ------------------------------------------------------
  'ui.section.conflicts': '冲突审核',
  'ui.conflicts.empty': '没有待处理的冲突，源目录中的内容都已同步。',
  'ui.conflicts.intro': '以下文件需要你做出选择；在你点击“应用处理方式”之前不会修改文库。',
  'ui.conflicts.local': '本地文件',
  'ui.conflicts.existing': '文库条目',
  'ui.conflicts.recommended': '建议',
  'ui.conflicts.resolution': '处理方式',
  'ui.conflicts.applied': '已应用处理方式。',
  'ui.conflicts.applyFailed': '部分处理方式未能应用：{error}',

  // ---- maintenance ----------------------------------------------------
  'ui.section.maintenance': '维护',
  'ui.label.dataDir': '插件数据目录',
  'ui.label.ledgerCount': '已跟踪文件',
  'ui.label.autoSyncState': '自动同步',
  'ui.confirm.title': '请确认',
  'ui.confirm.resetLedger':
    '确定重置同步记录吗？这不会修改 Zotero 文库，但下次同步会把所有文件当作新文件重新与文库匹配。',
  'ui.confirm.ok': '继续',
  'ui.confirm.cancel': '取消',
  'ui.error.settingsInvalid': '请先修正这些设置：{errors}',
  'ui.error.busy': '已有同步正在进行中。',
  'ui.error.folderPickerFailed': '无法打开文件夹选择器。',
  'ui.error.noReport': '还没有可以导出的报告。',
  'ui.toast.saved': '已保存',
  'ui.toast.syncStarted': '同步已开始',
  'ui.toast.syncFinished': '同步完成',
  'ui.toast.exported': '报告已导出到 {path}',
  'ui.toast.reset': '同步记录已重置',
  'ui.toast.ledgerEmpty': '同步记录本来就是空的。',
  'ui.progress.scan': '正在扫描文件… 已找到 {count} 个',
  'ui.progress.plan': '正在分析… {done}/{total}',
  'ui.progress.apply': '正在同步… {done}/{total}',
  'ui.progress.done': '完成',
  'ui.progress.cancelled': '已取消',

  // ---- menu / notifications ------------------------------------------
  'menu.syncNow': '目录同步：立即同步',
  'menu.preview': '目录同步：预览变更',
  'menu.dashboard': '目录同步：打开控制面板',
  'menu.cancel': '目录同步：取消当前同步',
  'notify.running': '目录同步',
  'notify.autoStarted': '自动同步已开始',
  'notify.finished': '同步完成：新建 {created}，跳过 {skipped}，冲突 {conflicts}',
  'notify.failed': '目录同步失败：{error}',
  'notify.cancelled': '同步已取消',
  'notify.dashboardHint': '打开“目录同步”控制面板查看详情。',

  // ---- validation -----------------------------------------------------
  'validation.rootDirMissing': '请选择要同步的目录。',
  'validation.rootDirNotFound': '源目录不存在：{path}',
  'validation.libraryMissing': '请选择目标文库。',
  'validation.libraryNotFound': '所选文库不可用。',
  'validation.libraryNotEditable': '所选文库是只读的。',
  'validation.targetCollectionMissing': '请选择目标分类。',
  'validation.extensionsEmpty': '请至少填写一种文件扩展名。',
  'validation.interval': '自动同步间隔不能少于 5 分钟。',
  'validation.maxDepth': '最大目录深度必须在 1 到 50 之间。',

  // ---- engine issues / warnings / errors ------------------------------
  'issue.hashFailed': '无法读取 {file}：{error}',
  'issue.itemMissingRecreate': '文库条目“{title}”已被删除，将会重新创建。',
  'issue.duplicateCheckFailed': '对 {path} 的重复检查失败：{error}',
  'issue.missingLocal': '“{title}”对应的本地文件已不存在，文库条目保持不变。',
  'issue.possibleDuplicateName': '同一文件夹下有 {count} 个新文件标题相同：“{title}”。',
  'warning.stateLoadFailed': '同步记录读取失败（{error}），将从空记录开始。',
  'warning.ledgerReset.root': '源目录已更改，同步记录已重置。',
  'warning.ledgerReset.library': '目标文库已更改，同步记录已重置。',
  'warning.metadataFailed': '{file} 的元数据识别失败：{error}',
  'warning.duplicateCheckFailed': '重复检查失败：{error}',
  'error.stateSaveFailed': '同步记录保存失败：{error}',
  'error.unexpected': '发生意外错误：{error}',
  'error.ensureCollection': '无法创建分类“{path}”：{error}',
  'error.actionFailed': '对 {file} 执行“{action}”失败：{error}',
  'error.invalidConflictResolution': '为 {conflict} 选择处理方式“{action}”无效。',
  'error.conflictFileMissing': '{file} 的本地文件已不存在，请重新预览刷新冲突列表。',
  'error.conflictFileUnreadable': '无法读取本地文件 {file}：{error}',
  'error.conflictFileChanged': '{file} 在冲突产生后已发生变化，请重新预览刷新冲突列表。',
  'warning.targetMissing': '原先的目标分类已不存在，改用镜像目录树模式。',
  'warning.relinkFailed': '无法重新链接 {file} 的链接文件：{error}',

  // ---- report export ---------------------------------------------------
  'report.title': '目录同步报告',
  'report.generatedAt': '生成时间',
  'report.trigger': '触发方式',
  'report.rootDir': '源目录',
  'report.libraryID': '文库 ID',
  'report.duration': '耗时',
  'report.dryRun': '预览运行 — 未修改文库',
  'report.cancelled': '本次运行已取消',
  'report.summary': '汇总',
  'report.metric': '指标',
  'report.value': '数值',
  'report.actions': '操作列表',
  'report.status': '状态',
  'report.action': '操作',
  'report.titleColumn': '标题',
  'report.collection': '分类',
  'report.detail': '说明',
  'report.truncated': '……另有 {count} 条',
  'report.conflicts': '冲突',
  'report.conflict.typeColumn': '冲突类型',
  'report.resolution': '处理方式',
  'report.warnings': '警告',
  'report.errors': '错误',
  'report.planned': '计划执行 — 仅预览',
  'report.conflictDeferred': '等待你在冲突审核中做出选择',

  // ---- dynamic enums ---------------------------------------------------
  'trigger.manual': '手动',
  'trigger.auto': '自动',
  'trigger.resolve': '冲突审核',
  'status.done': '完成',
  'status.skipped': '跳过',
  'status.failed': '失败',
  'status.info': '信息',
  'action.kind.create': '新建条目',
  'action.kind.attachExisting': '附加到已有条目',
  'action.kind.move': '移动条目',
  'action.kind.addVersion': '新增附件版本',
  'action.kind.replaceFile': '替换附件文件',
  'action.kind.skipDuplicate': '跳过重复',
  'action.kind.skipUpToDate': '已是最新',
  'action.kind.skipIgnored': '已忽略',
  'action.kind.recreate': '重新创建条目',
  'action.kind.touch': '更新时间戳',
  'action.kind.conflict': '冲突',
  'action.kind.ensureCollection': '创建分类',
  'action.reason.content_duplicate': '源目录中已存在内容完全相同的文件',
  'action.reason.already_in_library': '文库中已存在内容完全相同的 PDF',
  'action.reason.library_duplicate': '文库中已存在匹配的条目',
  'action.reason.modified_skipped': '文件已变化，但按策略忽略了此次变化',
  'action.detail.moved': '已移动到新的分类',
  'action.detail.metadataFetched': '已获取元数据',
  'action.detail.attachedToExisting': 'PDF 已附加到已有条目',
  'action.detail.versionAdded': '新版本已作为额外附件加入',
  'action.detail.fileReplaced': '附件文件已替换',
  'conflict.type.file_modified': '本地文件已变化',
  'conflict.type.item_file_mismatch': '同一条目存在不同的 PDF',
  'conflict.type.possible_duplicate': '疑似重复',
  'conflict.action.keepBoth': '保留两个版本',
  'conflict.action.replace': '替换附件',
  'conflict.action.skip': '跳过该文件',
  'conflict.action.attachSecond': '作为额外附件加入',
  'conflict.action.createNew': '另外创建条目',
  'conflict.state.pending': '待处理',
  'conflict.state.auto-resolved': '已自动处理',
  'conflict.state.resolved': '已处理',
  'counts.scanned': '扫描文件',
  'counts.created': '新建',
  'counts.attached': '附加',
  'counts.moved': '移动',
  'counts.versionsAdded': '新增版本',
  'counts.replaced': '替换文件',
  'counts.recreated': '重建',
  'counts.skippedDuplicates': '跳过重复',
  'counts.skippedIgnored': '忽略',
  'counts.upToDate': '已是最新',
  'counts.conflicts': '冲突',
  'counts.errors': '错误',
  'notify.summary': '新建 {created}，附加 {attached}，跳过 {skipped}，冲突 {conflicts}，错误 {errors}',
};

const DICTIONARIES: Record<PluginLocale, Record<string, string>> = {
  'en-US': EN,
  'zh-CN': ZH,
};

let currentLocale: PluginLocale = 'en-US';

/** Detect the plugin locale from Zotero's locale string. */
export function detectLocale(zoteroLocale?: string | null): PluginLocale {
  const value = (zoteroLocale || '').toLowerCase();
  return value.startsWith('zh') ? 'zh-CN' : 'en-US';
}

export function setLocale(locale: string | null | undefined): PluginLocale {
  currentLocale = detectLocale(locale);
  return currentLocale;
}

export function getLocale(): PluginLocale {
  return currentLocale;
}

/** Translate a key, interpolating `{placeholders}`. Unknown keys fall back to English, then the key itself. */
export function t(key: string, args?: Record<string, string | number>): string {
  const template = DICTIONARIES[currentLocale][key] ?? EN[key] ?? key;
  if (!args) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = args[name];
    return value === undefined ? match : String(value);
  });
}

export function dictionaryFor(locale: PluginLocale): Record<string, string> {
  return DICTIONARIES[locale];
}

/** Keys that both dictionaries must contain (used by tests and the UI). */
export function dictionaryKeys(locale: PluginLocale): string[] {
  return Object.keys(DICTIONARIES[locale]);
}

export const SUPPORTED_LOCALES: PluginLocale[] = ['en-US', 'zh-CN'];
