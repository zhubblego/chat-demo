'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const DEVICE_ID_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const CASTING_STATES = new Set(['waiting', 'casting', 'paused', 'stopped', 'error']);
const STATIC_FILES = {
  '/': { name: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { name: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { name: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { name: 'style.css', type: 'text/css; charset=utf-8' },
};

const DEFAULT_CONFIG = {
  host: '0.0.0.0',
  port: 8080,
  deviceGraceMs: 120000,
  stoppedGraceMs: 5000,
  viewerResumeTtlMs: 10 * 60 * 1000,
  pairingTtlMs: 10 * 60 * 1000,
  maxMessageBytes: 256 * 1024,
  sweepIntervalMs: 30000,
  joinFailureWindowMs: 5 * 60 * 1000,
  joinFailureLimit: 20,
  messageRateWindowMs: 10000,
  messageRateLimit: 300,
  iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
  turn: null,
  tls: null,
  publicDir: path.join(__dirname, '..', 'public'),
};

function nowMs() {
  return Date.now();
}

function splitUrls(raw) {
  if (typeof raw !== 'string') {return [];}
  return raw
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

function loadIceConfig(env) {
  const iceServers = [];
  let turn = null;

  if (env.ICE_SERVERS) {
    try {
      const parsed = JSON.parse(env.ICE_SERVERS);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== 'object') {continue;}
          let urls = [];
          if (Array.isArray(item.urls)) {
            urls = item.urls.filter((value) => typeof value === 'string' && value.trim());
          } else if (typeof item.url === 'string') {
            urls = [item.url.trim()];
          }
          if (!urls.length) {continue;}
          const server = { urls };
          if (typeof item.username === 'string' && item.username) {server.username = item.username;}
          if (typeof item.credential === 'string' && item.credential) {server.credential = item.credential;}
          iceServers.push(server);
        }
      }
    } catch {
      throw new Error('ICE_SERVERS 不是合法的 JSON 数组');
    }
  }

  if (iceServers.length === 0) {
    const stunUrls = splitUrls(env.STUN_URLS || 'stun:stun.l.google.com:19302');
    if (stunUrls.length) {iceServers.push({ urls: stunUrls });}
  }

  const turnUrls = splitUrls(env.TURN_URLS || env.TURN_URL || '');
  if (turnUrls.length) {
    if (env.TURN_SECRET) {
      const ttl = Number.parseInt(env.TURN_TTL_SECONDS || '3600', 10);
      turn = {
        urls: turnUrls,
        secret: env.TURN_SECRET,
        ttlSec: Number.isFinite(ttl) && ttl >= 60 ? ttl : 3600,
      };
    } else if (env.TURN_USERNAME && env.TURN_CREDENTIAL) {
      iceServers.push({
        urls: turnUrls,
        username: env.TURN_USERNAME,
        credential: env.TURN_CREDENTIAL,
      });
    } else {
      iceServers.push({ urls: turnUrls });
    }
  }

  return { iceServers, turn };
}

function loadConfigFromEnv(env = process.env, overrides = {}) {
  const ice = loadIceConfig(env);
  const port = Number.parseInt(env.PORT || '8080', 10);
  const tls =
    env.TLS_CERT && env.TLS_KEY
      ? { cert: env.TLS_CERT, key: env.TLS_KEY }
      : null;
  return {
    ...DEFAULT_CONFIG,
    host: env.HOST || DEFAULT_CONFIG.host,
    port: Number.isFinite(port) ? port : DEFAULT_CONFIG.port,
    tls,
    ...ice,
    ...overrides,
  };
}

function stripControlChars(value) {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {out += value[i];}
  }
  return out;
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {return false;}
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {return false;}
  return crypto.timingSafeEqual(left, right);
}

function generatePairingCode() {
  return crypto.randomInt(0, 1000000).toString().padStart(6, '0');
}

