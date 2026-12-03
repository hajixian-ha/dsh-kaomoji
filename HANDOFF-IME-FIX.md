# 交接单 · 修「点颜文字打断正在组的拼音」

> 状态：**方案未实施**。本文件只描述问题、推断根因、改法与判定标准，供实施方执行。
> 复核方（讨论分区）只验收，不改代码。改完请按第 5 节贴证据。

---

## 1. 问题

主人实测：用中文输入法打着拼音（还没上屏）时点一条颜文字，正在输入的拼音被终止。

19:15 已修过一次（面板 `onMouseDown` 统一 `preventDefault` + `composition` 排队），**实测仍然打断**，说明那次的修法没打中根因。

## 2. 根因（推断，需第 3 节取证证实）

按代码路径梳理，四条叠加，核心结论是：**`ime.composing` 监控的对象错了，插入保护盯错了输入框。**

1. **开面板就抢焦点** —— `lib/client.js:512-524` 里 `useEffect([open])` 无条件 `search.focus()`。焦点从编辑器跳到搜索框，编辑器里的组字被系统当场终止。用户之后再敲的拼音，其实组在**搜索框**里。
2. **「面板开着 + 编辑器里组字」这个状态几乎不成立** —— `lib/client.js:496-505` 在 document 捕获阶段监听 `mousedown`，点编辑器任意处就 `closePanel('outside')`。于是想回编辑器打字，面板先关了；再点「颜」，又抢一次焦点（回到第 1 条）。
3. **组字状态不分来源** —— `lib/client.js:248-260` 的 `compositionstart` 挂在 document 上，不判断 target。搜索框的组字也被当成「编辑器在组字」，`commitInsert` 把插入排队，日志看着像保护生效了，丢的是搜索框里那串拼音。
4. **卸载正在组字的输入框** —— 点条目 → `onInsert` → `closePanel` → 面板卸载，承载组字状态的搜索框 DOM 被移除 → 组字被销毁，拼音没了。

### 为什么 19:15 的修法无效

那次改的是「点条目时的 mousedown 抢焦点」和「组字期间插入排队」。但打断发生在**打开面板那一刻**（第 1 条），且真正在组字的输入框是搜索框（第 3、4 条）。排队逻辑因此几乎走不到，或者排的是搜索框的队。

## 3. 阶段 0 · 先取证（必做，不许跳过）

**在改任何行为之前**，先加三条日志，复现一次即可证实或推翻上面的推断：

| 日志 | 位置 | 内容 |
|---|---|---|
| `panel.open` | 打开面板处（`client.js:370` 附近） | `{ active: <document.activeElement 的 tag/class 摘要>, editorFocused: bool }` |
| `panel.close` | `closePanel()` | `{ reason, active, searchComposing, editorComposing }` |
| `focus.out` | document 捕获阶段 `focusout` | `{ from, to }`，看焦点到底被谁拿走 |
| `ime.start` / `ime.end` | `bindImeTracking` | 补 `scope: 'editor' \| 'search'`（target 是否在 `[data-composer-card]` 内） |

**判定分支**：

- 若 `panel.open` 显示 `editorFocused: true` 且之后出现 `ime.start{scope:'search'}` → 推断成立，按第 4 节改。
- 若打开面板时编辑器焦点本来就没丢，且 `ime.start{scope:'editor'}` 后仍被打断 → 根因不在搜索框，**停手，退回诊断**。此时优先怀疑 Lexical 在 `compositionend` 之后仍锁着 IME 状态，改查方向：flush 延时是否太短、`insertText` 触发后 Lexical 是否重置了组合态。
- 证据对不上就把日志原文贴回来，不要盲改第三次。

## 4. 阶段 1 · 改法

只改 `lib/client.js`。不动数据模型、不动 `insertText` 契约、不动宿主半边（`lib/index.js`、`lib/store.js`）。

