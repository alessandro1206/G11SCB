const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { handleCctvRequest, buildChannelsSnapshot, broadcastToAllViewers } = require('./cctv-server');

// Explicit static file references so Vercel's @vercel/nft bundles all frontend assets
const STATIC_FILES = {
  '/': {
    file: path.join(__dirname, 'index.html'),
    type: 'text/html; charset=utf-8'
  },
  '/index.html': {
    file: path.join(__dirname, 'index.html'),
    type: 'text/html; charset=utf-8'
  },
  '/styles.css': {
    file: path.join(__dirname, 'styles.css'),
    type: 'text/css; charset=utf-8'
  },
  '/bunker.js': {
    file: path.join(__dirname, 'bunker.js'),
    type: 'application/javascript; charset=utf-8'
  },
  '/cctv.js': {
    file: path.join(__dirname, 'cctv.js'),
    type: 'application/javascript; charset=utf-8'
  }
};

// Authorized Operator Passcodes (case-insensitive)
const VALID_OPERATOR_PASSCODES = ['G11SCB', '1206', 'G11SCB1206'];

function isAuthorizedPasscode(input) {
  if (!input || typeof input !== 'string') return false;
  return VALID_OPERATOR_PASSCODES.includes(input.trim().toUpperCase());
}

// Default Backend Configuration — Station 03 Only
const DEFAULT_BACKEND_DATA = {
  stations: {
    3: {
      id: 3,
      type: 'circuit-lab',
      serial: 'UNIT: G11-SCB // SEC-03 // CIRCUIT-MK-IV',
      title: 'STATION 03: EMERGENCY CIRCUIT & CONDUCTOR LAB',
      code: 'CONDUCTOR',
      crtLines: [
        '[SYS] EMERGENCY CORRIDOR LIGHT BULB OFFLINE — WIRE SEVERED.',
        '[DIR] STEP 1: COMPLETE THE ROOM SCAVENGER MATERIALS CHECKLIST.',
        '[DIR] STEP 2: CONSTRUCT THE SIMPLE CIRCUIT (BATTERY + WIRES + BULB).',
        '[REQ] STEP 3: BRIDGE BROKEN WIRE WITH A CONDUCTOR TO LIGHT BULB!'
      ],
      showScratchpad: false,
      victoryTitle: 'ACCESS GRANTED // CIRCUIT ENERGIZED',
      victorySubtitle: 'EMERGENCY BULB LIT — HIDDEN DOOR UNLOCKED!',
      circuitMaterials: [
        { id: 'wood', name: 'DRY WOODEN STICK', icon: '🪵', isConductor: false, resistance: '∞ Ω', reason: 'Wood is an electrical insulator — electrons cannot flow through it.' },
        { id: 'copper', name: 'COPPER WIRE / COIN', icon: '🪙', isConductor: true, resistance: '0.02 Ω', reason: 'Copper is an excellent metallic conductor! Current flows to light the bulb.' },
        { id: 'rubber', name: 'RUBBER ERASER STRIP', icon: '🛞', isConductor: false, resistance: '∞ Ω', reason: 'Rubber is a high-resistance insulator used to block electricity.' },
        { id: 'nail', name: 'IRON / STEEL NAIL', icon: '🔩', isConductor: true, resistance: '0.09 Ω', reason: 'Iron/Steel is a conductive metal that bridges the broken wire gap!' },
        { id: 'plastic', name: 'PLASTIC RULER', icon: '📏', isConductor: false, resistance: '∞ Ω', reason: 'Plastic is a polymer insulator — circuit remains open.' },
        { id: 'foil', name: 'ALUMINUM FOIL STRIP', icon: '✨', isConductor: true, resistance: '0.04 Ω', reason: 'Aluminum is a lightweight metal conductor that completes the circuit!' },
        { id: 'glass', name: 'GLASS TEST ROD', icon: '🧪', isConductor: false, resistance: '∞ Ω', reason: 'Glass is a dielectric insulator — zero current flow.' },
        { id: 'key', name: 'BRASS / METAL KEY', icon: '🔑', isConductor: true, resistance: '0.06 Ω', reason: 'Brass/Metal alloy conducts electricity and ignites the emergency bulb!' }
      ],
      clues: [
        {
          title: 'STATION 03 // FIELD MANUAL CLUE #1',
          formula: '🔋 + ➖ + 💡 + [METAL] = 💡✨',
          note: 'To complete a simple circuit, connect a Power Source (Battery), Conductive Path (Wires), and Load (Light Bulb) in a closed loop.'
        },
        {
          title: 'STATION 03 // FIELD MANUAL CLUE #2',
          formula: 'CONDUCTORS: 🪙 🔩 ✨ 🔑',
          note: 'Metals (Copper, Iron, Aluminum, Brass) have free electrons that allow electrical current to replace a broken wire.'
        },
        {
          title: 'STATION 03 // FIELD MANUAL CLUE #3',
          formula: 'INSULATORS: 🪵 🛞 📏 🧪',
          note: 'Wood, Rubber, Plastic, and Glass block electrical current and will NOT light the bulb.'
        }
      ],
      materials: [
        { item: 'Device (Laptop/Tablet) for Station 03', detail: 'Open / (or /#station-3) in Fullscreen mode to run the Interactive Circuit & Material Lab.', category: 'HARDWARE' },
        { item: '3 Printable Circuit & Conductor Clue Cards', detail: 'Print from the Backend Clues Tab and hide around Station 03.', category: 'PRINTABLE PROPS' },
        { item: 'Optional Real-Life Demo Props (Battery, Bulb, Alligator Clips, Test Objects)', detail: 'Optional physical props next to the tablet: Copper coin, iron nail, aluminum foil, wooden stick, rubber eraser, plastic ruler.', category: 'SCIENCE PROPS' }
      ],
      stats: { attempts: 0, solves: 0 }
    }
  }
};