function generateUniquePairingCode(ctx) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = generatePairingCode();
    let conflict = false;
    for (const session of ctx.sessions.values()) {
      if (session.pairingCode && safeEqual(session.pairingCode, code)) {
        conflict = true;
        break;
      }
    }
    if (!conflict) {return code;}
  }
  return generatePairingCode();
}

function generateToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function normalizeIp(req) {
  const raw = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : 'unknown';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

function createContext(options) {
  const config = { ...DEFAULT_CONFIG, ...options };
  return {
    config,
    sessions: new Map(),
    deviceSessions: new Map(),
    joinFailures: new Map(),
    heartbeatTimer: null,
    sweepTimer: null,
  };
}

function buildEnvelope(type, payload, session, requestId) {
  const envelope = {
    type,
    requestId: requestId || crypto.randomUUID(),
    timestamp: nowMs(),
    payload: payload || {},
  };
  if (session) {
    envelope.sessionId = session.sessionId;
    envelope.deviceId = session.deviceId;
  }
  return envelope;
}

function send(ws, type, payload, session, requestId) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {return false;}
  try {
    ws.send(JSON.stringify(buildEnvelope(type, payload, session, requestId)));
    return true;
  } catch {
    return false;
  }
}

const ERROR_MESSAGES = {
  DEVICE_OFFLINE: '设备信令已断开，正在等待重连',
  SESSION_ENDED: '投屏会话已结束，请重新配对',
  DEVICE_REREGISTERED: '设备已重新注册，旧会话已结束',
  DEVICE_ID_IN_USE: '设备标识已被其他连接占用',
  INVALID_PAIRING_CODE: '配对码无效、已使用或已过期',
  INVALID_VIEWER_TOKEN: '观看端凭证无效或已过期，请重新输入配对码',
  RATE_LIMITED: '操作过于频繁，请稍后再试',
  VIEWER_BUSY: '当前已有观看端连接',
  INVALID_DEVICE_ID: '设备标识格式无效',
  INVALID_MESSAGE: '消息格式无效',
  UNKNOWN_MESSAGE: '不支持的消息类型',
  NO_VIEWER: '当前没有观看端',
};

function sendError(ws, code, message, session, requestId) {
  return send(
    ws,
    'error',
    { code, message: message || ERROR_MESSAGES[code] || code },
    session,
    requestId
  );
}

function getIceServersForDevice(ctx, deviceId) {
  const servers = ctx.config.iceServers.map((server) => {
    const copy = { urls: [...(server.urls || [])] };
    if (server.username) {copy.username = server.username;}
    if (server.credential) {copy.credential = server.credential;}
    return copy;
  });
  const turn = ctx.config.turn;
  if (turn && turn.secret) {
    const expiry = Math.floor(nowMs() / 1000) + turn.ttlSec;
    const username = `${expiry}:${deviceId}`;
    const credential = crypto
      .createHmac('sha1', turn.secret)
      .update(username)
      .digest('base64');
    servers.push({ urls: [...turn.urls], username, credential });
  }
  return servers;
}

function registerOkPayload(ctx, session, resumed) {
  return {
    sessionId: session.sessionId,
    deviceId: session.deviceId,
    deviceName: session.deviceName,
    pairingCode: session.pairingCode,
    pairingExpiresAt: session.pairingExpiresAt,
    resumeToken: session.resumeToken,
    resumed,
    viewerConnected: Boolean(session.viewer),
    iceServers: getIceServersForDevice(ctx, session.deviceId),
  };
}

function issuePairingCode(ctx, session) {
  session.pairingCode = generateUniquePairingCode(ctx);
  session.pairingExpiresAt = nowMs() + ctx.config.pairingTtlMs;
  send(session.device, 'pairing-code', {
    pairingCode: session.pairingCode,
    pairingExpiresAt: session.pairingExpiresAt,
  }, session);
}

