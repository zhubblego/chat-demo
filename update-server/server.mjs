import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const PORT = Number(process.env.PORT || 8099)
const DATA_DIR = path.resolve(process.env.DATA_DIR || '/data')
const APK_DIR = path.join(DATA_DIR, 'apks')

const sendJson = (res, status, value, headOnly = false) => {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  })
  res.end(headOnly ? undefined : body)
}

const server = http.createServer((req, res) => {
  process.stdout.write(`${new Date().toISOString()} ${req.method ?? ''} ${req.url ?? ''}\n`)
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': '*',
    })
    res.end()
    return
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'Method Not Allowed' })
    return
  }
  const headOnly = req.method === 'HEAD'
  let url
  try {
    url = new URL(req.url ?? '/', 'http://localhost')
  } catch {
    sendJson(res, 400, { error: 'Bad Request' }, headOnly)
    return
  }

  if (url.pathname === '/healthz') {
    sendJson(res, 200, { ok: true }, headOnly)
    return
  }

  if (url.pathname === '/api/update/android') {
    try {
      const manifest = JSON.parse(readFileSync(path.join(DATA_DIR, 'latest.json'), 'utf8'))
      sendJson(res, 200, manifest, headOnly)
    } catch {
      sendJson(res, 404, { error: 'Update manifest not found' }, headOnly)
    }
    return
  }

  if (url.pathname.startsWith('/downloads/')) {
    let name
    try {
      name = decodeURIComponent(url.pathname.slice('/downloads/'.length))
    } catch {
      sendJson(res, 400, { error: 'Invalid file name' }, headOnly)
      return
    }
    if (!/^[A-Za-z0-9._-]+$/.test(name)) {
      sendJson(res, 400, { error: 'Invalid file name' }, headOnly)
      return
    }
    const filePath = path.join(APK_DIR, name)
    if (!existsSync(filePath)) {
      sendJson(res, 404, { error: 'APK not found' }, headOnly)
      return
    }
    const stat = statSync(filePath)
    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': String(stat.size),
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    })
    if (headOnly) {
      res.end()
      return
    }
    const stream = createReadStream(filePath)
    stream.on('error', () => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Failed to read APK' })
      } else {
        res.destroy()
      }
    })
    stream.pipe(res)
    return
  }

  sendJson(res, 404, { error: 'Not Found' }, headOnly)
})

server.listen(PORT, '0.0.0.0', () => {
  process.stdout.write(`Chat Demo update server listening on ${String(PORT)}\n`)
})
