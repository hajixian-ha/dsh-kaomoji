# dsh-kaomoji

A kaomoji picker for the DSH (DeepSeek Harness) desktop app. It adds a 「颜」 button to the input toolbar: click it to open a category grid, then click an entry to insert it at the caret. Esc or clicking outside closes the panel; arrow keys move the selection; the search box matches symbol prefixes first, then category names and keywords; while an IME is composing, the insertion is queued until the pinyin is committed. Data lives in a local JSON file under the DSH storage directory (481 built-in entries across 29 categories on first run) and is served over a loopback HTTP API only.

---

## 中文

给 DSH 输入框加一个「颜」按钮：点开分类网格，点一条就插到当前光标处。

## 维护状态

个人业余作品，**不承诺持续更新**：

- 主要自用，DSH 内部接口变动可能导致插件失效，不保证跟进适配
- 已知问题（见下文「已知问题与限制」）不保证修复
- Issue 和 PR 会看，但不保证响应时间
- 如果哪天不再维护，会在这个 README 里写明

## 安装

需要 DSH 桌面端。`dsh plugin` 底层使用 pnpm，支持从 GitHub 直接安装：

```bash
dsh plugin --profile desktop add "github:hajixian-ha/dsh-kaomoji"
```

或使用完整地址：

```bash
dsh plugin --profile desktop add "git+https://github.com/hajixian-ha/dsh-kaomoji.git"
```

本地开发时可以直接链接目录：

```bash
dsh plugin --profile desktop add "link:D:\path\to\dsh-kaomoji"
```

装完后如果按钮没出现，确认插件名已写入该 profile 的 `dsh.profile.bundles` 数组，然后重启应用。

## 用起来

- **按钮在哪**：输入框左侧工具行，文字是「颜」（`data-kaomoji-trigger`）。
- **面板**：浮在输入框上方，分类标签 + 网格；Esc 关闭、点面板外关闭、方向键移动、搜索框按前缀优先匹配。
- **插入**：点条目插到光标处，不动草稿已有文字；面板收起，焦点回输入框。中文输入法还在组字时会先排队，拼音上屏后再插。
- **搜索支持三级匹配**：符号前缀 > 符号包含 > 分类名/关键词；搜「开心」「高兴」都能整类列出。

## 数据与日志

- 数据：`%USERPROFILE%\.dsh\storages\dsh-kaomoji\kaomoji.json`（`DSH_HOME` 优先），首次自动从内置 481 条（29 类）初始化。
- 日志：同目录 `kaomoji.log`（>512KB 轮转 `.1`）；浏览器侧 `window.__kaomoji.log()` 打印最近 50 条。
- 健康检查：`GET http://127.0.0.1:<当前 GUI 端口>/dsh-kaomoji/api/health` —— **端口每次启动都会变**，照抄旧地址会打不开。

## 改数据

- 自定义分类/条目目前只能走 API：`POST /dsh-kaomoji/api/data` 整份覆盖（`{version,categories,recent}`），面板里没有编辑器。
- 整份覆盖意味着**开两个窗口同时改会后写盖先写**，改数据时只开一个窗口。

## 回滚

`dsh plugin --profile desktop remove dsh-kaomoji`，再从 `~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles` 删掉 `dsh-kaomoji`，重启应用。数据目录保留不删。

## 已知问题与限制

### 已知问题（未修）

| 问题 | 表现 | 状态 |
|---|---|---|
| 中文输入法组字中插入被覆盖 | 打着拼音还没上屏时点一条颜文字，继续打完拼音后，颜文字被上屏的拼音顶掉 | 试过两次都没打中根因，**未修**；取证日志已常驻（`window.__kaomoji.log()`），复现步骤与排查方向见 [HANDOFF-IME-FIX.md](./HANDOFF-IME-FIX.md) |

### 结构性限制

- **数据整份覆盖写入**：`POST /dsh-kaomoji/api/data` 提交的是完整数据。同时开两个窗口改数据，会后写的覆盖先写的。改数据时只开一个窗口。
- **面板里没有编辑器**：自定义分类、条目只能通过 API 修改，面板本身只能点选插入和搜索。
- **搜索支持分类同义词**：每个分类带 `keywords` 字段（如「开心」含 高兴/快乐/大笑），分类名或关键词命中即整类列出。
- **只声明 Web 客户端**：`package.json` 中 `dsh.client.platform` 为 `web`，未适配其它平台。
- **数据规模有硬上限**：条目 ≤2000、单条 ≤40 码点、分类 ≤40 个、分类名 ≤40 码点；超出会被拒绝写入（400）。
- **只在 Windows 上验证过**：macOS / Linux 未测试。

### 未充分验证的部分

以下代码路径已就绪，但没有完整实测。遇到问题属预期范围内：

- Esc 关闭、点面板外部关闭、方向键在网格内移动
- 明暗主题跟随
- 重启后自定义分类是否保留（数据层有单测覆盖，UI 未复测）
- 手动把 JSON 改坏后的启动回退（单测覆盖 `.corrupt-<ts>` 隔离与 `.bak` 回退）

### 依赖 DSH 内部契约

插件依赖 DSH 客户端的插槽 `conversation.input.left` / `conversation.input.overlay`，以及 `inputActions` 的 `captureInsertion()` / `insertText()` 语义。DSH 大版本更新如果调整这些内部接口，插件可能失效。

## 其它

实施记录、踩过的坑、验收对照见 [NOTES.md](./NOTES.md)。