function createSession(ctx, deviceId, deviceName, ws) {
  const session = {
    sessionId: crypto.randomUUID(),
    deviceId,
    deviceName,
    resumeToken: generateToken(),
    device: ws,
    deviceOnline: true,
    viewer: null,
    viewerId: null,
    viewerToken: null,
    viewerTokenExpiresAt: 0,
    pairingCode: generateUniquePairingCode(ctx),
    pairingExpiresAt: nowMs() + ctx.config.pairingTtlMs,
    deviceGraceTimer: null,
    lastCastingState: 'waiting',
  };
  ctx.sessions.set(session.sessionId, session);
  ctx.deviceSessions.set(deviceId, session);
  return session;
}

function clearDeviceGraceTimer(session) {
  if (session.deviceGraceTimer) {
    clearTimeout(session.deviceGraceTimer);
    session.deviceGraceTimer = null;
  }
}

function deleteSession(ctx, session, reason, notifyViewer) {
  if (!ctx.sessions.has(session.sessionId)) {return;}
  ctx.sessions.delete(session.sessionId);
  if (ctx.deviceSessions.get(session.deviceId) === session) {
    ctx.deviceSessions.delete(session.deviceId);
  }
  clearDeviceGraceTimer(session);

  const viewer = session.viewer;
  session.viewer = null;
  session.viewerId = null;
  if (viewer) {
    if (notifyViewer) {
      sendError(
        viewer,
        reason,
        ERROR_MESSAGES[reason] || '投屏会话已结束',
        session
      );
    }
    try {
      viewer.close(4002, 'session ended');
    } catch {
      // 忽略关闭异常
    }
  }
  const device = session.device;
  session.device = null;
  session.deviceOnline = false;
  if (device && device.readyState === WebSocket.OPEN) {
    try {
      device.close(4002, 'session ended');
    } catch {
      // 忽略关闭异常
    }
  }
}

function notifyDevice(session, type, payload, requestId) {
  return send(session.device, type, payload, session, requestId);
}

function getSessionForSocket(ctx, ws) {
  if (!ws.meta || !ws.meta.sessionId) {return null;}
  const session = ctx.sessions.get(ws.meta.sessionId);
  if (!session) {return null;}
  if (ws.meta.role === 'device' && session.device !== ws) {return null;}
  if (ws.meta.role === 'viewer' && session.viewer !== ws) {return null;}
  return session;
}

function checkJoinAllowed(ctx, ip) {
  const t = nowMs();
  let entry = ctx.joinFailures.get(ip);
  if (!entry || entry.resetAt <= t) {
    entry = { count: 0, resetAt: t + ctx.config.joinFailureWindowMs };
    ctx.joinFailures.set(ip, entry);
  }
  return entry.count < ctx.config.joinFailureLimit;
}

function recordJoinFailure(ctx, ip) {
  const t = nowMs();
  let entry = ctx.joinFailures.get(ip);
  if (!entry || entry.resetAt <= t) {
    entry = { count: 0, resetAt: t + ctx.config.joinFailureWindowMs };
    ctx.joinFailures.set(ip, entry);
  }
  entry.count += 1;
}

