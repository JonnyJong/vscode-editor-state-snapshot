# Editor State Snapshot（编辑器状态快照）

把当前窗口的编辑器状态（打开了哪些编辑器、分组与布局、标签页顺序/固定/预览、可见编辑器的光标与滚动位置等）保存到工作区的 `.vscode/editor-state.json`，在另一台机器或通过 Remote-SSH 打开同一个工作区时一键恢复。

快照文件随着工作区目录走：通过 Remote-SSH 远程开发时，它位于远端的工作区目录里；在本地打开同一目录（或同步后的副本）时可继续使用同一份快照。

## 功能

- **保存 / 加载快照**：单槽文件 `.vscode/editor-state.json`。
- **加载 = 替换当前编辑器区**：保留快照里的分组顺序、每组标签页、每组激活标签、激活组、固定（pinned）标签与预览（preview）标记；快照里已不存在的文件跳过并在最后汇总。
- **未保存编辑器提示**：加载前若有 dirty 编辑器，弹模态框选择「保存并加载」/「放弃更改并加载」/ 取消（未命名草稿由 VS Code 自带弹窗确认保存与否）。
- **可移植路径**：工作区内文件以「工作区文件夹名 + 相对路径」保存；工作区外保存完整 URI；换机器/换目录后能解析到的文件照常恢复。
- **布局**：借助 VS Code 内部命令 `vscode.getEditorLayout` / `vscode.setEditorLayout` 保存并恢复分组方向与尺寸；内部命令不可用时自动退回按 viewColumn 顺序重建分组。
- **视图状态**：保存时可见的文本编辑器会记录选区（含主选区）和顶部可见行，恢复时应用（只对保存时可见的编辑器有效；折叠状态无法通过 API 获取，不记录）。
- **自动加载检测**：启动完成后比较快照内容哈希与本客户端上次认可的哈希；有变化时按设置通知询问、静默加载或忽略。每台客户端在本地保存自己的哈希。
- **自动保存**：支持变更防抖、定时、窗口失焦三种触发方式；内容未变化时不写盘。
- **冲突处理**：自动保存时发现快照已被其他窗口/机器更新（磁盘哈希 ≠ 本客户端上次认可的哈希）时，可跳过、覆盖或弹窗询问；手动保存遇冲突也会先确认。
- **状态栏**：用极简图标和文本表达快照状态，点击加载快照；悬停面板显示保存时间、分组/标签数、文件大小、路径和异常原因，并提供「加载快照 / 保存快照 / 查看快照文件 / 删除快照」操作入口（无快照时只保留保存）。

## 不记录的内容

- webview 面板（没有 URI，无法重开）
- untitled 未命名草稿（内容只在内存里；跨机器无法恢复）
- 编辑器区终端标签（VS Code 自行恢复）
- 侧边栏 / 面板 / 辅助栏 / 窗口尺寸
- 未保存（dirty）的文档内容（只记录文件路径；保存/放弃由加载时的弹窗处理）

## 命令

| 命令 | 命令 ID | 说明 |
| --- | --- | --- |
| 编辑器状态快照：保存快照 | `editorStateSnapshot.save` | 把当前编辑器状态写入 `.vscode/editor-state.json` |
| 编辑器状态快照：加载快照 | `editorStateSnapshot.load` | 用快照替换当前窗口的编辑器区 |
| 编辑器状态快照：删除快照 | `editorStateSnapshot.delete` | 删除快照文件并清空本机认可的哈希 |
| 编辑器状态快照：查看快照文件 | `editorStateSnapshot.show` | 在编辑器里打开快照 JSON |

点击状态栏的快照状态项加载快照；悬停面板中的操作链接等同于对应命令。

## 状态栏状态

| 状态 | 状态栏显示 | 悬停面板操作 |
| --- | --- | --- |
| 无工作区 | 隐藏 | — |
| 尚无快照 | `$(history)`（暗淡，仅图标） | 保存快照 |
| 有快照 | `$(history)` + 当天 `HH:MM`（跨天显示 `MM-DD`） | 加载快照 / 保存快照 / 查看快照文件 / 删除快照 |
| 快照已被外部更新、尚未加载 | `$(cloud-download)`（仅图标） | 同上四项 |
| 冲突（自动保存已跳过） | `$(warning)` + 警告底色 | 同上四项（文件可读时） |
| 快照文件异常（无法解析/读取） | `$(error)` + 错误底色 | 保存快照 / 查看快照文件 / 删除快照 |

状态栏启用时会监听 `.vscode/editor-state.json` 的变化（单个文件的 `FileSystemWatcher`，复用工作区已有监听），并在窗口重新聚焦时刷新磁盘状态；外部更新未加载状态由此及时出现，冲突在磁盘内容与本客户端认可的哈希重新一致后自动清除。

## 设置

