// 数据层单元测试：校验、首次初始化、坏文件回退、并发写、结构 schema。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createKaomojiStore,
  createLogger,
  validateData,
  resolveDataDir,
} from '../lib/store.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULTS = path.join(HERE, '..', 'lib', 'default-kaomoji.json')

async function tempDir(name) {
  return await fs.mkdtemp(path.join(os.tmpdir(), `kaomoji-${name}-`))
}

function quietLogger(dir) {
  const logger = createLogger(path.join(dir, 'kaomoji.log'))
  return logger
}

function makeStore(dir) {
  return createKaomojiStore({ dataDir: dir, defaultsPath: DEFAULTS, logger: quietLogger(dir) })
}

const sample = {
  categories: [
    { id: 'c1', name: '测试', items: [{ id: 'i1', text: '(*^▽^*)' }] },
  ],
  recent: ['(*^▽^*)'],
}

test('validateData 接受合法数据并归一化 recent', () => {
  const result = validateData(sample)
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.recent, ['(*^▽^*)'])
})

test('validateData 拒绝非法数据且不落盘', async () => {
  const dir = await tempDir('invalid')
  const store = makeStore(dir)
  const cases = [
    null,
    [],
    { categories: 'nope' },
    { categories: [{ id: '', name: 'x', items: [] }] },
    { categories: [{ id: 'a', name: 'x', items: [{ id: 'i', text: 'x'.repeat(41) }] }] },
    { categories: [{ id: 'a', name: 'x', items: [{ id: 'i', text: 'ok\u0000bad' }] }] },
    { categories: Array.from({ length: 41 }, (_, i) => ({ id: `c${i}`, name: `c${i}`, items: [] })) },
  ]
  for (const payload of cases) {
    const checked = validateData(payload)
    assert.equal(checked.ok, false, `should reject: ${JSON.stringify(payload)}`)
  }
  await assert.rejects(() => store.write({ categories: [{ id: 'a', name: 'x', items: [{ id: 'i', text: '' }] }] }), (error) => error.code === 'INVALID_DATA')
  const entries = await fs.readdir(dir).catch(() => [])
  assert.equal(entries.includes('kaomoji.json'), false, 'invalid payload must not create data file')
})

test('首次读取自动用内置库初始化落盘', async () => {
  const dir = await tempDir('init')
  const store = makeStore(dir)
  const state = await store.read()
  assert.equal(state.source, 'init')
  assert.ok(state.data.categories.length >= 8)
  const raw = JSON.parse(await fs.readFile(path.join(dir, 'kaomoji.json'), 'utf8'))
  assert.ok(raw.categories.length >= 8)
  assert.ok(raw.categories.every((c) => Array.isArray(c.items)))
})

test('坏 JSON 回退到 .bak，坏文件被隔离', async () => {
  const dir = await tempDir('corrupt')
  const store = makeStore(dir)
  await store.read() // 生成初始文件
  await store.write(sample) // 生成 .bak + 合法文件
  await store.write({ ...sample, recent: ['(￣▽￣)'] }) // .bak = sample
  await fs.writeFile(path.join(dir, 'kaomoji.json'), '{{{', 'utf8')

  const reloaded = makeStore(dir)
  const state = await reloaded.read()
  assert.equal(state.source, 'backup', '应从 .bak 恢复')
  assert.deepEqual(state.data.recent, ['(*^▽^*)'])
  assert.ok(state.data.categories.length > 0)
  const files = await fs.readdir(dir)
  assert.ok(files.some((name) => name.startsWith('kaomoji.json.corrupt-')), 'corrupt file should be quarantined')
  const current = JSON.parse(await fs.readFile(path.join(dir, 'kaomoji.json'), 'utf8'))
  assert.ok(Array.isArray(current.categories))
})

test('并发两次 POST 不会写出半截 JSON', async () => {
  const dir = await tempDir('concurrent')
  const store = makeStore(dir)
  await store.read()
  const a = { categories: [{ id: 'a', name: 'A', items: [{ id: 'a1', text: 'A' }] }], recent: [] }
  const b = { categories: [{ id: 'b', name: 'B', items: [{ id: 'b1', text: 'B' }] }], recent: [] }
  await Promise.all([store.write(a), store.write(b)])
  const raw = await fs.readFile(path.join(dir, 'kaomoji.json'), 'utf8')
  const parsed = JSON.parse(raw)
  assert.ok(parsed.categories.length === 1)
  const leftovers = (await fs.readdir(dir)).filter((name) => name.startsWith('kaomoji.json.tmp-'))
  assert.deepEqual(leftovers, [])
})

test('health 返回 schema 要求的字段', async () => {
  const dir = await tempDir('health')
  const store = makeStore(dir)
  await store.read()
  const health = await store.health()
  for (const key of ['ok', 'dataPath', 'logPath', 'bytes', 'entries', 'writable']) {
    assert.ok(key in health, `health missing ${key}`)
  }
  assert.equal(health.ok, true)
  assert.ok(health.entries > 0)
  assert.equal(health.dataPath, path.join(dir, 'kaomoji.json'))
})

test('resolveDataDir 跟随 DSH_HOME', () => {
  const dir = resolveDataDir({ DSH_HOME: 'C:\\tmp\\dsh-home' })
  assert.ok(dir.endsWith(path.join('storages', 'dsh-kaomoji')))
})