function handleDeviceRegister(ctx, ws, msg, payload) {
  if (ws.meta.role) {
    sendError(ws, 'ALREADY_REGISTERED', '连接已注册', null, msg.requestId);
    return;
  }
  const deviceId = typeof msg.deviceId === 'string' ? msg.deviceId.trim() : '';
  if (!DEVICE_ID_RE.test(deviceId)) {
    sendError(ws, 'INVALID_DEVICE_ID', ERROR_MESSAGES.INVALID_DEVICE_ID, null, msg.requestId);
    ws.close(4003, 'invalid device id');
    return;
  }
  let deviceName = 'Android';
  if (typeof payload.deviceName === 'string') {
    deviceName = stripControlChars(payload.deviceName).trim().slice(0, 64);
  }
  if (!deviceName) {deviceName = 'Android';}
  const resumeToken = typeof payload.resumeToken === 'string' ? payload.resumeToken : '';

  const existing = ctx.deviceSessions.get(deviceId);
  if (existing) {
    if (existing.device && existing.device.readyState !== WebSocket.OPEN) {
      existing.device = null;
      existing.deviceOnline = false;
      clearDeviceGraceTimer(existing);
    }
    if (resumeToken && existing.resumeToken && safeEqual(resumeToken, existing.resumeToken)) {
      clearDeviceGraceTimer(existing);
      if (existing.device && existing.device !== ws) {
        const old = existing.device;
        existing.device = null;
        try {
          old.close(4001, 'replaced');
        } catch {
          // 忽略
        }
      }
      existing.device = ws;
      existing.deviceOnline = true;
      existing.deviceName = deviceName;
      if (!existing.viewer && (!existing.pairingCode || existing.pairingExpiresAt <= nowMs())) {
        existing.pairingCode = generateUniquePairingCode(ctx);
        existing.pairingExpiresAt = nowMs() + ctx.config.pairingTtlMs;
      }
      ws.meta.role = 'device';
      ws.meta.sessionId = existing.sessionId;
      ws.meta.deviceId = deviceId;
      send(ws, 'register-ok', registerOkPayload(ctx, existing, true), existing, msg.requestId);
      return;
    }
    if (existing.deviceOnline) {
      sendError(ws, 'DEVICE_ID_IN_USE', ERROR_MESSAGES.DEVICE_ID_IN_USE, null, msg.requestId);
      try {
        ws.close(4003, 'device in use');
      } catch {
        // 忽略
      }
      return;
    }
    deleteSession(ctx, existing, 'SESSION_ENDED', true);
  }

  const session = createSession(ctx, deviceId, deviceName, ws);
  ws.meta.role = 'device';
  ws.meta.sessionId = session.sessionId;
  ws.meta.deviceId = deviceId;
  send(ws, 'register-ok', registerOkPayload(ctx, session, false), session, msg.requestId);
}

function findSessionByViewerToken(ctx, token) {
  for (const session of ctx.sessions.values()) {
    if (!session.viewerToken) {continue;}
    if (session.viewerTokenExpiresAt && session.viewerTokenExpiresAt <= nowMs()) {continue;}
    if (safeEqual(session.viewerToken, token)) {return session;}
  }
  return null;
}

function findSessionByPairingCode(ctx, code) {
  for (const session of ctx.sessions.values()) {
    if (!session.pairingCode) {continue;}
    if (session.pairingExpiresAt && session.pairingExpiresAt <= nowMs()) {continue;}
    if (safeEqual(session.pairingCode, code)) {return session;}
  }
  return null;
}

function attachViewer(session, ws) {
  const previous = session.viewer;
  if (previous && previous !== ws) {
    sendError(previous, 'VIEWER_BUSY', '观看端连接已被新的连接替换', session);
    try {
      previous.close(4000, 'replaced');
    } catch {
      // 忽略
    }
  }
  session.viewer = ws;
  session.viewerId = crypto.randomUUID();
  session.pairingCode = null;
  session.pairingExpiresAt = 0;
  ws.meta.role = 'viewer';
  ws.meta.sessionId = session.sessionId;
  ws.meta.viewerId = session.viewerId;
}

function sendJoinOk(ctx, ws, session, requestId) {
  send(
    ws,
    'join-ok',
    {
      sessionId: session.sessionId,
      deviceId: session.deviceId,
      deviceName: session.deviceName,
      viewerToken: session.viewerToken,
      iceServers: getIceServersForDevice(ctx, session.deviceId),
    },
    session,
    requestId
  );
}

