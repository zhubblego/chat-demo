import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const PORT = Number(process.env.PORT || 8099)
const DATA_DIR = path.resolve(process.env.DATA_DIR || '/data')
const APK_DIR = path.join(DATA_DIR, 'apks')
const LOGS_DIR = path.resolve(process.env.LOGS_DIR || path.join(DATA_DIR, 'logs'))
const MAX_LOG_BYTES = 2 * 1024 * 1024
const LOG_FILE_RE = /^[A-Za-z0-9._-]+\.json$/

try {
  mkdirSync(LOGS_DIR, { recursive: true })
} catch {
  // 目录由挂载提供时可能已存在或只读，写日志时再报错
}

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

const readBody = (req, maxBytes) =>
  new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let failed = false
    req.on('data', (chunk) => {
      if (failed) {
        return
      }
      total += chunk.length
      if (total > maxBytes) {
        failed = true
        reject(new Error('PAYLOAD_TOO_LARGE'))
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!failed) {
        resolve(Buffer.concat(chunks).toString('utf8'))
      }
    })
    req.on('error', (error) => {
      if (!failed) {
        reject(error)
      }
    })
  })

const normalizeLogPayload = (raw, contentType) => {
  const text = raw.trim()
  if (!text) {
    return null
  }
  if (contentType.includes('application/json')) {
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      return null
    }
    if (!parsed || typeof parsed !== 'object') {
      return null
    }
    const log = typeof parsed.log === 'string' ? parsed.log : parsed.logText
    if (typeof log !== 'string' || !log.trim()) {
      return null
    }
    return {
      log: log.slice(0, MAX_LOG_BYTES),
      device: typeof parsed.device === 'string' ? parsed.device.slice(0, 120) : '',
      androidVersion:
        typeof parsed.androidVersion === 'string' ? parsed.androidVersion.slice(0, 80) : '',
      appVersion: typeof parsed.appVersion === 'string' ? parsed.appVersion.slice(0, 80) : '',
      versionCode:
        typeof parsed.versionCode === 'number' || typeof parsed.versionCode === 'string'
          ? String(parsed.versionCode).slice(0, 40)
          : '',
      clientUploadedAt: typeof parsed.uploadedAt === 'string' ? parsed.uploadedAt.slice(0, 80) : '',
    }
  }
  return {
    log: text.slice(0, MAX_LOG_BYTES),
    device: '',
    androidVersion: '',
    appVersion: '',
    versionCode: '',
    clientUploadedAt: '',
  }
}

const readLogEntries = () => {
  let names = []
  try {
    names = readdirSync(LOGS_DIR)
  } catch {
    return []
  }
  const entries = []
  for (const name of names) {
    if (!LOG_FILE_RE.test(name)) {
      continue
    }
    try {
      const filePath = path.join(LOGS_DIR, name)
      const stat = statSync(filePath)
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      entries.push({
        id: typeof parsed.id === 'string' ? parsed.id : name.replace(/\.json$/, ''),
        filename: name,
        size: stat.size,
        receivedAt:
          typeof parsed.receivedAt === 'string' ? parsed.receivedAt : stat.mtime.toISOString(),
        device: typeof parsed.device === 'string' ? parsed.device : '',
        androidVersion: typeof parsed.androidVersion === 'string' ? parsed.androidVersion : '',
        appVersion: typeof parsed.appVersion === 'string' ? parsed.appVersion : '',
        logLines: typeof parsed.log === 'string' ? parsed.log.split('\n').length : 0,
      })
    } catch {
      // 忽略损坏的日志文件
    }
  }
  entries.sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)))
  return entries
}

const server = http.createServer(async (req, res) => {
  process.stdout.write(`${new Date().toISOString()} ${req.method ?? ''} ${req.url ?? ''}\n`)
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
      'Access-Control-Allow-Headers': '*',
    })
    res.end()
    return
  }
  let url
  try {
    url = new URL(req.url ?? '/', 'http://localhost')
  } catch {
    sendJson(res, 400, { error: 'Bad Request' })
    return
  }

  if (req.method === 'POST' && url.pathname === '/api/logs') {
    try {
      const raw = await readBody(req, MAX_LOG_BYTES + 64 * 1024)
      const payload = normalizeLogPayload(raw, String(req.headers['content-type'] ?? ''))
      if (!payload) {
        sendJson(res, 400, { error: 'Invalid log payload' })
        return
      }
      const now = new Date()
      const id = `${now
        .toISOString()
        .replace(/[-:.TZ]/g, '')
        .slice(0, 14)}-${Math.random().toString(16).slice(2, 6)}`
      const filename = `${id}.json`
      const record = {
        id,
        receivedAt: now.toISOString(),
        device: payload.device,
        androidVersion: payload.androidVersion,
        appVersion: payload.appVersion,
        versionCode: payload.versionCode,
        clientUploadedAt: payload.clientUploadedAt,
        size: Buffer.byteLength(payload.log),
        log: payload.log,
      }
      const content = `${JSON.stringify(record, null, 2)}\n`
      mkdirSync(LOGS_DIR, { recursive: true })
      writeFileSync(path.join(LOGS_DIR, filename), content, 'utf8')
      sendJson(res, 201, {
        ok: true,
        id,
        filename,
        size: record.size,
        viewPath: `/api/logs/${filename}`,
      })
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, { error: 'Log payload too large' })
      } else {
        sendJson(res, 500, { error: 'Failed to save log' })
      }
    }
    return
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'Method Not Allowed' })
    return
  }
  const headOnly = req.method === 'HEAD'

  if (url.pathname === '/healthz') {
    sendJson(res, 200, { ok: true }, headOnly)
    return
  }

  if (url.pathname === '/api/logs') {
    sendJson(res, 200, { logs: readLogEntries() }, headOnly)
    return
  }

  if (url.pathname.startsWith('/api/logs/')) {
    let name
    try {
      name = decodeURIComponent(url.pathname.slice('/api/logs/'.length))
    } catch {
      sendJson(res, 400, { error: 'Invalid log name' }, headOnly)
      return
    }
    if (!LOG_FILE_RE.test(name)) {
      sendJson(res, 400, { error: 'Invalid log name' }, headOnly)
      return
    }
    const filePath = path.join(LOGS_DIR, name)
    if (!existsSync(filePath)) {
      sendJson(res, 404, { error: 'Log not found' }, headOnly)
      return
    }
    try {
      const content = readFileSync(filePath, 'utf8')
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(content),
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      })
      res.end(headOnly ? undefined : content)
    } catch {
      sendJson(res, 500, { error: 'Failed to read log' }, headOnly)
    }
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
