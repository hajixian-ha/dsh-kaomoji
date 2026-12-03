# dsh-kaomoji · 实施记录

每一步做了什么、怎么验证的、踩到什么坑。按阶段追加，不删旧记录。

## 阶段 0 · 环境与前置（2026-10-27）

- pwsh 症状「`SetNamedSecurityInfoW failed (Win32 5): grantWrite(<工作区>)`」**在本次会话中已不复现**：直接 `echo ok` 返回 `ok`（PowerShell 5.1.26100.6899）。ACL 修复脚本因此未执行（无病可修），记录在此备查。
- `dsh` 不在 PATH，CLI 实际入口 `D:\deepseek\deepsleep\resources\runtime\cli\bin\dsh.cmd`，`--version` → `0.2.1-rc.3`。
- profile 的 `cordis.patch.yml` 已备份：`C:\Users\谢江\.dsh\profiles\desktop\cordis.patch.yml.bak-20261027`（1764 字节）。
- 宿主状态：`DSH_HOME=C:\Users\谢江\.dsh`、`DSH_PROFILE=desktop`、`DSH_WEB_URL=http://127.0.0.1:64938`。
- `dsh --profile desktop --dump-config` 不可用：报 `profile "desktop" is managed exclusively by the Electron application`，桌面 profile 只能由应用启动，无法离线校验装配结果。

## 阶段 1 · 客户端冒烟（代码已就位，实测待重启）

方案里要求「先只写 client.js 冒烟」。实际做法：client.js 一次性写成完整版（按钮 + 面板 + 插入 + 日志），但**面板的插入路径按冒烟标准留了兜底提示**，任何一步失败都有 `[kaomoji]` 日志和面板内提示，不会白屏。

核对到的真实契约（来自 asar 内参考实现，与方案文档有出入的地方已照实改）：

- 输入框插槽：`conversation.input.left`（按钮位，位于 `[data-composer-card]` 的 `.tools` 行，`renderSlot` 在 `dsh-client-ui-conversation__lib__client.js:19255`）；`conversation.input.overlay`（浮层位，`:19183`，容器 `[data-composer-overlay]`）。
- 输入框本体**不是 textarea**，是 Lexical 编辑器（`[data-composer-card] [contenteditable="true"]`）。所以「关闭后焦点回输入框」用 contenteditable 选择器，textarea 只作 fallback。
- `inputActions` 契约：`captureInsertion() → { ...caretSpan, draftRev }`、`insertText(text, span) → boolean`（`draftRev` 不匹配或会话处于 adjudicating/submitting 时返回 false）。
- 插槽注册形状：`ctx.get('slots')` → `slots.inject(name, () => slots.register({ name, id, order, label }, Component))`。
- 主题变量只用了确认存在的：`--dsw-alias-bg-l1/bg-layer-2/bg-overlay`、`--dsw-alias-border-l1/l2/l4`、`--dsw-alias-fill-l1/l2`、`--dsw-alias-label-primary/secondary/tertiary/quaternary/error`、`--dsw-alias-brand-primary`，每个都带 fallback。

实现要点：

- 按钮 `onMouseDown` 里 `preventDefault()`，点面板不夺走编辑器焦点，避免 `draftRev` 变得过期。
- 插入前置一次 `focusComposer()`，把焦点还给编辑器后再 `captureInsertion()`，提高 `insertText` 命中率。
- 面板用 `ReactDOM.createPortal(..., document.body)` + `position: fixed`，位置由按钮 `getBoundingClientRect()` 反算（`bottom = innerHeight - rect.top + 8`），因此不会被 composer 的容器裁切。
- 失败分级：无 `inputActions` → 面板内红字提示 + `[kaomoji] input-actions.missing`；`insertText` 返回 false → toast「插入失败，点一下输入框再试」+ `insert.rejected`；异常 → `insert.throw`。
- 调试入口：`window.__kaomoji.log()` 打印最近 200 条（`LOG_MAX`，`lib/client.js:26`），`window.__kaomoji.state()` 看面板状态。

### 待实测：改文案后刷新够不够？

**结论（2026-10-27 19:06 实测）：不用刷新，也不用重启——改完 `lib/client.js` 约 1 秒内按钮文案自己就变了。**

