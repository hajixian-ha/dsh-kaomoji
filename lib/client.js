// dsh-kaomoji · 客户端
// 两块 UI：
//   1) conversation.input.left   → 「颜」按钮（点开/收起面板，不碰插入）
//   2) conversation.input.overlay → 分类网格面板（portal 到 body，fixed 定位，避免被裁切）
// 插入唯一入口 insertKaomoji()：captureInsertion() → insertText(text, span)，失败不重试、给可见提示。

window.__ModuleLoader__.load({
  id: 'dsh-kaomoji',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } = React

    const API = '/dsh-kaomoji/api'
    const PREFIX = '[kaomoji]'
    const SEARCH_LIMIT = 200
    const MAX_RECENT = 20
    const STYLE_ID = 'dsh-kaomoji/styles'

    // ---------------------------------------------------------------- 日志
    const LOG_MAX = 200
    const logBuffer = []

    function detailText(detail) {
      if (detail === undefined) return ''
      if (typeof detail === 'string') return detail
      try {
        return JSON.stringify(detail)
      } catch {
        return String(detail)
      }
    }

    function log(level, event, detail) {
      const entry = { at: new Date().toISOString(), level, event, detail: detailText(detail) }
      logBuffer.push(entry)
      if (logBuffer.length > LOG_MAX) logBuffer.shift()
      const line = `${PREFIX} ${event}${entry.detail ? ` ${entry.detail}` : ''}`
      if (level === 'error' || level === 'warn') console.warn(line)
      else console.log(line)
    }

    window.__kaomoji = {
      log() {
        for (const entry of logBuffer) console.log(`${entry.at} ${entry.level} ${entry.event} ${entry.detail}`)
        return logBuffer.slice()
      },
      state() {
        return { ...snapshot }
      },
    }

    // ---------------------------------------------------------------- 外部 store
    const initialState = {
      open: false,
      sessionId: null,
      anchor: null,
      status: 'idle', // idle | loading | ready | error
      error: null,
      data: null, // { categories:[{id,name,items}], recent:[] }
      activeCategory: null,
      query: '',
      toast: null,
      saving: false,
    }

    let snapshot = initialState
    const listeners = new Set()

    function getState() {
      return snapshot
    }

    function emit() {
      for (const listener of listeners) {
        try {
          listener()
        } catch (error) {
          log('error', 'store.listener-throw', error && error.message)
        }
      }
    }

    function setState(patch) {
      snapshot = { ...snapshot, ...patch }
      emit()
    }

    function subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }

    function useKaomojiState() {
      return useSyncExternalStore(subscribe, getState, getState)
    }

    // ---------------------------------------------------------------- 数据
    async function loadData(force) {
      if (!force && snapshot.data) return
      setState({ status: 'loading', error: null })
      try {
        const res = await fetch(`${API}/data`, { headers: { accept: 'application/json' } })
        let body = null
        try {
          body = await res.json()
        } catch (error) {
          body = null
        }
        if (!res.ok || !body || body.ok !== true) {
          log('error', 'data.load-failed', { status: res.status })
          setState({ status: 'error', error: `加载失败（HTTP ${res.status}）` })
          return
        }
        const categories = Array.isArray(body.categories) ? body.categories : []
        const recent = Array.isArray(body.recent) ? body.recent : []
        log('info', 'data.loaded', { categories: categories.length, source: body.source })
        const active = snapshot.activeCategory
        setState({
          status: 'ready',
          error: null,
          data: { categories, recent },
          activeCategory: active && categories.some((c) => c.id === active) ? active : categories[0]?.id ?? null,
        })
      } catch (error) {
        log('error', 'data.load-throw', error && error.message)
        setState({ status: 'error', error: '加载失败（网络错误，检查 dsh-kaomoji 服务是否在跑）' })
      }
    }

    let saveTimer = null

    async function saveData(data) {
      setState({ saving: true })
      try {
        const res = await fetch(`${API}/data`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ categories: data.categories, recent: data.recent }),
        })
        let body = null
        try {
          body = await res.json()
        } catch (error) {
          body = null
        }
        if (!res.ok || !body || body.ok !== true) {
          log('error', 'data.save-failed', { status: res.status, detail: body && body.detail })
          setState({ saving: false, toast: '最近使用没保存成功（不影响插入）' })
          return false
        }
        log('info', 'data.saved', { bytes: body.bytes })
        return true
      } catch (error) {
        log('error', 'data.save-throw', error && error.message)
        setState({ saving: false, toast: '最近使用没保存成功（不影响插入）' })
        return false
      } finally {
        setState({ saving: false })
      }
    }

    function scheduleSave() {
      if (saveTimer !== null) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = null
        if (snapshot.data) void saveData(snapshot.data)
      }, 500)
    }

    // ---------------------------------------------------------------- 插入
    function focusComposer() {
      const card = document.querySelector('[data-composer-card]')
      const target = card && (card.querySelector('[contenteditable="true"]') || card.querySelector('textarea'))
      if (!target) {
        log('warn', 'focus.target-missing')
        return false
      }
      try {
        target.focus({ preventScroll: true })
      } catch {
        try {
          target.focus()
        } catch {
          /* 忽略：焦点回不去不影响已插入的内容 */
        }
      }
      return true
    }

    function insertKaomoji(inputActions, text) {
      if (!inputActions || typeof inputActions.captureInsertion !== 'function' || typeof inputActions.insertText !== 'function') {
        log('error', 'insert.no-input-actions')
        return false
      }
      let span = null
      try {
        span = inputActions.captureInsertion()
      } catch (error) {
        log('error', 'insert.throw', { stage: 'capture', error: error && error.message })
        return false
      }
      if (!span || typeof span !== 'object' || typeof span.draftRev !== 'number') {
        log('warn', 'insert.no-span', { span })
        return false
      }
      let ok = false
      try {
        ok = inputActions.insertText(text, span) === true
      } catch (error) {
        log('error', 'insert.throw', { stage: 'insert', error: error && error.message })
        return false
      }
      if (!ok) log('warn', 'insert.rejected', { text })
      else log('info', 'insert.ok', { chars: Array.from(text).length })
      return ok
    }

    function closePanel(reason) {
      if (!snapshot.open) return
      setState({ open: false, anchor: null, toast: null, query: '' })
      log('info', 'panel.close', {
        reason,
        active: activeSummary(),
        searchComposing: ime.searchComposing,
        editorComposing: ime.editorComposing,
      })
    }

    // ---------------------------------------------------------------- 输入法保护
    // 中文输入法还在组字（拼音没上屏）时插字，会把正在输入的拼音顶掉。
    // 关键：编辑器（[data-composer-card]）和面板搜索框各自有独立的组字状态，
    // 不能混成一个——混了就会保护错对象。
    const ime = { editorComposing: false, searchComposing: false, bound: false, pending: [] }
    let lastInputActions = null

    function activeSummary() {
      if (typeof document === 'undefined') return 'none'
      const el = document.activeElement
      if (!el) return 'none'
      const tag = (el.tagName || '?').toLowerCase()
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean)[0] : ''
      return cls ? `${tag}.${cls}` : tag
    }

    /** 当前焦点是否在输入框卡片内。 */
    function focusInComposer() {
      const el = typeof document === 'undefined' ? null : document.activeElement
      return !!(el && typeof el.closest === 'function' && el.closest('[data-composer-card]'))
    }

    /** 组字来源：编辑器 / 面板搜索框 / 其它。 */
    function imeScope(target) {
      if (typeof Element === 'undefined' || !(target instanceof Element)) return 'other'
      if (target.closest('[data-composer-card]')) return 'editor'
      if (target.closest('.kmj-panel')) return 'search'
      return 'other'
    }

    function flushPending() {
      const queued = ime.pending.splice(0, ime.pending.length)
      if (queued.length === 0) return
      log('info', 'ime.flush', { count: queued.length })
      const raf =
        typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame
          : (callback) => setTimeout(callback, 16)
      // 两帧：给 Lexical 把组字结果提交进 draft 的时间，再按真实光标插。
      raf(() =>
        raf(() => {
          for (const text of queued) doInsert(text)
        }),
      )
    }

    function bindImeTracking() {
      if (ime.bound || typeof document === 'undefined') return
      ime.bound = true
      document.addEventListener(
        'compositionstart',
        (event) => {
          const scope = imeScope(event.target)
          if (scope === 'editor') ime.editorComposing = true
          else if (scope === 'search') ime.searchComposing = true
          log('info', 'ime.start', { scope })
        },
        true,
      )
      document.addEventListener(
        'compositionend',
        (event) => {
          const scope = imeScope(event.target)
          if (scope === 'editor') ime.editorComposing = false
          else if (scope === 'search') ime.searchComposing = false
          log('info', 'ime.end', { scope, pending: ime.pending.length })
          if (scope === 'editor' && ime.pending.length > 0) flushPending()
        },
        true,
      )
      document.addEventListener(
        'focusout',
        (event) => {
          // 只记输入框 / 面板之间的焦点转移，别让无关日志把环形缓冲冲掉
          const scope = imeScope(event.target)
          if (scope === 'other') return
          log('info', 'focus.out', { from: activeSummary(), scope })
          setTimeout(() => log('info', 'focus.in', { to: activeSummary() }), 0)
        },
        true,
      )
      log('info', 'ime.bound')
    }

    function rememberInputActions(actions) {
      if (actions && typeof actions.insertText === 'function') lastInputActions = actions
    }

    /** 真正落一次插入：焦点不在输入框里才抢 → 插入 → 记最近使用。 */
    function doInsert(text) {
      if (!focusInComposer()) focusComposer()
      const ok = insertKaomoji(lastInputActions, text)
      if (!ok) {
        setState({ toast: '插入失败，点一下输入框再试' })
        return false
      }
      if (snapshot.data) {
        const recent = [text, ...snapshot.data.recent.filter((entry) => entry !== text)].slice(0, MAX_RECENT)
        setState({ data: { ...snapshot.data, recent } })
        scheduleSave()
      }
      return true
    }

    /** 'ok' | 'deferred'（编辑器组字中，已排队）| 'failed' */
    function commitInsert(text) {
      if (ime.editorComposing) {
        ime.pending.push(text)
        log('info', 'insert.deferred-ime', { chars: Array.from(text).length, queued: ime.pending.length })
        return 'deferred'
      }
      return doInsert(text) ? 'ok' : 'failed'
    }

    // ---------------------------------------------------------------- 样式
    const CSS = `
.kmj-trigger{display:inline-flex;align-items:center;justify-content:center;height:26px;min-width:26px;padding:0 6px;
  border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;
  color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1;cursor:pointer}
.kmj-trigger:hover{background:var(--dsw-alias-fill-l2);color:var(--dsw-alias-label-primary)}
.kmj-trigger[data-open="true"]{background:var(--dsw-alias-fill-l1);color:var(--dsw-alias-label-primary)}
.kmj-panel{position:fixed;z-index:60;display:flex;flex-direction:column;gap:8px;padding:10px;
  border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-l1,#1c1c1f));
  color:var(--dsw-alias-label-primary);box-shadow:0 12px 32px rgba(0,0,0,.24);font-size:13px;line-height:1.4}
.kmj-head{display:flex;align-items:center;gap:8px}
.kmj-title{font-weight:600;flex:none;color:var(--dsw-alias-label-primary)}
.kmj-hint{flex:none;font-size:11px;color:var(--dsw-alias-label-quaternary)}
.kmj-search{flex:1 1 auto;min-width:0;height:26px;padding:0 8px;border-radius:8px;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-l1,transparent);
  color:var(--dsw-alias-label-primary);font-size:13px;outline:none}
.kmj-search:focus{border-color:var(--dsw-alias-brand-primary)}
.kmj-icon{height:26px;min-width:26px;padding:0 6px;border:1px solid transparent;border-radius:8px;
  background:transparent;color:var(--dsw-alias-label-tertiary);font-size:13px;cursor:pointer}
.kmj-icon:hover{background:var(--dsw-alias-fill-l2);color:var(--dsw-alias-label-primary)}
.kmj-tabs{display:flex;flex-wrap:wrap;gap:4px}
.kmj-tab{height:24px;padding:0 8px;border:1px solid transparent;border-radius:6px;background:transparent;
  color:var(--dsw-alias-label-tertiary);font-size:12px;cursor:pointer}
.kmj-tab:hover{background:var(--dsw-alias-fill-l2);color:var(--dsw-alias-label-secondary)}
.kmj-tab[data-active="true"]{background:var(--dsw-alias-fill-l1);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.kmj-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:4px;
  overflow:auto;max-height:320px;padding:2px}
.kmj-item{display:block;width:100%;padding:6px 4px;border:1px solid transparent;border-radius:6px;background:transparent;
  color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;
  text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.kmj-item:hover{background:var(--dsw-alias-fill-l2);border-color:var(--dsw-alias-border-l2)}
.kmj-item:active{background:var(--dsw-alias-fill-l1)}
.kmj-item:focus-visible{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.kmj-note{padding:6px 8px;border-radius:8px;background:var(--dsw-alias-fill-l1);
  color:var(--dsw-alias-label-secondary);font-size:12px}
.kmj-note[data-kind="error"]{color:var(--dsw-alias-label-error,var(--dsw-alias-state-error-primary))}
.kmj-empty{padding:16px 8px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:12px}
.kmj-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;
  color:var(--dsw-alias-label-quaternary,var(--dsw-alias-label-tertiary));font-size:11px}
.kmj-toast{position:fixed;z-index:61;padding:6px 10px;border-radius:8px;background:var(--dsw-alias-fill-l2);
  color:var(--dsw-alias-label-primary);font-size:12px;box-shadow:0 6px 16px rgba(0,0,0,.2)}
`

    function ensureStyles() {
      if (typeof document === 'undefined') return
      if (document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS
      document.head.appendChild(style)
    }

    // ---------------------------------------------------------------- 触发器
    function KaomojiTrigger(props) {
      const state = useKaomojiState()
      const ref = useRef(null)
      const sessionId = props && props.sessionId
      const active = state.open && state.sessionId === sessionId
      const available = !!(props && props.inputActions && typeof props.inputActions.insertText === 'function')

      rememberInputActions(props && props.inputActions)
      useEffect(() => {
        bindImeTracking()
      }, [])

      const onClick = useCallback(
        (event) => {
          event.preventDefault()
          event.stopPropagation()
          if (state.open && state.sessionId === sessionId) {
            closePanel('toggle')
            return
          }
          const node = ref.current
          const rect = node && node.getBoundingClientRect ? node.getBoundingClientRect() : null
          log('info', 'panel.open', { sessionId, available, active: activeSummary(), editorFocused: focusInComposer() })
          if (!available) log('warn', 'input-actions.missing', { slot: 'conversation.input.left' })
          setState({
            open: true,
            sessionId,
            anchor: rect ? { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width } : null,
            toast: null,
            query: '',
          })
          if (!snapshot.data) void loadData(false)
          else setState({ activeCategory: snapshot.activeCategory || snapshot.data.categories[0]?.id || null })
        },
        [available, sessionId, state.open, state.sessionId],
      )

      return h(
        'button',
        {
          ref,
          type: 'button',
          className: 'kmj-trigger',
          'data-kaomoji-trigger': 'true',
          'data-open': active ? 'true' : 'false',
          'aria-label': '颜文字面板',
          'aria-expanded': active ? 'true' : 'false',
          title: '颜文字',
          // 阻止默认按下行为：保住输入框焦点与光标位置
          onMouseDown: (event) => {
            event.preventDefault()
            event.stopPropagation()
          },
          onClick,
        },
        '颜',
      )
    }

    // ---------------------------------------------------------------- 面板
    function panelStyle(anchor) {
      const width = 360
      const viewportWidth = typeof window === 'undefined' ? 1024 : window.innerWidth
      const viewportHeight = typeof window === 'undefined' ? 768 : window.innerHeight
      const maxWidth = Math.max(240, viewportWidth - 16)
      const finalWidth = Math.min(width, maxWidth)
      let left = 16
      let bottom = 120
      if (anchor) {
        left = Math.min(Math.max(8, anchor.left), Math.max(8, viewportWidth - finalWidth - 8))
        bottom = Math.max(8, viewportHeight - anchor.top + 8)
      }
      return {
        left: `${left}px`,
        bottom: `${bottom}px`,
        width: `${finalWidth}px`,
      }
    }

    function categoryMatches(category, query) {
      if (!category) return false
      const name = String(category.name || '').toLowerCase()
      const id = String(category.id || '').toLowerCase()
      if (name.includes(query) || id.includes(query)) return true
      const keywords = Array.isArray(category.keywords) ? category.keywords : []
      return keywords.some((word) => String(word).toLowerCase().includes(query))
    }

    function buildVisibleItems(data, activeCategory, query, recent) {
      if (!data) return { mode: 'none', items: [] }
      const q = query.trim().toLowerCase()
      if (q) {
        // 三档排序：符号前缀 > 符号包含 > 分类名命中（分类名命中就整类给出来）
        const prefix = []
        const contains = []
        const fromCategory = []
        for (const category of data.categories) {
          const hitCategory = categoryMatches(category, q)
          for (const item of category.items) {
            const text = item.text.toLowerCase()
            if (text.startsWith(q)) prefix.push({ ...item, categoryId: category.id })
            else if (text.includes(q)) contains.push({ ...item, categoryId: category.id })
            else if (hitCategory) fromCategory.push({ ...item, categoryId: category.id })
          }
        }
        return { mode: 'search', items: [...prefix, ...contains, ...fromCategory].slice(0, SEARCH_LIMIT) }
      }
      if (activeCategory === '__recent__') {
        return { mode: 'recent', items: recent.map((text, index) => ({ id: `recent-${index}`, text })) }
      }
      const category = data.categories.find((entry) => entry.id === activeCategory) || data.categories[0]
      if (!category) return { mode: 'none', items: [] }
      return { mode: 'category', items: category.items.map((item) => ({ ...item, categoryId: category.id })) }
    }

    function KaomojiPanel(props) {
      const state = useKaomojiState()
      const sessionId = props && props.sessionId
      const inputActions = props && props.inputActions
      const available = !!(inputActions && typeof inputActions.insertText === 'function')
      const panelRef = useRef(null)
      const gridRef = useRef(null)
      const searchRef = useRef(null)

      rememberInputActions(inputActions)

      const open = state.open && state.sessionId === sessionId

      useEffect(() => {
        if (!open) return undefined
        const onKeyDown = (event) => {
          // 「/」聚焦搜索框：输入法组字中的斜杠不算（那是拼音的一部分）
          if (
            event.key === '/' &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            !event.isComposing &&
            !ime.editorComposing
          ) {
            const el = document.activeElement
            const inputLike = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
            if (!inputLike) {
              event.preventDefault()
              event.stopPropagation()
              if (searchRef.current) searchRef.current.focus()
              return
            }
          }
          if (event.key === 'Escape') {
            event.stopPropagation()
            closePanel('escape')
            focusComposer()
            return
          }
          const grid = gridRef.current
          if (!grid) return
          const items = Array.from(grid.querySelectorAll('.kmj-item'))
          if (items.length === 0) return
          const current = items.indexOf(document.activeElement)
          if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
            if (current < 0 && document.activeElement !== searchRef.current) return
            event.preventDefault()
            const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown'
            const next = current < 0 ? 0 : (current + (forward ? 1 : -1) + items.length) % items.length
            items[next].focus()
          }
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [open])

      useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (!(target instanceof Node)) return
          if (panelRef.current && panelRef.current.contains(target)) return
          if (target instanceof Element && target.closest('[data-kaomoji-trigger]')) return
          closePanel('outside')
        }
        document.addEventListener('mousedown', onPointerDown, true)
        return () => document.removeEventListener('mousedown', onPointerDown, true)
      }, [open])

      useEffect(() => {
        if (!open || !available) return
        if (state.status === 'ready') log('info', 'panel.ready', { items: state.data ? state.data.categories.length : 0 })
      }, [open, available, state.status])

      // 打开面板不再抢焦点：焦点留在输入框里，正在组的拼音才不会被中断。
      // 要搜索就按 / 或直接点搜索框（见下方 keydown 与搜索框自身）。

      const visible = useMemo(
        () =>
          buildVisibleItems(
            state.data,
            state.activeCategory,
            state.query,
            (state.data && state.data.recent) || [],
          ),
        [state.data, state.activeCategory, state.query],
      )

      if (!open) return null

      const onInsert = (text) => {
        if (!available) {
          log('warn', 'insert.blocked', { reason: 'no-input-actions' })
          setState({ toast: '没拿到输入框接口，暂时插不进去' })
          return
        }
        // 搜索框里正组着拼音：这一下点击作废，也不许静默丢字
        if (ime.searchComposing) {
          log('warn', 'insert.blocked', { reason: 'search-composing' })
          setState({ toast: '先把拼音上屏，再点颜文字' })
          return
        }
        const result = commitInsert(text)
        if (result === 'failed') {
          setState({ toast: '插入失败，点一下输入框再试' })
          return
        }
        closePanel(result === 'deferred' ? 'insert-deferred' : 'insert')
        // deferred 交给 flush 自己处理焦点，这里不再抢
        if (result === 'ok') setTimeout(() => focusComposer(), 0)
      }

      const tabs = []
      if (state.data) {
        if (state.data.recent.length > 0) {
          tabs.push(
            h(
              'button',
              {
                key: '__recent__',
                type: 'button',
                className: 'kmj-tab',
                'data-active': state.activeCategory === '__recent__' ? 'true' : 'false',
                onClick: () => setState({ activeCategory: '__recent__', query: '' }),
              },
              `最近 ${state.data.recent.length}`,
            ),
          )
        }
        for (const category of state.data.categories) {
          tabs.push(
            h(
              'button',
              {
                key: category.id,
                type: 'button',
                className: 'kmj-tab',
                'data-active': state.activeCategory === category.id ? 'true' : 'false',
                onClick: () => setState({ activeCategory: category.id, query: '' }),
              },
              category.name,
            ),
          )
        }
      }

      let body = null
      if (!available) {
        body = h('div', { className: 'kmj-note', 'data-kind': 'error' }, '没拿到输入框接口（inputActions 缺失），插入暂不可用。可先刷新页面重试。')
      } else if (state.status === 'loading' || state.status === 'idle') {
        body = h('div', { className: 'kmj-empty' }, '加载中…')
      } else if (state.status === 'error') {
        body = h(
          'div',
          { className: 'kmj-note', 'data-kind': 'error' },
          `${state.error}`,
          h(
            'button',
            {
              type: 'button',
              className: 'kmj-icon',
              style: { marginLeft: '6px' },
              onClick: () => void loadData(true),
            },
            '重试',
          ),
        )
      } else if (visible.items.length === 0) {
        body = h('div', { className: 'kmj-empty' }, state.query ? '没有匹配的符号，换个词试试（分类名也行）' : '这个分类还是空的')
      } else {
        body = h(
          'div',
          { className: 'kmj-grid', ref: gridRef, role: 'grid' },
          visible.items.map((item) =>
            h(
              'button',
              {
                key: item.id,
                type: 'button',
                className: 'kmj-item',
                role: 'gridcell',
                title: item.text,
                onClick: () => onInsert(item.text),
              },
              item.text,
            ),
          ),
        )
      }

      const content = h(
        'div',
        {
          ref: panelRef,
          className: 'kmj-panel',
          style: panelStyle(state.anchor),
          role: 'dialog',
          'aria-label': '颜文字面板',
          // 关键：面板里除搜索框以外的任何地方按下鼠标都不许抢焦点，
          // 否则输入框失焦 → 中文输入法正在组的拼音被顶掉。
          onMouseDown: (event) => {
            event.stopPropagation()
            const target = event.target
            const tag = target && target.tagName
            if (tag === 'INPUT' || tag === 'TEXTAREA' || (target && target.isContentEditable)) return
            event.preventDefault()
          },
          onClick: (event) => event.stopPropagation(),
        },
        h(
          'div',
          { className: 'kmj-head' },
          h('span', { className: 'kmj-title' }, '颜文字'),
          h('span', { className: 'kmj-hint' }, '按 / 搜索'),
          h('input', {
            ref: searchRef,
            className: 'kmj-search',
            type: 'text',
            placeholder: '搜符号或分类，比如 爱心、^▽^',
            value: state.query,
            spellCheck: false,
            onMouseDown: (event) => event.stopPropagation(),
            onChange: (event) => setState({ query: event.target.value }),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && visible.items.length > 0) {
                event.preventDefault()
                onInsert(visible.items[0].text)
              }
            },
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'kmj-icon',
              title: '重新加载数据',
              onClick: () => void loadData(true),
            },
            '⟳',
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'kmj-icon',
              title: '关闭（Esc）',
              onClick: () => {
                closePanel('button')
                focusComposer()
              },
            },
            '✕',
          ),
        ),
        tabs.length > 0 ? h('div', { className: 'kmj-tabs' }, tabs) : null,
        body,
        h(
          'div',
          { className: 'kmj-foot' },
          h('span', null, visible.mode === 'search' ? `搜索命中 ${visible.items.length}${visible.items.length >= SEARCH_LIMIT ? '+' : ''}` : `${visible.items.length} 条`),
          h('span', null, state.saving ? '保存中…' : 'Esc 关闭'),
        ),
        state.toast ? h('div', { className: 'kmj-toast', style: { left: '50%', bottom: '12px', transform: 'translateX(-50%)' } }, state.toast) : null,
      )

      return ReactDOM.createPortal(content, document.body)
    }

    // ---------------------------------------------------------------- 插件装配
    function apply(ctx) {
      ensureStyles()
      log('info', 'apply', { hasSlotService: !!ctx.get })
      let slots = null
      try {
        slots = ctx.get('slots')
      } catch (error) {
        log('error', 'slots.get-throw', error && error.message)
      }
      if (!slots) {
        log('error', 'slots.missing', { hint: '插槽服务未就绪，按钮不会出现' })
        return
      }
      const disposers = []
      try {
        disposers.push(
          slots.inject('conversation.input.left', () =>
            slots.register(
              {
                name: 'conversation.input.left',
                id: 'dsh-kaomoji.trigger',
                order: 30,
                label: '颜文字',
              },
              KaomojiTrigger,
            ),
          ),
        )
        disposers.push(
          slots.inject('conversation.input.overlay', () =>
            slots.register(
              {
                name: 'conversation.input.overlay',
                id: 'dsh-kaomoji.panel',
                order: 30,
                label: '颜文字面板',
              },
              KaomojiPanel,
            ),
          ),
        )
        log('info', 'slots.registered', { count: disposers.length })
      } catch (error) {
        log('error', 'slots.register-throw', error && error.message)
      }
      return () => {
        for (const dispose of disposers) {
          try {
            if (typeof dispose === 'function') dispose()
          } catch (error) {
            log('warn', 'slots.dispose-throw', error && error.message)
          }
        }
        log('info', 'dispose', {})
      }
    }

    exports.inject = ['slots']
    exports.apply = apply
    return module.exports
  },
})