所有设置位于 `editorStateSnapshot.*` 下。

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| `capture.layoutGeometry` | `true` | 保存/恢复分组方向与尺寸（内部命令，失败自动降级） |
| `capture.viewState` | `true` | 保存/恢复可见文本编辑器的选区与滚动位置 |
| `capture.tabs.diff` | `true` | 记录/恢复文本 diff 标签页 |
| `capture.tabs.notebook` | `true` | 记录/恢复 notebook 与 notebook diff 标签页 |
| `capture.tabs.custom` | `true` | 记录/恢复自定义编辑器标签页 |
| `autoLoad.mode` | `"prompt"` | `prompt` 弹通知询问 / `auto` 静默加载（dirty 仍确认）/ `off` 不检查 |
| `autoLoad.promptOnFirstRun` | `true` | 本客户端首次没有哈希记录时，快照存在也提示加载 |
| `autoLoad.startupDelayMs` | `1500` | 启动完成后延迟多少毫秒检查快照 |
| `autoSave.enabled` | `false` | 自动保存总开关 |
| `autoSave.onChange` | `true` | 总开关开启后，标签/分组变化防抖保存 |
| `autoSave.debounceMs` | `1500` | 变化保存的防抖时间（毫秒） |
| `autoSave.intervalSeconds` | `0` | 定时保存间隔（秒），0 表示关闭 |
| `autoSave.onWindowBlur` | `false` | 窗口失焦时保存 |
| `autoSave.onConflict` | `"skip"` | 外部更新冲突时：`skip` 跳过并只提示一次 / `overwrite` 覆盖 / `prompt` 每次询问 |
| `statusBar.enabled` | `true` | 状态栏显示快照状态（图标/时间/冲突/异常），悬停显示详情与操作入口，点击加载快照 |

## 多客户端与冲突语义

- 每个客户端在本地 `workspaceState` 中按快照文件 URI 记录「上次认可的哈希」（加载成功或保存成功后更新）。哈希是快照内容（不含 `savedAt` 时间戳、与键顺序/空白无关）的 SHA-256。
- 扩展声明为 `extensionKind: ["ui"]`，在客户端运行，通过 `vscode.workspace.fs` 读写工作区里的快照文件。这样远端扩展宿主不会共享同一份哈希，每台机器都能独立判断「快照变了」。
- `autoSave.onConflict = "skip"`（默认）：自动保存发现磁盘内容不是本客户端认可的版本时不写盘，提示一次「快照文件已被其他窗口或机器更新，自动保存已跳过」，并在冲突解决（加载快照或手动保存覆盖）前保持跳过；状态栏显示 `$(warning)`（警告底色），悬停面板说明冲突并提供操作入口。
- 手动保存遇到冲突会弹模态确认「仍要覆盖吗？」；`autoSave.onConflict = "prompt"` 时自动保存每次冲突都会询问。
- 写入的 `savedAt` 只用于展示，不参与哈希；快照内容未变化时自动保存不写盘。

## 工作区与文件位置

- 单文件夹工作区：`<folder>/.vscode/editor-state.json`
- 多根工作区（已保存的 `.code-workspace`）：`<workspace 文件所在目录>/.vscode/editor-state.json`
- 未保存的多根工作区或没有打开文件夹：命令提示需要工作区，自动功能不工作
- 快照文件是否加入 `.gitignore` 由你决定（插件不修改 git 配置）。默认保持不忽略；若 `.vscode/` 在 git 仓库中且不想让自动保存产生提交噪音，可自行加到 `.gitignore`：

  ```gitignore
  .vscode/editor-state.json
  ```

## 在 Remote-SSH 中使用

1. 本机（Local）安装扩展（例如安装打包好的 `.vsix`）。因为 `extensionKind` 是 `ui`，扩展需要装在客户端侧，而不是只装在远端。
2. 连接到远端并打开工作区。保存快照会写到远端工作区的 `.vscode/editor-state.json`。
3. 在本地或另一台机器打开同一工作区（同一目录或同步后的目录），启动时会检测快照变化并提示加载（由 `autoLoad.mode` 决定）。
4. 同一台机器上想模拟两个客户端时，用不同的 `--user-data-dir` 启动第二个实例，因为同一份用户数据目录下同一个工作区的 `workspaceState` 是共享的。

## 已知限制

- 分组尺寸/方向依赖 VS Code 内部命令，未来版本若移除会退回只按顺序重建分组；布局树叶子节点数量与分组的对应关系也按 VS Code 当前行为处理。
- `revealRange(AtTop)` 在部分 VS Code 版本中顶部会留出几行余量，恢复滚动位置时用迭代修正逼近目标行，无法保证每个编辑器都完全一致。
- 标签页在分组内的显示顺序依赖打开顺序与固定操作；极端布局（超过 9 个分组、同 URI 在多个分组打开等）只能尽力而为。
- 视图状态只对保存时可见的编辑器有效；未保存内容、折叠状态、侧边栏/面板状态不记录。
- 加载快照会关闭当前编辑器区里不在快照中的标签页；有未保存的编辑器时会先弹窗确认，非 dirty 时直接替换。

## 开发与测试

```bash
pnpm run compile          # 类型检查 + lint + esbuild 打包
pnpm run test:unit        # 纯逻辑单元测试（node:test）
pnpm test                 # 真实 VS Code 集成测试（需要 X 显示；本机用 /usr/share/code/code）
pnpm run test:startup     # 多窗口启动流程测试（prepare → 外部改快照 → auto/prompt）
pnpm dlx @vscode/vsce package   # 生成 VSIX
```

测试说明：

- 集成测试使用独立 `--user-data-dir`，通过 `--disable-dev-shm-usage --ozone-platform=x11` 适配本机环境；`.vscode-test.mjs` 中的 `useInstallation.fromPath` 指向本机 VS Code。
- VS Code 在测试模式下拒绝弹模态对话框（`DialogService: refused to show dialog in tests`），dirty 相关的集成测试通过替换 `vscode.window.showWarningMessage` 提供固定答案来验证「保存并加载 / 放弃更改并加载 / 取消」三条路径；对话框本身由 VS Code 标准 API 渲染。
- `tmp/` 下是测试与手动冒烟测试产物，已被 git 忽略。