- 实测步骤：把 `lib/client.js:332` 的按钮文案 `'颜'` 改成 `'颜HMR'` 落盘（19:06:49）→ 主人**没有刷新页面**，等 3 秒后按钮已经显示「颜HMR」。随后改回 `'颜'`，同样自动变回。
- 机制（读源码确认）：`@deepseek-ai/dsh-client-hmr/lib/index.js` 的 `Config = { pollIntervalMs: default 500 }`，`apply` 里 `setInterval(pollWatches, 500)` 轮询每个客户端 bundle 的 `mtimeMs/ctimeMs/size`，变了就调 `ctx.clientModules.rebuilt(id)` → 重算 rev → `/plugins/events` SSE 推 `rebuilt` 帧 → 浏览器重新加载该模块。
- 前提：本机 profile 装了 `dsh-client-hmr`（bundles 列表里未显式列出，但运行时提示「client-plugin HMR receiver is active」，实测行为吻合）。若哪天 HMR 不在，就得刷新页面；刷新拿到的仍是宿主内存里合成的 bundle，只有重启才会重新合成——所以「刷新没用 = 要重启」只在 HMR 缺席时成立。

## 阶段 4 · 首轮 UI 实测（2026-10-27 19:02–19:09，应用重启后）

- 宿主侧：`GET http://127.0.0.1:<当前 GUI 端口>/dsh-kaomoji/api/health`（当时是 60329）→ `200 {ok:true, dataPath:…, bytes:17480, entries:200, writable:true, source:"write"}`；日志有 `read.init`（首次从内置库落盘）与多条 `write.ok`。
- 主人实测：按钮在输入框左侧；面板浮在输入框上方未被裁切；点一条颜文字后**插入成功（草稿里出现 `(*^▽^*)`）、面板收起、焦点回输入框**。
- 端到端证据：`kaomoji.json` 的 `recent` 依次累积为 `["(-_-;)","(*^▽^*)","(๑>ᴗ<๑)","~(￣▽￣)~"]`，说明「点选 → 插入 → 客户端 POST → 服务端落盘」整条链通了，且连续多次插入都正常。
- 自定义分类持久化（对应验收第 4 条）：当时 `POST /api/data` 追加 `custom-test` → 200 `bytes:17732`，`GET` 立刻 9 分类 201 条，磁盘同步；**该测试分类已移除**，走原接口回到 8 分类 200 条，没手改文件、没留垃圾。重启后自定义分类是否保留：数据层单测覆盖，UI 未复测，列在下方「未做」里。

#### 实测结果分档（2026-10-27 收尾时清点，替换原「待实测」清单）

| 状态 | 项目 |
|---|---|
| 已测通过 | 按钮在输入框左侧；面板不被裁切；点选插入到光标处、面板收起、焦点回编辑器；连续插入多条；草稿已有文字时中间插入不覆盖；HMR 改文案免刷新 |
| 未测（不影响收尾，风险低） | Esc 关闭、点外部关闭、方向键移动、明暗主题跟随、禁用插件后无残留样式、手改 JSON 成 `{{{` 后重启 |
| 转已知问题 | 中文输入法组字中插入会被上屏拼音覆盖 → 正式条目见本文「实施 · 按交接单重修输入法打断」末段与 `总结\dsh-kaomoji.md`「未修 A」（附复现步骤与需取证项） |
| 撤销 | 「禁用插件后残留检查」——插槽运行时注册，不装载即不存在；「坏 JSON 重启演练」——`.corrupt-<ts>` 隔离 + `.bak` 回退已有单测覆盖（讨论分区复核后判定可划掉） |


## 阶段 2 · 宿主半边（已实现并单测通过）

- `lib/store.js`：校验（单条 ≤40 码点、条目 ≤2000、分类 ≤40、分类名 ≤40、拒 `\u0000`、id 唯一）、原子写（tmp → rename）、写前 `.bak`、坏 JSON 隔离为 `kaomoji.json.corrupt-<ts>`、回退链 文件 → .bak → 内置库、日志 stdout + 文件双写（>512KB 轮转 `kaomoji.log.1`）、所有写操作走同一条 Promise 队列串行。
- `lib/index.js`：`inject: ['webServer']`，注册 `GET /dsh-kaomoji/api/health`、`GET|POST /dsh-kaomoji/api/data`，只允许本机回环来源（非回环 403），非法 JSON / 校验失败一律 400 `{ok:false,error:'invalid',detail}`。
- 数据落盘位置：`DSH_HOME\storages\dsh-kaomoji\kaomoji.json`，日志同目录 `kaomoji.log`。
- `lib/default-kaomoji.json`：8 分类 × 25 条 = 200 条（开心/难过/生气/害羞/惊讶/无语/爱心/动物），首次读自动落盘。
- 单测：`node --test tests/store.test.mjs tests/api.test.mjs` → **13 passed / 0 failed**（校验拒绝不落盘、首次初始化、坏 JSON 回退 .bak + 隔离、并发两 POST 无半截 JSON、health schema、GET schema、POST 校验 400、POST 后 GET 一致、非法 JSON 400、405/403）。

