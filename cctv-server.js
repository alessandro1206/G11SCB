const crypto = require('crypto');

const MAX_CAMERAS = 5;
const SENDER_TTL_MS = 16000;
const VIEWER_TTL_MS = 30000;
const MAX_FRAME_BYTES = 768 * 1024; // 768 KB cap per relayed frame
const MAX_SIGNAL_QUEUE = 120;

// In-memory state (shared across the persistent Node.js server process)
const senders = new Map(); // senderId -> senderObj
const channelActiveSender = new Map(); // camId (1..5) -> senderId
const viewers = new Map(); // viewerId -> viewerObj
const frames = new Map(); // camId (1..5) -> { buffer, mime, seq, ts, senderId }

// SSE connections
const viewerStreams = new Map(); // viewerId -> Set<res>
const senderStreams = new Map(); // senderId -> Set<res>

// Pending signal queues for polling fallback
const viewerSignalQueues = new Map(); // viewerId -> Array<signalMsg>
const senderSignalQueues = new Map(); // senderId -> Array<signalMsg>

function clampCamId(raw) {
  const num = parseInt(raw, 10);
  if (Number.isNaN(num) || num < 1 || num > MAX_CAMERAS) return null;
  return num;
}

function generateId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function pushLimited(queueMap, key, item) {
  if (!queueMap.has(key)) queueMap.set(key, []);
  const arr = queueMap.get(key);
  arr.push(item);
  if (arr.length > MAX_SIGNAL_QUEUE) {
    arr.splice(0, arr.length - MAX_SIGNAL_QUEUE);
  }
}

function sendSseEvent(res, eventName, payload) {
  try {
    if (res.writableEnded || res.destroyed) return false;
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    return true;
  } catch (e) {
    return false;
  }
}

function broadcastToViewer(viewerId, eventName, payload) {
  const set = viewerStreams.get(viewerId);
  if (!set) return 0;
  let delivered = 0;
  for (const res of Array.from(set)) {
    if (sendSseEvent(res, eventName, payload)) {
      delivered++;
    } else {
      set.delete(res);
    }
  }
  return delivered;
}

function broadcastToAllViewers(eventName, payload) {
  for (const viewerId of viewers.keys()) {
    broadcastToViewer(viewerId, eventName, payload);
  }
}

function broadcastToSender(senderId, eventName, payload) {
  const set = senderStreams.get(senderId);
  if (!set) return 0;
  let delivered = 0;
  for (const res of Array.from(set)) {
    if (sendSseEvent(res, eventName, payload)) {
      delivered++;
    } else {
      set.delete(res);
    }
  }
  return delivered;
}

function broadcastToAllSenders(eventName, payload) {
  for (const senderId of senders.keys()) {
    broadcastToSender(senderId, eventName, payload);
  }
}

function getActiveViewersList() {
  const now = Date.now();
  const list = [];
  for (const v of viewers.values()) {
    if (now - v.lastSeen <= VIEWER_TTL_MS) {
      list.push({ viewerId: v.viewerId, connectedAt: v.connectedAt });
    }
  }
  return list;
}

function buildChannelsSnapshot(backendData) {
  const now = Date.now();
  const channels = [];

  for (let camId = 1; camId <= MAX_CAMERAS; camId++) {
    const senderId = channelActiveSender.get(camId);
    const sender = senderId ? senders.get(senderId) : null;
    const isOnline = !!(sender && now - sender.lastSeen <= SENDER_TTL_MS);
    const frameEntry = frames.get(camId);
    const stationMeta = backendData && backendData.stations && backendData.stations[camId];

    channels.push({
      camId,
      stationId: isOnline ? sender.stationId : camId,
      stationTitle: stationMeta ? stationMeta.title : `STATION 0${camId}`,
      stationStats: stationMeta && stationMeta.stats ? stationMeta.stats : { attempts: 0, solves: 0 },
      online: isOnline,
      senderId: isOnline ? sender.senderId : null,
      label: isOnline ? sender.label : `CAM-0${camId} // STATION 0${camId}`,
      deviceLabel: isOnline ? sender.deviceLabel : '',
      transportMode: isOnline ? sender.transportMode : 'auto',
      webrtcState: isOnline ? sender.webrtcState : 'offline',
      quality: isOnline ? sender.quality : 'balanced',
      fps: isOnline ? sender.fps : 0,
      width: isOnline ? sender.width : 0,
      height: isOnline ? sender.height : 0,
      audioEnabled: isOnline ? !!sender.audioEnabled : false,
      visibilityState: isOnline ? sender.visibilityState : 'unknown',
      backgroundMode: isOnline ? !!sender.backgroundMode : false,
      stationSolved: isOnline ? !!sender.stationSolved : false,
      connectedAt: isOnline ? sender.connectedAt : null,
      lastSeen: isOnline ? sender.lastSeen : null,
      hasRelayFrame: !!(frameEntry && isOnline && now - frameEntry.ts <= SENDER_TTL_MS),
      frameSeq: frameEntry ? frameEntry.seq : 0,
      frameTs: frameEntry ? frameEntry.ts : 0
    });
  }

  return channels;
}

