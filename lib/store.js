// dsh-kaomoji · 数据层
// 职责：定位数据目录、校验数据结构、原子写、坏文件回退、日志（stdout + 文件轮转）。
// 零依赖，只用 node 内置模块；纯逻辑部分导出以便单元测试。

import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

export const LIMITS = Object.freeze({
  entryChars: 40, // 单条颜文字最大字符数（按 Unicode 码点算）
  items: 2000, // 全部条目上限
  categories: 40, // 分类上限
  recent: 20, // 最近使用上限
  nameChars: 40, // 分类名最大字符数
  logBytes: 512 * 1024, // 日志轮转阈值
})

const CORRUPT_INDEX = 'kaomoji.json.corrupt-'

/** DSH_HOME：环境变量优先，回退到 ~/.dsh（与宿主其它插件一致）。 */
export function resolveDshHome(env = process.env) {
  const fromEnv = env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv
  return path.join(os.homedir(), '.dsh')
}

export function resolveDataDir(env = process.env) {
  return path.join(resolveDshHome(env), 'storages', 'dsh-kaomoji')
}

function countChars(text) {
  return Array.from(text).length
}

/**
 * 校验 + 归一化整份数据。非法时返回 { ok:false, detail }，绝不抛异常。
 * 归一化只补缺省字段、去首尾空白，不改写用户文本内容。
 */
export function validateData(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, detail: 'payload must be a JSON object' }
  }
  const rawCategories = input.categories
  if (!Array.isArray(rawCategories)) {
    return { ok: false, detail: 'categories must be an array' }
  }
  if (rawCategories.length > LIMITS.categories) {
    return { ok: false, detail: `too many categories (max ${LIMITS.categories})` }
  }

  const seenCategoryIds = new Set()
  const seenItemIds = new Set()
  let itemCount = 0
  const categories = []

  for (let ci = 0; ci < rawCategories.length; ci += 1) {
    const category = rawCategories[ci]
    if (category === null || typeof category !== 'object' || Array.isArray(category)) {
      return { ok: false, detail: `categories[${ci}] must be an object` }
    }
    const id = typeof category.id === 'string' ? category.id.trim() : ''
    if (id === '') return { ok: false, detail: `categories[${ci}].id must be a non-empty string` }
    if (seenCategoryIds.has(id)) return { ok: false, detail: `duplicate category id: ${id}` }
    seenCategoryIds.add(id)

    const name = typeof category.name === 'string' ? category.name.trim() : ''
    if (name === '') return { ok: false, detail: `categories[${ci}].name must be a non-empty string` }
    if (countChars(name) > LIMITS.nameChars) {
      return { ok: false, detail: `categories[${ci}].name too long (max ${LIMITS.nameChars})` }
    }

    if (!Array.isArray(category.items)) {
      return { ok: false, detail: `categories[${ci}].items must be an array` }
    }

    const items = []
    for (let ii = 0; ii < category.items.length; ii += 1) {
      const item = category.items[ii]
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        return { ok: false, detail: `categories[${ci}].items[${ii}] must be an object` }
      }
      const text = typeof item.text === 'string' ? item.text : ''
      if (text.trim() === '') {
        return { ok: false, detail: `categories[${ci}].items[${ii}].text must be a non-empty string` }
      }
      if (countChars(text) > LIMITS.entryChars) {
        return {
          ok: false,
          detail: `categories[${ci}].items[${ii}].text too long (max ${LIMITS.entryChars} chars)`,
        }
      }
      if (text.includes('\u0000')) {
        return { ok: false, detail: `categories[${ci}].items[${ii}].text contains NUL` }
      }
      const itemId = typeof item.id === 'string' ? item.id.trim() : ''
      if (itemId === '') {
        return { ok: false, detail: `categories[${ci}].items[${ii}].id must be a non-empty string` }
      }
      if (seenItemIds.has(itemId)) return { ok: false, detail: `duplicate item id: ${itemId}` }
      seenItemIds.add(itemId)
      items.push({ id: itemId, text })
    }

    itemCount += items.length
    if (itemCount > LIMITS.items) {
      return { ok: false, detail: `too many items (max ${LIMITS.items})` }
    }
    categories.push({ id, name, items })
  }

  const rawRecent = input.recent === undefined ? [] : input.recent
  if (!Array.isArray(rawRecent)) return { ok: false, detail: 'recent must be an array' }
  if (rawRecent.length > LIMITS.recent) {
    return { ok: false, detail: `too many recent entries (max ${LIMITS.recent})` }
  }
  const recent = []
  for (let ri = 0; ri < rawRecent.length; ri += 1) {
    const text = rawRecent[ri]
    if (typeof text !== 'string' || text.trim() === '') {
      return { ok: false, detail: `recent[${ri}] must be a non-empty string` }
    }
    if (countChars(text) > LIMITS.entryChars) {
      return { ok: false, detail: `recent[${ri}] too long (max ${LIMITS.entryChars} chars)` }
    }
    if (text.includes('\u0000')) return { ok: false, detail: `recent[${ri}] contains NUL` }
    recent.push(text)
  }

  return { ok: true, value: { version: 1, categories, recent } }
}

