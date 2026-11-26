# 架构说明

本文档描述 Zotero Folder Sync 的内部分层、同步状态机与扩展点，面向二次开发。

## 目标与非目标

**目标**

- 把本地目录树可靠地映射为 Zotero 分类树与条目/附件。
- 所有网络与写库动作都可解释、可预览、可重试；失败不破坏既有文库。
- 核心逻辑不依赖 Zotero，可快速单测。
- 兼容 Zotero 7–10（通过较老的 API 子集与显式降级）。

**非目标（当前版本）**

- 双向同步、删除传播、文件系统 watcher。
- 多源目录 / 多文库映射（单例配置）。
- 识别完全离线的扫描版 PDF（无 OCR）。

## 分层

```
┌─────────────────────────────────────────────────────────────┐
│  UI 层                                                      │
│  addon/content/preferences.xhtml + src/ui/prefs.ts           │
│  工具菜单（src/plugin.ts）                                   │
└───────────────▲─────────────────────────────────────────────┘
                │ Zotero.FolderSync（公共 API + 事件）
┌───────────────┴─────────────────────────────────────────────┐
│  插件控制器 src/plugin.ts                                    │
│  startup/shutdown、自动同步定时器、菜单、偏好、进度、报告导出  │
└───────────────▲─────────────────────────────────────────────┘
                │ EngineDeps（端口实例）
┌───────────────┴─────────────────────────────────────────────┐
│  核心引擎 src/core（纯 TypeScript，无 Zotero 引用）            │
│  planner（只读规划） → engine（执行） → report（报告）         │
│  ledger / conflicts / duplicate / paths / filename           │
└───────────────▲─────────────────────────────────────────────┘
                │ Ports (src/core/ports.ts)
┌───────────────┴─────────────────────────────────────────────┐
│  Zotero 适配器 src/zotero                                   │
│  fs.ts  library.ts  metadata.ts  state.ts  notifier.ts       │
└─────────────────────────────────────────────────────────────┘
```

### 为什么用端口 + 适配器

`src/core` 中没有任何 `Zotero.*` 调用，依赖注入的 4 个端口：

| 端口 | 职责 | 真实实现 |
| --- | --- | --- |
| `FsPort` | 目录扫描、哈希、存在性 | `IOUtils` + `Zotero.Utilities.Internal.md5Async` |
| `LibraryPort` | 分类/条目/附件读写、DOI/标题查询 | `Zotero.Collections/Items/Attachments/Search` |
| `MetadataPort` | PDF → 元数据 | `Zotero.PDFWorker` + 识别服务 + `Zotero.Translate.Search` |
| `StatePort` | 账本与报告持久化 | `IOUtils.writeJSON`（原子写） |

`tests/fakes.ts` 用内存 Map 实现全部端口，因此引擎的完整工作流（含冲突、移动、重建）可在 Node 中测试。

## 同步流程

```mermaid
sequenceDiagram
    participant P as plugin.ts
    participant E as SyncEngine
    participant PL as planner
    participant L as LibraryPort
    participant M as MetadataPort
    P->>E: run({settings, dryRun})
    E->>L: listCollections()
    E->>E: fs.scan() 递归扫描
    E->>PL: buildPlan(files, state, collections)
    PL->>L: getItem()/findItemByDOI()/findItemsByTitle()
    PL-->>E: actions + conflicts + collectionsToEnsure
    alt dryRun
        E-->>P: 投影后的报告（无写操作）
    else apply
        E->>L: ensureCollectionPath() × N
        loop 每个 action
            E->>M: recognize()（仅 create/recreate）
            E->>L: findItemByDOI() 二次查重
            E->>L: importFile/createItemFromAttachment/…
            E->>E: 更新账本（每 25 条落盘一次）
        end
        opt removeEmptyCollections = true
            E->>L: listCollections() + countCollectionItems()
            E->>L: deleteCollection()（仅空叶子分类，自深向浅）
        end
    end
    E-->>P: RunReport
```

### 规划阶段（只读）

`planner.buildPlan()` 依次：

1. **哈希**：账本中大小 + mtime 未变的文件直接复用哈希（避免重复读盘）；其余计算 MD5。
2. **内容重复**：按哈希分组；新文件若命中账本哈希 → `skipDuplicate(content_duplicate)`；多个新文件哈希相同则保留字典序第一个。
3. **移动识别**：新路径的哈希命中账本中「已不在磁盘上」的旧路径 → `move`（携带 `fromRelPath`、旧分类 key），而不是当新文件。
4. **逐文件决策**：
   - 账本存在且条目有效：比较哈希/分类路径；决定 `skipUpToDate`、`touch`、`move`、`addVersion`、`replaceFile`、`recreate` 或 `conflict`。
   - 新文件：按文件名 DOI → 标题+年份查文库；命中后按 `onDuplicate` 策略生成 `skipDuplicate` / `attachExisting` / `create`，歧义时生成待处理冲突。