function removeSender(senderId) {
  const existing = senders.get(senderId);
  if (!existing) return;

  if (channelActiveSender.get(existing.camId) === senderId) {
    channelActiveSender.delete(existing.camId);
    frames.delete(existing.camId);
  }
  senders.delete(senderId);
  senderSignalQueues.delete(senderId);

  const streams = senderStreams.get(senderId);
  if (streams) {
    for (const res of streams) {
      try { res.end(); } catch (e) {}
    }
    senderStreams.delete(senderId);
  }

  broadcastToAllViewers('sender-offline', {
    camId: existing.camId,
    senderId
  });
}

function removeViewer(viewerId) {
  if (!viewers.has(viewerId)) return;
  viewers.delete(viewerId);
  viewerSignalQueues.delete(viewerId);

  const streams = viewerStreams.get(viewerId);
  if (streams) {
    for (const res of streams) {
      try { res.end(); } catch (e) {}
    }
    viewerStreams.delete(viewerId);
  }

  broadcastToAllSenders('viewer-left', { viewerId });
}

function pruneStaleClients() {
  const now = Date.now();
  for (const [senderId, s] of senders.entries()) {
    if (now - s.lastSeen > SENDER_TTL_MS) {
      removeSender(senderId);
    }
  }
  for (const [viewerId, v] of viewers.entries()) {
    if (now - v.lastSeen > VIEWER_TTL_MS) {
      removeViewer(viewerId);
    }
  }
}

const reaperTimer = setInterval(pruneStaleClients, 5000);
if (typeof reaperTimer.unref === 'function') {
  reaperTimer.unref();
}

function readRawBody(req, maxBytes = MAX_FRAME_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!aborted) resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

function verifyViewerAccess(viewerId, token, passcode, isAuthorizedPasscode) {
  if (passcode && isAuthorizedPasscode(passcode)) return true;
  if (!viewerId || !token) return false;
  const viewer = viewers.get(viewerId);
  if (!viewer) return false;
  return viewer.token === token;
}

