'use strict';

(function () {
  const SESSION_KEY = 'airplay_viewer_session';
  const MAX_RECOVERY_ATTEMPTS = 5;
  const DEFAULT_ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

  const LOG_PREFIX = '[AirPlay]';
  const elements = {};
  const state = {
    ws: null,
    wsGeneration: 0,
    wsRetryTimer: null,
    wsRetryAttempt: 0,
    manualClose: false,
    joined: false,
    joining: false,
    isResume: false,
    sessionId: null,
    viewerToken: null,
    deviceName: '',
    iceServers: DEFAULT_ICE_SERVERS,
    pc: null,
    pendingCandidates: [],
    castingState: 'waiting',
    paused: false,
    offerQueue: Promise.resolve(),
    statsTimer: null,
    lastBytes: 0,
    lastBytesTs: 0,
    lastFrames: 0,
    lastFramesTs: 0,
    recoveryAttempts: 0,
    localCandidateCount: 0,
    remoteCandidateCount: 0,
    candidateErrorCount: 0,
    firstFrameLogged: false,
    lastPairKey: null,
    lastStatsLogAt: 0,
    recoveryTimer: null,
    fallbackTimer: null,
    videoWidth: 0,
    videoHeight: 0,
    lastLayoutKey: '',
    view: 'pairing',
  };

  function logInfo(message, data) {
    if (data === undefined) {console.info(LOG_PREFIX, message);}
    else {console.info(LOG_PREFIX, message, data);}
  }

  function logWarn(message, data) {
    if (data === undefined) {console.warn(LOG_PREFIX, message);}
    else {console.warn(LOG_PREFIX, message, data);}
  }

  function logError(message, data) {
    if (data === undefined) {console.error(LOG_PREFIX, message);}
    else {console.error(LOG_PREFIX, message, data);}
  }

  function sdpSummary(sdp) {
    if (typeof sdp !== 'string') {return { present: false };}
    const mlines = sdp
      .split(/\r?\n/)
      .filter((line) => line.startsWith('m='))
      .map((line) => line.split(' ')[0]);
    return { bytes: sdp.length, mlines };
  }

  function parseCandidateLine(line) {
    if (typeof line !== 'string' || !line) {return { present: false };}
    const parts = line.trim().split(/\s+/);
    const protocol = parts[2] || '?';
    const address = parts[4] || '?';
    const port = parts[5] || '?';
    const typIndex = parts.indexOf('typ');
    const type = typIndex >= 0 && parts[typIndex + 1] ? parts[typIndex + 1] : '?';
    return {
      type,
      protocol,
      address,
      port,
      mdns: address.toLowerCase().endsWith('.local'),
    };
  }

  function iceServerSummary(servers) {
    if (!Array.isArray(servers)) {return [];}
    return servers
      .map((server) => {
        if (!server) {return null;}
        if (Array.isArray(server.urls)) {return server.urls.join(',');}
        return typeof server.urls === 'string' ? server.urls : null;
      })
      .filter(Boolean);
  }

  function cacheElements() {
    elements.stage = document.getElementById('stage');
    elements.pairScreen = document.getElementById('pairing-screen');
    elements.videoArea = document.getElementById('video-area');
    elements.video = document.getElementById('screen');
    elements.overlay = document.getElementById('overlay');
    elements.overlaySpinner = document.getElementById('overlay-spinner');
    elements.overlayText = document.getElementById('overlay-text');
    elements.statusPill = document.getElementById('status-pill');
    elements.statusText = document.getElementById('status-text');
    elements.pairForm = document.getElementById('pair-form');
    elements.pairInput = document.getElementById('pair-code');
    elements.connectButton = document.getElementById('connect-button');
    elements.pairError = document.getElementById('pair-error');
    elements.deviceName = document.getElementById('device-name');
    elements.sessionMeta = document.getElementById('session-meta');
    elements.fullscreenButton = document.getElementById('fullscreen-button');
    elements.reconnectButton = document.getElementById('reconnect-button');
    elements.disconnectButton = document.getElementById('disconnect-button');
    elements.statState = document.getElementById('stat-state');
    elements.statResolution = document.getElementById('stat-resolution');
    elements.statFps = document.getElementById('stat-fps');
    elements.statBitrate = document.getElementById('stat-bitrate');
    elements.statRtt = document.getElementById('stat-rtt');
    elements.statIce = document.getElementById('stat-ice');
  }

  function makeRequestId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function wsUrl() {
    const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${scheme}//${window.location.host}/ws`;
  }

  function saveSession() {
    try {
      sessionStorage.setItem(
        SESSION_KEY,
        JSON.stringify({
          sessionId: state.sessionId,
          viewerToken: state.viewerToken,
          deviceName: state.deviceName,
        })
      );
    } catch {
      // 忽略存储失败
    }
  }

  function loadSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) {return null;}
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.viewerToken !== 'string' || typeof parsed.sessionId !== 'string') {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function clearSavedSession() {
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // 忽略清理失败
    }
  }

  function setStatus(kind, text, statText) {
    elements.statusPill.className = `status-pill status-${kind}`;
    elements.statusText.textContent = text;
    if (statText !== undefined) {
      elements.statState.textContent = statText;
    }
  }

  function setStatState(text) {
    elements.statState.textContent = text;
  }

  function showOverlay(text, spinner) {
    elements.overlayText.textContent = text;
    elements.overlaySpinner.classList.toggle('hidden', !spinner);
    elements.overlay.classList.remove('hidden');
  }

  function hideOverlay() {
    elements.overlay.classList.add('hidden');
  }

  function resetStatsDisplay() {
    elements.statResolution.textContent = '—';
    elements.statFps.textContent = '—';
    elements.statBitrate.textContent = '—';
    elements.statRtt.textContent = '—';
    if (elements.statIce) {elements.statIce.textContent = '—';}
  }

  function candidateLabel(stat) {
    if (!stat) {return '?';}
    const type = stat.candidateType || '?';
    let address = '';
    if (typeof stat.address === 'string') {address = stat.address;}
    else if (typeof stat.ip === 'string') {address = stat.ip;}
    if (type === 'host' && address.toLowerCase().endsWith('.local')) {
      return 'host(mdns)';
    }
    if (type === 'relay' && typeof stat.relayProtocol === 'string' && stat.relayProtocol) {
      return `relay(${stat.relayProtocol})`;
    }
    return type;
  }

  function candidateDebugInfo(stat) {
    if (!stat) {return null;}
    const info = {
      type: stat.candidateType,
      protocol: stat.protocol,
      port: stat.port,
      networkType: stat.networkType,
      relayProtocol: stat.relayProtocol,
    };
    const address = typeof stat.address === 'string' ? stat.address : stat.ip;
    if (typeof address === 'string') {info.address = address;}
    if (typeof stat.url === 'string') {info.url = stat.url.split('?')[0];}
    return info;
  }

  function summarizeCandidates(candidates, statType) {
    const counts = new Map();
    for (const stat of candidates.values()) {
      if (stat.type !== statType) {continue;}
      const label = candidateLabel(stat);
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([label, count]) => `${label}×${count}`)
      .join(', ');
  }

  function updateIceDetail(explicitText) {
    if (!elements.statIce) {return;}
    if (typeof explicitText === 'string') {
      elements.statIce.textContent = explicitText;
      return;
    }
    const pc = state.pc;
    if (!pc) {
      elements.statIce.textContent = '—';
      return;
    }
    const ice = pc.iceConnectionState || 'new';
    let text = `${ice} · 本${state.localCandidateCount}/远${state.remoteCandidateCount}`;
    if (state.candidateErrorCount > 0) {
      text += `/错${state.candidateErrorCount}`;
    }
    elements.statIce.textContent = text;
  }

  function updateVideoLayout() {
    const area = elements.videoArea;
    const stage = elements.stage;
    if (!area || !stage) {return;}
    if (state.view !== 'stage') {
      area.style.width = '';
      area.style.height = '';
      area.classList.remove('portrait', 'landscape');
      state.lastLayoutKey = '';
      return;
    }
    const videoWidth = state.videoWidth || elements.video.videoWidth || 0;
    const videoHeight = state.videoHeight || elements.video.videoHeight || 0;
    if (!videoWidth || !videoHeight) {
      area.style.width = '';
      area.style.height = '';
      area.classList.remove('portrait', 'landscape');
      return;
    }
    const stageStyle = window.getComputedStyle(stage);
    const padLeft = Number.parseFloat(stageStyle.paddingLeft) || 0;
    const padRight = Number.parseFloat(stageStyle.paddingRight) || 0;
    const padTop = Number.parseFloat(stageStyle.paddingTop) || 0;
    const padBottom = Number.parseFloat(stageStyle.paddingBottom) || 0;
    const availWidth = Math.max(1, stage.clientWidth - padLeft - padRight);
    const availHeight = Math.max(1, stage.clientHeight - padTop - padBottom);
    const aspect = videoWidth / videoHeight;
    let width = availWidth;
    let height = width / aspect;
    if (height > availHeight) {
      height = availHeight;
      width = height * aspect;
    }
    const targetWidth = Math.max(1, Math.floor(width));
    const targetHeight = Math.max(1, Math.floor(height));
    const portrait = videoHeight > videoWidth;
    const nextWidth = `${targetWidth}px`;
    const nextHeight = `${targetHeight}px`;
    if (area.style.width !== nextWidth) {area.style.width = nextWidth;}
    if (area.style.height !== nextHeight) {area.style.height = nextHeight;}
    area.classList.toggle('portrait', portrait);
    area.classList.toggle('landscape', !portrait);
    const key = `${videoWidth}x${videoHeight}|${targetWidth}x${targetHeight}|${portrait ? 'p' : 'l'}`;
    if (state.lastLayoutKey !== key) {
      state.lastLayoutKey = key;
      logInfo('video layout adapted', {
        videoWidth,
        videoHeight,
        orientation: portrait ? 'portrait' : 'landscape',
        containerWidth: targetWidth,
        containerHeight: targetHeight,
      });
    }
  }

  function setView(view) {
    state.view = view;
    const stage = view === 'stage';
    elements.pairScreen.classList.toggle('hidden', stage);
    elements.videoArea.classList.toggle('hidden', !stage);
    elements.disconnectButton.classList.toggle('hidden', !stage);
    elements.reconnectButton.disabled = !stage;
    elements.fullscreenButton.disabled = true;
    if (!stage) {
      elements.deviceName.textContent = '未连接设备';
      elements.sessionMeta.textContent = '';
      hideOverlay();
    }
    updateVideoLayout();
    if (stage) {window.requestAnimationFrame(updateVideoLayout);}
  }

  function setConnectBusy(busy) {
    elements.connectButton.disabled = busy;
    elements.pairInput.disabled = busy;
    elements.connectButton.textContent = busy ? '连接中…' : '连接设备';
  }

  function showPairingError(message) {
    elements.pairError.textContent = message || '';
  }

  function closeSocket(silent) {
    const ws = state.ws;
    state.ws = null;
    state.wsGeneration += 1;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close(1000, 'client close');
      } catch {
        // 忽略关闭异常
      }
    }
    if (silent) {
      clearTimeout(state.wsRetryTimer);
      state.wsRetryTimer = null;
    }
  }

  function openSocket(joinPayload, isResume) {
    closeSocket(true);
    state.isResume = Boolean(isResume);
    state.manualClose = false;
    state.joined = false;
    const generation = ++state.wsGeneration;
    let ws;
    try {
      ws = new WebSocket(wsUrl());
    } catch {
      handleSocketUnavailable();
      return;
    }
    state.ws = ws;
    setStatus('connecting', '正在连接信令…');
    logInfo('connecting signaling', { resume: state.isResume, url: wsUrl() });

    ws.onopen = () => {
      if (generation !== state.wsGeneration) {return;}
      state.wsRetryAttempt = 0;
      logInfo('signaling open');
      sendMessage('viewer-join', joinPayload);
    };

    ws.onmessage = (event) => {
      if (generation !== state.wsGeneration) {return;}
      let message;
      try {
        message = JSON.parse(event.data);
      } catch (error) {
        logWarn('invalid signaling json', String(error));
        return;
      }
      if (!message || typeof message.type !== 'string') {return;}
      if (message.type !== 'ice-candidate') {
        logInfo(`signal <- ${message.type}`);
      }
      handleMessage(message);
    };

    ws.onclose = (event) => {
      if (generation !== state.wsGeneration) {return;}
      state.ws = null;
      logWarn('signaling closed', {
        code: event.code,
        reason: event.reason,
        wasClean: event.wasClean,
        manualClose: state.manualClose,
      });
      if (state.manualClose) {return;}
      onSocketClosed();
    };

    ws.onerror = (event) => {
      logWarn('signaling socket error', { type: event && event.type });
    };
  }

  function onSocketClosed() {
    if (!state.joined || !state.viewerToken || !state.sessionId) {
      state.joining = false;
      setConnectBusy(false);
      setStatus('error', '无法连接信令服务');
      if (state.view === 'stage') {
        setView('pairing');
      }
      showPairingError('无法连接信令服务，请检查服务器地址与网络后重试');
      return;
    }
    setStatus('reconnecting', '信令连接中断，正在重连…', '重连中');
    if (!isConnected()) {
      showOverlay('信令连接中断，正在重连…', true);
    }
    scheduleSocketRetry();
  }

  function handleSocketUnavailable() {
    state.joining = false;
    setConnectBusy(false);
    setStatus('error', '无法连接信令服务');
    showPairingError('无法建立 WebSocket 连接，请检查服务器地址');
  }

  function scheduleSocketRetry() {
    if (state.manualClose || !state.viewerToken || !state.sessionId) {return;}
    clearTimeout(state.wsRetryTimer);
    const delay = Math.min(1000 * Math.pow(2, state.wsRetryAttempt), 15000);
    state.wsRetryAttempt = Math.min(state.wsRetryAttempt + 1, 5);
    state.wsRetryTimer = setTimeout(() => {
      if (state.manualClose || !state.viewerToken || !state.sessionId) {return;}
      openSocket({ viewerToken: state.viewerToken, sessionId: state.sessionId }, true);
    }, delay);
  }

  function sendMessage(type, payload) {
    const ws = state.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {return false;}
    const envelope = {
      type,
      requestId: makeRequestId(),
      timestamp: Date.now(),
      payload: payload || {},
    };
    if (state.sessionId) {envelope.sessionId = state.sessionId;}
    try {
      ws.send(JSON.stringify(envelope));
      if (type !== 'ice-candidate') {logInfo(`signal -> ${type}`);}
      return true;
    } catch (error) {
      logWarn(`failed to send ${type}`, String(error));
      return false;
    }
  }

  function handleMessage(message) {
    const payload = message.payload && typeof message.payload === 'object' ? message.payload : {};
    switch (message.type) {
      case 'join-ok':
        handleJoinOk(payload);
        break;
      case 'offer':
        handleOffer(payload);
        break;
      case 'ice-candidate':
        handleRemoteCandidate(payload);
        break;
      case 'casting-state':
        handleCastingState(payload);
        break;
      case 'restart-ice':
        handleRemoteRestartIce();
        break;
      case 'error':
        handleServerError(payload);
        break;
      default:
        break;
    }
  }

  function handleJoinOk(payload) {
    state.joined = true;
    state.joining = false;
    state.sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : state.sessionId;
    state.viewerToken = typeof payload.viewerToken === 'string' ? payload.viewerToken : state.viewerToken;
    state.deviceName = typeof payload.deviceName === 'string' ? payload.deviceName : state.deviceName;
    if (Array.isArray(payload.iceServers)) {
      // 内置局域网观看服务会下发空数组，避免无意义的 STUN 请求。
      state.iceServers = payload.iceServers;
    }
    state.wsRetryAttempt = 0;
    saveSession();
    setConnectBusy(false);
    showPairingError('');
    setView('stage');
    elements.deviceName.textContent = state.deviceName || 'Android 设备';
    elements.sessionMeta.textContent = state.sessionId ? `会话 ${state.sessionId.slice(0, 8)}` : '';
    logInfo('join-ok', {
      deviceName: state.deviceName,
      sessionIdPrefix: state.sessionId ? state.sessionId.slice(0, 8) : null,
      iceServers: iceServerSummary(state.iceServers),
      livePc: Boolean(state.pc && state.pc.connectionState === 'connected'),
    });

    const livePc = state.pc && state.pc.connectionState === 'connected';
    if (livePc) {
      // 信令重连但媒体连接仍在：不重建 PeerConnection，仅同步状态。
      if (state.paused) {
        setStatus('paused', '已暂停', '已暂停');
        showOverlay('投屏已暂停', false);
      } else {
        setStatus('playing', '播放中', '播放中');
        hideOverlay();
        elements.fullscreenButton.disabled = false;
      }
      return;
    }
    setStatus('connecting', '已连接信令，等待设备画面…', '等待画面');
    showOverlay('正在建立安全连接…', true);
    sendMessage('viewer-ready', {});
  }

  function handleServerError(payload) {
    const code = typeof payload.code === 'string' ? payload.code : '';
    const message = typeof payload.message === 'string' ? payload.message : '发生未知错误';
    logWarn('server error', { code, message });

    if (!state.joined) {
      state.joining = false;
      state.isResume = false;
      closeSocket(true);
      setConnectBusy(false);
      if (code === 'INVALID_VIEWER_TOKEN') {
        clearSavedSession();
        resetJoinedState();
        setView('pairing');
        showPairingError('观看凭证已过期，请输入手机上的新配对码');
        setStatus('idle', '未连接');
        return;
      }
      if (state.view === 'stage') {
        resetJoinedState();
        setView('pairing');
      }
      if (code === 'RATE_LIMITED') {
        setStatus('error', '尝试过于频繁');
        showPairingError('尝试次数过多，请稍后再试');
      } else {
        setStatus('error', '配对失败');
        showPairingError(message);
      }
      return;
    }

    if (code === 'DEVICE_OFFLINE') {
      setStatus('reconnecting', '设备信令断开，正在等待重连…', '等待设备');
      if (!isConnected()) {
        showOverlay('等待设备重新连接…', true);
      }
      return;
    }

    if (code === 'SESSION_ENDED') {
      clearSavedSession();
      closePeerConnection();
      resetJoinedState();
      closeSocket(true);
      showPairingView('投屏会话已结束，请输入手机上的新配对码');
      return;
    }

    if (code === 'MEDIA_RECOVERY_FAILED') {
      setStatus('error', '媒体连接恢复失败', '恢复失败');
      showOverlay('连接恢复失败，请点击“重新连接”', false);
      return;
    }

    if (code === 'VIEWER_BUSY') {
      clearSavedSession();
      closePeerConnection();
      resetJoinedState();
      closeSocket(true);
      showPairingView('当前已有观看端连接，请稍后重新配对');
      return;
    }

    setStatus('error', message, '异常');
    showOverlay(message, false);
  }

  function resetJoinedState() {
    closePeerConnection();
    state.pendingCandidates = [];
    state.localCandidateCount = 0;
    state.remoteCandidateCount = 0;
    state.candidateErrorCount = 0;
    state.videoWidth = 0;
    state.videoHeight = 0;
    state.lastLayoutKey = '';
    updateIceDetail();
    updateVideoLayout();
    state.joined = false;
    state.joining = false;
    state.sessionId = null;
    state.viewerToken = null;
    state.deviceName = '';
    state.castingState = 'waiting';
    state.paused = false;
    cancelRecovery();
    state.recoveryAttempts = 0;
    stopStatsLoop();
    resetStatsDisplay();
    setStatState('等待设备');
  }

  function showPairingView(message) {
    clearTimeout(state.wsRetryTimer);
    state.wsRetryTimer = null;
    resetJoinedState();
    setView('pairing');
    setConnectBusy(false);
    setStatus('idle', '未连接');
    showPairingError(message || '');
  }

  function handleOffer(payload) {
    const offerId = typeof payload.offerId === 'string' && payload.offerId ? payload.offerId : null;
    state.offerQueue = state.offerQueue
      .then(() => applyOffer(payload, offerId))
      .catch((error) => {
        onMediaFailure(error && error.message ? error.message : '处理远端 Offer 失败');
      });
  }

  async function applyOffer(payload, offerId) {
    if (!payload || typeof payload.sdp !== 'string' || !payload.sdp) {return;}
    const offer = { type: 'offer', sdp: payload.sdp };
    const renegotiate = payload.renegotiate === true;
    logInfo('offer received', {
      offerId,
      renegotiate,
      sdp: sdpSummary(payload.sdp),
      existingPc: Boolean(state.pc),
      existingConnectionState: state.pc ? state.pc.connectionState : null,
    });

    if (renegotiate && state.pc && state.pc.signalingState !== 'closed') {
      const pc = state.pc;
      try {
        await pc.setRemoteDescription(offer);
        if (state.pc !== pc) {return;}
        await flushPendingCandidates(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (state.pc !== pc) {return;}
        sendAnswer(offerId);
        if (state.paused) {
          setStatus('paused', '已暂停', '已暂停');
        } else {
          setStatus('connecting', '正在重新协商媒体连接…', '连接中');
          showOverlay('正在重新协商媒体连接…', true);
        }
        return;
      } catch (error) {
        logWarn('renegotiation offer failed, rebuilding peer connection', String(error));
      }
    }
    await applyFreshOffer(offer, offerId);
  }

  async function applyFreshOffer(offer, offerId) {
    const pc = createPeerConnection();
    state.localCandidateCount = 0;
    state.remoteCandidateCount = state.pendingCandidates.length;
    state.candidateErrorCount = 0;
    updateIceDetail();
    try {
      await pc.setRemoteDescription(offer);
      if (state.pc !== pc) {return;}
      await flushPendingCandidates(pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (state.pc !== pc) {return;}
      sendAnswer(offerId);
      if (state.paused) {
        setStatus('paused', '已暂停', '已暂停');
        showOverlay('投屏已暂停', false);
      } else {
        setStatus('connecting', '已收到设备画面，正在建立连接…', '连接中');
        showOverlay('正在建立安全连接…', true);
      }
    } catch (error) {
      logError('apply fresh offer failed', String(error));
      if (state.pc === pc) {closePeerConnection();}
      throw error;
    }
  }

  function sendAnswer(offerId) {
    const pc = state.pc;
    if (!pc || !pc.localDescription) {return;}
    logInfo('answer ready', {
      offerId,
      sdp: sdpSummary(pc.localDescription.sdp),
      signalingState: pc.signalingState,
    });
    const payload = { type: 'answer', sdp: pc.localDescription.sdp };
    if (offerId) {payload.offerId = offerId;}
    sendMessage('answer', payload);
  }

  function createPeerConnection() {
    closePeerConnection();
    const pc = new RTCPeerConnection({
      iceServers: state.iceServers,
      bundlePolicy: 'max-bundle',
    });
    state.pc = pc;
    state.lastBytes = 0;
    state.lastBytesTs = 0;
    state.lastFrames = 0;
    state.lastFramesTs = 0;
    state.firstFrameLogged = false;
    state.lastPairKey = null;
    state.lastStatsLogAt = 0;
    logInfo('create RTCPeerConnection', { iceServers: iceServerSummary(state.iceServers) });

    pc.ontrack = (event) => {
      if (pc !== state.pc) {return;}
      logInfo('ontrack', {
        kind: event.track.kind,
        id: event.track.id,
        streams: event.streams ? event.streams.length : 0,
      });
      let stream = event.streams && event.streams[0];
      if (!stream) {
        stream = new MediaStream([event.track]);
      }
      elements.video.srcObject = stream;
      const playPromise = elements.video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // 若浏览器阻止自动播放，用户点击画面即可继续。
        });
      }
      if (pc.connectionState === 'connected') {
        onPeerConnected();
      }
    };

    pc.onicecandidate = (event) => {
      if (pc !== state.pc) {return;}
      if (!event.candidate) {
        logInfo('local candidate gathering complete');
        return;
      }
      state.localCandidateCount += 1;
      updateIceDetail();
      const candidate = event.candidate;
      logInfo('local candidate', {
        ...parseCandidateLine(candidate.candidate),
        sdpMid: candidate.sdpMid,
        sdpMLineIndex: candidate.sdpMLineIndex,
      });
      sendMessage('ice-candidate', {
        candidate: {
          candidate: candidate.candidate,
          sdpMid: candidate.sdpMid,
          sdpMLineIndex: candidate.sdpMLineIndex,
        },
      });
    };

    pc.onicecandidateerror = (event) => {
      if (pc !== state.pc) {return;}
      state.candidateErrorCount += 1;
      updateIceDetail();
      const rawUrl = typeof event.url === 'string' ? event.url.split('?')[0] : undefined;
      logWarn('ice candidate error', {
        errorCode: event.errorCode,
        errorText: event.errorText,
        url: rawUrl,
        address: event.address,
        port: event.port,
        hostCandidate: event.hostCandidate,
      });
    };

    pc.onicegatheringstatechange = () => {
      if (pc !== state.pc) {return;}
      logInfo('iceGatheringState', pc.iceGatheringState);
    };

    pc.onsignalingstatechange = () => {
      if (pc !== state.pc) {return;}
      logInfo('signalingState', pc.signalingState);
    };

    pc.oniceconnectionstatechange = () => {
      if (pc !== state.pc) {return;}
      logInfo('iceConnectionState', pc.iceConnectionState);
      updateIceDetail();
    };

    pc.onconnectionstatechange = () => {
      if (pc !== state.pc) {return;}
      logInfo('connectionState', pc.connectionState);
      updateIceDetail();
      handlePeerState(pc.connectionState);
    };

    return pc;
  }

  function closePeerConnection() {
    clearTimeout(state.fallbackTimer);
    state.fallbackTimer = null;
    const pc = state.pc;
    state.pc = null;
    state.lastBytes = 0;
    state.lastBytesTs = 0;
    state.lastFrames = 0;
    state.lastFramesTs = 0;
    state.firstFrameLogged = false;
    state.lastPairKey = null;
    state.lastStatsLogAt = 0;
    if (pc) {logInfo('closing RTCPeerConnection');}
    stopStatsLoop();
    if (pc) {
      pc.ontrack = null;
      pc.onicecandidate = null;
      pc.onicecandidateerror = null;
      pc.onicegatheringstatechange = null;
      pc.onsignalingstatechange = null;
      pc.oniceconnectionstatechange = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // 忽略关闭异常
      }
    }
    if (elements.video) {
      try {
        elements.video.pause();
      } catch {
        // 忽略暂停异常
      }
      elements.video.srcObject = null;
    }
  }

  function handleRemoteCandidate(payload) {
    if (!payload || !payload.candidate) {return;}
    const raw = payload.candidate;
    if (!raw || typeof raw.candidate !== 'string' || !raw.candidate) {return;}
    state.remoteCandidateCount += 1;
    updateIceDetail();
    const candidate = {
      candidate: raw.candidate,
      sdpMid: typeof raw.sdpMid === 'string' ? raw.sdpMid : '',
      sdpMLineIndex: typeof raw.sdpMLineIndex === 'number' ? raw.sdpMLineIndex : 0,
    };
    logInfo('remote candidate (android)', {
      ...parseCandidateLine(raw.candidate),
      sdpMid: candidate.sdpMid,
      sdpMLineIndex: candidate.sdpMLineIndex,
    });
    const pc = state.pc;
    if (!pc || !pc.remoteDescription) {
      state.pendingCandidates.push(candidate);
      if (state.pendingCandidates.length > 64) {
        state.pendingCandidates.shift();
      }
      logInfo('buffer remote candidate until remote description', {
        pending: state.pendingCandidates.length,
      });
      return;
    }
    pc.addIceCandidate(candidate).catch((error) => {
      logWarn('addIceCandidate failed', {
        error: String(error),
        candidate: parseCandidateLine(raw.candidate),
      });
    });
  }

  async function flushPendingCandidates(pc) {
    if (!pc || pc !== state.pc) {return;}
    const pending = state.pendingCandidates.slice();
    state.pendingCandidates = [];
    for (const candidate of pending) {
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        // 忽略单个候选失败
      }
    }
  }

  function handlePeerState(connectionState) {
    if (!state.joined) {return;}
    switch (connectionState) {
      case 'connected':
        onPeerConnected();
        break;
      case 'connecting':
      case 'new':
        if (!state.paused) {
          setStatus('connecting', '正在连接媒体…', '连接中');
          showOverlay('正在建立安全连接…', true);
        }
        break;
      case 'disconnected':
        if (!state.paused) {
          setStatus('reconnecting', '媒体连接中断，正在尝试恢复…', '重连中');
          showOverlay('连接中断，正在重连…', true);
          scheduleRecovery();
        }
        break;
      case 'failed':
        if (!state.paused) {
          setStatus('reconnecting', '媒体连接失败，正在重连…', '重连中');
          showOverlay('媒体连接失败，正在重连…', true);
          scheduleRecovery();
        }
        break;
      default:
        break;
    }
  }

  function onPeerConnected() {
    cancelRecovery();
    state.recoveryAttempts = 0;
    elements.fullscreenButton.disabled = false;
    logInfo('PeerConnection connected', {
      castingState: state.castingState,
      paused: state.paused,
    });
    if (state.castingState === 'paused' || state.paused) {
      setStatus('paused', '已暂停', '已暂停');
      showOverlay('投屏已暂停', false);
      return;
    }
    if (state.castingState === 'waiting' || state.castingState === 'stopped') {
      state.castingState = 'casting';
    }
    setStatus('playing', '播放中', '播放中');
    hideOverlay();
    startStatsLoop();
  }

  function handleCastingState(payload) {
    const next = typeof payload.state === 'string' ? payload.state : '';
    if (!next) {return;}
    logInfo('casting-state from device', {
      state: next,
      previous: state.castingState,
      connected: isConnected(),
    });
    state.castingState = next;

    if (next === 'paused') {
      state.paused = true;
      setStatus('paused', '已暂停', '已暂停');
      showOverlay('投屏已暂停', false);
      return;
    }
    if (next === 'casting') {
      state.paused = false;
      if (isConnected()) {
        onPeerConnected();
      } else {
        setStatus('connecting', '等待画面建立…', '等待画面');
        showOverlay('正在建立安全连接…', true);
        if (!state.pc) {
          sendMessage('viewer-ready', {});
        }
      }
      return;
    }
    if (next === 'waiting') {
      state.paused = false;
      if (!state.pc) {
        setStatus('connecting', '等待设备开始投屏', '等待设备');
        showOverlay('等待设备开始投屏…', true);
      }
      return;
    }
    if (next === 'stopped') {
      state.paused = false;
      closePeerConnection();
      resetStatsDisplay();
      setStatus('stopped', '设备已停止投屏', '已停止');
      showOverlay('设备已停止投屏', false);
      elements.fullscreenButton.disabled = true;
      return;
    }
    if (next === 'error') {
      setStatus('error', '设备端发生异常', '异常');
      showOverlay('设备端发生异常，请查看手机应用提示', false);
    }
  }

  function handleRemoteRestartIce() {
    if (!state.joined) {return;}
    logWarn('restart-ice notice from device', {
      hasPc: Boolean(state.pc),
      connected: isConnected(),
      iceConnectionState: state.pc ? state.pc.iceConnectionState : null,
    });
    if (!state.pc) {
      sendMessage('viewer-ready', {});
      return;
    }
    if (isConnected()) {return;}
    setStatus('reconnecting', '设备正在重连媒体通道…', '重连中');
    showOverlay('设备正在重连媒体通道…', true);
    clearTimeout(state.fallbackTimer);
    state.fallbackTimer = setTimeout(() => {
      if (!isConnected() && state.joined) {
        sendMessage('viewer-ready', {});
      }
    }, 3000);
  }

  function onMediaFailure(message) {
    if (!state.joined) {return;}
    logError('media failure', message);
    setStatus('error', '媒体连接失败', '异常');
    showOverlay(message || '媒体连接失败', false);
    scheduleRecovery();
  }

  function isConnected() {
    return Boolean(state.pc && state.pc.connectionState === 'connected');
  }

  function cancelRecovery() {
    clearTimeout(state.recoveryTimer);
    clearTimeout(state.fallbackTimer);
    state.recoveryTimer = null;
    state.fallbackTimer = null;
  }

  function scheduleRecovery() {
    if (!state.joined || state.manualClose) {return;}
    cancelRecovery();
    if (state.recoveryAttempts >= MAX_RECOVERY_ATTEMPTS) {
      setStatus('error', '连接恢复失败', '恢复失败');
      showOverlay('连接恢复失败，请点击“重新连接”', false);
      return;
    }
    state.recoveryAttempts += 1;
    const attempt = state.recoveryAttempts;
    logWarn('scheduling media recovery', {
      attempt,
      hasPc: Boolean(state.pc),
      connectionState: state.pc ? state.pc.connectionState : null,
      iceConnectionState: state.pc ? state.pc.iceConnectionState : null,
    });
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      sendMessage('restart-ice', { reason: 'viewer-recovery' });
    }
    state.fallbackTimer = setTimeout(() => {
      if (!isConnected() && state.joined && state.ws && state.ws.readyState === WebSocket.OPEN) {
        sendMessage('viewer-ready', {});
      }
    }, 3000);
    state.recoveryTimer = setTimeout(() => {
      if (!isConnected() && state.joined) {
        scheduleRecovery();
      }
    }, attempt >= 3 ? 10000 : 7000);
  }

  function manualReconnect() {
    if (state.view !== 'stage') {return;}
    logInfo('manual reconnect requested');
    cancelRecovery();
    state.recoveryAttempts = 0;
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      if (state.viewerToken && state.sessionId) {
        openSocket({ viewerToken: state.viewerToken, sessionId: state.sessionId }, true);
      } else {
        showPairingView('');
      }
      return;
    }
    setStatus('connecting', '正在重新连接…', '连接中');
    showOverlay('正在重新连接…', true);
    const sent = sendMessage('viewer-ready', {});
    if (!sent) {
      scheduleSocketRetry();
      return;
    }
    state.fallbackTimer = setTimeout(() => {
      if (!isConnected() && state.joined) {scheduleRecovery();}
    }, 6000);
  }

  function startJoinWithCode(code) {
    if (state.joining) {return;}
    logInfo('join requested by pairing code');
    clearSavedSession();
    resetJoinedState();
    closeSocket(true);
    state.joining = true;
    state.manualClose = false;
    setConnectBusy(true);
    showPairingError('');
    setStatus('connecting', '正在配对…');
    openSocket({ pairingCode: code }, false);
  }

  function leaveSession() {
    logInfo('viewer disconnect requested');
    state.manualClose = true;
    cancelRecovery();
    clearTimeout(state.wsRetryTimer);
    state.wsRetryTimer = null;
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      sendMessage('viewer-leave', {});
    }
    clearSavedSession();
    closeSocket(true);
    showPairingView('');
  }

  function startStatsLoop() {
    if (state.statsTimer) {return;}
    state.statsTimer = setInterval(pollStats, 1000);
  }

  function stopStatsLoop() {
    if (state.statsTimer) {
      clearInterval(state.statsTimer);
      state.statsTimer = null;
    }
  }

  async function pollStats() {
    const pc = state.pc;
    if (!pc || pc.connectionState === 'closed') {return;}
    let report;
    try {
      report = await pc.getStats();
    } catch {
      return;
    }
    if (pc !== state.pc) {return;}

    let width = 0;
    let height = 0;
    let fps = 0;
    let bytes = 0;
    let frames = 0;
    let foundVideo = false;
    let selectedPairId = null;
    let chosenPair = null;
    const pairs = new Map();
    const candidates = new Map();

    for (const stat of report.values()) {
      if (stat.type === 'local-candidate' || stat.type === 'remote-candidate') {
        candidates.set(stat.id, stat);
      } else if (stat.type === 'inbound-rtp' && (stat.kind === 'video' || stat.mediaType === 'video')) {
        foundVideo = true;
        if (typeof stat.frameWidth === 'number') {width = stat.frameWidth;}
        if (typeof stat.frameHeight === 'number') {height = stat.frameHeight;}
        if (typeof stat.framesPerSecond === 'number') {fps = stat.framesPerSecond;}
        if (typeof stat.bytesReceived === 'number') {bytes = stat.bytesReceived;}
        if (typeof stat.framesDecoded === 'number') {frames = stat.framesDecoded;}
      } else if (stat.type === 'transport' && typeof stat.selectedCandidatePairId === 'string') {
        selectedPairId = stat.selectedCandidatePairId;
      } else if (stat.type === 'candidate-pair') {
        pairs.set(stat.id, stat);
      }
    }

    if (selectedPairId && pairs.has(selectedPairId)) {
      chosenPair = pairs.get(selectedPairId);
    }
    if (!chosenPair) {
      for (const pair of pairs.values()) {
        if (pair.state === 'succeeded' && pair.nominated) {
          chosenPair = pair;
          break;
        }
      }
    }

    const now = Date.now();
    let kbps = null;
    if (state.lastBytesTs > 0 && now > state.lastBytesTs) {
      const deltaBytes = Math.max(0, bytes - state.lastBytes);
      kbps = Math.round((deltaBytes * 8) / (now - state.lastBytesTs));
      elements.statBitrate.textContent = `${kbps} kbps`;
    }
    if (!fps && state.lastFramesTs > 0 && now > state.lastFramesTs) {
      const deltaFrames = Math.max(0, frames - state.lastFrames);
      fps = Math.round((deltaFrames * 1000) / (now - state.lastFramesTs));
    }
    state.lastBytes = bytes;
    state.lastBytesTs = now;
    state.lastFrames = frames;
    state.lastFramesTs = now;

    if (foundVideo) {
      elements.statResolution.textContent = width > 0 && height > 0 ? `${width}×${height}` : '—';
      elements.statFps.textContent = fps > 0 ? `${Math.round(fps)} fps` : '—';
      if (width > 0 && height > 0 &&
          (state.videoWidth !== width || state.videoHeight !== height)) {
        state.videoWidth = width;
        state.videoHeight = height;
        updateVideoLayout();
      }
      if (!state.firstFrameLogged && frames > 0) {
        state.firstFrameLogged = true;
        logInfo('first video frames decoded', { width, height, fps: Math.round(fps), frames });
      }
    }
    if (chosenPair && typeof chosenPair.currentRoundTripTime === 'number') {
      elements.statRtt.textContent = `${Math.round(chosenPair.currentRoundTripTime * 1000)} ms`;
    } else {
      elements.statRtt.textContent = '—';
    }
    if (chosenPair && chosenPair.state === 'succeeded') {
      const localCandidate = candidates.get(chosenPair.localCandidateId);
      const remoteCandidate = candidates.get(chosenPair.remoteCandidateId);
      elements.statIce.textContent = `${candidateLabel(localCandidate)}→${candidateLabel(remoteCandidate)}`;
      const pairKey = `${chosenPair.id}|${localCandidate ? localCandidate.id : ''}|${remoteCandidate ? remoteCandidate.id : ''}`;
      if (state.lastPairKey !== pairKey) {
        state.lastPairKey = pairKey;
        logInfo('selected candidate pair', {
          pairState: chosenPair.state,
          nominated: chosenPair.nominated,
          local: candidateDebugInfo(localCandidate),
          remote: candidateDebugInfo(remoteCandidate),
          currentRoundTripTimeMs:
            typeof chosenPair.currentRoundTripTime === 'number'
              ? Math.round(chosenPair.currentRoundTripTime * 1000)
              : null,
        });
      }
    } else {
      const localSummary = summarizeCandidates(candidates, 'local-candidate');
      const remoteSummary = summarizeCandidates(candidates, 'remote-candidate');
      const ice = pc.iceConnectionState || 'new';
      const errorSuffix = state.candidateErrorCount > 0 ? ` · 错${state.candidateErrorCount}` : '';
      elements.statIce.textContent =
        `${ice} · 本${localSummary || state.localCandidateCount}` +
        ` / 远${remoteSummary || state.remoteCandidateCount}${errorSuffix}`;
    }

    if (now - state.lastStatsLogAt >= 5000) {
      state.lastStatsLogAt = now;
      logInfo('stats', {
        connectionState: pc.connectionState,
        iceConnectionState: pc.iceConnectionState,
        width,
        height,
        fps: Math.round(fps),
        bitrateKbps: kbps,
        frames,
        bytesReceived: bytes,
        localCandidates: state.localCandidateCount,
        remoteCandidates: state.remoteCandidateCount,
        candidateErrors: state.candidateErrorCount,
      });
    }
  }

  async function toggleFullscreen() {
    const target = elements.stage;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (target.requestFullscreen) {
        await target.requestFullscreen();
      } else if (target.webkitRequestFullscreen) {
        target.webkitRequestFullscreen();
      }
    } catch {
      // 忽略全屏失败
    }
  }

  function onFullscreenChange() {
    elements.fullscreenButton.textContent = document.fullscreenElement ? '退出全屏' : '全屏';
    window.requestAnimationFrame(updateVideoLayout);
    window.setTimeout(updateVideoLayout, 60);
  }

  function bindEvents() {
    elements.pairForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const code = elements.pairInput.value.trim();
      if (!/^\d{6}$/.test(code)) {
        showPairingError('请输入 6 位数字配对码');
        return;
      }
      startJoinWithCode(code);
    });

    elements.pairInput.addEventListener('input', () => {
      const digits = elements.pairInput.value.replace(/\D/g, '').slice(0, 6);
      if (elements.pairInput.value !== digits) {
        elements.pairInput.value = digits;
      }
    });

    elements.fullscreenButton.addEventListener('click', () => {
      toggleFullscreen();
    });
    elements.reconnectButton.addEventListener('click', () => {
      manualReconnect();
    });
    elements.disconnectButton.addEventListener('click', () => {
      leaveSession();
    });
    document.addEventListener('fullscreenchange', onFullscreenChange);
    const syncVideoSizeFromElement = () => {
      const videoWidth = elements.video.videoWidth || 0;
      const videoHeight = elements.video.videoHeight || 0;
      if (videoWidth > 0 && videoHeight > 0) {
        state.videoWidth = videoWidth;
        state.videoHeight = videoHeight;
        updateVideoLayout();
      }
    };
    elements.video.addEventListener('loadedmetadata', syncVideoSizeFromElement);
    elements.video.addEventListener('resize', syncVideoSizeFromElement);
    window.addEventListener('resize', () => updateVideoLayout());
    window.addEventListener('orientationchange', () => {
      window.setTimeout(updateVideoLayout, 100);
    });
    if (typeof ResizeObserver === 'function') {
      const layoutObserver = new ResizeObserver(() => updateVideoLayout());
      layoutObserver.observe(elements.stage);
    }
    elements.video.addEventListener('click', () => {
      const playPromise = elements.video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {});
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.pc) {
        startStatsLoop();
      }
    });
  }

  function bootstrap() {
    cacheElements();
    bindEvents();
    setView('pairing');
    logInfo('viewer bootstrap', {
      origin: window.location.origin,
      protocol: window.location.protocol,
      secureContext: window.isSecureContext,
      userAgent: navigator.userAgent,
    });
    window.airplayDebug = {
      summary() {
        const pc = state.pc;
        return {
          view: state.view,
          joined: state.joined,
          wsState: state.ws ? state.ws.readyState : 'none',
          castingState: state.castingState,
          paused: state.paused,
          recoveryAttempts: state.recoveryAttempts,
          localCandidates: state.localCandidateCount,
          remoteCandidates: state.remoteCandidateCount,
          candidateErrors: state.candidateErrorCount,
          iceServers: iceServerSummary(state.iceServers),
          pc: pc
            ? {
                connectionState: pc.connectionState,
                iceConnectionState: pc.iceConnectionState,
                iceGatheringState: pc.iceGatheringState,
                signalingState: pc.signalingState,
              }
            : null,
        };
      },
    };

    const params = new URLSearchParams(window.location.search);
    const queryCode = (params.get('code') || '').trim();
    if (/^\d{6}$/.test(queryCode)) {
      elements.pairInput.value = queryCode;
    }

    const saved = loadSession();
    if (saved && saved.viewerToken && saved.sessionId) {
      logInfo('attempting saved session resume', {
        sessionIdPrefix: saved.sessionId.slice(0, 8),
      });
      state.sessionId = saved.sessionId;
      state.viewerToken = saved.viewerToken;
      state.deviceName = saved.deviceName || '';
      state.isResume = true;
      setView('stage');
      elements.deviceName.textContent = state.deviceName || '恢复会话中…';
      elements.sessionMeta.textContent = `会话 ${state.sessionId.slice(0, 8)}`;
      setStatus('connecting', '正在恢复连接…', '恢复中');
      showOverlay('正在恢复连接…', true);
      openSocket({ viewerToken: saved.viewerToken, sessionId: saved.sessionId }, true);
      return;
    }
    setStatus('idle', '未连接', '等待设备');
    if (/^\d{6}$/.test(queryCode)) {
      startJoinWithCode(queryCode);
    }
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
