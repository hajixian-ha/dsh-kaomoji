# dsh-kaomoji

A kaomoji picker for the DSH (DeepSeek Harness) desktop app. It adds a 「颜」 button to the input toolbar: click it to open a category grid, then click an entry to insert it at the caret. Esc or clicking outside closes the panel; arrow keys move the selection; the search box matches symbol prefixes first; while an IME is composing, the insertion is queued until the pinyin is committed. Data lives in a local JSON file under the DSH storage directory (200 built-in entries on first run) and is served over a loopback HTTP API only.

---

## 中文

给 DSH 输入框加一个「颜」按钮：点开分类网格，点一条就插到当前光标处。

## 用起来

- **按钮在哪**：输入框左侧工具行，文字是「颜」（`data-kaomoji-trigger`）。
- **面板**：浮在输入框上方，分类标签 + 网格；Esc 关闭、点面板外关闭、方向键移动、搜索框按前缀优先匹配。
- **插入**：点条目插到光标处，不动草稿已有文字；面板收起，焦点回输入框。中文输入法还在组字时会先排队，拼音上屏后再插。
- **搜索只匹配符号本身**（比如搜 `^▽^`），不认「开心」这类心情词——数据里没有标签字段。

## 数据与日志

- 数据：`%USERPROFILE%\.dsh\storages\dsh-kaomoji\kaomoji.json`（`DSH_HOME` 优先），首次自动从内置 200 条初始化。
- 日志：同目录 `kaomoji.log`（>512KB 轮转 `.1`）；浏览器侧 `window.__kaomoji.log()` 打印最近 50 条。
- 健康检查：`GET http://127.0.0.1:<当前 GUI 端口>/dsh-kaomoji/api/health` —— **端口每次启动都会变**，照抄旧地址会打不开。

## 改数据

- 自定义分类/条目目前只能走 API：`POST /dsh-kaomoji/api/data` 整份覆盖（`{version,categories,recent}`），面板里没有编辑器。
- 整份覆盖意味着**开两个窗口同时改会后写盖先写**，改数据时只开一个窗口。

## 回滚

`dsh plugin --profile desktop remove dsh-kaomoji`，再从 `~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles` 删掉 `dsh-kaomoji`，重启应用。数据目录保留不删。

## 其它

实施记录、踩过的坑、验收对照见 [NOTES.md](./NOTES.md)。