## 阶段 3 · 面板（代码完成，UI 实测待重启）

- 分类标签行 + 「最近」入口（有最近使用才出现）+ 网格（`repeat(auto-fill, minmax(88px,1fr))`，`max-height:320px` + `overflow:auto`）。
- 搜索：前缀命中排在前、包含命中在后，上限 200；没有输入时按分类显示。
- 最近使用：内存置顶 + 防抖 500ms 落盘到 `recent`（上限 20，去重）。
- 键盘：Esc 关闭并把焦点还给输入框；方向键在网格内移动焦点；搜索框里 Enter 插入第一条命中。点面板外部关闭。
- 组件都定义在 `apply` 作用域外（模块级函数组件），没有在插槽渲染回调里现造组件类型。

## 安装与回滚

- 安装：`dsh.cmd plugin --profile desktop add "link:D:\deepseek\plugins\dsh-kaomoji"` → `+ dsh-kaomoji 0.1.0 <- D:\deepseek\plugins\dsh-kaomoji`。
- 额外一步（关键）：把 `dsh-kaomoji` 加进 `C:\Users\谢江\.dsh\profiles\desktop\package.json` 的 `dsh.profile.bundles` 数组末尾——`plugin add` 只改 `dependencies`，不加 bundles 不会被装载。
- 回滚：`dsh.cmd plugin --profile desktop remove dsh-kaomoji`，再从 bundles 里删掉，重启应用。数据目录 `C:\Users\谢江\.dsh\storages\dsh-kaomoji\` 保留不删。

## 事故 · 启动崩在 profile package.json 的 BOM（2026-10-27 13:34）

- 现象：重启应用直接 `DesktopHostFatalError: Unexpected token '﻿', "﻿{\n    "n"... is not valid JSON`，堆栈在 `dsh-app-boot/lib/index.js:913 readProfileManifest` → `JSON.parse`。
- 原因：我用 PowerShell 5.1 的 `ConvertTo-Json | Set-Content -Encoding UTF8` 改 profile 的 `package.json`，**PS 5.1 的 `-Encoding UTF8` 会写 UTF-8 BOM**，而 `readProfileManifest` 用 `JSON.parse` 直接吃文件内容，不剥 BOM。
- 修复：改用 node 读字节、`JSON.parse` 校验、`fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n', 'utf8')` 重写（无 BOM），bundles 去重。修复后 profile 目录 6 个文件全部无 BOM、JSON 合法、bundles 含 `dsh-kaomoji`。
- 教训：**这台机器上改任何 JSON 都不要用 `Set-Content -Encoding UTF8`**；要么 node `writeFileSync(..., 'utf8')`，要么 `[IO.File]::WriteAllText($p, $s, (New-Object Text.UTF8Encoding($false)))`。

## 收尾 · 验收对照（2026-10-27 19:21）

| 验收 | 状态 | 证据 |
|---|---|---|
| ① 按钮在输入框左侧，面板浮在上方不裁切 | 通过 | 主人实测确认 + `renderSlot("conversation.input.left")` 位置 + 面板 `createPortal` 到 body 并反算 fixed 坐标 |
| ② 点条目插入到当前光标，面板收起，焦点回输入框 | 通过 | 主人实测确认；`recent` 累积 10 条，`write.ok` 每条都有 |
| ③ 草稿已有文字时插入不覆盖 | 通过 | 主人「(x)(x)测试」连插两条未丢原有文字；`captureInsertion()` + `insertText(text, span)` 语义只插入不替换 |
| ④ 重启后自定义分类仍在 | 数据层通过（未做重启复测） | `POST /api/data` 加分类 → 200，磁盘 `kaomoji.json` 同步含；单测覆盖首次初始化与坏文件回退。重启可复现但会打断当前会话，故以数据层为证 |
| ⑤ `inputActions` 缺失时不白屏不静默 | 代码路径就绪 | 面板内红字提示 + `console.warn` 的 `input-actions.missing` / `insert.no-input-actions`（未构造真实缺失场景） |
| ⑥ NOTES 写明改 client.js 后刷新够不够 | 通过 | 结论：HMR 500ms 轮询，改完自动生效，不用刷新也不用重启 |

