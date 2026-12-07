// ============================================================================
// G11-SCB // 5-TO-1 MULTI-DEVICE BACKGROUND CCTV SURVEILLANCE ENGINE
// Supports:
//   - Up to 5 simultaneous camera devices (CAM-01 .. CAM-05) -> 1 Monitor
//   - Primary: WebRTC P2P Multi-Stream (continues running in background tabs)
//   - Fallback: Web-Worker Background JPEG Relay (zero-rAF-throttling)
//   - Background Survival: Inline Web Worker, Wake Lock API, Silent Audio Guard
// ============================================================================

(function () {
  'use strict';

  const CCTV_STORAGE_KEY = 'g11scb_cctv_sender_v1';
  const MAX_CAMS = 5;
  const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ];

  const QUALITY_PRESETS = {
    eco: { width: 320, height: 240, fps: 15, maxBitrate: 250000, relayWidth: 320, relayQuality: 0.5 },
    balanced: { width: 480, height: 360, fps: 20, maxBitrate: 450000, relayWidth: 440, relayQuality: 0.55 },
    hd: { width: 1280, height: 720, fps: 24, maxBitrate: 1100000, relayWidth: 640, relayQuality: 0.6 }
  };

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function parseInitialUrlIntent() {
    const hash = window.location.hash || '';
    const search = new URLSearchParams(window.location.search || '');
    const intent = {
      openMonitor: /#(cctv|monitor)\b/i.test(hash) || search.get('cctv') === 'monitor',
      dedicatedCamId: null,
      autoArm: false,
      stationId: null,
      useTestSignal: /signal=test/i.test(hash) || search.get('signal') === 'test'
    };

    const camHash = hash.match(/#cam-([1-5])\b/i);
    const camQuery = parseInt(search.get('cam'), 10);
    if (camHash) {
      intent.dedicatedCamId = parseInt(camHash[1], 10);
      intent.autoArm = true;
    } else if (camQuery >= 1 && camQuery <= 5) {
      intent.dedicatedCamId = camQuery;
      intent.autoArm = true;
    }

    const stHash = hash.match(/station-([1-5])/i);
    const stQuery = parseInt(search.get('station'), 10);
    if (stHash) intent.stationId = parseInt(stHash[1], 10);
    else if (stQuery >= 1 && stQuery <= 5) intent.stationId = stQuery;

    if (/[&#?](cctv|cam)=(1|true|on)\b/i.test(hash) || ['1', 'true', 'on'].includes((search.get('cctv') || '').toLowerCase())) {
      intent.autoArm = true;
    }

    return intent;
  }

  const initialIntent = parseInitialUrlIntent();

  function loadSenderConfig() {
    const defaults = {
      armed: false,
      camSlot: 'auto',
      device: 'user',
      quality: 'balanced',
      transportMode: 'auto',
      stealthMode: true,
      audioEnabled: false,
      wakeLock: true
    };
    try {
      const raw = localStorage.getItem(CCTV_STORAGE_KEY);
      if (raw) {
        return { ...defaults, ...JSON.parse(raw) };
      }
    } catch (e) {}
    return defaults;
  }

  function saveSenderConfig(cfg) {
    try {
      localStorage.setItem(CCTV_STORAGE_KEY, JSON.stringify(cfg));
    } catch (e) {}
  }

  // ==========================================================================
  // SENDER ENGINE (RUNS ON EACH OF THE 5 STATION DEVICES IN BACKGROUND)
  // ==========================================================================
  const senderState = {
    config: loadSenderConfig(),
    senderId: null,
    activeCamId: 1,
    activeStationId: initialIntent.stationId || 1,
    stationSolved: false,
    streaming: false,
    starting: false,
    pendingUserGesture: false,
    localStream: null,
    testCanvasTimer: null,
    worker: null,
    workerUrl: null,
    sse: null,
    wakeLockSentinel: null,
    keepAliveAudioCtx: null,
    activeViewers: [],
    peers: new Map(), // viewerId -> { pc, iceQueue, failedAt, connected }
    relayBusy: false,
    lastFrameSentAt: 0,
    lastError: '',
    currentWidth: 0,
    currentHeight: 0,
    currentFps: 0
  };

  if (initialIntent.autoArm) {
    senderState.config.armed = true;
    if (initialIntent.dedicatedCamId) {
      senderState.config.camSlot = String(initialIntent.dedicatedCamId);
    } else if (initialIntent.stationId) {
      senderState.config.camSlot = 'auto';
    }
    if (initialIntent.useTestSignal) {
      senderState.config.device = 'test-pattern';
    }
    saveSenderConfig(senderState.config);
  }

  function resolveEffectiveCamId() {
    if (senderState.config.camSlot && senderState.config.camSlot !== 'auto') {
      const n = parseInt(senderState.config.camSlot, 10);
      if (n >= 1 && n <= MAX_CAMS) return n;
    }
    return Math.min(MAX_CAMS, Math.max(1, parseInt(senderState.activeStationId, 10) || 1));
  }

  function createBackgroundWorker() {
    destroyBackgroundWorker();
    const workerCode = `
      let hbTimer = null;
      let relayTimer = null;
      self.onmessage = function(e) {
        const cmd = e.data && e.data.cmd;
        if (cmd === 'start') {
          if (hbTimer) clearInterval(hbTimer);
          if (relayTimer) clearInterval(relayTimer);
          hbTimer = setInterval(() => self.postMessage({ tick: 'heartbeat', ts: Date.now() }), 2000);
          relayTimer = setInterval(() => self.postMessage({ tick: 'relay', ts: Date.now() }), 420);
        } else if (cmd === 'stop') {
          if (hbTimer) clearInterval(hbTimer);
          if (relayTimer) clearInterval(relayTimer);
          hbTimer = null;
          relayTimer = null;
        }
      };
    `;
    const blob = new Blob([workerCode], { type: 'application/javascript' });
    senderState.workerUrl = URL.createObjectURL(blob);
    senderState.worker = new Worker(senderState.workerUrl);
    senderState.worker.onmessage = (e) => {
      const tick = e.data && e.data.tick;
      if (tick === 'heartbeat') {
        sendSenderHeartbeat();
      } else if (tick === 'relay') {
        sendRelayFrameIfNeeded();
      }
    };
    senderState.worker.postMessage({ cmd: 'start' });
  }

  function destroyBackgroundWorker() {
    if (senderState.worker) {
      try {
        senderState.worker.postMessage({ cmd: 'stop' });
        senderState.worker.terminate();
      } catch (e) {}
      senderState.worker = null;
    }
    if (senderState.workerUrl) {
      try { URL.revokeObjectURL(senderState.workerUrl); } catch (e) {}
      senderState.workerUrl = null;
    }
  }

  async function acquireWakeLock() {
    if (!senderState.config.wakeLock || !('wakeLock' in navigator)) return;
    try {
      if (senderState.wakeLockSentinel && !senderState.wakeLockSentinel.released) return;
      senderState.wakeLockSentinel = await navigator.wakeLock.request('screen');
      senderState.wakeLockSentinel.addEventListener('release', () => {
        updateSenderUi();
      });
    } catch (e) {
      // Wake lock can be rejected when tab is hidden or battery saver active
    }
    updateSenderUi();
  }

  function releaseWakeLock() {
    if (senderState.wakeLockSentinel) {
      try { senderState.wakeLockSentinel.release(); } catch (e) {}
      senderState.wakeLockSentinel = null;
    }
  }

  function startSilentAudioKeepAlive() {
    if (senderState.keepAliveAudioCtx) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 30;
      gain.gain.value = 0.00001; // Effectively silent keep-alive so Chromium doesn't freeze background tab
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      senderState.keepAliveAudioCtx = ctx;
    } catch (e) {}
  }

  function stopSilentAudioKeepAlive() {
    if (senderState.keepAliveAudioCtx) {
      try { senderState.keepAliveAudioCtx.close(); } catch (e) {}
      senderState.keepAliveAudioCtx = null;
    }
  }

  function createTestPatternStream(camId, preset) {
    const canvas = document.createElement('canvas');
    canvas.width = preset.width;
    canvas.height = preset.height;
    const ctx = canvas.getContext('2d');
    let angle = 0;

    if (senderState.testCanvasTimer) {
      clearInterval(senderState.testCanvasTimer);
    }

    const drawFrame = () => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = '#050b0e';
      ctx.fillRect(0, 0, w, h);

      // Tactical grid
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.16)';
      ctx.lineWidth = 1;
      for (let x = 0; x < w; x += 32) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      for (let y = 0; y < h; y += 32) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      // Rotating radar sweep
      angle = (angle + 0.08) % (Math.PI * 2);
      const cx = w * 0.5;
      const cy = h * 0.54;
      const r = Math.min(w, h) * 0.28;
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.5)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = '#fbbf24';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
      ctx.stroke();

      // Moving pulse blip
      const bx = cx + Math.cos(angle * 0.7) * (r * 0.65);
      const by = cy + Math.sin(angle * 0.7) * (r * 0.65);
      ctx.fillStyle = '#34d399';
      ctx.beginPath();
      ctx.arc(bx, by, 5, 0, Math.PI * 2);
      ctx.fill();

      // HUD labels
      ctx.fillStyle = 'rgba(0, 0, 0, 0.68)';
      ctx.fillRect(0, 0, w, 34);
      ctx.fillStyle = '#fbbf24';
      ctx.font = 'bold 14px monospace';
      ctx.fillText(`G11-SCB // CAM-0${camId} [SIMULATED]`, 10, 22);

      const nowStr = new Date().toLocaleTimeString('en-GB', { hour12: false });
      ctx.fillStyle = '#34d399';
      ctx.font = '12px monospace';
      ctx.fillText(`LIVE ${nowStr} | VIS: ${document.visibilityState.toUpperCase()}`, 10, h - 12);
    };

    drawFrame();
    senderState.testCanvasTimer = setInterval(drawFrame, Math.round(1000 / preset.fps));
    return canvas.captureStream(preset.fps);
  }

  async function acquireLocalStream() {
    const cfg = senderState.config;
    const preset = QUALITY_PRESETS[cfg.quality] || QUALITY_PRESETS.balanced;
    const camId = resolveEffectiveCamId();

    if (cfg.device === 'test-pattern') {
      return createTestPatternStream(camId, preset);
    }

    if (!window.isSecureContext) {
      throw new Error('HTTPS or localhost required for camera access (browser blocks getUserMedia on plain HTTP LAN IP).');
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Camera API (getUserMedia) is unavailable in this browser.');
    }

    const videoConstraint = {
      width: { ideal: preset.width },
      height: { ideal: preset.height },
      frameRate: { ideal: preset.fps, max: 30 }
    };

    if (cfg.device === 'user' || cfg.device === 'environment') {
      videoConstraint.facingMode = { ideal: cfg.device };
    } else if (cfg.device) {
      videoConstraint.deviceId = { exact: cfg.device };
    }

    const audioConstraint = cfg.audioEnabled
      ? { echoCancellation: true, noiseSuppression: true }
      : false;

    try {
      return await navigator.mediaDevices.getUserMedia({
        video: videoConstraint,
        audio: audioConstraint
      });
    } catch (err) {
      // Fallback if exact deviceId/constraint fails
      if (err && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError') && cfg.device !== 'user') {
        return await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: preset.width }, height: { ideal: preset.height } },
          audio: audioConstraint
        });
      }
      throw err;
    }
  }

  async function refreshCameraDevicesList() {
    const select = document.getElementById('cctvCfgDevice');
    if (!select || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;

    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === 'videoinput');
      const currentVal = senderState.config.device || 'user';

      const baseOptions = [
        '<option value="user">Default / Front Camera</option>',
        '<option value="environment">Rear / Back Camera</option>',
        '<option value="test-pattern">Simulated Test Signal (5-Cam Demo)</option>'
      ];

      cams.forEach((cam, idx) => {
        if (!cam.deviceId) return;
        const label = cam.label || `Camera #${idx + 1}`;
        baseOptions.push(`<option value="${escapeHtml(cam.deviceId)}">${escapeHtml(label)}</option>`);
      });

      select.innerHTML = baseOptions.join('');
      if ([...select.options].some((o) => o.value === currentVal)) {
        select.value = currentVal;
      }
    } catch (e) {}
  }

  function closeSenderPeer(viewerId) {
    const peer = senderState.peers.get(viewerId);
    if (!peer) return;
    try { peer.pc.close(); } catch (e) {}
    senderState.peers.delete(viewerId);
  }

  function closeAllSenderPeers() {
    for (const viewerId of Array.from(senderState.peers.keys())) {
      closeSenderPeer(viewerId);
    }
  }

  async function postSenderSignal(viewerId, type, payload) {
    if (!senderState.senderId) return;
    try {
      await fetch('/api/cctv/signal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fromRole: 'sender',
          camId: senderState.activeCamId,
          senderId: senderState.senderId,
          viewerId,
          type,
          payload
        })
      });
    } catch (e) {}
  }

  async function applyBitrateCap(pc) {
    const preset = QUALITY_PRESETS[senderState.config.quality] || QUALITY_PRESETS.balanced;
    try {
      const sendersList = pc.getSenders();
      for (const rtpSender of sendersList) {
        if (rtpSender.track && rtpSender.track.kind === 'video' && rtpSender.getParameters) {
          const params = rtpSender.getParameters();
          if (!params.encodings || params.encodings.length === 0) {
            params.encodings = [{}];
          }
          params.encodings[0].maxBitrate = preset.maxBitrate;
          await rtpSender.setParameters(params).catch(() => {});
        }
      }
    } catch (e) {}
  }

  async function createOfferForViewer(viewerId) {
    if (!senderState.streaming || !senderState.localStream || !senderState.senderId) return;
    if (senderState.config.transportMode === 'relay') return;
    if (typeof RTCPeerConnection === 'undefined') return;

    closeSenderPeer(viewerId);

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const entry = { pc, iceQueue: [], connected: false, failedAt: 0 };
    senderState.peers.set(viewerId, entry);

    senderState.localStream.getTracks().forEach((track) => {
      pc.addTrack(track, senderState.localStream);
    });

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        postSenderSignal(viewerId, 'ice', ev.candidate);
      }
    };

    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') {
        entry.connected = true;
        entry.failedAt = 0;
      } else if (st === 'failed' || st === 'closed' || st === 'disconnected') {
        entry.connected = false;
        if (!entry.failedAt) entry.failedAt = Date.now();
      }
      updateSenderUi();
    };

    pc.oniceconnectionstatechange = () => {
      const ist = pc.iceConnectionState;
      if (ist === 'connected' || ist === 'completed') {
        entry.connected = true;
        entry.failedAt = 0;
      } else if (ist === 'failed' || ist === 'disconnected') {
        entry.connected = false;
        if (!entry.failedAt) entry.failedAt = Date.now();
      }
      updateSenderUi();
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await applyBitrateCap(pc);
      await postSenderSignal(viewerId, 'offer', pc.localDescription);
    } catch (err) {
      closeSenderPeer(viewerId);
    }
  }

  const seenSenderSignals = new Set();
  async function handleSenderSignal(msg) {
    if (!msg || !msg.viewerId) return;
    if (msg.msgId) {
      if (seenSenderSignals.has(msg.msgId)) return;
      seenSenderSignals.add(msg.msgId);
      if (seenSenderSignals.size > 300) seenSenderSignals.clear();
    }
    const viewerId = msg.viewerId;

    if (msg.type === 'renegotiate') {
      await createOfferForViewer(viewerId);
      return;
    }

    const entry = senderState.peers.get(viewerId);
    if (!entry) return;

    try {
      if (msg.type === 'answer' && msg.payload) {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
        while (entry.iceQueue.length > 0) {
          const cand = entry.iceQueue.shift();
          await entry.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
      } else if (msg.type === 'ice' && msg.payload) {
        if (entry.pc.remoteDescription && entry.pc.remoteDescription.type) {
          await entry.pc.addIceCandidate(new RTCIceCandidate(msg.payload)).catch(() => {});
        } else {
          entry.iceQueue.push(msg.payload);
        }
      }
    } catch (e) {}
  }

  function syncActiveViewers(viewersList) {
    senderState.activeViewers = Array.isArray(viewersList) ? viewersList : [];
    const activeIds = new Set(senderState.activeViewers.map((v) => v.viewerId));

    // Close peers for departed viewers
    for (const vid of Array.from(senderState.peers.keys())) {
      if (!activeIds.has(vid)) {
        closeSenderPeer(vid);
      }
    }

    // Create offers for any newly seen active viewers
    if (senderState.config.transportMode !== 'relay') {
      for (const v of senderState.activeViewers) {
        if (!senderState.peers.has(v.viewerId)) {
          createOfferForViewer(v.viewerId);
        }
      }
    }
  }

  function connectSenderSse() {
    if (senderState.sse) {
      try { senderState.sse.close(); } catch (e) {}
      senderState.sse = null;
    }
    if (!senderState.senderId || typeof EventSource === 'undefined') return;

    const url = `/api/cctv/events?role=sender&senderId=${encodeURIComponent(senderState.senderId)}`;
    const es = new EventSource(url);
    senderState.sse = es;

    es.addEventListener('init', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        syncActiveViewers(data.activeViewers || []);
      } catch (e) {}
    });

    es.addEventListener('viewer-joined', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.viewerId) {
          if (!senderState.activeViewers.some((v) => v.viewerId === data.viewerId)) {
            senderState.activeViewers.push({ viewerId: data.viewerId });
          }
          if (!senderState.peers.has(data.viewerId)) {
            createOfferForViewer(data.viewerId);
          }
        }
      } catch (e) {}
    });

    es.addEventListener('viewer-left', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.viewerId) {
          senderState.activeViewers = senderState.activeViewers.filter((v) => v.viewerId !== data.viewerId);
          closeSenderPeer(data.viewerId);
        }
      } catch (e) {}
    });

    es.addEventListener('signal', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        handleSenderSignal(msg);
      } catch (e) {}
    });
  }

  function getSenderWebRtcSummary() {
    if (senderState.config.transportMode === 'relay') return 'relay-only';
    if (senderState.activeViewers.length === 0) return 'armed-standby';
    for (const entry of senderState.peers.values()) {
      if (entry.connected) return 'webrtc-connected';
    }
    return 'negotiating';
  }

  async function registerSenderWithServer() {
    if (!senderState.streaming || !senderState.localStream) return;
    const camId = resolveEffectiveCamId();
    senderState.activeCamId = camId;

    const videoTrack = senderState.localStream.getVideoTracks()[0];
    const settings = videoTrack && videoTrack.getSettings ? videoTrack.getSettings() : {};
    senderState.currentWidth = settings.width || 0;
    senderState.currentHeight = settings.height || 0;
    senderState.currentFps = Math.round(settings.frameRate || 15);

    try {
      const res = await fetch('/api/cctv/sender/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderId: senderState.senderId,
          camId,
          stationId: senderState.activeStationId,
          label: `CAM-0${camId} // STATION 0${senderState.activeStationId}`,
          deviceLabel: videoTrack ? videoTrack.label : '',
          transportMode: senderState.config.transportMode,
          webrtcState: getSenderWebRtcSummary(),
          quality: senderState.config.quality,
          fps: senderState.currentFps,
          width: senderState.currentWidth,
          height: senderState.currentHeight,
          audioEnabled: !!senderState.config.audioEnabled,
          visibilityState: document.visibilityState,
          backgroundMode: !!senderState.config.stealthMode,
          stationSolved: !!senderState.stationSolved
        })
      });

      if (res.ok) {
        const data = await res.json();
        senderState.senderId = data.senderId;
        connectSenderSse();
        syncActiveViewers(data.activeViewers || []);
      }
    } catch (e) {}
    updateSenderUi();
  }

  async function sendSenderHeartbeat() {
    if (!senderState.streaming || !senderState.senderId) return;

    const videoTrack = senderState.localStream ? senderState.localStream.getVideoTracks()[0] : null;
    const settings = videoTrack && videoTrack.getSettings ? videoTrack.getSettings() : {};
    senderState.currentWidth = settings.width || senderState.currentWidth;
    senderState.currentHeight = settings.height || senderState.currentHeight;
    senderState.currentFps = Math.round(settings.frameRate || senderState.currentFps || 15);

    try {
      const res = await fetch('/api/cctv/sender/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderId: senderState.senderId,
          stationId: senderState.activeStationId,
          webrtcState: getSenderWebRtcSummary(),
          transportMode: senderState.config.transportMode,
          fps: senderState.currentFps,
          width: senderState.currentWidth,
          height: senderState.currentHeight,
          audioEnabled: !!senderState.config.audioEnabled,
          visibilityState: document.visibilityState,
          backgroundMode: !!senderState.config.stealthMode,
          stationSolved: !!senderState.stationSolved
        })
      });

      if (res.status === 404) {
        await registerSenderWithServer();
        return;
      }

      if (res.ok) {
        const data = await res.json();
        syncActiveViewers(data.activeViewers || []);
        if (Array.isArray(data.pendingSignals)) {
          for (const sig of data.pendingSignals) {
            await handleSenderSignal(sig);
          }
        }
      }
    } catch (e) {}
    updateSenderUi();
  }

  // Reusable canvas for fallback background frame encoding
  let relayCanvas = null;
  let relayCtx = null;

  async function captureRelayBlob() {
    if (!senderState.localStream) return null;
    const videoTrack = senderState.localStream.getVideoTracks()[0];
    if (!videoTrack || videoTrack.readyState !== 'live') return null;

    const preset = QUALITY_PRESETS[senderState.config.quality] || QUALITY_PRESETS.balanced;
    const targetW = preset.relayWidth;
    const quality = preset.relayQuality;

    // 1. Prefer ImageCapture + OffscreenCanvas (resilient when browser tab is backgrounded)
    if (typeof ImageCapture !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
      try {
        const ic = new ImageCapture(videoTrack);
        const bitmap = await ic.grabFrame();
        const ratio = bitmap.height / Math.max(1, bitmap.width);
        const w = Math.min(targetW, bitmap.width || targetW);
        const h = Math.max(120, Math.round(w * ratio));
        const off = new OffscreenCanvas(w, h);
        const octx = off.getContext('2d');
        octx.drawImage(bitmap, 0, 0, w, h);
        bitmap.close();
        return await off.convertToBlob({ type: 'image/jpeg', quality });
      } catch (e) {
        // Fall through to video+canvas capture
      }
    }

    // 2. Fallback: offscreen 1px video element + canvas
    const videoEl = document.getElementById('cctvLocalCaptureVideo');
    if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth) return null;
    const ratio = videoEl.videoHeight / Math.max(1, videoEl.videoWidth);
    const w = Math.min(targetW, videoEl.videoWidth);
    const h = Math.max(120, Math.round(w * ratio));

    if (!relayCanvas) {
      relayCanvas = document.createElement('canvas');
      relayCtx = relayCanvas.getContext('2d');
    }
    if (relayCanvas.width !== w || relayCanvas.height !== h) {
      relayCanvas.width = w;
      relayCanvas.height = h;
    }
    relayCtx.drawImage(videoEl, 0, 0, w, h);

    return await new Promise((resolve) => {
      relayCanvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
    });
  }

  async function sendRelayFrameIfNeeded() {
    if (!senderState.streaming || !senderState.senderId || senderState.relayBusy) return;
    if (senderState.activeViewers.length === 0) return;

    const mode = senderState.config.transportMode;
    if (mode === 'webrtc') return;

    // In 'auto' mode, only send relay frames if at least one active viewer isn't WebRTC-connected yet
    if (mode === 'auto') {
      const allConnected = senderState.activeViewers.every((v) => {
        const p = senderState.peers.get(v.viewerId);
        return p && p.connected;
      });
      if (allConnected) return;
    }

    senderState.relayBusy = true;
    try {
      const blob = await captureRelayBlob();
      if (blob && blob.size > 0) {
        await fetch(
          `/api/cctv/frame?camId=${senderState.activeCamId}&senderId=${encodeURIComponent(senderState.senderId)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'image/jpeg' },
            body: blob
          }
        );
        senderState.lastFrameSentAt = Date.now();
      }
    } catch (e) {
    } finally {
      senderState.relayBusy = false;
    }
  }

  async function startBackgroundStreaming(fromUserGesture = false) {
    if (senderState.starting || senderState.streaming) return;
    senderState.starting = true;
    senderState.lastError = '';
    senderState.pendingUserGesture = false;
    updateSenderUi();

    try {
      const stream = await acquireLocalStream();
      senderState.localStream = stream;
      senderState.streaming = true;
      senderState.config.armed = true;
      saveSenderConfig(senderState.config);

      const capVideo = document.getElementById('cctvLocalCaptureVideo');
      if (capVideo) {
        capVideo.srcObject = stream;
        capVideo.play().catch(() => {});
      }

      const nodePreview = document.getElementById('camNodePreviewVideo');
      if (nodePreview) {
        nodePreview.srcObject = stream;
        nodePreview.play().catch(() => {});
      }

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (senderState.streaming && senderState.config.armed) {
            stopBackgroundStreaming(true);
            setTimeout(() => startBackgroundStreaming(false), 1500);
          }
        };
      }

      refreshCameraDevicesList();
      createBackgroundWorker();
      if (senderState.config.wakeLock) await acquireWakeLock();
      startSilentAudioKeepAlive();
      await registerSenderWithServer();
    } catch (err) {
      senderState.streaming = false;
      senderState.lastError = err && err.message ? err.message : 'Camera access failed';
      if (!fromUserGesture && err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
        senderState.pendingUserGesture = true;
        armOneTimeGestureResume();
      }
    } finally {
      senderState.starting = false;
      updateSenderUi();
    }
  }

  function stopBackgroundStreaming(keepArmedFlag = false) {
    const prevSenderId = senderState.senderId;
    senderState.streaming = false;
    senderState.pendingUserGesture = false;

    if (!keepArmedFlag) {
      senderState.config.armed = false;
      saveSenderConfig(senderState.config);
    }

    destroyBackgroundWorker();
    closeAllSenderPeers();
    releaseWakeLock();
    stopSilentAudioKeepAlive();

    if (senderState.sse) {
      try { senderState.sse.close(); } catch (e) {}
      senderState.sse = null;
    }

    if (senderState.testCanvasTimer) {
      clearInterval(senderState.testCanvasTimer);
      senderState.testCanvasTimer = null;
    }

    if (senderState.localStream) {
      senderState.localStream.getTracks().forEach((t) => {
        try { t.stop(); } catch (e) {}
      });
      senderState.localStream = null;
    }

    const capVideo = document.getElementById('cctvLocalCaptureVideo');
    if (capVideo) capVideo.srcObject = null;
    const nodePreview = document.getElementById('camNodePreviewVideo');
    if (nodePreview) nodePreview.srcObject = null;

    if (prevSenderId) {
      senderState.senderId = null;
      fetch('/api/cctv/sender/unregister', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ senderId: prevSenderId })
      }).catch(() => {});
    }

    updateSenderUi();
  }

  let gestureHookAttached = false;
  function armOneTimeGestureResume() {
    if (gestureHookAttached) return;
    gestureHookAttached = true;
    const resumeHandler = () => {
      gestureHookAttached = false;
      if (senderState.config.armed && !senderState.streaming && !senderState.starting) {
        startBackgroundStreaming(true);
      }
    };
    document.addEventListener('pointerdown', resumeHandler, { once: true, capture: true });
    document.addEventListener('keydown', resumeHandler, { once: true, capture: true });
  }

  function updateSenderUi() {
    const camId = resolveEffectiveCamId();
    const chip = document.getElementById('cctvSenderChip');
    const startBtn = document.getElementById('cctvStartSenderBtn');
    const stopBtn = document.getElementById('cctvStopSenderBtn');
    const diagText = document.getElementById('cctvSenderDiagText');

    const landingInd = document.getElementById('landingCctvIndicator');
    const termInd = document.getElementById('terminalCctvIndicator');

    const showSubtlePill = senderState.streaming && !senderState.config.stealthMode;
    if (landingInd) {
      landingInd.classList.toggle('hidden', !showSubtlePill);
      landingInd.textContent = `● CAM-0${camId} BG LIVE`;
    }
    if (termInd) {
      termInd.classList.toggle('hidden', !showSubtlePill);
      termInd.textContent = `● CAM-0${camId} BG LIVE`;
    }

    if (chip) {
      if (senderState.streaming) {
        chip.className = 'security-chip unlocked';
        chip.textContent = `● LIVE ON CAM-0${camId} (${senderState.activeViewers.length} VIEWER)`;
      } else if (senderState.starting) {
        chip.className = 'security-chip locked';
        chip.textContent = 'INITIALIZING CAMERA...';
      } else {
        chip.className = 'security-chip locked';
        chip.textContent = 'OFFLINE';
      }
    }

    if (startBtn && stopBtn) {
      startBtn.classList.toggle('hidden', senderState.streaming);
      stopBtn.classList.toggle('hidden', !senderState.streaming);
    }

    if (diagText) {
      if (senderState.lastError) {
        diagText.textContent = `Error: ${senderState.lastError}`;
        diagText.style.color = '#f87171';
      } else if (senderState.streaming) {
        const resStr = senderState.currentWidth ? `${senderState.currentWidth}×${senderState.currentHeight}` : 'LIVE';
        diagText.textContent = `Streaming CAM-0${camId} (${resStr} · ${getSenderWebRtcSummary().toUpperCase()})`;
        diagText.style.color = '#34d399';
      } else if (senderState.pendingUserGesture) {
        diagText.textContent = 'Armed: Tap anywhere to grant camera permission & start background stream';
        diagText.style.color = '#fbbf24';
      } else {
        diagText.textContent = `Ready (Assigned Channel: CAM-0${camId})`;
        diagText.style.color = '';
      }
    }

    // Dedicated Cam-Node Overlay sync
    const nodeBadge = document.getElementById('camNodeBadge');
    const nodePill = document.getElementById('camNodeStatusPill');
    const nodeChan = document.getElementById('camNodeChannelLabel');
    const nodeTrans = document.getElementById('camNodeTransportLabel');
    const nodeWorker = document.getElementById('camNodeWorkerLabel');
    const nodeWake = document.getElementById('camNodeWakeLabel');
    const nodeBtn = document.getElementById('camNodeStartStopBtn');
    const blackoutLbl = document.getElementById('camNodeBlackoutLabel');

    if (nodeBadge) nodeBadge.textContent = `CAM-0${camId} // DEDICATED BACKGROUND NODE`;
    if (nodeChan) nodeChan.textContent = `CAM-0${camId} (STATION 0${senderState.activeStationId})`;
    if (nodeTrans) nodeTrans.textContent = `${senderState.config.transportMode.toUpperCase()} (${getSenderWebRtcSummary().toUpperCase()})`;
    if (nodeWorker) nodeWorker.textContent = senderState.worker ? 'RUNNING (NON-THROTTLED)' : 'IDLE';
    if (nodeWake) {
      nodeWake.textContent =
        senderState.wakeLockSentinel && !senderState.wakeLockSentinel.released ? 'LOCKED AWAKE' : 'STANDBY';
    }
    if (nodePill) {
      nodePill.textContent = senderState.streaming ? `● STREAMING CAM-0${camId}` : 'STANDBY';
      nodePill.classList.toggle('online', senderState.streaming);
    }
    if (nodeBtn) {
      nodeBtn.textContent = senderState.streaming ? '⏹ STOP STREAMING' : '📡 START STREAMING';
      nodeBtn.className = senderState.streaming
        ? 'backend-action-btn danger'
        : 'backend-action-btn emerald';
    }
    if (blackoutLbl) {
      blackoutLbl.textContent = senderState.streaming
        ? `● CAM-0${camId} STREAMING IN BACKGROUND — TAP TO SHOW CONTROLS`
        : `CAM-0${camId} PAUSED — TAP TO SHOW CONTROLS`;
    }
  }

  // ==========================================================================
  // 5-TO-1 MONITOR ENGINE (OPERATOR DEVICE RECEIVING ALL 5 STREAMS AT ONCE)
  // ==========================================================================
  const monitorState = {
    active: false,
    wallOpen: false,
    layoutMode: 'grid', // 'grid' | 'spotlight'
    spotlightCamId: 1,
    viewerId: null,
    viewerToken: null,
    passcode: null,
    sse: null,
    pollTimer: null,
    clockTimer: null,
    channels: [],
    peers: new Map(), // camId -> { pc, senderId, iceQueue, connected, audioUnmuted }
    audioEnabledMap: new Map(), // camId -> boolean
    relayObjectUrls: new Map(), // camId -> blob objectURL
    lastRenderedFrameSeq: new Map(), // camId -> seq
    relayFetching: new Set() // camIds currently downloading a relay frame
  };

  function buildFeedCardsHtml() {
    let html = '';
    for (let camId = 1; camId <= MAX_CAMS; camId++) {
      html += `
        <article class="cctv-feed-card" data-cam="${camId}" id="cctvCard-${camId}">
          <div class="cctv-feed-header">
            <div class="cctv-feed-id-group">
              <span class="cctv-rec-dot" id="cctvRecDot-${camId}"></span>
              <span class="cctv-cam-code">CAM-0${camId}</span>
              <span class="cctv-station-name" id="cctvStationName-${camId}">STATION 0${camId}</span>
            </div>
            <div class="cctv-feed-badges">
              <span class="cctv-solve-badge" id="cctvSolveBadge-${camId}">LOCKED</span>
              <span class="cctv-signal-badge" id="cctvSignalBadge-${camId}">STANDBY</span>
            </div>
          </div>

          <div class="cctv-viewport">
            <video id="cctvVideo-${camId}" autoplay playsinline muted></video>
            <img id="cctvRelayImg-${camId}" class="hidden" alt="CAM-0${camId} live feed" />
            <div class="cctv-standby-layer" id="cctvStandby-${camId}">
              <div class="cctv-static-noise"></div>
              <div class="cctv-standby-content">
                <span class="standby-code">NO SIGNAL // CAM-0${camId}</span>
                <span class="standby-sub">Awaiting background uplink from Station 0${camId} device</span>
                <button class="cctv-mini-copy-btn" data-copy-cam="${camId}" type="button">
                  📋 COPY CAM-0${camId} SETUP LINK
                </button>
              </div>
            </div>
            <div class="cctv-hud-bottom">
              <span class="cctv-hud-metrics" id="cctvMetrics-${camId}">0×0 · OFFLINE</span>
              <span class="cctv-hud-clock" id="cctvClock-${camId}">--:--:--</span>
            </div>
          </div>

          <div class="cctv-feed-toolbar">
            <button class="cctv-tool-btn" data-cam-action="audio" data-cam="${camId}" id="cctvAudioBtn-${camId}" type="button" title="Toggle Audio">
              🔇 AUDIO
            </button>
            <button class="cctv-tool-btn" data-cam-action="snapshot" data-cam="${camId}" type="button" title="Download Snapshot">
              📸 SNAP
            </button>
            <button class="cctv-tool-btn" data-cam-action="spotlight" data-cam="${camId}" type="button" title="Focus / Spotlight Camera">
              ⛶ FOCUS
            </button>
            <button class="cctv-tool-btn" data-cam-action="sync" data-cam="${camId}" type="button" title="Reconnect Stream">
              ↻ SYNC
            </button>
          </div>
        </article>
      `;
    }
    return html;
  }

  function ensureFeedCardsRendered() {
    const container = document.getElementById('cctvFeedContainer');
    if (!container || container.dataset.initialized === '1') return;
    container.innerHTML = buildFeedCardsHtml();
    container.dataset.initialized = '1';

    container.querySelectorAll('[data-copy-cam]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const camId = parseInt(btn.dataset.copyCam, 10);
        const url = `${window.location.origin}/#station-${camId}&cctv=1`;
        copyToClipboard(url, btn, '✅ COPIED!');
      });
    });

    container.querySelectorAll('[data-cam-action]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const camId = parseInt(btn.dataset.cam, 10);
        const action = btn.dataset.camAction;
        if (action === 'audio') toggleFeedAudio(camId);
        else if (action === 'snapshot') captureFeedSnapshot(camId);
        else if (action === 'spotlight') toggleFeedSpotlight(camId);
        else if (action === 'sync') requestFeedResync(camId);
      });
    });

    for (let camId = 1; camId <= MAX_CAMS; camId++) {
      const card = document.getElementById(`cctvCard-${camId}`);
      if (card) {
        card.addEventListener('dblclick', () => toggleFeedSpotlight(camId));
      }
    }
  }

  function copyToClipboard(text, btn, feedbackLabel) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    if (btn) {
      const orig = btn.textContent;
      btn.textContent = feedbackLabel || '✅ COPIED';
      setTimeout(() => {
        btn.textContent = orig;
      }, 1500);
    }
  }

  function renderQuickSetupLinks() {
    const grid = document.getElementById('cctvQuickLinksGrid');
    if (!grid) return;
    const origin = window.location.origin;
    let html = '';

    for (let i = 1; i <= MAX_CAMS; i++) {
      const stationCctvUrl = `${origin}/#station-${i}&cctv=1`;
      const covertCamUrl = `${origin}/#cam-${i}`;
      html += `
        <div class="cctv-link-card">
          <div class="cctv-link-title">DEVICE #0${i} (CAM-0${i})</div>
          <div class="cctv-link-row">
            <span class="cctv-link-url" title="${escapeHtml(stationCctvUrl)}">/#station-${i}&amp;cctv=1</span>
            <button class="recessed-mini-btn" data-copy-url="${escapeHtml(stationCctvUrl)}" type="button">GAME+BG</button>
            <button class="recessed-mini-btn" data-copy-url="${escapeHtml(covertCamUrl)}" type="button">CAM ONLY</button>
          </div>
        </div>
      `;
    }
    const monitorUrl = `${origin}/#cctv`;
    html += `
      <div class="cctv-link-card monitor-link-card">
        <div class="cctv-link-title">OPERATOR 5-FEED WALL (1 RECEIVER)</div>
        <div class="cctv-link-row">
          <span class="cctv-link-url" title="${escapeHtml(monitorUrl)}">/#cctv</span>
          <button class="recessed-mini-btn" data-copy-url="${escapeHtml(monitorUrl)}" type="button">COPY WALL URL</button>
        </div>
      </div>
    `;

    grid.innerHTML = html;
    grid.querySelectorAll('[data-copy-url]').forEach((btn) => {
      btn.addEventListener('click', () => {
        copyToClipboard(btn.dataset.copyUrl, btn, 'COPIED');
      });
    });
  }

  function applyMonitorLayout() {
    const container = document.getElementById('cctvFeedContainer');
    const tabBtn = document.getElementById('cctvLayoutToggleBtn');
    const wallBtn = document.getElementById('cctvWallLayoutBtn');
    if (!container) return;

    container.classList.toggle('mode-grid', monitorState.layoutMode === 'grid');
    container.classList.toggle('mode-spotlight', monitorState.layoutMode === 'spotlight');

    for (let camId = 1; camId <= MAX_CAMS; camId++) {
      const card = document.getElementById(`cctvCard-${camId}`);
      if (card) {
        card.classList.toggle(
          'spotlight-primary',
          monitorState.layoutMode === 'spotlight' && monitorState.spotlightCamId === camId
        );
      }
    }

    if (tabBtn) {
      tabBtn.textContent =
        monitorState.layoutMode === 'grid' ? '⊞ LAYOUT: 5-FEED GRID' : `⊞ LAYOUT: SPOTLIGHT CAM-0${monitorState.spotlightCamId}`;
    }
    if (wallBtn) {
      wallBtn.textContent =
        monitorState.layoutMode === 'grid' ? '⊞ SPOTLIGHT MODE' : '⊞ 5-FEED GRID MODE';
    }
  }

  function toggleFeedSpotlight(camId) {
    if (monitorState.layoutMode === 'spotlight' && monitorState.spotlightCamId === camId) {
      monitorState.layoutMode = 'grid';
    } else {
      monitorState.layoutMode = 'spotlight';
      monitorState.spotlightCamId = camId;
    }
    applyMonitorLayout();
  }

  function toggleFeedAudio(camId) {
    const cur = !!monitorState.audioEnabledMap.get(camId);
    const next = !cur;
    monitorState.audioEnabledMap.set(camId, next);
    const videoEl = document.getElementById(`cctvVideo-${camId}`);
    const btn = document.getElementById(`cctvAudioBtn-${camId}`);
    if (videoEl) {
      videoEl.muted = !next;
      if (next) videoEl.play().catch(() => {});
    }
    if (btn) {
      btn.textContent = next ? '🔊 AUDIO ON' : '🔇 AUDIO';
      btn.classList.toggle('active-tool', next);
    }
  }

  function captureFeedSnapshot(camId) {
    const videoEl = document.getElementById(`cctvVideo-${camId}`);
    const imgEl = document.getElementById(`cctvRelayImg-${camId}`);
    const hasVideo = videoEl && !videoEl.classList.contains('hidden') && videoEl.videoWidth > 0;
    const hasImg = imgEl && !imgEl.classList.contains('hidden') && imgEl.naturalWidth > 0;

    if (!hasVideo && !hasImg) return;

    const w = hasVideo ? videoEl.videoWidth : imgEl.naturalWidth;
    const h = hasVideo ? videoEl.videoHeight : imgEl.naturalHeight;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(hasVideo ? videoEl : imgEl, 0, 0, w, h);

    // Stamp CCTV watermark
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(0, h - 28, w, 28);
    ctx.fillStyle = '#34d399';
    ctx.font = 'bold 13px monospace';
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
    ctx.fillText(`G11-SCB // CAM-0${camId} // ${stamp}`, 10, h - 9);

    const link = document.createElement('a');
    link.download = `G11SCB-CAM0${camId}-${Date.now()}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  }

  async function postViewerSignal(camId, senderId, type, payload) {
    if (!monitorState.viewerId || !monitorState.viewerToken) return;
    try {
      await fetch('/api/cctv/signal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fromRole: 'viewer',
          camId,
          senderId,
          viewerId: monitorState.viewerId,
          viewerToken: monitorState.viewerToken,
          type,
          payload
        })
      });
    } catch (e) {}
  }

  function requestFeedResync(camId) {
    const ch = monitorState.channels.find((c) => c.camId === camId);
    if (!ch || !ch.online || !ch.senderId) return;
    closeViewerPeer(camId);
    postViewerSignal(camId, ch.senderId, 'renegotiate', { reason: 'manual-sync' });
  }

  function closeViewerPeer(camId) {
    const entry = monitorState.peers.get(camId);
    if (!entry) return;
    try { entry.pc.close(); } catch (e) {}
    monitorState.peers.delete(camId);

    const videoEl = document.getElementById(`cctvVideo-${camId}`);
    if (videoEl) {
      videoEl.srcObject = null;
      videoEl.classList.add('hidden');
    }
  }

  const seenViewerSignals = new Set();
  async function handleViewerSignal(msg) {
    if (!msg || !msg.camId || !msg.senderId) return;
    if (msg.msgId) {
      if (seenViewerSignals.has(msg.msgId)) return;
      seenViewerSignals.add(msg.msgId);
      if (seenViewerSignals.size > 300) seenViewerSignals.clear();
    }
    const camId = msg.camId;

    if (msg.type === 'offer' && msg.payload) {
      const prev = monitorState.peers.get(camId);
      if (prev && prev.senderId === msg.senderId && prev.offerSdp === msg.payload.sdp) {
        return;
      }
      closeViewerPeer(camId);

      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      const entry = {
        pc,
        senderId: msg.senderId,
        offerSdp: msg.payload.sdp || '',
        iceQueue: [],
        connected: false
      };
      monitorState.peers.set(camId, entry);

      pc.ontrack = (ev) => {
        const videoEl = document.getElementById(`cctvVideo-${camId}`);
        const standby = document.getElementById(`cctvStandby-${camId}`);
        if (videoEl && ev.streams && ev.streams[0]) {
          videoEl.srcObject = ev.streams[0];
          videoEl.muted = !monitorState.audioEnabledMap.get(camId);
          videoEl.classList.remove('hidden');
          videoEl.style.opacity = videoEl.videoWidth > 0 ? '1' : '0.01';
          videoEl.onloadeddata = () => updateMonitorChannelHud(camId);
          videoEl.onplaying = () => updateMonitorChannelHud(camId);
          videoEl.onresize = () => updateMonitorChannelHud(camId);
          videoEl.play().catch(() => {});
          if (standby) standby.classList.add('hidden');
          updateMonitorChannelHud(camId);
        }
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          postViewerSignal(camId, msg.senderId, 'ice', ev.candidate);
        }
      };

      const syncConn = () => {
        const isConn =
          pc.connectionState === 'connected' ||
          pc.iceConnectionState === 'connected' ||
          pc.iceConnectionState === 'completed';
        const isLost =
          pc.connectionState === 'failed' ||
          pc.connectionState === 'closed' ||
          pc.iceConnectionState === 'failed';
        if (isConn) entry.connected = true;
        else if (isLost) entry.connected = false;
        updateMonitorChannelHud(camId);
      };

      pc.onconnectionstatechange = syncConn;
      pc.oniceconnectionstatechange = syncConn;

      try {
        await pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
        while (entry.iceQueue.length > 0) {
          const cand = entry.iceQueue.shift();
          await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await postViewerSignal(camId, msg.senderId, 'answer', pc.localDescription);
      } catch (e) {
        closeViewerPeer(camId);
      }
      return;
    }

    if (msg.type === 'ice' && msg.payload) {
      const entry = monitorState.peers.get(camId);
      if (!entry || entry.senderId !== msg.senderId) return;
      if (entry.pc.remoteDescription && entry.pc.remoteDescription.type) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(msg.payload)).catch(() => {});
      } else {
        entry.iceQueue.push(msg.payload);
      }
    }
  }

  async function fetchRelayFrameForCam(camId, seq) {
    if (!monitorState.active || !monitorState.viewerId || !monitorState.viewerToken) return;
    if (monitorState.relayFetching.has(camId)) return;

    const peer = monitorState.peers.get(camId);
    if (peer && peer.connected) return; // WebRTC live stream is active; no relay needed

    const prevSeq = monitorState.lastRenderedFrameSeq.get(camId) || 0;
    if (seq && seq <= prevSeq) return;

    monitorState.relayFetching.add(camId);
    try {
      const url = `/api/cctv/frame/${camId}?viewerId=${encodeURIComponent(monitorState.viewerId)}&token=${encodeURIComponent(monitorState.viewerToken)}&seq=${seq || Date.now()}`;
      const res = await fetch(url);
      if (res.status === 200) {
        const headerSeq = parseInt(res.headers.get('X-Frame-Seq'), 10) || seq || prevSeq + 1;
        const blob = await res.blob();
        const objUrl = URL.createObjectURL(blob);
        const oldUrl = monitorState.relayObjectUrls.get(camId);

        const relayImg = document.getElementById(`cctvRelayImg-${camId}`);
        const videoEl = document.getElementById(`cctvVideo-${camId}`);
        const standby = document.getElementById(`cctvStandby-${camId}`);

        if (relayImg && (!peer || !peer.connected || !videoEl || !videoEl.videoWidth)) {
          relayImg.src = objUrl;
          relayImg.classList.remove('hidden');
          if (videoEl && !videoEl.srcObject) videoEl.classList.add('hidden');
          if (standby) standby.classList.add('hidden');
          monitorState.relayObjectUrls.set(camId, objUrl);
          monitorState.lastRenderedFrameSeq.set(camId, headerSeq);
          if (oldUrl) {
            setTimeout(() => URL.revokeObjectURL(oldUrl), 500);
          }
          updateMonitorChannelHud(camId);
        } else {
          URL.revokeObjectURL(objUrl);
        }
      }
    } catch (e) {
    } finally {
      monitorState.relayFetching.delete(camId);
    }
  }

  function updateMonitorChannelHud(camId) {
    const ch = monitorState.channels.find((c) => c.camId === camId);
    const card = document.getElementById(`cctvCard-${camId}`);
    const recDot = document.getElementById(`cctvRecDot-${camId}`);
    const nameEl = document.getElementById(`cctvStationName-${camId}`);
    const solveEl = document.getElementById(`cctvSolveBadge-${camId}`);
    const sigEl = document.getElementById(`cctvSignalBadge-${camId}`);
    const metricsEl = document.getElementById(`cctvMetrics-${camId}`);
    const standby = document.getElementById(`cctvStandby-${camId}`);
    const videoEl = document.getElementById(`cctvVideo-${camId}`);
    const relayImg = document.getElementById(`cctvRelayImg-${camId}`);

    if (!card || !ch) return;

    if (nameEl) nameEl.textContent = ch.stationTitle || `STATION 0${camId}`;
    if (solveEl) {
      const solved = ch.stationSolved || (ch.stationStats && ch.stationStats.solves > 0);
      solveEl.textContent = ch.stationSolved ? 'UNSEALED' : solved ? `SOLVES: ${ch.stationStats.solves}` : 'LOCKED';
      solveEl.classList.toggle('solved', !!ch.stationSolved);
    }

    const peer = monitorState.peers.get(camId);
    const hasDecodedWebRtcVideo = !!(peer && peer.connected && videoEl && videoEl.srcObject && videoEl.videoWidth > 0);
    if (peer && peer.connected && videoEl && videoEl.srcObject) {
      videoEl.classList.remove('hidden');
      if (hasDecodedWebRtcVideo) {
        videoEl.style.opacity = '1';
        if (relayImg) relayImg.classList.add('hidden');
      } else {
        videoEl.style.opacity = '0.01';
        videoEl.play().catch(() => {});
      }
    }
    const isWebRtcLive = hasDecodedWebRtcVideo;
    const isRelayLive = !isWebRtcLive && !!(ch.online && relayImg && !relayImg.classList.contains('hidden'));

    card.classList.toggle('cam-online', !!ch.online);
    if (recDot) recDot.classList.toggle('live', !!ch.online);

    if (!ch.online) {
      if (sigEl) {
        sigEl.className = 'cctv-signal-badge';
        sigEl.textContent = 'STANDBY';
      }
      if (metricsEl) metricsEl.textContent = '0×0 · NO SIGNAL';
      if (standby) standby.classList.remove('hidden');
      if (videoEl) {
        videoEl.srcObject = null;
        videoEl.classList.add('hidden');
      }
      if (relayImg) relayImg.classList.add('hidden');
      closeViewerPeer(camId);
      return;
    }

    if (isWebRtcLive) {
      if (standby) standby.classList.add('hidden');
      if (sigEl) {
        sigEl.className = 'cctv-signal-badge live-webrtc';
        sigEl.textContent = ch.visibilityState === 'hidden' ? '● WEBRTC [BG]' : '● WEBRTC LIVE';
      }
    } else if (isRelayLive) {
      if (standby) standby.classList.add('hidden');
      if (sigEl) {
        sigEl.className = 'cctv-signal-badge live-relay';
        sigEl.textContent = ch.visibilityState === 'hidden' ? '● RELAY [BG]' : '● BG RELAY';
      }
    } else {
      if (sigEl) {
        sigEl.className = 'cctv-signal-badge connecting';
        sigEl.textContent = 'LINKING...';
      }
    }

    if (metricsEl) {
      const w = (videoEl && videoEl.videoWidth) || ch.width || 0;
      const h = (videoEl && videoEl.videoHeight) || ch.height || 0;
      const bgLabel = ch.visibilityState === 'hidden' ? ' · TAB IN BG' : '';
      metricsEl.textContent = `${w}×${h} · ${ch.fps || 15} FPS${bgLabel}`;
    }
  }

  function applyChannelsSnapshot(channels) {
    if (!Array.isArray(channels)) return;
    monitorState.channels = channels;

    let onlineCount = 0;
    channels.forEach((ch) => {
      if (ch.online) onlineCount++;
      updateMonitorChannelHud(ch.camId);
      if (ch.online && ch.hasRelayFrame) {
        const peer = monitorState.peers.get(ch.camId);
        if (!peer || !peer.connected) {
          fetchRelayFrameForCam(ch.camId, ch.frameSeq);
        }
      }
    });

    const badge = document.getElementById('cctvOnlineCountBadge');
    const pill = document.getElementById('cctvMonitorStatusPill');
    const wallPill = document.getElementById('cctvWallCountPill');
    if (badge) badge.textContent = `${onlineCount}/${MAX_CAMS}`;
    if (pill) {
      pill.textContent = `● ${onlineCount} / ${MAX_CAMS} CAMERAS ONLINE`;
      pill.classList.toggle('online', onlineCount > 0);
    }
    if (wallPill) {
      wallPill.textContent = `${onlineCount} / ${MAX_CAMS} LIVE`;
      wallPill.classList.toggle('online', onlineCount > 0);
    }
  }

  function connectViewerSse() {
    if (monitorState.sse) {
      try { monitorState.sse.close(); } catch (e) {}
      monitorState.sse = null;
    }
    if (!monitorState.viewerId || !monitorState.viewerToken || typeof EventSource === 'undefined') return;

    const url = `/api/cctv/events?role=viewer&viewerId=${encodeURIComponent(monitorState.viewerId)}&token=${encodeURIComponent(monitorState.viewerToken)}`;
    const es = new EventSource(url);
    monitorState.sse = es;

    const connEl = document.getElementById('cctvViewerConnState');
    es.onopen = () => {
      if (connEl) connEl.textContent = 'RECEIVER: LIVE SSE + WEBRTC';
    };
    es.onerror = () => {
      if (connEl) connEl.textContent = 'RECEIVER: POLLING FALLBACK ACTIVE';
    };

    es.addEventListener('cam-status', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        applyChannelsSnapshot(data.channels);
      } catch (e) {}
    });

    es.addEventListener('sender-offline', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.camId) closeViewerPeer(data.camId);
      } catch (e) {}
    });

    es.addEventListener('signal', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        handleViewerSignal(msg);
      } catch (e) {}
    });

    es.addEventListener('frame', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.camId) fetchRelayFrameForCam(data.camId, data.seq);
      } catch (e) {}
    });
  }

  async function pollViewerStatus() {
    if (!monitorState.active || !monitorState.viewerId || !monitorState.viewerToken) return;
    try {
      const url = `/api/cctv/viewer/status?viewerId=${encodeURIComponent(monitorState.viewerId)}&token=${encodeURIComponent(monitorState.viewerToken)}`;
      const res = await fetch(url);
      if (res.status === 401) {
        if (monitorState.passcode) await startMonitorReceiver(monitorState.passcode);
        return;
      }
      if (res.ok) {
        const data = await res.json();
        applyChannelsSnapshot(data.channels);
        if (Array.isArray(data.pendingSignals)) {
          for (const sig of data.pendingSignals) {
            await handleViewerSignal(sig);
          }
        }
      }
    } catch (e) {}
  }

  async function startMonitorReceiver(passcode) {
    if (!passcode) return;
    monitorState.passcode = passcode;
    ensureFeedCardsRendered();
    renderQuickSetupLinks();
    applyMonitorLayout();

    try {
      const res = await fetch('/api/cctv/viewer/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          passcode,
          viewerId: monitorState.viewerId
        })
      });

      if (!res.ok) return;
      const data = await res.json();
      monitorState.active = true;
      monitorState.viewerId = data.viewerId;
      monitorState.viewerToken = data.viewerToken;

      const connEl = document.getElementById('cctvViewerConnState');
      if (connEl) connEl.textContent = 'RECEIVER: ONLINE (5-FEED MATRIX)';

      applyChannelsSnapshot(data.channels);
      connectViewerSse();

      if (monitorState.pollTimer) clearInterval(monitorState.pollTimer);
      monitorState.pollTimer = setInterval(pollViewerStatus, 2500);

      if (monitorState.clockTimer) clearInterval(monitorState.clockTimer);
      monitorState.clockTimer = setInterval(() => {
        const now = new Date().toLocaleTimeString('en-GB', { hour12: false });
        for (let camId = 1; camId <= MAX_CAMS; camId++) {
          const clk = document.getElementById(`cctvClock-${camId}`);
          if (clk) clk.textContent = now;
        }
      }, 1000);
    } catch (e) {}
  }

  function stopMonitorReceiver() {
    const vid = monitorState.viewerId;
    const vtok = monitorState.viewerToken;
    monitorState.active = false;
    monitorState.viewerId = null;
    monitorState.viewerToken = null;

    if (monitorState.sse) {
      try { monitorState.sse.close(); } catch (e) {}
      monitorState.sse = null;
    }
    if (monitorState.pollTimer) {
      clearInterval(monitorState.pollTimer);
      monitorState.pollTimer = null;
    }
    if (monitorState.clockTimer) {
      clearInterval(monitorState.clockTimer);
      monitorState.clockTimer = null;
    }
    for (let camId = 1; camId <= MAX_CAMS; camId++) {
      closeViewerPeer(camId);
    }
    if (vid && vtok) {
      fetch('/api/cctv/viewer/unregister', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ viewerId: vid, viewerToken: vtok })
      }).catch(() => {});
    }
  }

  function openCctvWall() {
    const wall = document.getElementById('cctvWallOverlay');
    const wallStage = document.getElementById('cctvWallStage');
    const feedContainer = document.getElementById('cctvFeedContainer');
    if (!wall || !wallStage || !feedContainer) return;

    ensureFeedCardsRendered();
    wallStage.appendChild(feedContainer);
    wall.classList.remove('hidden');
    monitorState.wallOpen = true;
    applyMonitorLayout();
  }

  function closeCctvWall() {
    const wall = document.getElementById('cctvWallOverlay');
    const tabStage = document.getElementById('cctvTabStage');
    const feedContainer = document.getElementById('cctvFeedContainer');
    if (!wall || !tabStage || !feedContainer) return;

    tabStage.appendChild(feedContainer);
    wall.classList.add('hidden');
    monitorState.wallOpen = false;
    applyMonitorLayout();
  }

  function showDedicatedCamNode(show) {
    const overlay = document.getElementById('camNodeOverlay');
    if (!overlay) return;
    overlay.classList.toggle('hidden', !show);
    if (show && senderState.localStream) {
      const preview = document.getElementById('camNodePreviewVideo');
      if (preview) {
        preview.srcObject = senderState.localStream;
        preview.play().catch(() => {});
      }
    }
    updateSenderUi();
  }

  // ==========================================================================
  // DOM INITIALIZATION & INTEGRATION WITH BUNKER.JS
  // ==========================================================================
  function syncSenderFormInputs() {
    const cfg = senderState.config;
    const slotEl = document.getElementById('cctvCfgSlot');
    const devEl = document.getElementById('cctvCfgDevice');
    const qualEl = document.getElementById('cctvCfgQuality');
    const transEl = document.getElementById('cctvCfgTransport');
    const stealthEl = document.getElementById('cctvCfgStealth');
    const audioEl = document.getElementById('cctvCfgAudio');
    const wakeEl = document.getElementById('cctvCfgWakeLock');

    if (slotEl) slotEl.value = cfg.camSlot || 'auto';
    if (devEl && [...devEl.options].some((o) => o.value === cfg.device)) devEl.value = cfg.device;
    if (qualEl) qualEl.value = cfg.quality || 'balanced';
    if (transEl) transEl.value = cfg.transportMode || 'auto';
    if (stealthEl) stealthEl.checked = !!cfg.stealthMode;
    if (audioEl) audioEl.checked = !!cfg.audioEnabled;
    if (wakeEl) wakeEl.checked = !!cfg.wakeLock;
  }

  function bindSenderControlEvents() {
    syncSenderFormInputs();
    refreshCameraDevicesList();

    const applyFormChange = (restartIfStreaming = false) => {
      const slotEl = document.getElementById('cctvCfgSlot');
      const devEl = document.getElementById('cctvCfgDevice');
      const qualEl = document.getElementById('cctvCfgQuality');
      const transEl = document.getElementById('cctvCfgTransport');
      const stealthEl = document.getElementById('cctvCfgStealth');
      const audioEl = document.getElementById('cctvCfgAudio');
      const wakeEl = document.getElementById('cctvCfgWakeLock');

      if (slotEl) senderState.config.camSlot = slotEl.value;
      if (devEl) senderState.config.device = devEl.value;
      if (qualEl) senderState.config.quality = qualEl.value;
      if (transEl) senderState.config.transportMode = transEl.value;
      if (stealthEl) senderState.config.stealthMode = stealthEl.checked;
      if (audioEl) senderState.config.audioEnabled = audioEl.checked;
      if (wakeEl) senderState.config.wakeLock = wakeEl.checked;

      saveSenderConfig(senderState.config);
      updateSenderUi();

      if (senderState.streaming) {
        if (restartIfStreaming) {
          stopBackgroundStreaming(true);
          startBackgroundStreaming(true);
        } else {
          registerSenderWithServer();
        }
      }
    };

    document.getElementById('cctvCfgSlot')?.addEventListener('change', () => applyFormChange(false));
    document.getElementById('cctvCfgDevice')?.addEventListener('change', () => applyFormChange(true));
    document.getElementById('cctvCfgQuality')?.addEventListener('change', () => applyFormChange(true));
    document.getElementById('cctvCfgTransport')?.addEventListener('change', () => applyFormChange(false));
    document.getElementById('cctvCfgStealth')?.addEventListener('change', () => applyFormChange(false));
    document.getElementById('cctvCfgAudio')?.addEventListener('change', () => applyFormChange(true));
    document.getElementById('cctvCfgWakeLock')?.addEventListener('change', () => {
      applyFormChange(false);
      if (senderState.streaming && senderState.config.wakeLock) acquireWakeLock();
      else if (!senderState.config.wakeLock) releaseWakeLock();
    });

    document.getElementById('cctvStartSenderBtn')?.addEventListener('click', () => {
      startBackgroundStreaming(true);
    });
    document.getElementById('cctvStopSenderBtn')?.addEventListener('click', () => {
      stopBackgroundStreaming(false);
    });
    document.getElementById('cctvOpenCamNodeBtn')?.addEventListener('click', () => {
      document.getElementById('backendModal')?.classList.add('hidden');
      showDedicatedCamNode(true);
      if (!senderState.streaming) startBackgroundStreaming(true);
    });

    // Dedicated Cam-Node Overlay Controls
    document.getElementById('camNodeStartStopBtn')?.addEventListener('click', () => {
      if (senderState.streaming) stopBackgroundStreaming(false);
      else startBackgroundStreaming(true);
    });

    document.getElementById('camNodeBlackoutBtn')?.addEventListener('click', () => {
      document.getElementById('camNodeBlackoutLayer')?.classList.remove('hidden');
      document.getElementById('camNodePanel')?.classList.add('hidden');
    });

    document.getElementById('camNodeBlackoutLayer')?.addEventListener('click', () => {
      document.getElementById('camNodeBlackoutLayer')?.classList.add('hidden');
      document.getElementById('camNodePanel')?.classList.remove('hidden');
    });

    document.getElementById('camNodeSwitchStationBtn')?.addEventListener('click', () => {
      showDedicatedCamNode(false);
    });

    // Monitor Layout & Fullscreen Wall Controls
    document.getElementById('cctvLayoutToggleBtn')?.addEventListener('click', () => {
      monitorState.layoutMode = monitorState.layoutMode === 'grid' ? 'spotlight' : 'grid';
      applyMonitorLayout();
    });
    document.getElementById('cctvWallLayoutBtn')?.addEventListener('click', () => {
      monitorState.layoutMode = monitorState.layoutMode === 'grid' ? 'spotlight' : 'grid';
      applyMonitorLayout();
    });
    document.getElementById('cctvSyncAllBtn')?.addEventListener('click', () => {
      for (let i = 1; i <= MAX_CAMS; i++) requestFeedResync(i);
    });
    document.getElementById('cctvWallSyncBtn')?.addEventListener('click', () => {
      for (let i = 1; i <= MAX_CAMS; i++) requestFeedResync(i);
    });
    document.getElementById('openCctvWallBtn')?.addEventListener('click', openCctvWall);
    document.getElementById('cctvWallCloseBtn')?.addEventListener('click', closeCctvWall);
  }

  document.addEventListener('DOMContentLoaded', () => {
    ensureFeedCardsRendered();
    renderQuickSetupLinks();
    bindSenderControlEvents();

    if (initialIntent.dedicatedCamId) {
      showDedicatedCamNode(true);
    }

    if (senderState.config.armed) {
      startBackgroundStreaming(false);
    }

    document.addEventListener('visibilitychange', () => {
      if (senderState.streaming) {
        if (document.visibilityState === 'visible' && senderState.config.wakeLock) {
          acquireWakeLock();
        }
        sendSenderHeartbeat();
      }
    });

    window.addEventListener('pagehide', () => {
      if (senderState.senderId && navigator.sendBeacon) {
        const blob = new Blob([JSON.stringify({ senderId: senderState.senderId })], {
          type: 'application/json'
        });
        navigator.sendBeacon('/api/cctv/sender/unregister', blob);
      }
      if (monitorState.viewerId && monitorState.viewerToken && navigator.sendBeacon) {
        const vblob = new Blob(
          [JSON.stringify({ viewerId: monitorState.viewerId, viewerToken: monitorState.viewerToken })],
          { type: 'application/json' }
        );
        navigator.sendBeacon('/api/cctv/viewer/unregister', vblob);
      }
    });

    updateSenderUi();
  });

  // Public Integration Bridge for bunker.js
  window.G11CCTV = {
    initialIntent,
    onStationChange(stationId, solved) {
      senderState.activeStationId = Math.min(MAX_CAMS, Math.max(1, parseInt(stationId, 10) || 1));
      senderState.stationSolved = !!solved;
      if (senderState.streaming) {
        registerSenderWithServer();
      } else {
        updateSenderUi();
      }
    },
    onStationSolved(stationId, solved) {
      if (parseInt(stationId, 10) === senderState.activeStationId) {
        senderState.stationSolved = !!solved;
        if (senderState.streaming) sendSenderHeartbeat();
      }
    },
    onOperatorAuthenticated(passcode) {
      startMonitorReceiver(passcode);
    },
    onOperatorLogout() {
      if (monitorState.wallOpen) closeCctvWall();
      stopMonitorReceiver();
    },
    openMonitorTab() {
      const btn = document.querySelector('.btab-btn[data-btab="tab-cctv"]');
      if (btn) btn.click();
    },
    openCctvWall
  };
})();