function handleViewerJoin(ctx, ws, msg, payload) {
  if (ws.meta.role) {
    sendError(ws, 'ALREADY_JOINED', '连接已加入会话', null, msg.requestId);
    return;
  }
  const ip = ws.meta.ip;
  if (!checkJoinAllowed(ctx, ip)) {
    sendError(ws, 'RATE_LIMITED', ERROR_MESSAGES.RATE_LIMITED, null, msg.requestId);
    try {
      ws.close(1008, 'rate limited');
    } catch {
      // 忽略
    }
    return;
  }

  const viewerToken =
    typeof payload.viewerToken === 'string' ? payload.viewerToken.trim() : '';
  if (viewerToken) {
    const session = findSessionByViewerToken(ctx, viewerToken);
    if (!session) {
      recordJoinFailure(ctx, ip);
      sendError(ws, 'INVALID_VIEWER_TOKEN', ERROR_MESSAGES.INVALID_VIEWER_TOKEN, null, msg.requestId);
      return;
    }
    if (!session.deviceOnline) {
      sendError(ws, 'DEVICE_OFFLINE', ERROR_MESSAGES.DEVICE_OFFLINE, session, msg.requestId);
      return;
    }
    session.viewerTokenExpiresAt = nowMs() + ctx.config.viewerResumeTtlMs;
    attachViewer(session, ws);
    sendJoinOk(ctx, ws, session, msg.requestId);
    notifyDevice(session, 'viewer-join', { resumed: true }, msg.requestId);
    return;
  }

  let rawCode = '';
  if (typeof payload.pairingCode === 'string') {
    rawCode = payload.pairingCode;
  } else if (typeof payload.code === 'string') {
    rawCode = payload.code;
  }
  const code = rawCode.trim();
  if (!/^\d{6}$/.test(code)) {
    recordJoinFailure(ctx, ip);
    sendError(ws, 'INVALID_PAIRING_CODE', ERROR_MESSAGES.INVALID_PAIRING_CODE, null, msg.requestId);
    return;
  }

  const session = findSessionByPairingCode(ctx, code);
  if (!session) {
    recordJoinFailure(ctx, ip);
    sendError(ws, 'INVALID_PAIRING_CODE', ERROR_MESSAGES.INVALID_PAIRING_CODE, null, msg.requestId);
    return;
  }
  if (!session.deviceOnline) {
    sendError(ws, 'DEVICE_OFFLINE', ERROR_MESSAGES.DEVICE_OFFLINE, session, msg.requestId);
    return;
  }
  if (session.viewer) {
    sendError(ws, 'VIEWER_BUSY', ERROR_MESSAGES.VIEWER_BUSY, session, msg.requestId);
    return;
  }

  ctx.joinFailures.delete(ip);
  session.viewerToken = generateToken();
  session.viewerTokenExpiresAt = nowMs() + ctx.config.viewerResumeTtlMs;
  attachViewer(session, ws);
  sendJoinOk(ctx, ws, session, msg.requestId);
  notifyDevice(session, 'viewer-join', { resumed: false }, msg.requestId);
}

function detachViewer(ctx, session, ws, revokeToken, notify) {
  if (session.viewer !== ws) {return;}
  session.viewer = null;
  session.viewerId = null;
  if (revokeToken) {
    session.viewerToken = null;
    session.viewerTokenExpiresAt = 0;
  } else {
    session.viewerTokenExpiresAt = nowMs() + ctx.config.viewerResumeTtlMs;
  }
  issuePairingCode(ctx, session);
  if (notify) {
    notifyDevice(session, 'viewer-leave', { reason: revokeToken ? 'leave' : 'disconnect' });
  }
}