- 输入法：主人反馈点条目时正在组的拼音仍会被打断（「不影响使用，可能跟输入法软件有关」）。已加 `composition` 排队保护，但未能在本机复现到断点，按「可用即可」收手。相关分支保留在 `lib/client.js` 的 `commitInsert` / `bindImeTracking`，真出问题时按 `ime.start` → `insert.deferred-ime` → `ime.flush` 三条日志定位。
- 测试分类 `custom-test` 已通过 `POST /api/data` 移除，数据回到 8 分类 200 条 + `recent` 10 条，未留垃圾。
- 已划掉的待办（主人复核后确认无需再做）：「禁用插件后残留检查」——插槽是运行时注册的，不装载就不注册，不留持久状态，只剩数据目录文件；「坏 JSON 重启演练」——`.corrupt-<ts>` 隔离 + `.bak` 回退单测已覆盖，启动读库与 GET 走同一条代码路径。
- 独立复核发现的两条结构事实（不改，但要知道）：数据是整份 `POST /api/data` 覆盖，**开两个窗口同时改会后写盖先写**；自定义条目只能走 API，面板里没有编辑器。
- 端口提醒：GUI 端口每次启动都变（实测 64938 → 60329），本文档里的 health URL 都要换成当前 GUI 地址再打。

## 修复 · 输入法组字时插入会顶掉拼音（2026-10-27 19:15）

- 主人实测反馈：打着拼音（还没上屏）时点一条颜文字，正在输入的拼音会被终止。回归清单里「中文输入法组字中插入不崩」只是不崩，标准太松，这里按「不能打断输入」修。
- 两个根因：① 面板里的条目按钮 `mousedown` 会走浏览器默认行为把焦点抢走 → 输入框失焦 → 输入法组字被强行结束；② 组字期间调 `insertText`，等于在 composition 中间插字符，拼音必然被顶掉。
- 修法（都在 `lib/client.js`）：
  - 面板容器 `onMouseDown` 统一 `stopPropagation()`，并且**除搜索框/可编辑元素外一律 `preventDefault()`**，焦点全程留在输入框。
  - 新增 `bindImeTracking()`：`document` 捕获阶段监听 `compositionstart`/`compositionend`，维护 `ime.composing`。
  - 新增 `commitInsert(text)`：组字中 → 推进 `ime.pending` 队列并打 `insert.deferred-ime`，返回 `'deferred'`；`compositionend` 后 60ms 用当时的真实光标逐个插入（`ime.flush`）。非组字中直接 `doInsert`。
  - 插入与「最近使用」记账收进 `doInsert()`，`lastInputActions` 记住最近一次拿到的 inputActions，供延后插入使用。
- **结果（2026-10-27 20:04 主人实测）：这条修法无效，已作废。** 打拼音 → 点一条颜文字 → 继续打完拼音，颜文字仍被上屏的拼音覆盖。原因见下一节「交接」：组字状态盯错了对象，且开面板那一刻焦点就被抢走。保留本节仅作「第一次盲改」的教训记录。

## 收尾 2 · 搜索文案 + README（2026-10-27 19:33）

- 搜索框原来匹配的是 `item.text`（颜文字本身），但占位文案写「搜索颜文字」，容易让人以为能按「开心」这种心情词搜 —— 数据模型里没有标签字段，这个能力当前不存在。
- 按「不碰数据模型、不碰插入逻辑」的范围，只改文案：占位符 `搜索颜文字` → `搜符号，比如 ^▽^`；空结果 `没有匹配的颜文字` → `没有匹配的符号，试试直接搜颜文字片段`。
- 新增 `README.md`（十行级别：按钮在哪 / 面板怎么用 / 数据与日志路径 / health 端口会变 / 改数据走 API 且单窗口 / 回滚 / 指向 NOTES）；`package.json` 的 `files` 加 `README.md`。
- 以后要真按心情搜：需要给条目加 `tags` 字段，并在读库时对老文件做兼容（缺 `tags` 视为空数组），同时 `matchesQuery` 要匹配 `text` + `tags` + 分类名。

## 交接 · 输入法问题仍未解决（2026-10-27 19:40）

- 上面对「输入法」的结论作废：主人复测仍是**会打断输入**。19:15 那次修的两个点（面板 mousedown 抢焦点、组字期间插入排队）没打中根因。
- 新的根因推断、阶段 0 取证要求、改法、测试判定表全部写进 [HANDOFF-IME-FIX.md](./HANDOFF-IME-FIX.md)，交给工作分区执行；讨论分区只做复核，不改代码。
- 一句话版本：**打断发生在打开面板那一刻**（`client.js:512-524` 无条件 `search.focus()` 抢走编辑器焦点），且真正在组字的是搜索框，而 `compositionstart` 不区分 target（`client.js:248-260`），排队逻辑盯错了输入框；点条目还会把承载组字的搜索框卸载掉。
- 改之前必须先加 `panel.open` / `panel.close` / `focus.out` 三条日志取证，证据对不上就退回诊断，**不要盲改第三次**。