/** 格式化时间戳为本地 ISO（带时区偏移），用于日志行首。 */
export function stamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  )
}

/**
 * 日志：stdout + 文件双写，> 512KB 轮转成 kaomoji.log.1（只保留一份）。
 * 写入串行排队，避免并发 append 交错；日志失败只 warn 不抛。
 */
export function createLogger(logPath) {
  let chain = Promise.resolve()
  let warned = false

  async function rotateIfNeeded() {
    if (!logPath) return
    try {
      const info = await fs.stat(logPath)
      if (info.size <= LIMITS.logBytes) return
      const rotated = `${logPath}.1`
      await fs.rm(rotated, { force: true })
      await fs.rename(logPath, rotated)
    } catch {
      /* 文件不存在等情况忽略 */
    }
  }

  function format(level, event, fields) {
    const extra = fields && typeof fields === 'object' ? fields : {}
    const pairs = Object.keys(extra)
      .map((key) => {
        const value = extra[key]
        const text = typeof value === 'string' ? value : JSON.stringify(value)
        return `${key}=${text === undefined ? 'undefined' : text}`
      })
      .join(' ')
    return `${stamp()} ${level} [kaomoji] ${event}${pairs ? ` ${pairs}` : ''}`
  }

  function write(level, event, fields) {
    const line = format(level, event, fields)
    const sink = level === 'ERROR' || level === 'WARN' ? console.warn : console.log
    sink(line)
    if (!logPath) return Promise.resolve()
    chain = chain
      .then(async () => {
        await rotateIfNeeded()
        await fs.appendFile(logPath, `${line}\n`, 'utf8')
      })
      .catch((error) => {
        if (!warned) {
          warned = true
          console.warn(`${stamp()} WARN [kaomoji] log.write-failed reason=${error && error.message}`)
        }
      })
    return chain
  }

  return {
    info: (event, fields) => write('INFO', event, fields),
    warn: (event, fields) => write('WARN', event, fields),
    error: (event, fields) => write('ERROR', event, fields),
    flush: () => chain,
  }
}

/**
 * 数据仓库。所有读写走同一条 Promise 队列，保证 POST 之间串行、不会写出半截 JSON。
 */