function handleDeviceMessage(ctx, ws, msg, payload) {
  const session = getSessionForSocket(ctx, ws);
  if (!session) {
    sendError(ws, 'NOT_REGISTERED', '设备尚未注册', null, msg.requestId);
    return;
  }
  switch (msg.type) {
    case 'pairing-refresh': {
      if (session.viewer) {
        sendError(ws, 'VIEWER_BUSY', '观看端已连接，无需刷新配对码', session, msg.requestId);
        return;
      }
      issuePairingCode(ctx, session);
      return;
    }
    case 'offer': {
      if (typeof payload.sdp !== 'string' || !payload.sdp) {
        sendError(ws, 'INVALID_MESSAGE', 'Offer 缺少 SDP', session, msg.requestId);
        return;
      }
      if (session.viewer) {
        send(session.viewer, 'offer', payload, session, msg.requestId);
      }
      return;
    }
    case 'ice-candidate': {
      if (session.viewer) {
        send(session.viewer, 'ice-candidate', payload, session, msg.requestId);
      }
      return;
    }
    case 'casting-state': {
      const state = typeof payload.state === 'string' ? payload.state : '';
      if (!CASTING_STATES.has(state)) {
        sendError(ws, 'INVALID_MESSAGE', '未知的投屏状态', session, msg.requestId);
        return;
      }
      session.lastCastingState = state;
      if (session.viewer) {
        send(session.viewer, 'casting-state', payload, session, msg.requestId);
      }
      return;
    }
    case 'restart-ice':
    case 'error': {
      if (session.viewer) {
        send(session.viewer, msg.type, payload, session, msg.requestId);
      }
      return;
    }
    default:
      sendError(ws, 'UNKNOWN_MESSAGE', ERROR_MESSAGES.UNKNOWN_MESSAGE, session, msg.requestId);
  }
}

function handleViewerMessage(ctx, ws, msg, payload) {
  const session = getSessionForSocket(ctx, ws);
  if (!session) {
    sendError(ws, 'NOT_JOINED', '请先使用配对码加入会话', null, msg.requestId);
    return;
  }
  switch (msg.type) {
    case 'viewer-ready': {
      if (!session.deviceOnline) {
        sendError(ws, 'DEVICE_OFFLINE', ERROR_MESSAGES.DEVICE_OFFLINE, session, msg.requestId);
        return;
      }
      notifyDevice(session, 'viewer-ready', {}, msg.requestId);
      return;
    }
    case 'answer': {
      if (typeof payload.sdp !== 'string' || !payload.sdp) {
        sendError(ws, 'INVALID_MESSAGE', 'Answer 缺少 SDP', session, msg.requestId);
        return;
      }
      if (!session.deviceOnline) {
        sendError(ws, 'DEVICE_OFFLINE', ERROR_MESSAGES.DEVICE_OFFLINE, session, msg.requestId);
        return;
      }
      notifyDevice(session, 'answer', payload, msg.requestId);
      return;
    }
    case 'ice-candidate': {
      if (!session.deviceOnline) {return;}
      notifyDevice(session, 'ice-candidate', payload, msg.requestId);
      return;
    }
    case 'restart-ice': {
      if (!session.deviceOnline) {
        sendError(ws, 'DEVICE_OFFLINE', ERROR_MESSAGES.DEVICE_OFFLINE, session, msg.requestId);
        return;
      }
      notifyDevice(session, 'restart-ice', payload, msg.requestId);
      return;
    }
    case 'viewer-leave': {
      detachViewer(ctx, session, ws, true, true);
      send(ws, 'viewer-left', {}, session, msg.requestId);
      try {
        ws.close(1000, 'left');
      } catch {
        // 忽略
      }
      return;
    }
    default:
      sendError(ws, 'UNKNOWN_MESSAGE', ERROR_MESSAGES.UNKNOWN_MESSAGE, session, msg.requestId);
  }
}

