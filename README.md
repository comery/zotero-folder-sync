<p align="center">
  <img src="addon/content/icons/foldersync.svg" width="128" alt="Folder Sync logo">
</p>

# Zotero Folder Sync（目录同步）

把本地存放文献 PDF 的**目录树**同步到 Zotero 文库：每个子文件夹对应一个 Zotero 分类，每个 PDF 自动生成条目并作为附件加入；支持元数据识别、重复跳过、修改版本处理、冲突审核、手动同步与周期性自动同步。

- 插件 ID：`zotero-folder-sync@carpe.local`
- 兼容：Zotero 7 / 8 / 9 / 10（已在 **Zotero 10.0.7 / macOS** 上实测加载、同步、冲突检测与控制面板渲染）
- 界面语言：简体中文 / English（跟随 Zotero 语言自动切换）

---

## 功能一览

| 功能 | 说明 |
| --- | --- |
| 目录树 → 分类树 | `Books/Physics/a.pdf` → `Books/Physics` 分类下的条目；顶级分类名默认 `./` 表示直接挂在文库根目录，也可指定一个顶级分类名，或全部放进单个分类 |
| 自动识别元数据 | 读取 PDF 文本与嵌入信息，经 Zotero 识别服务取 DOI / arXiv / ISBN，再通过 Zotero 翻译器抓取标题、作者、期刊、年份等；无法识别时按文件名生成普通文档条目 |
| 重复跳过 | 内容哈希（MD5）账本 + 文库 DOI/标题匹配 + 附件哈希比对；完全相同的文件永不重复导入 |
| 修改处理 | 已同步文件在磁盘上变化时：保留两个版本（默认，新增附件）/ 替换附件 / 忽略 / 交给冲突审核 |
| 冲突分析 | 识别「本地文件已变化」「同一文献存在不同 PDF」等冲突，在控制面板逐条选择处理方式后再写入文库 |
| 手动同步 | 工具菜单、控制面板「立即同步」按钮 |
| 自动同步 | 周期性后台同步（最小 5 分钟），关闭 Zotero 期间错过的同步会在下次启动补齐 |
| 预览模式 | 只分析、不写入文库；显示计划中的新建 / 附加 / 跳过 / 冲突数量 |
| 报告 | 每次运行生成汇总、操作明细、冲突、警告、错误，可导出 Markdown；数据目录保留最近 20 份报告 |
| 目录移动/重命名 | 文件在目录间移动或改名时只更新 Zotero 中的分类归属，不重复建条目；链接附件模式会自动重新链接文件路径 |
| 空分类清理（可选） | 开启后，同步结束时自动删除本插件建立、已不再对应含可同步文件的目录、且内部没有任何条目和子分类的分类；不会删除条目 |
| 附件方式 | 复制进 Zotero 存储目录（默认）或以链接方式指向原文件 |
| 安全设计 | 默认永不删除文库条目；本地文件消失只报警告；重置账本不动文库 |

---

## 界面预览

Zotero「设置 → 目录同步」控制面板（浅色主题；深色主题会自动适配）：

![目录同步控制面板](docs/images/dashboard-light.png)

控制面板包含：运行状态与快捷操作、源目录/目标文库/同步行为设置、上次运行报告、待处理冲突审核、数据目录与账本维护。

---

## 安装

### 方式一：使用已构建的安装包

1. 构建（见下）或直接使用 `dist/zotero-folder-sync.xpi`。
2. Zotero →「工具」→「插件」→ 右上角齿轮 →「Install Plugin From File…」，选择 xpi。
3. 重启 Zotero，工具菜单出现「目录同步」，Zotero 设置中出现「目录同步」面板。