export function createKaomojiStore({ dataDir, defaultsPath, logger, now = () => new Date() }) {
  const dataPath = path.join(dataDir, 'kaomoji.json')
  const bakPath = path.join(dataDir, 'kaomoji.json.bak')
  const tmpPrefix = 'kaomoji.json.tmp-'
  const logPath = path.join(dataDir, 'kaomoji.log')

  let queue = Promise.resolve()
  let cache = null // { data, source, updatedAt }
  let initialized = false

  const log = logger || createLogger(logPath)

  function enqueue(task) {
    const run = queue.then(task, task)
    // 保证队列不会因为单次失败而中断
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async function readDefaults() {
    const raw = await fs.readFile(defaultsPath, 'utf8')
    const parsed = JSON.parse(raw)
    const checked = validateData(parsed)
    if (!checked.ok) throw new Error(`defaults invalid: ${checked.detail}`)
    return checked.value
  }

  async function quarantineCorrupt(reason) {
    const target = path.join(dataDir, `${CORRUPT_INDEX}${Date.now()}`)
    try {
      await fs.rename(dataPath, target)
      log.warn('read.quarantined', { reason, file: target })
    } catch (error) {
      log.warn('read.quarantine-failed', { reason, error: error && error.message })
    }
  }

  async function readBackup() {
    try {
      const raw = await fs.readFile(bakPath, 'utf8')
      const parsed = JSON.parse(raw)
      const checked = validateData(parsed)
      if (!checked.ok) return null
      return checked.value
    } catch {
      return null
    }
  }

  async function atomicWrite(data) {
    await fs.mkdir(dataDir, { recursive: true })
    // 写前备份旧文件（内容损坏也备份，留给人工排查）
    try {
      await fs.copyFile(dataPath, bakPath)
    } catch (error) {
      if (error && error.code !== 'ENOENT') {
        log.warn('write.backup-failed', { error: error.message })
      }
    }
    const tmp = path.join(dataDir, `${tmpPrefix}${process.pid}-${Date.now()}`)
    const payload = `${JSON.stringify(data, null, 2)}\n`
    try {
      await fs.writeFile(tmp, payload, 'utf8')
      await fs.rename(tmp, dataPath)
    } catch (error) {
      await fs.rm(tmp, { force: true }).catch(() => {})
      throw error
    }
    return Buffer.byteLength(payload, 'utf8')
  }

  async function load() {
    await fs.mkdir(dataDir, { recursive: true })
    let raw = null
    try {
      raw = await fs.readFile(dataPath, 'utf8')
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error
    }

    if (raw === null) {
      const defaults = await readDefaults()
      const bytes = await atomicWrite(defaults)
      log.info('read.init', { file: dataPath, bytes })
      return { data: defaults, source: 'init' }
    }

    try {
      const parsed = JSON.parse(raw)
      const checked = validateData(parsed)
      if (!checked.ok) throw new Error(checked.detail)
      return { data: checked.value, source: 'file' }
    } catch (error) {
      const reason = error && error.message ? error.message : 'parse-error'
      log.warn('read.fallback', { reason, file: dataPath })
      await quarantineCorrupt(reason)
      const backup = await readBackup()
      if (backup) {
        await atomicWrite(backup)
        log.info('read.recovered-from-backup', { file: dataPath })
        return { data: backup, source: 'backup' }
      }
      const defaults = await readDefaults()
      await atomicWrite(defaults)
      log.info('read.recovered-from-defaults', { file: dataPath })
      return { data: defaults, source: 'defaults' }
    }
  }

  async function ensure() {
    if (initialized && cache) return cache
    const result = await load()
    cache = { data: result.data, source: result.source, updatedAt: now().toISOString() }
    initialized = true
    return cache
  }

  function health() {
    return (async () => {
      let bytes = null
      let writable = false
      try {
        const info = await fs.stat(dataPath)
        bytes = info.size
      } catch {
        bytes = null
      }
      try {
        await fs.access(dataDir)
        writable = true
      } catch {
        writable = false
      }
      const state = cache
      const entries = state
        ? state.data.categories.reduce((sum, category) => sum + category.items.length, 0)
        : null
      return {
        ok: true,
        dataPath,
        logPath,
        bytes,
        entries,
        writable,
        source: state ? state.source : null,
        updatedAt: state ? state.updatedAt : null,
      }
    })()
  }

  return {
    dataPath,
    logPath,
    bakPath,
    log,
    /** 读取当前数据（首次读或坏文件时按回退链初始化）。 */
    read: () => enqueue(ensure),
    /** 全量覆盖写入。校验失败时抛 KaomojiValidationError，且不落盘。 */
    write: (payload) =>
      enqueue(async () => {
        const checked = validateData(payload)
        if (!checked.ok) {
          log.warn('write.rejected', { detail: checked.detail })
          const error = new Error(checked.detail)
          error.code = 'INVALID_DATA'
          error.detail = checked.detail
          throw error
        }
        const bytes = await atomicWrite(checked.value)
        cache = { data: checked.value, source: 'write', updatedAt: now().toISOString() }
        initialized = true
        log.info('write.ok', { bytes, entries: countEntries(checked.value) })
        return { ok: true, bytes, updatedAt: cache.updatedAt }
      }),
    health: () => enqueue(health),
    /** 测试辅助：等待队列清空 */
    idle: () => queue,
    /** 测试辅助：丢弃缓存，强制下次重读磁盘 */
    reset: () => {
      initialized = false
      cache = null
    },
  }
}

export function countEntries(data) {
  return data.categories.reduce((sum, category) => sum + category.items.length, 0)
}