5. **汇总**：需要创建的分类路径、无法命中的警告（本地文件消失、标题重复）、统计。

规划阶段**不写任何数据**（包括账本），因此「预览」不会产生副作用。

### 执行阶段

- 先 `ensureCollectionPath` 建/复用全部分类，得到路径 → 分类 key 映射；失败的分类会记录错误，相关动作逐条失败但不会中断整轮。
- 每个 action 单独 try/catch：失败记录 `error` 并继续；导入附件后创建条目失败会回滚（trash 刚导入的附件）。
- 每 25 个动作落盘一次账本，异常退出时已完成的工作不会丢失（下次运行依据账本幂等续跑）。
- 支持取消：`shouldCancel()` 在扫描/规划/执行循环中被检查，取消后仍会保存已完成部分并生成 `cancelled` 报告。

### 二次查重（apply 阶段）

规划阶段只能看到文件名中的 DOI；真正的 DOI 要等 PDF 导入后才能识别。因此 `create` 动作会：

1. 导入附件（此时是未归档的独立附件）。
2. 识别元数据（DOI/arXiv/ISBN/title）。
3. 用**真实 DOI/标题**再次 `findDuplicate`。
4. 命中则按 `onDuplicate` 处理（回滚附件 / 附加到已有条目 / 生成待处理冲突 / 新建条目）；未命中才创建父条目。

这一步保证「文件名看不出、但 PDF 里带 DOI 的重复文献」也不会重复入库。

## 账本（state.json）

```jsonc
{
  "schemaVersion": 1,
  "rootDir": "/path/to/pdfs",
  "libraryID": 1,
  "knownCollections": {
    "ABCD1234": { "key": "ABCD1234", "path": ["Imported", "Books"], "parentKey": "TOP00001", "firstSeenAt": 0, "lastSeenAt": 0 }
  },
  "entries": {
    "Books/Physics/a.pdf": {
      "relPath": "Books/Physics/a.pdf",
      "hash": "md5…",
      "size": 12345,
      "mtimeMs": 1700000000000,
      "libraryID": 1,
      "collectionKey": "ABCD1234",
      "collectionPath": ["Imported", "Books", "Physics"],
      "itemKey": "ITEMKEY1",
      "attachmentKey": "ATTKEY1",
      "title": "…",
      "doi": "10.…",
      "status": "synced",
      "syncedAt": 1700000000000,
      "lastSeenAt": 1700000000000
    }
  },
  "pendingConflicts": [],
  "lastReport": { },
  "history": [ ],
  "lastAttemptAt": 0,
  "lastSuccessAt": 0
}
```

`status` 状态机：

```
            create/attach/move
  (none) ───────────────────▶ synced / attached
     │                            │
     │ 重复命中                    │ 文件变化
     ▼                            ▼
 duplicate / ignored ────────▶ pending conflict ──(用户选择)──▶ synced / ignored
     │ 内容变化
     └──────────────▶ 重新按新文件处理
```

- `duplicate`：文库中已有同一文献/内容，未纳入同步管理。
- `ignored`：用户显式选择忽略（如「忽略这次变化」）。
- `error`：上次执行失败，下次按新文件重试（账本不保留错误状态条目，仅报告记录）。
- 账本按 `relPath` 索引；哈希索引在每次规划时由账本派生，不落盘。

## 冲突模型

| 类型 | 触发条件 | 允许的处理 |
| --- | --- | --- |
| `file_modified` | 账本中该路径已同步，但本地内容哈希变化 | `keepBoth`（新增附件）/ `replace`（替换附件）/ `skip` |
| `item_file_mismatch` | 同一 DOI/标题已有条目，且其附件内容与本地文件不同 | `attachSecond`（作为额外附件）/ `createNew`（另建条目）/ `skip` |
| `possible_duplicate` | 同一分类下多个新文件解析出相同标题 | 仅警告，不阻塞 |

### 空分类清理

`removeEmptyCollections` 开启时，执行阶段结束后运行 `cleanupEmptyCollections()`：

- 候选 = `state.knownCollections`（本插件建立/使用过的分类）∩ 当前文库仍存在 ∩ 路径不在本次扫描的目标集合中 ∩ 非顶级/目标分类 ∩ 无子分类。
- 再通过 `LibraryPort.countCollectionItems()` 确认分类内没有直接条目（含回收站条目），才调用 `deleteCollection()`。
- 删除一个叶子后父分类可能变为空，循环自深向浅处理；`deleteItems: false`，只删分类不删条目。
- 预览模式用当前数量减去本次计划移出的条目数来预测，不写入文库。