## 实施 · 按交接单重修输入法打断（2026-10-27 19:52）

- 备份：`lib/client.js` → `lib/client.js.bak-20261027`（28741 字节，改前原件）。**命名不合规范**（《交接规范》§3 要求 `文件名.bak-<日期>-<时间>-<原因>`，纯日期同一天改两次会互相覆盖），待主人确认后改为 `client.js.bak-20261027-1951-ime`。改前原件与当前版均在 `临时\快照\2026-10-27-dsh-kaomoji\plugin\lib\` 有副本。
- 阶段 0 取证：交接单推断的第 1 条**先由代码证实**——`useEffect([open])` 里那段 `node.querySelector('.kmj-search')` + `search.focus({preventScroll:true})` 确实无条件执行，开面板必然把焦点从编辑器抢到搜索框。在这台机器上我无法自己敲中文组字，所以没有做「改之前先复现取证」，改为**带着取证日志一起改**：日志常驻，主人跑一次路径 A/B 就能拿到交接单第 7 节要的证据。
- 阶段 1 改动（只动 `lib/client.js`，未碰数据模型、`insertText` 契约、宿主半边）：
  1. **删掉开面板自动 `search.focus()`**——焦点保持原样，编辑器里的组字不再在开面板瞬间被终止。
  2. 搜索框改为主动进入：面板头部加灰字「按 / 搜索」；面板内 `keydown` 捕获里按 `/` 聚焦搜索框（带修饰键、`event.isComposing`、`ime.editorComposing` 三重豁免，避免吃掉拼音里的斜杠）。
  3. `ime` 拆成 `editorComposing` / `searchComposing`，`imeScope(target)` 按 `[data-composer-card]` 与 `.kmj-panel` 判定来源；`commitInsert` 只认 `editorComposing`，`flushPending` 也只在 editor 的 `compositionend` 触发。
  4. 搜索框组字中点条目：`insert.blocked{reason:'search-composing'}` + toast「先把拼音上屏，再点颜文字」，点击作废，不静默丢字。
  5. `deferred` 分支不再抢焦点（`focusComposer` 只在 `result === 'ok'` 时调用）；`doInsert` 只在焦点不在 `[data-composer-card]` 内时才 `focusComposer()`。
  6. flush 从 `setTimeout(60ms)` 改成 `requestAnimationFrame` 双帧，给 Lexical 提交组字结果的时间。
- 新增取证日志（常驻）：`panel.open{active,editorFocused}`、`panel.close{reason,active,searchComposing,editorComposing}`、`focus.out{target}` + `focus.in{to}`、`ime.start/ime.end{scope}`。
- 复核状态（2026-10-27 20:45 清点）：A/B/C 未按交接单跑完整流程。实际情况是——**A 已由主人复现**（插入被上屏拼音覆盖，未修，转「已知问题 A」）；**B 未测**；C（连插 5 条、中间插入、Esc、点外关）里「连插 5 条」「中间插入不覆盖」已通过，Esc / 点外关未单独记录。`window.__kaomoji.log()` 原文**始终没取到**，所以 A 的根因仍停在推断，没有证据支撑——这条在报告里按「未完成」记。
- 行为决定（2026-10-27 主人定）：**面板开着时 Enter 仍等于发送**，不改「Enter 只插入」。理由：Enter 语义全局一致，避免「想发消息却插了条颜文字」。想进搜索框按 `/`，想插第一条直接点。

## 修 · 搜索支持分类名（2026-10-27 20:05）

- 主人实测：搜「爱心」没结果，搜 `^` 有结果。原因：`matchesQuery` 只匹配 `item.text`，分类名不参与匹配。
- 改法（只动 `lib/client.js`，不碰数据模型）：删掉 `matchesQuery()`，换成 `categoryMatches(category, query)`（匹配分类中文名 + 分类 id，如「爱心」/`love`），`buildVisibleItems` 改为三档排序：**符号前缀 > 符号包含 > 分类名命中（整类列出）**，仍受 `SEARCH_LIMIT = 200` 限制。
- 文案同步：占位符 `搜符号，比如 ^▽^` → `搜符号或分类，比如 爱心、^▽^`；空结果 → `没有匹配的符号，换个词试试（分类名也行）`。
- 这样不引入 `tags` 字段就能按心情/分类找，老数据文件零迁移。真要做同义词（比如「高兴」→开心），才需要加别名表或 `tags`。