const TMP_CONFIG_PATH = path.join(os.tmpdir(), 'g11scb_station3_v1.json');

function loadBackendData() {
  const base = JSON.parse(JSON.stringify(DEFAULT_BACKEND_DATA));
  try {
    if (fs.existsSync(TMP_CONFIG_PATH)) {
      const raw = fs.readFileSync(TMP_CONFIG_PATH, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.stations && parsed.stations[3]) {
        base.stations[3] = { ...base.stations[3], ...parsed.stations[3] };
      }
    }
  } catch (err) {
    // fallback
  }
  return base;
}

function saveBackendData(data) {
  try {
    fs.writeFileSync(TMP_CONFIG_PATH, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    // ignore in read-only env
  }
}

// Full state including secrets (ONLY sent to authenticated Operator Backend)
function buildFullAdminState(data) {
  const computedStations = {
    3: JSON.parse(JSON.stringify(data.stations[3] || DEFAULT_BACKEND_DATA.stations[3]))
  };
  computedStations[3].sequenceSlots = [
    { slot: 1, glyph: '🔋', value: '12V' },
    { slot: 2, glyph: '⚡', value: 'WIRE' },
    { slot: 3, glyph: '🪙', value: 'METAL' },
    { slot: 4, glyph: '💡', value: 'LIT' }
  ];

  return {
    stations: computedStations
  };
}

// Public player state (Strips out all unlock codes, equation answers, and clues so players cannot cheat)
function buildPublicPlayerState(data) {
  const full = buildFullAdminState(data);
  const publicStations = {};

  Object.keys(full.stations).forEach((k) => {
    const st = full.stations[k];
    publicStations[k] = {
      id: st.id,
      type: st.type,
      serial: st.serial,
      title: st.title,
      crtLines: st.crtLines,
      showScratchpad: st.showScratchpad,
      victoryTitle: st.victoryTitle,
      victorySubtitle: st.victorySubtitle,
      // Only send slot glyphs & slot count — NEVER send the secret digit value!
      sequenceSlots: (st.sequenceSlots || []).map((slot) => ({
        slot: slot.slot,
        glyph: slot.glyph
      })),
      // For Station 3, send material id, name, icon (strip isConductor boolean if desired, or verify via /api/verify)
      circuitMaterials: st.circuitMaterials
        ? st.circuitMaterials.map((m) => ({
            id: m.id,
            name: m.name,
            icon: m.icon
          }))
        : undefined
    };
  });

  return {
    stations: publicStations
  };
}

function readJsonBody(req, maxBytes = 512 * 1024) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let oversized = false;
    req.on('data', (chunk) => {
      if (oversized) return;
      total += chunk.length;
      if (total > maxBytes) {
        oversized = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (oversized) return resolve({});
      try {
        const body = Buffer.concat(chunks).toString('utf-8');
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

async function requestHandler(req, res) {
  try {
    const safeUrl = (req.url || '/').split('?')[0];

    // 1. PUBLIC PLAYER CONFIG (No secrets/codes exposed)
    if (safeUrl === '/api/config' && req.method === 'GET') {
      const data = loadBackendData();
      return sendJson(res, 200, buildPublicPlayerState(data));
    }

    // 2. PROTECTED OPERATOR BACKEND LOGIN & DATA FETCH
    if (safeUrl === '/api/admin' && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (!isAuthorizedPasscode(body.passcode)) {
        return sendJson(res, 401, { error: 'ACCESS DENIED: INVALID OPERATOR PASSCODE' });
      }

      const current = loadBackendData();

      // If only authenticating / fetching admin data
      if (body.action === 'fetch') {
        return sendJson(res, 200, buildFullAdminState(current));
      }

      // If resetting defaults
      if (body.resetDefaults) {
        const fresh = JSON.parse(JSON.stringify(DEFAULT_BACKEND_DATA));
        saveBackendData(fresh);
        broadcastToAllViewers('cam-status', { channels: buildChannelsSnapshot(fresh) });
        return sendJson(res, 200, buildFullAdminState(fresh));
      }

      // Updating Station 03 configuration
      const st = current.stations[3];
      if (st) {
        if (typeof body.title === 'string' && body.title.trim()) st.title = body.title.trim();
        if (typeof body.victoryTitle === 'string' && body.victoryTitle.trim()) st.victoryTitle = body.victoryTitle.trim();
        if (typeof body.victorySubtitle === 'string' && body.victorySubtitle.trim()) st.victorySubtitle = body.victorySubtitle.trim();
      }

      saveBackendData(current);
      broadcastToAllViewers('cam-status', { channels: buildChannelsSnapshot(current) });
      return sendJson(res, 200, buildFullAdminState(current));
    }

    // 3. PLAYER SOLUTION VERIFICATION ENDPOINT (Station 03 Circuit Lab)
    if (safeUrl === '/api/verify' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const stId = 3;
      const current = loadBackendData();
      const computed = buildFullAdminState(current);
      const targetStation = computed.stations[stId];

      current.stations[stId].stats = current.stations[stId].stats || { attempts: 0, solves: 0 };
      current.stations[stId].stats.attempts += 1;

      let success = false;
      let materialResult = null;

      const mats = targetStation.circuitMaterials || [];
      const chosen = mats.find((m) => m.id === body.materialId);
      if (chosen) {
        success = !!chosen.isConductor;
        materialResult = {
          id: chosen.id,
          name: chosen.name,
          isConductor: !!chosen.isConductor,
          resistance: chosen.resistance,
          reason: chosen.reason
        };
      }

      if (success) {
        current.stations[stId].stats.solves += 1;
      }
      saveBackendData(current);
      broadcastToAllViewers('cam-status', { channels: buildChannelsSnapshot(current) });

      return sendJson(res, 200, {
        success,
        stationId: stId,
        materialResult,
        victoryTitle: targetStation.victoryTitle,
        victorySubtitle: targetStation.victorySubtitle,
        verifiedSlots: success ? targetStation.sequenceSlots : undefined
      });
    }

    // 4. MULTI-DEVICE CCTV SURVEILLANCE SIGNALING & STREAMING RELAY
    if (safeUrl.startsWith('/api/cctv/')) {
      return await handleCctvRequest(req, res, {
        safeUrl,
        readJsonBody,
        sendJson,
        isAuthorizedPasscode,
        loadBackendData
      });
    }

    if (safeUrl.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'Unknown API endpoint' });
    }

    const entry = STATIC_FILES[safeUrl] || STATIC_FILES['/'];
    const content = fs.readFileSync(entry.file);

    res.statusCode = 200;
    res.setHeader('Content-Type', entry.type);
    res.end(content);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Server Error: ' + err.message);
  }
}

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const addresses = [];
  Object.values(nets).forEach((list) => {
    (list || []).forEach((iface) => {
      if (iface.family === 'IPv4' && !iface.internal) {
        addresses.push(iface.address);
      }
    });
  });
  return addresses;
}

function resolveHttpsOptions() {
  const args = process.argv.slice(2);
  const wantHttps = args.includes('--https') || process.env.HTTPS === 'true' || process.env.HTTPS === '1';
  const keyPath = process.env.SSL_KEY_PATH || path.join(__dirname, 'certs', 'key.pem');
  const certPath = process.env.SSL_CERT_PATH || path.join(__dirname, 'certs', 'cert.pem');

  if ((wantHttps || (fs.existsSync(keyPath) && fs.existsSync(certPath))) && fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    return {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath)
    };
  }
  return null;
}

module.exports = requestHandler;

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--background') || args.includes('--bg')) {
    const { startBackground } = require('./bg-runner');
    startBackground(args.filter((a) => a !== '--background' && a !== '--bg'));
  } else {
    const PORT = process.env.PORT || 3000;
    const HOST = process.env.HOST || '0.0.0.0';
    const httpsOpts = resolveHttpsOptions();
    const proto = httpsOpts ? 'https' : 'http';
    const server = httpsOpts ? https.createServer(httpsOpts, requestHandler) : http.createServer(requestHandler);

    server.listen(PORT, HOST, () => {
      console.log(`G11 SCB Bunker Control Panel & 5-Feed CCTV Server running at ${proto}://localhost:${PORT}`);
      const lanIps = getLanAddresses();
      lanIps.forEach((ip) => {
        console.log(`  LAN Access: ${proto}://${ip}:${PORT}  (CCTV Monitor: ${proto}://${ip}:${PORT}/#cctv)`);
      });
    });
  }
}
