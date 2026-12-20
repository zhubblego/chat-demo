'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { createSignalingServer, loadConfigFromEnv } = require('../src/server');

function createInbox(ws) {
  const messages = [];
  const waiters = [];
  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    const idx = waiters.findIndex((waiter) => waiter.predicate(msg));
    if (idx >= 0) {
      const [waiter] = waiters.splice(idx, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(msg);
    } else {
      messages.push(msg);
    }
  });
  return {
    next(type, timeoutMs = 2500) {
      const predicate = typeof type === 'function' ? type : (msg) => msg.type === type;
      const idx = messages.findIndex(predicate);
      if (idx >= 0) {
        return Promise.resolve(messages.splice(idx, 1)[0]);
      }
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, timer: null };
        waiter.timer = setTimeout(() => {
          const i = waiters.indexOf(waiter);
          if (i >= 0) {waiters.splice(i, 1);}
          reject(new Error(`timeout waiting for message: ${typeof type === 'string' ? type : 'predicate'}`));
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
    pending() {
      return messages.slice();
    },
  };
}

function connectClient(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function send(ws, message) {
  ws.send(
    JSON.stringify({
      timestamp: Date.now(),
      requestId: `req-${Math.random().toString(16).slice(2)}`,
      ...message,
    })
  );
}

async function setup(t, options = {}) {
  const instance = createSignalingServer({
    host: '127.0.0.1',
    port: 0,
    sweepIntervalMs: 50,
    ...options,
  });
  const address = await instance.start();
  const clients = [];
  t.after(async () => {
    for (const client of clients) {
      try {
        client.terminate();
      } catch {
        // 忽略
      }
    }
    await instance.close();
  });
  return {
    instance,
    wsUrl: `ws://127.0.0.1:${address.port}/ws`,
    httpBase: `http://127.0.0.1:${address.port}`,
    async connect() {
      const ws = await connectClient(this.wsUrl);
      clients.push(ws);
      ws.inbox = createInbox(ws);
      return ws;
    },
  };
}

async function registerDevice(ctx, deviceId, deviceName = 'Test Phone', resumeToken) {
  const device = await ctx.connect();
  send(device, {
    type: 'device-register',
    deviceId,
    payload: { deviceName, resumeToken },
  });
  const ok = await device.inbox.next('register-ok');
  return { device, ok };
}

async function joinViewer(ctx, pairingCode) {
  const viewer = await ctx.connect();
  send(viewer, {
    type: 'viewer-join',
    payload: { pairingCode },
  });
  const ok = await viewer.inbox.next('join-ok');
  return { viewer, ok };
}

test('device register, one-time pairing code, WebRTC signaling relay and state sync', async (t) => {
  const ctx = await setup(t);
  const { device, ok } = await registerDevice(ctx, 'device-00000001');
  const sessionId = ok.payload.sessionId;
  assert.match(ok.payload.pairingCode, /^\d{6}$/);
  assert.equal(ok.payload.resumed, false);
  assert.equal(ok.payload.viewerConnected, false);
  assert.ok(ok.payload.resumeToken.length > 20);
  assert.ok(Array.isArray(ok.payload.iceServers));

  const { viewer, ok: joinOk } = await joinViewer(ctx, ok.payload.pairingCode);
  assert.equal(joinOk.payload.sessionId, sessionId);
  assert.equal(joinOk.payload.deviceName, 'Test Phone');
  assert.ok(joinOk.payload.viewerToken.length > 20);

  const joinedOnDevice = await device.inbox.next('viewer-join');
  assert.equal(joinedOnDevice.sessionId, sessionId);

  send(viewer, { type: 'viewer-ready', payload: {} });
  const viewerReady = await device.inbox.next('viewer-ready');
  assert.equal(viewerReady.sessionId, sessionId);

  send(device, {
    type: 'offer',
    payload: { type: 'offer', sdp: 'v=0\r\no=- test offer', renegotiate: false },
  });
  const offer = await viewer.inbox.next('offer');
  assert.equal(offer.payload.sdp, 'v=0\r\no=- test offer');
  assert.equal(offer.sessionId, sessionId);

  send(viewer, { type: 'answer', payload: { type: 'answer', sdp: 'v=0\r\no=- test answer' } });
  const answer = await device.inbox.next('answer');
  assert.equal(answer.payload.sdp, 'v=0\r\no=- test answer');

  send(device, {
    type: 'ice-candidate',
    payload: { candidate: { candidate: 'candidate:1 1 udp 1 127.0.0.1 9000 typ host', sdpMid: '0', sdpMLineIndex: 0 } },
  });
  const candidateToViewer = await viewer.inbox.next('ice-candidate');
  assert.equal(candidateToViewer.payload.candidate.sdpMid, '0');

  send(viewer, {
    type: 'ice-candidate',
    payload: { candidate: { candidate: 'candidate:2 1 udp 1 127.0.0.1 9001 typ host', sdpMid: '0', sdpMLineIndex: 0 } },
  });
  const candidateToDevice = await device.inbox.next('ice-candidate');
  assert.equal(candidateToDevice.payload.candidate.sdpMid, '0');

  send(device, { type: 'casting-state', payload: { state: 'casting' } });
  const castState = await viewer.inbox.next('casting-state');
  assert.equal(castState.payload.state, 'casting');

  send(device, { type: 'restart-ice', payload: { reason: 'test' } });
  const restart = await viewer.inbox.next('restart-ice');
  assert.equal(restart.payload.reason, 'test');

  const secondViewer = await ctx.connect();
  send(secondViewer, { type: 'viewer-join', payload: { pairingCode: ok.payload.pairingCode } });
  const reused = await secondViewer.inbox.next('error');
  assert.equal(reused.payload.code, 'INVALID_PAIRING_CODE');
});

test('invalid pairing code is rejected without binding viewer', async (t) => {
  const ctx = await setup(t);
  await registerDevice(ctx, 'device-00000002');
  const viewer = await ctx.connect();
  send(viewer, { type: 'viewer-join', payload: { pairingCode: '000000' } });
  const error = await viewer.inbox.next('error');
  assert.equal(error.payload.code, 'INVALID_PAIRING_CODE');
  send(viewer, { type: 'viewer-ready', payload: {} });
  const notJoined = await viewer.inbox.next('error');
  assert.equal(notJoined.payload.code, 'NOT_REGISTERED');
});

test('viewer disconnect issues a new pairing code and allows token resume', async (t) => {
  const ctx = await setup(t);
  const { device, ok } = await registerDevice(ctx, 'device-00000003');
  const first = await joinViewer(ctx, ok.payload.pairingCode);
  await device.inbox.next('viewer-join');

  first.viewer.terminate();
  const left = await device.inbox.next('viewer-leave');
  assert.equal(left.payload.reason, 'disconnect');
  const refreshed = await device.inbox.next('pairing-code');
  assert.match(refreshed.payload.pairingCode, /^\d{6}$/);
  assert.notEqual(refreshed.payload.pairingCode, ok.payload.pairingCode);

  const resumed = await ctx.connect();
  send(resumed, {
    type: 'viewer-join',
    payload: { viewerToken: first.ok.payload.viewerToken, sessionId: first.ok.payload.sessionId },
  });
  const joinOk = await resumed.inbox.next('join-ok');
  assert.equal(joinOk.payload.sessionId, ok.payload.sessionId);
  const rejoined = await device.inbox.next('viewer-join');
  assert.equal(rejoined.payload.resumed, true);

  send(resumed, { type: 'viewer-leave', payload: {} });
  const leftAgain = await device.inbox.next('viewer-leave');
  assert.equal(leftAgain.payload.reason, 'leave');
  await device.inbox.next('pairing-code');

  const afterLeave = await ctx.connect();
  send(afterLeave, { type: 'viewer-join', payload: { viewerToken: first.ok.payload.viewerToken } });
  const invalid = await afterLeave.inbox.next('error');
  assert.equal(invalid.payload.code, 'INVALID_VIEWER_TOKEN');
});

test('device signaling disconnect keeps viewer attached and resume reuses the session', async (t) => {
  const ctx = await setup(t, { deviceGraceMs: 500 });
  const { device, ok } = await registerDevice(ctx, 'device-00000004');
  const { viewer } = await joinViewer(ctx, ok.payload.pairingCode);
  await device.inbox.next('viewer-join');
  send(device, { type: 'casting-state', payload: { state: 'casting' } });
  await viewer.inbox.next('casting-state');

  device.terminate();
  const offline = await viewer.inbox.next('error');
  assert.equal(offline.payload.code, 'DEVICE_OFFLINE');

  const replacement = await ctx.connect();
  send(replacement, {
    type: 'device-register',
    deviceId: 'device-00000004',
    payload: { deviceName: 'Test Phone', resumeToken: ok.payload.resumeToken },
  });
  const resumed = await replacement.inbox.next('register-ok');
  assert.equal(resumed.payload.resumed, true);
  assert.equal(resumed.payload.sessionId, ok.payload.sessionId);
  assert.equal(resumed.payload.viewerConnected, true);

  send(replacement, {
    type: 'offer',
    payload: { type: 'offer', sdp: 'v=0\r\no=- resumed offer', renegotiate: false },
  });
  const offer = await viewer.inbox.next('offer');
  assert.equal(offer.payload.sdp, 'v=0\r\no=- resumed offer');
});

test('offline device grace expiry ends the session and notifies viewer', async (t) => {
  const ctx = await setup(t, { deviceGraceMs: 120 });
  const { device, ok } = await registerDevice(ctx, 'device-00000005');
  const { viewer } = await joinViewer(ctx, ok.payload.pairingCode);
  await device.inbox.next('viewer-join');

  device.terminate();
  const offline = await viewer.inbox.next('error');
  assert.equal(offline.payload.code, 'DEVICE_OFFLINE');
  const ended = await viewer.inbox.next('error');
  assert.equal(ended.payload.code, 'SESSION_ENDED');
});

test('join failures are rate limited per IP', async (t) => {
  const ctx = await setup(t, { joinFailureLimit: 2, joinFailureWindowMs: 5000 });
  await registerDevice(ctx, 'device-00000006');
  const viewer = await ctx.connect();
  send(viewer, { type: 'viewer-join', payload: { pairingCode: '111111' } });
  assert.equal((await viewer.inbox.next('error')).payload.code, 'INVALID_PAIRING_CODE');
  send(viewer, { type: 'viewer-join', payload: { pairingCode: '222222' } });
  assert.equal((await viewer.inbox.next('error')).payload.code, 'INVALID_PAIRING_CODE');
  send(viewer, { type: 'viewer-join', payload: { pairingCode: '333333' } });
  const limited = await viewer.inbox.next('error');
  assert.equal(limited.payload.code, 'RATE_LIMITED');
});

test('HTTP endpoints serve viewer page, CSP headers and health status', async (t) => {
  const ctx = await setup(t);
  await registerDevice(ctx, 'device-00000007');

  const healthResponse = await fetch(`${ctx.httpBase}/health`);
  assert.equal(healthResponse.status, 200);
  const health = await healthResponse.json();
  assert.equal(health.ok, true);
  assert.equal(health.devicesOnline, 1);
  assert.equal(health.sessions, 1);

  const pageResponse = await fetch(`${ctx.httpBase}/`);
  assert.equal(pageResponse.status, 200);
  assert.match(pageResponse.headers.get('content-security-policy'), /default-src 'self'/);
  const html = await pageResponse.text();
  assert.match(html, /投屏观看/);

  const scriptResponse = await fetch(`${ctx.httpBase}/app.js`);
  assert.equal(scriptResponse.status, 200);
  assert.match(scriptResponse.headers.get('content-type'), /javascript/);

  const missing = await fetch(`${ctx.httpBase}/not-found`);
  assert.equal(missing.status, 404);
});

test('environment config builds ICE servers and ephemeral TURN credentials', () => {
  const config = loadConfigFromEnv({
    STUN_URLS: 'stun:stun.example.org:3478',
    TURN_URLS: 'turn:turn.example.org:3478',
    TURN_SECRET: 'shared-secret',
    TURN_TTL_SECONDS: '600',
  });
  assert.equal(config.iceServers[0].urls[0], 'stun:stun.example.org:3478');
  assert.equal(config.turn.secret, 'shared-secret');
  assert.equal(config.turn.ttlSec, 600);
});