async function handleCctvRequest(req, res, helpers) {
  const { safeUrl, readJsonBody, sendJson, isAuthorizedPasscode, loadBackendData } = helpers;
  const fullUrl = new URL(req.url || '/', 'http://localhost');
  const query = fullUrl.searchParams;

  // 1. SENDER REGISTER
  if (safeUrl === '/api/cctv/sender/register' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const camId = clampCamId(body.camId);
    if (!camId) {
      return sendJson(res, 400, { error: 'Invalid camId (must be 1..5)' });
    }

    const now = Date.now();
    const senderId =
      typeof body.senderId === 'string' && body.senderId.trim()
        ? body.senderId.trim().slice(0, 64)
        : generateId(`cam${camId}`);

    // If another senderId previously owned this camId, retire it cleanly
    const prevOwnerId = channelActiveSender.get(camId);
    if (prevOwnerId && prevOwnerId !== senderId) {
      removeSender(prevOwnerId);
    }

    // If this senderId was previously bound to another camId, clear old binding
    const prevSelf = senders.get(senderId);
    if (prevSelf && prevSelf.camId !== camId && channelActiveSender.get(prevSelf.camId) === senderId) {
      channelActiveSender.delete(prevSelf.camId);
      frames.delete(prevSelf.camId);
    }

    const senderObj = {
      senderId,
      camId,
      stationId: parseInt(body.stationId, 10) || camId,
      label: String(body.label || `CAM-0${camId} // STATION 0${camId}`).slice(0, 80),
      deviceLabel: String(body.deviceLabel || '').slice(0, 80),
      transportMode: String(body.transportMode || 'auto').slice(0, 20),
      webrtcState: String(body.webrtcState || 'ready').slice(0, 32),
      quality: String(body.quality || 'balanced').slice(0, 20),
      fps: Number(body.fps) || 0,
      width: Number(body.width) || 0,
      height: Number(body.height) || 0,
      audioEnabled: !!body.audioEnabled,
      visibilityState: String(body.visibilityState || 'visible').slice(0, 24),
      backgroundMode: !!body.backgroundMode,
      stationSolved: !!body.stationSolved,
      connectedAt: prevSelf ? prevSelf.connectedAt : now,
      lastSeen: now
    };

    senders.set(senderId, senderObj);
    channelActiveSender.set(camId, senderId);

    const activeViewers = getActiveViewersList();
    broadcastToAllViewers('cam-status', {
      channels: buildChannelsSnapshot(loadBackendData())
    });

    return sendJson(res, 200, {
      ok: true,
      senderId,
      camId,
      activeViewers
    });
  }

  // 2. SENDER HEARTBEAT (Also drains pending WebRTC answers/ICE for polling fallback)
  if (safeUrl === '/api/cctv/sender/heartbeat' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const senderId = typeof body.senderId === 'string' ? body.senderId.trim() : '';
    const sender = senders.get(senderId);
    if (!sender) {
      return sendJson(res, 404, { error: 'Sender not registered', needsRegister: true });
    }

    sender.lastSeen = Date.now();
    if (body.stationId !== undefined) sender.stationId = parseInt(body.stationId, 10) || sender.camId;
    if (body.webrtcState !== undefined) sender.webrtcState = String(body.webrtcState).slice(0, 32);
    if (body.transportMode !== undefined) sender.transportMode = String(body.transportMode).slice(0, 20);
    if (body.fps !== undefined) sender.fps = Number(body.fps) || 0;
    if (body.width !== undefined) sender.width = Number(body.width) || 0;
    if (body.height !== undefined) sender.height = Number(body.height) || 0;
    if (body.audioEnabled !== undefined) sender.audioEnabled = !!body.audioEnabled;
    if (body.visibilityState !== undefined) sender.visibilityState = String(body.visibilityState).slice(0, 24);
    if (body.backgroundMode !== undefined) sender.backgroundMode = !!body.backgroundMode;
    if (body.stationSolved !== undefined) sender.stationSolved = !!body.stationSolved;

    const pendingSignals = senderSignalQueues.get(senderId) || [];
    senderSignalQueues.set(senderId, []);

    return sendJson(res, 200, {
      ok: true,
      activeViewers: getActiveViewersList(),
      pendingSignals
    });
  }

  // 3. SENDER UNREGISTER (Supports fetch & navigator.sendBeacon)
  if (safeUrl === '/api/cctv/sender/unregister' && req.method === 'POST') {
    const body = await readJsonBody(req);
    if (body.senderId) {
      removeSender(String(body.senderId));
      broadcastToAllViewers('cam-status', {
        channels: buildChannelsSnapshot(loadBackendData())
      });
    }
    return sendJson(res, 200, { ok: true });
  }

  // 4. VIEWER REGISTER (Operator Passcode Protected)
  if (safeUrl === '/api/cctv/viewer/register' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const passcode = body.passcode || req.headers['x-operator-passcode'];
    if (!isAuthorizedPasscode(passcode)) {
      return sendJson(res, 401, { error: 'ACCESS DENIED: INVALID OPERATOR PASSCODE' });
    }

    const now = Date.now();
    const viewerId =
      typeof body.viewerId === 'string' && viewers.has(body.viewerId)
        ? body.viewerId
        : generateId('viewer');
    const existing = viewers.get(viewerId);
    const token = existing ? existing.token : crypto.randomBytes(16).toString('hex');

    viewers.set(viewerId, {
      viewerId,
      token,
      connectedAt: existing ? existing.connectedAt : now,
      lastSeen: now
    });

    // Notify all active senders immediately so they send offers to this viewer
    broadcastToAllSenders('viewer-joined', { viewerId });

    return sendJson(res, 200, {
      ok: true,
      viewerId,
      viewerToken: token,
      channels: buildChannelsSnapshot(loadBackendData())
    });
  }

  // 5. VIEWER UNREGISTER
  if (safeUrl === '/api/cctv/viewer/unregister' && req.method === 'POST') {
    const body = await readJsonBody(req);
    if (body.viewerId && body.viewerToken) {
      const v = viewers.get(body.viewerId);
      if (v && v.token === body.viewerToken) {
        removeViewer(body.viewerId);
      }
    }
    return sendJson(res, 200, { ok: true });
  }

  // 6. VIEWER STATUS & SIGNAL POLLING FALLBACK
  if (safeUrl === '/api/cctv/viewer/status' && req.method === 'GET') {
    const viewerId = query.get('viewerId') || '';
    const token = query.get('token') || req.headers['x-viewer-token'] || '';
    const passcode = req.headers['x-operator-passcode'] || '';

    if (!verifyViewerAccess(viewerId, token, passcode, isAuthorizedPasscode)) {
      return sendJson(res, 401, { error: 'UNAUTHORIZED VIEWER' });
    }

    if (viewerId && viewers.has(viewerId)) {
      viewers.get(viewerId).lastSeen = Date.now();
    }

    const pendingSignals = viewerId ? viewerSignalQueues.get(viewerId) || [] : [];
    if (viewerId) viewerSignalQueues.set(viewerId, []);

    return sendJson(res, 200, {
      ok: true,
      serverTime: Date.now(),
      channels: buildChannelsSnapshot(loadBackendData()),
      pendingSignals
    });
  }

  // 7. SIGNAL EXCHANGE (WebRTC Offer / Answer / ICE / Renegotiate)
  if (safeUrl === '/api/cctv/signal' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const { fromRole, camId, senderId, viewerId, viewerToken, type, payload } = body;

    if (!type || !payload) {
      return sendJson(res, 400, { error: 'Missing signal type or payload' });
    }

    if (fromRole === 'sender') {
      const sender = senders.get(senderId);
      const viewer = viewers.get(viewerId);
      if (!sender || !viewer) {
        return sendJson(res, 404, { error: 'Sender or viewer not active' });
      }
      sender.lastSeen = Date.now();

      const msg = {
        msgId: generateId('sig'),
        fromRole: 'sender',
        camId: sender.camId,
        senderId: sender.senderId,
        viewerId,
        type,
        payload,
        ts: Date.now()
      };

      const delivered = broadcastToViewer(viewerId, 'signal', msg);
      if (delivered === 0) {
        pushLimited(viewerSignalQueues, viewerId, msg);
      }
      return sendJson(res, 200, { ok: true });
    }

    if (fromRole === 'viewer') {
      const passcode = req.headers['x-operator-passcode'] || body.passcode || '';
      if (!verifyViewerAccess(viewerId, viewerToken, passcode, isAuthorizedPasscode)) {
        return sendJson(res, 401, { error: 'UNAUTHORIZED VIEWER SIGNAL' });
      }
      const targetSenderId = senderId || channelActiveSender.get(clampCamId(camId));
      const sender = targetSenderId ? senders.get(targetSenderId) : null;
      if (!sender) {
        return sendJson(res, 404, { error: 'Target camera sender offline' });
      }

      if (viewers.has(viewerId)) {
        viewers.get(viewerId).lastSeen = Date.now();
      }

      const msg = {
        msgId: generateId('sig'),
        fromRole: 'viewer',
        camId: sender.camId,
        senderId: sender.senderId,
        viewerId,
        type,
        payload,
        ts: Date.now()
      };

      const delivered = broadcastToSender(sender.senderId, 'signal', msg);
      if (delivered === 0) {
        pushLimited(senderSignalQueues, sender.senderId, msg);
      }
      return sendJson(res, 200, { ok: true });
    }

    return sendJson(res, 400, { error: 'Invalid fromRole' });
  }

  // 8. BACKGROUND RELAY FRAME UPLOAD (Binary image/jpeg or JSON base64)
  if (safeUrl === '/api/cctv/frame' && req.method === 'POST') {
    const camId = clampCamId(query.get('camId'));
    const senderId = query.get('senderId') || '';
    if (!camId || !senderId) {
      return sendJson(res, 400, { error: 'Missing camId or senderId' });
    }

    const sender = senders.get(senderId);
    if (!sender || channelActiveSender.get(camId) !== senderId) {
      return sendJson(res, 404, { error: 'Sender not active for this camera slot' });
    }

    try {
      const rawBuf = await readRawBody(req, MAX_FRAME_BYTES);
      if (!rawBuf || rawBuf.length === 0) {
        return sendJson(res, 400, { error: 'Empty frame' });
      }

      let imgBuf = rawBuf;
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (contentType.includes('application/json')) {
        const parsed = JSON.parse(rawBuf.toString('utf-8'));
        const b64 = String(parsed.dataUrl || parsed.base64 || '').replace(/^data:image\/\w+;base64,/, '');
        imgBuf = Buffer.from(b64, 'base64');
      }

      if (imgBuf.length > MAX_FRAME_BYTES) {
        return sendJson(res, 413, { error: 'Frame exceeds limit' });
      }

      const now = Date.now();
      sender.lastSeen = now;
      const prev = frames.get(camId);
      const seq = prev ? prev.seq + 1 : 1;

      frames.set(camId, {
        buffer: imgBuf,
        mime: 'image/jpeg',
        seq,
        ts: now,
        senderId
      });

      broadcastToAllViewers('frame', { camId, seq, ts: now, bytes: imgBuf.length });
      return sendJson(res, 200, { ok: true, seq });
    } catch (err) {
      return sendJson(res, 413, { error: err.message });
    }
  }

  // 9. BACKGROUND RELAY FRAME FETCH (Authenticated Viewer)
  if (safeUrl.startsWith('/api/cctv/frame/') && req.method === 'GET') {
    const camId = clampCamId(safeUrl.replace('/api/cctv/frame/', ''));
    const viewerId = query.get('viewerId') || '';
    const token = query.get('token') || '';
    const passcode = req.headers['x-operator-passcode'] || query.get('passcode') || '';

    if (!verifyViewerAccess(viewerId, token, passcode, isAuthorizedPasscode)) {
      res.statusCode = 401;
      res.end('Unauthorized');
      return;
    }

    if (!camId) {
      res.statusCode = 400;
      res.end('Invalid camId');
      return;
    }

    const entry = frames.get(camId);
    if (!entry || Date.now() - entry.ts > SENDER_TTL_MS) {
      res.statusCode = 204;
      res.end();
      return;
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', entry.mime || 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('X-Frame-Seq', String(entry.seq));
    res.end(entry.buffer);
    return;
  }

  // 10. SERVER-SENT EVENTS (Real-time push for viewer & senders)
  if (safeUrl === '/api/cctv/events' && req.method === 'GET') {
    const role = query.get('role');

    if (role === 'viewer') {
      const viewerId = query.get('viewerId') || '';
      const token = query.get('token') || '';
      const passcode = query.get('passcode') || req.headers['x-operator-passcode'] || '';

      if (!verifyViewerAccess(viewerId, token, passcode, isAuthorizedPasscode) || !viewers.has(viewerId)) {
        res.statusCode = 401;
        res.end('Unauthorized');
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });

      if (!viewerStreams.has(viewerId)) viewerStreams.set(viewerId, new Set());
      viewerStreams.get(viewerId).add(res);

      // Flush any queued signals
      const queued = viewerSignalQueues.get(viewerId) || [];
      viewerSignalQueues.set(viewerId, []);
      sendSseEvent(res, 'cam-status', {
        channels: buildChannelsSnapshot(loadBackendData())
      });
      for (const msg of queued) {
        sendSseEvent(res, 'signal', msg);
      }

      const ka = setInterval(() => {
        if (viewers.has(viewerId)) viewers.get(viewerId).lastSeen = Date.now();
        if (res.writableEnded || res.destroyed) {
          clearInterval(ka);
          return;
        }
        res.write(': keepalive\n\n');
      }, 10000);

      req.on('close', () => {
        clearInterval(ka);
        const set = viewerStreams.get(viewerId);
        if (set) set.delete(res);
      });
      return;
    }

    if (role === 'sender') {
      const senderId = query.get('senderId') || '';
      if (!senderId || !senders.has(senderId)) {
        res.statusCode = 404;
        res.end('Sender not registered');
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });

      if (!senderStreams.has(senderId)) senderStreams.set(senderId, new Set());
      senderStreams.get(senderId).add(res);

      sendSseEvent(res, 'init', { activeViewers: getActiveViewersList() });
      const queued = senderSignalQueues.get(senderId) || [];
      senderSignalQueues.set(senderId, []);
      for (const msg of queued) {
        sendSseEvent(res, 'signal', msg);
      }

      const ka = setInterval(() => {
        const s = senders.get(senderId);
        if (s) s.lastSeen = Date.now();
        if (res.writableEnded || res.destroyed) {
          clearInterval(ka);
          return;
        }
        res.write(': keepalive\n\n');
      }, 8000);

      req.on('close', () => {
        clearInterval(ka);
        const set = senderStreams.get(senderId);
        if (set) set.delete(res);
      });
      return;
    }

    return sendJson(res, 400, { error: 'Invalid SSE role' });
  }

  return sendJson(res, 404, { error: 'Unknown CCTV endpoint' });
}

module.exports = {
  handleCctvRequest,
  buildChannelsSnapshot,
  broadcastToAllViewers
};