function handleMessage(ctx, ws, text) {
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    sendError(ws, 'INVALID_JSON', '消息不是合法 JSON');
    return;
  }
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string' || !msg.type) {
    sendError(ws, 'INVALID_MESSAGE', ERROR_MESSAGES.INVALID_MESSAGE);
    return;
  }
  if (msg.type.length > 64) {
    sendError(ws, 'INVALID_MESSAGE', ERROR_MESSAGES.INVALID_MESSAGE);
    return;
  }
  const payload =
    msg.payload && typeof msg.payload === 'object' && !Array.isArray(msg.payload)
      ? msg.payload
      : {};

  try {
    if (!ws.meta.role) {
      if (msg.type === 'device-register') {
        handleDeviceRegister(ctx, ws, msg, payload);
      } else if (msg.type === 'viewer-join') {
        handleViewerJoin(ctx, ws, msg, payload);
      } else {
        sendError(ws, 'NOT_REGISTERED', '请先注册设备或加入会话', null, msg.requestId);
      }
      return;
    }
    if (ws.meta.role === 'device') {
      handleDeviceMessage(ctx, ws, msg, payload);
    } else if (ws.meta.role === 'viewer') {
      handleViewerMessage(ctx, ws, msg, payload);
    }
  } catch {
    sendError(ws, 'INTERNAL_ERROR', '服务端处理消息失败');
  }
}

function handleDeviceDisconnect(ctx, session, ws) {
  if (session.device !== ws) {return;}
  session.device = null;
  session.deviceOnline = false;
  clearDeviceGraceTimer(session);

  if (session.viewer && session.lastCastingState !== 'stopped') {
    sendError(session.viewer, 'DEVICE_OFFLINE', ERROR_MESSAGES.DEVICE_OFFLINE, session);
  }

  const graceMs =
    session.lastCastingState === 'stopped'
      ? ctx.config.stoppedGraceMs
      : ctx.config.deviceGraceMs;
  session.deviceGraceTimer = setTimeout(() => {
    session.deviceGraceTimer = null;
    if (!session.deviceOnline) {
      deleteSession(ctx, session, 'SESSION_ENDED', true);
    }
  }, graceMs);
  if (typeof session.deviceGraceTimer.unref === 'function') {
    session.deviceGraceTimer.unref();
  }
}

function sweep(ctx) {
  const t = nowMs();
  for (const [ip, entry] of ctx.joinFailures) {
    if (entry.resetAt <= t) {ctx.joinFailures.delete(ip);}
  }
  for (const session of [...ctx.sessions.values()]) {
    if (session.viewerToken && session.viewerTokenExpiresAt <= t) {
      session.viewerToken = null;
      session.viewerTokenExpiresAt = 0;
    }
    if (
      session.deviceOnline &&
      !session.viewer &&
      (!session.pairingCode || session.pairingExpiresAt <= t)
    ) {
      issuePairingCode(ctx, session);
    }
  }
}

