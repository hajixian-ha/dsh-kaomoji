// dsh-kaomoji · 宿主侧
// 职责：注册 /dsh-kaomoji/api/* 路由，读写 DSH_HOME/storages/dsh-kaomoji/kaomoji.json。
// 所有失败路径都要留下日志，并把可判断的原因回给客户端。

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createKaomojiStore,
  createLogger,
  resolveDataDir,
  LIMITS,
} from './store.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULTS_PATH = path.join(HERE, 'default-kaomoji.json')
const API_PREFIX = '/dsh-kaomoji/api'
const MAX_BODY_BYTES = 1024 * 1024

function isLoopback(req) {
  const address = req?.socket?.remoteAddress || req?.connection?.remoteAddress || ''
  return (
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1' ||
    address.startsWith('127.')
  )
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(payload)
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('body too large'), { code: 'BODY_TOO_LARGE' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export default {
  name: 'dsh-kaomoji',
  // webServer 注册 HTTP 路由；connection 提供 DSH 的宿主准入检查（Host/Origin + 浏览器认证）。
  inject: ['webServer', 'connection'],

  apply(ctx) {
    const dataDir = resolveDataDir()
    const logger = createLogger(path.join(dataDir, 'kaomoji.log'))
    const store = createKaomojiStore({
      dataDir,
      defaultsPath: DEFAULTS_PATH,
      logger,
    })

    logger.info('host.start', { dataDir, defaults: DEFAULTS_PATH })

    const guard = (handler) => async (req, res) => {
      if (!isLoopback(req)) {
        logger.warn('http.rejected', { reason: 'non-loopback', path: req.url })
        sendJson(res, 403, { ok: false, error: 'forbidden' })
        return
      }
      // 宿主准入：校验 Host/Origin 与浏览器认证，拒绝浏览器里其他网页发起的跨源调用。
      // 检查失败（服务异常、headers 缺失）一律按拒绝处理。
      let rejection
      try {
        rejection = ctx.connection.requestRejection(req)
      } catch (error) {
        logger.warn('http.rejected', {
          reason: 'trust-check-failed',
          detail: error && error.message ? error.message : String(error),
        })
        rejection = 403
      }
      if (rejection !== undefined) {
        logger.warn('http.rejected', { reason: 'connection-trust', status: rejection, path: req.url })
        sendJson(res, rejection, {
          ok: false,
          error: rejection === 401 ? 'unauthorized' : 'forbidden',
        })
        return
      }
      try {
        await handler(req, res)
      } catch (error) {
        logger.error('http.error', {
          path: req.url,
          error: error && error.message ? error.message : String(error),
        })
        if (!res.headersSent) {
          sendJson(res, 500, {
            ok: false,
            error: 'internal',
            detail: error && error.message ? error.message : String(error),
          })
        } else {
          res.end()
        }
      }
    }

    const disposers = [
      ctx.webServer.register({
        kind: 'exact',
        path: `${API_PREFIX}/health`,
        handler: guard(async (req, res) => {
          if (req.method !== 'GET') {
            sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
            return
          }
          const result = await store.health()
          sendJson(res, 200, { ...result, limits: LIMITS })
        }),
      }),
      ctx.webServer.register({
        kind: 'exact',
        path: `${API_PREFIX}/data`,
        handler: guard(async (req, res) => {
          if (req.method === 'GET') {
            const state = await store.read()
            sendJson(res, 200, {
              ok: true,
              categories: state.data.categories,
              recent: state.data.recent,
              updatedAt: state.updatedAt,
              source: state.source,
            })
            return
          }
          if (req.method === 'POST') {
            let text = ''
            try {
              text = await readBody(req, MAX_BODY_BYTES)
            } catch (error) {
              if (error && error.code === 'BODY_TOO_LARGE') {
                sendJson(res, 413, { ok: false, error: 'body-too-large' })
                return
              }
              throw error
            }
            let parsed
            try {
              parsed = JSON.parse(text)
            } catch (error) {
              logger.warn('write.rejected', { detail: 'invalid-json' })
              sendJson(res, 400, {
                ok: false,
                error: 'invalid',
                detail: `invalid JSON: ${error && error.message ? error.message : 'parse error'}`,
              })
              return
            }
            try {
              const result = await store.write(parsed)
              sendJson(res, 200, result)
            } catch (error) {
              if (error && error.code === 'INVALID_DATA') {
                sendJson(res, 400, { ok: false, error: 'invalid', detail: error.detail })
                return
              }
              throw error
            }
            return
          }
          sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
        }),
      }),
    ]

    ctx.effect?.(() => () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          /* 卸载时的 dispose 失败不影响卸载 */
        }
      }
      logger.info('host.stop', {})
    }, 'dsh-kaomoji.routes')
  },
}
