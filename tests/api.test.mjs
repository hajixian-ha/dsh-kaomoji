// 路由级测试：用假的 ctx.webServer 跑真实 handler，覆盖 GET 结构、POST 校验、非法 JSON、方法不允许、非本机拒绝。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import plugin from '../lib/index.js'

function makeCtx() {
  const routes = new Map()
  const authPolicies = new Map()
  const ctx = {
    webServer: {
      register({ kind, path: routePath, handler, auth }) {
        routes.set(`${kind} ${routePath}`, handler)
        authPolicies.set(`${kind} ${routePath}`, auth)
        return () => routes.delete(`${kind} ${routePath}`)
      },
    },
    effect() {
      return () => {}
    },
    routes,
    authPolicies,
  }
  return ctx
}

function makeReq({ method = 'GET', body = null, remoteAddress = '127.0.0.1' } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = '/dsh-kaomoji/api/data'
  req.socket = { remoteAddress }
  req.connection = req.socket
  process.nextTick(() => {
    if (body !== null) req.emit('data', Buffer.from(body, 'utf8'))
    req.emit('end')
  })
  return req
}

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    payload: null,
    headersSent: false,
    setHeader(key, value) {
      this.headers[key.toLowerCase()] = value
    },
    end(payload) {
      this.payload = payload === undefined ? null : payload
      this.headersSent = true
      if (this._onEnd) this._onEnd()
    },
  }
  return res
}

function call(handler, options) {
  return new Promise((resolve) => {
    const req = makeReq(options)
    const res = makeRes()
    res._onEnd = () => resolve({ status: res.statusCode, body: res.payload ? JSON.parse(res.payload) : null, headers: res.headers })
    handler(req, res).catch((error) => resolve({ status: 500, body: { error: String(error && error.message) }, headers: {} }))
  })
}

async function setup() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'kaomoji-api-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const ctx = makeCtx()
  plugin.apply(ctx)
  const data = ctx.routes.get('exact /dsh-kaomoji/api/data')
  const health = ctx.routes.get('exact /dsh-kaomoji/api/health')
  assert.ok(data && health, 'routes should be registered')
  return {
    home,
    data,
    health,
    authPolicies: ctx.authPolicies,
    cleanup: async () => {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    },
  }
}

test('GET /api/data 返回 schema 结构并按内置库初始化', async () => {
  const ctx = await setup()
  try {
    const { status, body, headers } = await call(ctx.data, { method: 'GET' })
    assert.equal(status, 200)
    assert.equal(headers['content-type'], 'application/json; charset=utf-8')
    assert.equal(body.ok, true)
    assert.ok(Array.isArray(body.categories))
    assert.ok(Array.isArray(body.recent))
    assert.ok(body.categories.length >= 8)
    for (const category of body.categories) {
      assert.equal(typeof category.id, 'string')
      assert.equal(typeof category.name, 'string')
      assert.ok(Array.isArray(category.items))
      for (const item of category.items) {
        assert.equal(typeof item.id, 'string')
        assert.equal(typeof item.text, 'string')
      }
    }
    const file = path.join(ctx.home, 'storages', 'dsh-kaomoji', 'kaomoji.json')
    assert.ok((await fs.stat(file)).size > 0)
  } finally {
    await ctx.cleanup()
  }
})

test('POST /api/data 校验失败返回 400 invalid 且不落盘', async () => {
  const ctx = await setup()
  try {
    await call(ctx.data, { method: 'GET' })
    const before = await fs.readFile(path.join(ctx.home, 'storages', 'dsh-kaomoji', 'kaomoji.json'), 'utf8')
    const { status, body } = await call(ctx.data, {
      method: 'POST',
      body: JSON.stringify({ categories: [{ id: 'x', name: 'x', items: [{ id: 'i', text: 'y'.repeat(60) }] }] }),
    })
    assert.equal(status, 400)
    assert.equal(body.ok, false)
    assert.equal(body.error, 'invalid')
    assert.ok(typeof body.detail === 'string')
    const after = await fs.readFile(path.join(ctx.home, 'storages', 'dsh-kaomoji', 'kaomoji.json'), 'utf8')
    assert.equal(after, before)
  } finally {
    await ctx.cleanup()
  }
})

test('POST 合法数据后 GET 能读到新内容', async () => {
  const ctx = await setup()
  try {
    const payload = { categories: [{ id: 'custom', name: '自定义', items: [{ id: 'c1', text: '(´▽`)' }] }], recent: ['(´▽`)'] }
    const post = await call(ctx.data, { method: 'POST', body: JSON.stringify(payload) })
    assert.equal(post.status, 200)
    assert.equal(post.body.ok, true)
    assert.ok(post.body.bytes > 0)
    const get = await call(ctx.data, { method: 'GET' })
    assert.deepEqual(get.body.categories.map((c) => c.id), ['custom'])
    assert.deepEqual(get.body.recent, ['(´▽`)'])
  } finally {
    await ctx.cleanup()
  }
})

test('POST 非法 JSON 返回 400', async () => {
  const ctx = await setup()
  try {
    const { status, body } = await call(ctx.data, { method: 'POST', body: '{{{ not json' })
    assert.equal(status, 400)
    assert.equal(body.error, 'invalid')
  } finally {
    await ctx.cleanup()
  }
})

test('PUT 返回 405，非本机来源返回 403', async () => {
  const ctx = await setup()
  try {
    const wrongMethod = await call(ctx.data, { method: 'PUT' })
    assert.equal(wrongMethod.status, 405)
    const far = await call(ctx.data, { method: 'GET', remoteAddress: '10.1.2.3' })
    assert.equal(far.status, 403)
    assert.equal(far.body.ok, false)
  } finally {
    await ctx.cleanup()
  }
})

test('GET /api/health 暴露 dataPath/logPath/bytes/entries/writable', async () => {
  const ctx = await setup()
  try {
    await call(ctx.data, { method: 'GET' })
    const { status, body } = await call(ctx.health, { method: 'GET' })
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.ok(body.dataPath.endsWith('kaomoji.json'))
    assert.ok(body.logPath.endsWith('kaomoji.log'))
    assert.ok(typeof body.bytes === 'number')
    assert.ok(body.entries > 0)
    assert.equal(typeof body.writable, 'boolean')
    assert.ok(body.limits && body.limits.entryChars === 40)
  } finally {
    await ctx.cleanup()
  }
})

test('路由注册时声明 auth: required，宿主准入交给 webserver/authorize', async () => {
  const ctx = await setup()
  try {
    assert.equal(ctx.authPolicies.get('exact /dsh-kaomoji/api/data'), 'required')
    assert.equal(ctx.authPolicies.get('exact /dsh-kaomoji/api/health'), 'required')
    assert.deepEqual(plugin.inject, ['webServer'], '不再依赖 connection 旧接口')
  } finally {
    await ctx.cleanup()
  }
})

test('非本机来源被拒时不落盘（不调用 store）', async () => {
  const ctx = await setup()
  try {
    const res = await call(ctx.data, { method: 'GET', remoteAddress: '10.1.2.3' })
    assert.equal(res.status, 403)
    const file = path.join(ctx.home, 'storages', 'dsh-kaomoji', 'kaomoji.json')
    await assert.rejects(fs.stat(file), '被拒绝的请求不应创建数据文件')
  } finally {
    await ctx.cleanup()
  }
})