1. **打开面板不再抢焦点**：删掉 `client.js:512-524` 的自动 `search.focus()`。焦点保持原样（「颜」按钮的 mousedown 已 `preventDefault`，编辑器焦点不会丢）。
2. **搜索框改为主动进入**：点它才聚焦；面板打开且焦点不在输入类元素时，按 `/` 聚焦搜索框并 `preventDefault`。面板标题旁加灰字提示「按 / 搜索」。
3. **拆分两个组字状态**：`bindImeTracking()` 按 target 维护 `ime.editorComposing`（target 在 `[data-composer-card]` 内）与 `ime.searchComposing`。`commitInsert` 只看 `editorComposing`。
4. **搜索框组字时拒绝点选**：`onInsert` 开头判断 `ime.searchComposing` → `setState({ toast: '先把拼音上屏，再点颜文字' })` + `log('warn','insert.blocked',{reason:'search-composing'})` + `return`。宁可这次点击作废，也不静默丢字。
5. **deferred 分支不抢焦点**：`onInsert` 里 `setTimeout(() => focusComposer(), 0)`（`client.js:551`）只在 `result === 'ok'` 时执行；`deferred` 交给 flush。
6. **`doInsert` 少抢一次焦点**：只有当 `document.activeElement` 不在 `[data-composer-card]` 内时才 `focusComposer()`。
7. **flush 延时改稳**：`compositionend` 后的 `setTimeout(..., 60)` 改成 `requestAnimationFrame` 双帧后再插入，给 Lexical 提交组字文本的时间；保留 `ime.flush {count}` 日志。

## 5. 阶段 2 · 测试与判定

改完在面板里各走一遍，用 `window.__kaomoji.log()` 取日志：

| 路径 | 操作 | 通过标准 | 期望日志序列 |
|---|---|---|---|
| A · 编辑器组字 | 点「颜」开面板 → 点编辑器空白（面板关）→ 打 `nihao` 组字 → 点「颜」→ 点一条颜文字 → 继续把拼音打完 | 拼音完整上屏、颜文字落在拼音**之后** | `ime.start{scope:'editor'}` → `insert.deferred-ime` → `ime.end` → `ime.flush` → `insert.ok` |
| B · 搜索框组字 | 开面板 → 点搜索框 → 打 `nihao` 不选词 → 点一条颜文字 | 出现 toast「先把拼音上屏，再点颜文字」，搜索框里的拼音**不被吞掉** | `insert.blocked{reason:'search-composing'}`，且**没有** `insert.deferred-ime` |
| C · 回归 | 连续插 5 条；草稿已有文字时在中间插入；Esc 关闭；点面板外关闭；查 `recent` 落盘 | 与改动前行为一致，每条插入都有 `insert.ok` + `write.ok` | 不得出现 `insert.rejected` / `insert.throw` |

C 里「草稿中间插入不覆盖」是重点：改了焦点逻辑后 `draftRev` 更容易过期，必须确认没有 `insert.rejected`。

## 6. 回滚

- 改前把 `lib/client.js` 备份成 `lib/client.js.bak-20261027`。
- 改坏了把备份复制回去，HMR 500ms 轮询会在 1 秒内自动生效，**不用刷新、不用重启**。
- 整个插件要撤：`D:\deepseek\deepsleep\resources\runtime\cli\bin\dsh.cmd plugin --profile desktop remove dsh-kaomoji`，再从 `~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles` 删掉 `dsh-kaomoji`，重启应用。数据目录保留。

## 7. 复核方要的三条硬证据

交回来时请一并贴出，缺任何一条都按「未完成」处理：

1. `window.__kaomoji.log()` 的完整输出（阶段 0 取证那次 + 改完路径 A/B 各一次）
2. 路径 A、B、C 的实测结果（通过/不通过，不通过贴现象）
3. 回归项里 `insert.rejected` 与 `insert.throw` 的出现次数 —— 必须为 0