function handleHttp(ctx, req, res) {
  let pathname = '/';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }

  if (pathname === '/health') {
    let online = 0;
    for (const session of ctx.sessions.values()) {
      if (session.deviceOnline) {online += 1;}
    }
    const body = JSON.stringify({ ok: true, sessions: ctx.sessions.size, devicesOnline: online });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  const entry = STATIC_FILES[pathname];
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  let content;
  try {
    // 每次从磁盘读取，更新观看页静态文件后刷新浏览器即可生效。
    content = fs.readFileSync(path.join(ctx.config.publicDir, entry.name));
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': entry.type,
    'Content-Length': content.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy':
      "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  });
  res.end(req.method === 'HEAD' ? undefined : content);
}

function createSignalingServer(options = {}) {
  const ctx = createContext(options);
  const requestListener = (req, res) => handleHttp(ctx, req, res);
  let httpServer;
  if (ctx.config.tls) {
    httpServer = https.createServer(
      {
        cert: fs.readFileSync(ctx.config.tls.cert),
        key: fs.readFileSync(ctx.config.tls.key),
      },
      requestListener
    );
  } else {
    httpServer = http.createServer(requestListener);
  }

  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: ctx.config.maxMessageBytes,
  });

  wss.on('connection', (ws, req) => {
    ws.meta = {
      role: null,
      sessionId: null,
      ip: normalizeIp(req),
      rateWindowStart: nowMs(),
      rateCount: 0,
    };
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        sendError(ws, 'INVALID_MESSAGE', '仅支持文本信令消息');
        return;
      }
      const t = nowMs();
      if (t - ws.meta.rateWindowStart > ctx.config.messageRateWindowMs) {
        ws.meta.rateWindowStart = t;
        ws.meta.rateCount = 0;
      }
      ws.meta.rateCount += 1;
      if (ws.meta.rateCount > ctx.config.messageRateLimit) {
        sendError(ws, 'RATE_LIMITED', ERROR_MESSAGES.RATE_LIMITED);
        try {
          ws.close(1008, 'rate limited');
        } catch {
          // 忽略
        }
        return;
      }
      handleMessage(ctx, ws, data.toString('utf8'));
    });
    ws.on('close', () => {
      if (!ws.meta || !ws.meta.sessionId) {return;}
      if (ws.meta.role === 'device') {
        const session = ctx.sessions.get(ws.meta.sessionId);
        if (session) {handleDeviceDisconnect(ctx, session, ws);}
      } else if (ws.meta.role === 'viewer') {
        const session = ctx.sessions.get(ws.meta.sessionId);
        if (session) {detachViewer(ctx, session, ws, false, true);}
      }
    });
    ws.on('error', () => {
      // 避免未处理的 WebSocket 错误导致进程退出。
    });
  });

  ctx.heartbeatTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        try {
          ws.terminate();
        } catch {
          // 忽略
        }
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        // 忽略
      }
    }
  }, 30000);
  if (typeof ctx.heartbeatTimer.unref === 'function') {ctx.heartbeatTimer.unref();}

  ctx.sweepTimer = setInterval(() => sweep(ctx), ctx.config.sweepIntervalMs);
  if (typeof ctx.sweepTimer.unref === 'function') {ctx.sweepTimer.unref();}

  function start() {
    const port = options.port === undefined ? ctx.config.port : options.port;
    const host = options.host === undefined ? ctx.config.host : options.host;
    return new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, host, () => {
        httpServer.removeListener('error', reject);
        const address = httpServer.address();
        resolve({ host, port: address && typeof address === 'object' ? address.port : port });
      });
    });
  }

  function close() {
    if (ctx.heartbeatTimer) {clearInterval(ctx.heartbeatTimer);}
    if (ctx.sweepTimer) {clearInterval(ctx.sweepTimer);}
    for (const session of ctx.sessions.values()) {
      clearDeviceGraceTimer(session);
    }
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // 忽略
      }
    }
    return new Promise((resolve) => {
      wss.close(() => {
        if (!httpServer.listening) {
          resolve();
          return;
        }
        httpServer.close(() => resolve());
      });
    });
  }

  function stats() {
    let online = 0;
    for (const session of ctx.sessions.values()) {
      if (session.deviceOnline) {online += 1;}
    }
    return { sessions: ctx.sessions.size, devicesOnline: online };
  }

  return { ctx, httpServer, wss, config: ctx.config, start, close, stats };
}

async function main() {
  const config = loadConfigFromEnv(process.env);
  const signaling = createSignalingServer(config);
  const { host, port } = await signaling.start();
  const scheme = config.tls ? 'https' : 'http';
  const wsScheme = config.tls ? 'wss' : 'ws';
  console.log(`Cast signaling server listening on ${scheme}://${host}:${port}`);
  console.log(`Viewer page: ${scheme}://<server-ip>:${port}/`);
  console.log(`Android signaling URL: ${wsScheme}://<server-ip>:${port}/ws`);
  const shutdown = async () => {
    try {
      await signaling.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Server failed to start: ${error.message}`);
    process.exit(1);
  });
}

module.exports = {
  createSignalingServer,
  loadConfigFromEnv,
  DEFAULT_CONFIG,
};