> **重要：`update_url` 字段**
> Zotero 10 对从文件侧载/安装的插件会校验 `manifest.json` 中的 `applications.zotero.update_url`；缺少或不是 https 时，插件会被**静默丢弃**（文件被删除、插件列表为空）。本仓库的 `addon/manifest.json` 中使用了占位地址
> `https://example.com/zotero-folder-sync/update.json`。自行发布前请替换为你的更新清单地址；仅本机使用可保留占位地址（Zotero 检查更新失败不会影响插件运行）。
> 参考：[Zotero 10 for Developers](https://www.zotero.org/support/dev/zotero_10_for_developers)。

### 方式二：从源码构建

```bash
npm install
npm run check     # 类型检查 + 单元测试 + 构建 + 结构校验
# 产物：
#   dist/zotero-folder-sync-<version>.xpi
#   dist/zotero-folder-sync.xpi（固定文件名，便于脚本安装）
```

可用脚本：

| 命令 | 作用 |
| --- | --- |
| `npm run build` | 生产构建（压缩）并打包 xpi |
| `npm run build:dev` | 不压缩 + inline sourcemap |
| `npm run watch` | 监听 TS 变化增量构建（静态 addon 文件需重新 build 才会复制） |
| `npm test` | 运行核心逻辑单元测试 |
| `npm run typecheck` | TypeScript 类型检查 |
| `npm run validate` | 只校验已构建产物（manifest、XHTML、bundle 结构、xpi 根目录） |

---

## 第一次使用

1. 打开 Zotero →「设置」→「目录同步」。
2. **源目录**：选择存放 PDF 的根目录。
3. **目标文库**：选择个人文库或可编辑的群组文库。
4. 选择分类结构：
   - **镜像本地目录树**（推荐）：「顶级分类名称」默认为 `./`，表示把目录树直接放到**文库根目录**——`Books/Physics` 直接成为文库根下的 `Books/Physics` 分类；也可以填一个名称（如 `Folder Sync`），届时会先创建该顶级分类再放入。
   - **全部放入同一个分类**：从下拉框选择一个已有分类。
5. 点击「预览变更」查看会发生什么，确认后点击「立即同步」。
6. 如需自动同步：勾选「启用周期性自动同步」，设置间隔（分钟，≥5）。

首次同步会扫描、计算哈希并逐条识别元数据，文件较多时需要一些时间；进度显示在控制面板与右下角进度窗口。

---

## 同步规则

### 目录 → 分类

- 镜像模式：`根目录/子目录A/子目录B/文件.pdf` → `子目录A/子目录B` 分类（顶级分类名默认为 `./`，即文库根目录；若填写了名称则多一层顶级分类）。
- 直接放在源目录根下的文件不会加入任何分类，会出现在文库根目录（“未分类条目”视图）。
- 分类按名称匹配（不区分大小写）；不存在时自动创建，已存在时复用，不会重复创建同名分类。
- 文件在目录间移动时，条目会从旧分类移到新分类（只增减本插件跟踪的分类归属，不影响你手动添加的其他分类）。
- 单分类模式：所有文件都放入指定分类。

### 条目与附件

- 每个新文件：先导入附件 → 识别元数据 → 创建父条目 → 把附件挂到条目下并加入目标分类。
- 识别顺序：文件名中的 DOI → PDF 识别服务（DOI / arXiv / ISBN）→ 翻译器抓取完整元数据 → 失败则用文件名解析标题生成 `document` 条目。
- 文件名解析支持常见 Zotero 重命名格式：`作者 - 年份 - 标题.pdf`、`标题 (2020).pdf`、`标题_2021.pdf`、含 DOI/arXiv 编号的文件名等。

### 去重

按以下顺序判断，命中即跳过：

1. **内容相同**：与账本中已同步文件的 MD5 相同（同目录复制、改名残留等）。
2. **文库中已有相同内容**：按文件名 DOI / 标题找到文库条目，且其某个附件与本地文件哈希相同。
3. **文库中已有同一文献**：DOI 匹配（其次标题 + 年份匹配），但附件内容不同 —— 依据「已存在匹配条目时」设置处理：
   - `跳过该文件`（默认）
   - `把 PDF 附加到已有条目`
   - `另外创建新条目`
4. 当策略为「附加」且已有条目带有不同 PDF 时，若「歧义冲突」设置为「推迟到冲突审核」，则不会写入，等你在面板中选择。

### 修改与冲突

| 情况 | 默认行为 | 可选 |
| --- | --- | --- |
| 本地文件内容变化（同一路径） | 保留两个版本：在条目下新增附件 | 替换附件 / 忽略 / 交给冲突审核（`ask`） |
| 同一条目存在不同 PDF | 推迟到冲突审核 | 自动按策略附加 / 跳过 / 新建条目 |
| 两个新文件标题相同 | 仅警告，仍会创建 | — |
| 账本中的条目在文库被删除 | 自动重建条目 | 可关闭「校验已跟踪条目」 |
| 本地文件被删除 | 仅警告，文库条目保持不变 | — |

冲突审核面板会列出：本地文件、文库条目、建议处理方式；逐条选择后点击「应用处理方式」才会写入文库。

### 账本与状态

- 账本保存在 Zotero 数据目录下的 `folder-sync/state.json`，记录：相对路径、哈希、大小/时间、分类、条目/附件 key、状态。
- 更改源目录或目标文库时账本会自动重置（旧路径/条目 key 已无意义）。
- 「重置同步记录」只会清空账本与待处理冲突，不会修改文库；下次同步会把所有文件当作新文件重新与文库匹配（仍会去重）。

---

## 设置项

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| 源目录 | 空 | 要同步的根目录 |
| 文件类型 | `pdf` | 逗号分隔的扩展名，如 `pdf, epub` |
| 忽略的文件类型 | 空 | 逗号分隔的扩展名，这些类型永不导入，如 `djvu, zip`；隐藏文件始终忽略 |
| 最大目录深度 | 12 | 1–50 |
| 包含子文件夹 | 开 | 关闭后只同步根目录下的文件 |
| 文库 | 个人文库 | 仅列出可编辑文库 |
| 分类结构 | 镜像目录树 | 镜像 / 单分类 |
| 顶级分类名称 | `./` | 镜像模式使用；`./` 表示直接放在文库根目录，填名称则创建同名顶级分类 |
| 目标分类 | 空 | 单分类模式使用 |
| 附件方式 | 复制到 Zotero | 复制 / 链接 |
| 识别元数据 | 开 | 关闭后完全按文件名建条目（离线可用） |
| 已存在匹配条目时 | 跳过 | 跳过 / 附加 / 新建 |
| 已跟踪文件变化时 | 保留两个版本 | keepBoth / replace / skip / ask |
| 歧义冲突 | 推迟到审核 | ask / auto |
| 校验已跟踪条目 | 开 | 条目被删后自动重建 |
| 同步后删除空分类 | 关 | 删除本插件建立、不再对应含文件目录且内部为空的分类（不含条目）；顶级/目标分类始终保留 |
| 仅预览 | 关 | 开启后手动同步也只分析 |
| 自动同步 | 关 | 周期后台同步 |
| 自动同步间隔 | 60 分钟 | 最小 5 |
| 启动时若到期立即同步 | 开 | 关闭则本次启动跳过首轮 |

---

## 数据与日志

- 插件数据目录：`<Zotero 数据目录>/folder-sync/`
  - `state.json`：账本 + 最近报告 + 历史
  - `reports/run-*.json`：单次运行报告（最多保留 20 份）
- 控制面板「维护」区域可打开数据目录、重置账本、导出 Markdown 报告。
- 调试：`工具 → 开发者 → 调试输出`，过滤 `Folder Sync`；隐藏诊断偏好 `extensions.zotero.folderSync.debugOpenPane=true` 会在启动 8 秒后自动打开控制面板（自动化 UI 冒烟测试使用）。

---

## 空分类清理（可选）

本地目录被删除、移动或清空后，Zotero 中与其对应的分类可能仍保留下来。开启「同步后删除空分类」后，每次同步结束会：

1. 在**本插件建立/使用过**的分类中查找（账本中记录了 `knownCollections`，旧版本账本会自动从已同步文件迁移）。
2. 仅保留仍对应「当前含可同步文件目录」的分类。
3. 从最深的一层开始，删除**既没有条目、也没有子分类**的分类；父分类会在其最后一个子分类删除后按同样条件处理。
4. 顶级分类（`./` 模式无顶级分类）和单分类模式的目标分类**永远不会删除**。
5. 只删除空分类，**不删除任何条目**；预览模式只显示预测结果，不写入文库。

该选项默认关闭，可在「设置 → 目录同步 → 同步行为」中开启。

## 安全与边界

- **单向同步**：本地目录 → Zotero，不会反向修改本地文件。
- **不删除**：本插件不会删除/清空文库条目或分类；本地文件消失只记警告。
- **复制模式**：PDF 会复制进 Zotero 存储目录，源目录可随意移动/删除。
- **链接模式**：文件保留在原位；请勿移动源目录，否则会断链（普通重命名/移动会被重新链接，但整个目录迁移超出插件控制范围）。
- 链接文件仅支持个人文库（Zotero 限制，群组文库会失败并记录错误）。
- 哈希算法为 MD5（仅用于内容身份识别，不用于安全用途）。

### 已知限制 / 后续方向

- 不做「文库 → 本地」的反向同步与删除同步。
- 没有文件系统实时监听（watcher），自动同步是周期性轮询。
- 一次只配置一个源目录/目标文库；多映射可作为后续扩展。
- 自动同步在后台运行，可能和 Zotero 自身的同步并行；大批量首次导入建议手动执行并观察报告。
- 元数据识别依赖网络与 Zotero 识别服务；离线时回退为文件名条目。

---

## 项目结构

```
addon/                      # 随 xpi 打包的静态文件
  manifest.json             # 插件清单（update_url 必填）
  bootstrap.js              # Zotero 生命周期入口
  prefs.js                  # 默认偏好
  content/
    preferences.xhtml/css   # 控制面板（XUL fragment + HTML）
    icons/foldersync.svg
    scripts/                # 构建产物（esbuild bundle，勿手改）
src/
  core/                     # 纯逻辑（无 Zotero 依赖、可单测）
    types.ts  ports.ts
    paths.ts  filename.ts  duplicate.ts
    ledger.ts planner.ts   engine.ts
    conflicts.ts report.ts errors.ts
  zotero/                   # Zotero 适配器（端口实现）
    fs.ts library.ts metadata.ts state.ts notifier.ts
  ui/prefs.ts               # 控制面板控制器
  settings.ts               # 偏好读写与校验
  i18n.ts                   # 中英文文案
  plugin.ts                 # 插件控制器 / 公共 API / 自动同步 / 菜单
  index.ts                  # bundle 入口
tests/                      # vitest 单元测试（含内存版 Zotero 假实现）
build.mjs                   # 构建、校验、打包 xpi
docs/ARCHITECTURE.md        # 架构与扩展说明
```

架构说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

---

## 开发与测试

```bash
npm install
npm test            # 58 个单元测试：路径/文件名解析/账本/规划器/引擎/清理逻辑/报告/i18n
npm run typecheck
npm run build
```

核心引擎通过端口（`FsPort` / `LibraryPort` / `MetadataPort` / `StatePort`）与 Zotero 解耦，
`tests/fakes.ts` 提供内存版实现，可在不启动 Zotero 的情况下覆盖：

- 新建 / 幂等 / 修改（keepBoth / ask + 审核解决）
- 重复跳过（内容哈希、DOI、已存在文库条目）
- 目录移动 / 文件改名 / 条目被删后重建
- 预览不写入、取消运行、元数据缺失回退
- 单分类模式、冲突延迟与审核应用

真实 Zotero 冒烟测试（可选，使用一次性 profile 与数据目录，不影响你的文库）：

```bash
# 1) 初始化临时 profile
/Applications/Zotero.app/Contents/MacOS/zotero -profile /tmp/fs-profile -datadir /tmp/fs-data -no-remote
# 2) 退出后安装插件，并写入测试偏好（rootDir / autoSyncEnabled 等）
mkdir -p /tmp/fs-profile/extensions
cp dist/zotero-folder-sync.xpi /tmp/fs-profile/extensions/zotero-folder-sync@carpe.local.xpi
# 3) 启动并观察调试输出中的
#    "Calling bootstrap method 'startup'", "Tools menu added", "dashboard initialised"
/Applications/Zotero.app/Contents/MacOS/zotero -profile /tmp/fs-profile -datadir /tmp/fs-data -no-remote -ZoteroDebugText
```

首次侧载时 Zotero 会因安全策略禁用新插件；临时 profile 可在 `prefs.js` 加入
`user_pref("extensions.autoDisableScopes", 0);` 后重启，或在插件管理器中手动启用。

---

## Logo / 品牌素材

![Logo 预览](docs/images/logo-preview.png)

- 主图标（512 矢量，带渐变与阴影）：[`addon/content/icons/foldersync.svg`](addon/content/icons/foldersync.svg)
- 小尺寸优化图标（16–32px 使用，线条更清晰）：[`addon/content/icons/foldersync-small.svg`](addon/content/icons/foldersync-small.svg)
- 位图导出：[`logo-512.png`](docs/images/logo-512.png)、[`logo-small-32.png`](docs/images/logo-small-32.png)、[`logo-preview.png`](docs/images/logo-preview.png)
- 主色：`#7CB2FF` → `#3E72F4` → `#18318F`；同步符号 `#2B56D4`；文件夹 `#FFFFFF`
- `manifest.json` 中 16/32px 使用小图标、48px 及以上使用主图标；设置面板侧栏也使用小图标以保证清晰。

## 许可

[AGPL-3.0-or-later](LICENSE)。

本项目为独立实现，未复制 Zotero 源代码；通过 Zotero 公开的插件 API 与其交互。