- `conflictPolicy=ask`：`item_file_mismatch` 不在执行阶段自动处理，写入 `pendingConflicts`，控制面板逐条选择后调用 `engine.resolve()`。
- `conflictPolicy=auto`：按 `onDuplicate` 直接处理。
- 冲突 ID 为 `"<type>:<url-encoded relPath>"`，跨运行稳定；同一冲突重复检测时保留原始 `createdAt`。
- 解决冲突前会校验：文件仍存在、哈希仍等于冲突记录中的哈希；否则提示重新预览，避免用过期信息写入。

## Zotero API 使用与版本注意事项

| 用途 | API | 备注 |
| --- | --- | --- |
| 偏好 | `Zotero.Prefs.get/set`（`folderSync.*`） | 默认值来自 `addon/prefs.js` |
| 设置面板 | `Zotero.PreferencePanes.register` | XUL fragment，静态文案由 `src/i18n.ts` 注入 |
| 菜单 | 直接向 `#menu_ToolsPopup` 注入 `<menuitem>` | 兼容 Zotero 7–10；未使用需要 Fluent 的 `MenuManager` |
| 分类 | `Zotero.Collections.getByLibrary` / `new Zotero.Collection()` | 按「父分类 + 名称」大小写不敏感匹配 |
| 条目 | `new Zotero.Item()` / `item.fromJSON()` / `saveTx()` | 元数据 JSON 来自翻译器；清理 key/version/collections 等字段 |
| 附件 | `Attachments.importFromFile` / `linkFromFile` | 独立导入后再 `parentID` 挂接；替换时先导入新文件再 trash 旧附件 |
| 查询 | `Zotero.Search`（`DOI is`、`title contains`） | 结果在 JS 端再做规范化标题与年份过滤 |
| 哈希 | `Zotero.Utilities.Internal.md5Async` | 流式读取，适合大文件 |
| PDF 文本 | `Zotero.PDFWorker.getRecognizerData` / `getFullText` | 前者只返回版面+文本，不返回 DOI |
| 识别服务 | `Zotero.Sync.Runner.getAPIClient().makeRequest(…/recognizer/recognize)` | 与 Zotero「抓取 PDF 元数据」同一端点，`noAPIKey: true` |
| 翻译器 | `new Zotero.Translate.Search()` + `setIdentifier({DOI})` | 与 `Zotero.RecognizeDocument` 相同的用法 |
| 进度 | `Zotero.ProgressWindow` | 节流 250ms |
| 对话框 | `Zotero.Prompt.confirm` | 重置账本确认 |

**Zotero 10 差异（已适配）**

- 侧载/文件安装插件要求 `manifest.json` 提供 https `update_url`，否则静默丢弃。
- `Zotero.Search#addCondition()` 的旧 `required` 参数会抛错（本插件只用 3 参数形式）。
- 搜索条件组、全文检索 API 有变化（本插件未使用）。
- 插件 FTL 注册逻辑重构（本插件使用自带 i18n 字典，不依赖 Fluent）。
- 多选相关 API 变化（本插件不读取当前选择，无影响）。

## 性能

- 扫描：顺序 `IOUtils.stat`，每 25 个文件上报一次进度；默认最多 50 层、按扩展名包含/忽略过滤。
- 哈希：账本命中（size+mtime）直接复用；首次全量同步为主要成本。
- 查重：先从文件名 DOI 走 `Search`，未命中才按标题 `contains` + JS 精确过滤；附件哈希只在「候选条目」上计算。
- 执行：逐条串行（Zotero DB/附件操作本身是串行的），每 25 条落盘；面板与进度窗口不阻塞。

## 扩展点

1. **多源映射**：`Settings` 改为 `sources: SyncSource[]`，planner 外层遍历；适配器按 `libraryID` 实例化（已按文库构造）。
2. **文件监听**：在 plugin 上用 `IOUtils`/轮询目录 mtime 触发增量 `run()`；账本已支持按大小/mtime 跳过哈希。
3. **删除传播**：新增 `pruneMissing` 设置与 `removeItem` 动作；建议先实现「移到回收站」并保留冲突审核。
4. **更多元数据类型**：`MetadataPort.recognize` 返回任意 Zotero item JSON；扩展 EPUB 支持只需在 adapter 中判断内容类型。
5. **自定义更新清单**：见 README 的 `update_url` 说明；`update.json` 格式同 Mozilla 更新清单。

## 测试策略

- 58 个 vitest 用例覆盖纯逻辑；`tests/fakes.ts` 模拟 Zotero 的条目/附件/分类与 DOI 查询。
- 构建阶段额外校验：manifest 必需字段（含 `update_url`）、XHTML 可解析、bundle 为 classic script 且无 ESM 语法、xpi 根目录包含 `bootstrap.js`/`manifest.json`。
- 真实 Zotero 冒烟测试：临时 profile + 临时数据目录，验证插件加载、菜单注入、自动同步、元数据识别、冲突检测、控制面板初始化（见 README）。
