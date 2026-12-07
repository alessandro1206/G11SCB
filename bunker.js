// ============================================================================
// G11-SCB // BUNKER CONTROL TERMINAL MK-IV
// Public Frontend + Authenticated Operator Backend Client
// ============================================================================

const DEVICE_STATION_STORAGE_KEY = 'g11scb_assigned_device_station_v4';

const PUBLIC_CIRCUIT_MATERIALS = [
  { id: 'wood', name: 'DRY WOODEN STICK', icon: '🪵' },
  { id: 'copper', name: 'COPPER WIRE / COIN', icon: '🪙' },
  { id: 'rubber', name: 'RUBBER ERASER STRIP', icon: '🛞' },
  { id: 'nail', name: 'IRON / STEEL NAIL', icon: '🔩' },
  { id: 'plastic', name: 'PLASTIC RULER', icon: '📏' },
  { id: 'foil', name: 'ALUMINUM FOIL STRIP', icon: '✨' },
  { id: 'glass', name: 'GLASS TEST ROD', icon: '🧪' },
  { id: 'key', name: 'BRASS / METAL KEY', icon: '🔑' }
];

// Public-only fallback state — Station 03 Only (contains NO secret answers)
let publicData = {
  stations: {
    3: {
      id: 3,
      type: 'circuit-lab',
      serial: 'UNIT: G11-SCB // SEC-03 // CIRCUIT-MK-IV',
      title: 'STATION 03: EMERGENCY CIRCUIT & CONDUCTOR LAB',
      sequenceSlots: [
        { slot: 1, glyph: '🔋' },
        { slot: 2, glyph: '⚡' },
        { slot: 3, glyph: '🪙' },
        { slot: 4, glyph: '💡' }
      ],
      crtLines: [
        '[SYS] EMERGENCY CORRIDOR LIGHT BULB OFFLINE — WIRE SEVERED.',
        '[DIR] STEP 1: COMPLETE THE ROOM SCAVENGER MATERIALS CHECKLIST.',
        '[DIR] STEP 2: CONSTRUCT THE SIMPLE CIRCUIT (BATTERY + WIRES + BULB).',
        '[REQ] STEP 3: BRIDGE BROKEN WIRE WITH A CONDUCTOR TO LIGHT BULB!'
      ],
      victoryTitle: 'ACCESS GRANTED // CIRCUIT ENERGIZED',
      victorySubtitle: 'EMERGENCY BULB LIT — HIDDEN DOOR UNLOCKED!',
      circuitMaterials: PUBLIC_CIRCUIT_MATERIALS
    }
  }
};

// Protected Admin Data (Only populated after server verifies Operator Passcode)
let adminData = null;
let operatorPasscodeSession = null;

let state = {
  onLandingPage: true, // Start on the Landing Page first!
  stationId: 3,
  solvedStations: {},
  unlocked: false,
  sfxEnabled: true,
  circuit: {
    phase: 1,
    scavengerFound: [false, false, false, false],
    batteryInstalled: false,
    wireInstalled: false,
    bulbInstalled: false,
    selectedMaterialId: null,
    lastTestedMaterial: null,
    testedMaterials: {},
    energized: false
  }
};

function getCurrentStationConfig() {
  if (adminData && adminData.stations && adminData.stations[3]) {
    return adminData.stations[3];
  }
  return publicData.stations[3];
}

function detectInitialDeviceStation() {
  return 3;
}

function showLandingScreen() {
  state.onLandingPage = true;
  document.getElementById('bunkerLandingPage').classList.remove('hidden');
  document.getElementById('mainChassis').classList.add('hidden');
  updateLandingPageLabels();
}

function enterBunkerTerminal() {
  playAirlockUnlockSound();
  state.onLandingPage = false;
  document.getElementById('bunkerLandingPage').classList.add('hidden');
  document.getElementById('mainChassis').classList.remove('hidden');
  applyStationToUI();
  renderConsole();
}

function updateLandingPageLabels() {
  const isSolved = !!(state.solvedStations && state.solvedStations[3]);
  const boxEl = document.querySelector('.challenge-box[data-launch-station="3"]');
  const statusEl = document.getElementById('cbox-status-3');
  const alertPill = document.getElementById('landingAlertPill');
  const wireStatus = document.getElementById('landingWireStatus');
  const sealStatus = document.getElementById('landingSealStatus');

  if (boxEl) {
    boxEl.classList.toggle('solved-box', isSolved);
  }
  if (statusEl) {
    if (isSolved) {
      statusEl.className = 'cbox-status solved';
      statusEl.innerHTML = '<i class="jewel-led green"></i> UNSEALED';
    } else {
      statusEl.className = 'cbox-status';
      statusEl.innerHTML = '<i class="jewel-led amber"></i> LOCKED';
    }
  }
  if (alertPill) {
    alertPill.textContent = isSolved ? '● SECTOR 03 UNSEALED' : '● SECTOR 03 SEALED';
    alertPill.classList.toggle('unsealed', isSolved);
  }
  if (wireStatus) {
    wireStatus.textContent = isSolved ? 'BRIDGED // ENERGIZED' : 'SEVERED // OPEN';
    wireStatus.className = isSolved ? 'text-emerald' : 'text-crimson';
  }
  if (sealStatus) {
    sealStatus.textContent = isSolved ? 'OPEN // UNSEALED' : 'LOCKED';
    sealStatus.className = isSolved ? 'text-emerald' : 'text-crimson';
  }
}

function assignDeviceToStation() {
  const stId = 3;
  state.stationId = stId;
  state.unlocked = false;
  state.circuit = {
    phase: 1,
    scavengerFound: [false, false, false, false],
    batteryInstalled: false,
    wireInstalled: false,
    bulbInstalled: false,
    selectedMaterialId: null,
    lastTestedMaterial: null,
    testedMaterials: {},
    energized: false
  };

  try {
    localStorage.setItem(DEVICE_STATION_STORAGE_KEY, String(stId));
  } catch (e) {}

  updateLandingPageLabels();
  applyStationToUI();
  renderConsole();
  if (window.G11CCTV && typeof window.G11CCTV.onStationChange === 'function') {
    window.G11CCTV.onStationChange(stId, !!(state.solvedStations && state.solvedStations[stId]));
  }
}

// ============================================================================
// REALISTIC INDUSTRIAL SOUND SYNTHESIZER (WEB AUDIO API)
// ============================================================================
let audioCtx = null;

function getAudioCtx() {
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) audioCtx = new AudioContextClass();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume();
  }
  return audioCtx;
}

function playMechKeySound(digit) {
  if (!state.sfxEnabled) return;
  const ctx = getAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;

  const clickOsc = ctx.createOscillator();
  const clickGain = ctx.createGain();
  clickOsc.type = 'square';
  clickOsc.frequency.setValueAtTime(140, now);
  clickOsc.frequency.exponentialRampToValueAtTime(45, now + 0.025);
  clickGain.gain.setValueAtTime(0.18, now);
  clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.025);
  clickOsc.connect(clickGain);
  clickGain.connect(ctx.destination);
  clickOsc.start(now);
  clickOsc.stop(now + 0.026);

  const beepOsc = ctx.createOscillator();
  const beepGain = ctx.createGain();
  const freq = 680 + (parseInt(digit, 10) || 0) * 42;
  beepOsc.type = 'triangle';
  beepOsc.frequency.setValueAtTime(freq, now + 0.01);
  beepGain.gain.setValueAtTime(0.12, now + 0.01);
  beepGain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
  beepOsc.connect(beepGain);
  beepGain.connect(ctx.destination);
  beepOsc.start(now + 0.01);
  beepOsc.stop(now + 0.08);
}

function playControlClick() {
  if (!state.sfxEnabled) return;
  const ctx = getAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(420, now);
  gain.gain.setValueAtTime(0.1, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.065);
}

function playComponentSnapSound() {
  if (!state.sfxEnabled) return;
  const ctx = getAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;

  [320, 580].forEach((freq, idx) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now + idx * 0.055);
    gain.gain.setValueAtTime(0.16, now + idx * 0.055);
    gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.055 + 0.08);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + idx * 0.055);
    osc.stop(now + idx * 0.055 + 0.09);
  });
}

function playAlarmBuzzer() {
  if (!state.sfxEnabled) return;
  const ctx = getAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;

  [0, 0.2].forEach((offset, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(i === 0 ? 185 : 145, now + offset);
    gain.gain.setValueAtTime(0.22, now + offset);
    gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.17);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + offset);
    osc.stop(now + offset + 0.18);
  });
}

function playAirlockUnlockSound() {
  if (!state.sfxEnabled) return;
  const ctx = getAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;

  const boltOsc = ctx.createOscillator();
  const boltGain = ctx.createGain();
  boltOsc.type = 'sine';
  boltOsc.frequency.setValueAtTime(110, now);
  boltOsc.frequency.exponentialRampToValueAtTime(38, now + 0.35);
  boltGain.gain.setValueAtTime(0.3, now);
  boltGain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
  boltOsc.connect(boltGain);
  boltGain.connect(ctx.destination);
  boltOsc.start(now);
  boltOsc.stop(now + 0.37);

  const notes = [523.25, 659.25, 783.99, 1046.5];
  notes.forEach((freq, idx) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const start = now + 0.15 + idx * 0.11;
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.18, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + 0.26);
  });
}

// ============================================================================
// PUBLIC CONFIG FETCH
// ============================================================================
async function fetchPublicConfig() {
  try {
    const res = await fetch('/api/config');
    if (res.ok) {
      const data = await res.json();
      if (data && data.stations && data.stations[3]) {
        publicData = data;
      }
    }
  } catch (err) {
    console.warn('Using local public config:', err);
  }
  updateLandingPageLabels();
  applyStationToUI();
  renderConsole();
}

function applyStationToUI() {
  const stId = 3;
  const stCfg = getCurrentStationConfig();

  // 1. Hardware Header & CRT Labels
  document.getElementById('stationSerialText').textContent =
    stCfg.serial || 'UNIT: G11-SCB // SEC-03 // CIRCUIT-MK-IV';
  document.getElementById('stationHeaderTitle').textContent = stCfg.title;
  document.getElementById('activeDeviceBadge').textContent = 'STATION 03';
  document.getElementById('crtBezelCode').textContent = 'CRT-DSP // ST-03';
  document.getElementById('crtHeaderLabel').textContent = 'SYS.DIAGNOSTIC // G11-SCB // ST-03';
  document.getElementById('footerStationId').textContent = 'G11-SCB CONTAINMENT DIVISION // STATION 03 TERMINAL';

  // 2. CRT Initial Log Lines
  const crtLog = document.getElementById('crtLog');
  if (crtLog && Array.isArray(stCfg.crtLines)) {
    crtLog.innerHTML = stCfg.crtLines
      .map((line, i) => {
        const isLast = i === stCfg.crtLines.length - 1;
        return `<p class="log-line ${isLast ? 'highlight' : ''}">${line}</p>`;
      })
      .join('');
  }

  // 3. Render Station 03 Circuit Lab
  renderCircuitMaterialsTray(stCfg.circuitMaterials || PUBLIC_CIRCUIT_MATERIALS);
  renderCircuitLabState();

  // 4. Full-Screen Green Takeover Texts
  document.getElementById('greenStatusPill').textContent =
    'STATION 03 AUTHORIZATION VERIFIED // OVERRIDE COMPLETE';
  document.getElementById('greenVictoryTitle').textContent =
    stCfg.victoryTitle || 'ACCESS GRANTED // CIRCUIT ENERGIZED';
  document.getElementById('greenVictorySubtitle').textContent =
    stCfg.victorySubtitle || 'EMERGENCY BULB LIT — HIDDEN DOOR UNLOCKED!';

  if (adminData && adminData.stations && adminData.stations[stId]) {
    populateBackendPortalForStation(stId, adminData.stations[stId]);
  }
}

function updateGreenVerifiedBadges(verifiedSlots) {
  const verifiedRow = document.getElementById('greenVerifiedRow');
  if (!verifiedRow) return;
  const slotsArr = verifiedSlots || getCurrentStationConfig().sequenceSlots || [];
  verifiedRow.innerHTML = slotsArr
    .map(
      (s) => `
      <div class="green-seq-card">
        <span class="green-seq-sym">${s.glyph}</span>
        <span class="green-seq-val">${s.value !== undefined ? s.value : '✓'}</span>
      </div>
    `
    )
    .join('');
}

// ============================================================================
// STATION 03: INTERACTIVE 2-PHASE SIMPLE CIRCUIT & CONDUCTOR MATERIAL LAB
// ============================================================================
function renderCircuitMaterialsTray(materialsList) {
  const grid = document.getElementById('circuitMaterialsGrid');
  if (!grid) return;
  const testedMap = state.circuit.testedMaterials || {};

  grid.innerHTML = materialsList
    .map((mat) => {
      const testedOutcome = testedMap[mat.id];
      const isSelected = state.circuit.selectedMaterialId === mat.id;
      const cls = [
        'mat-test-btn',
        isSelected ? 'selected-mat' : '',
        testedOutcome === 'insulator' ? 'tested-insulator' : '',
        testedOutcome === 'conductor' ? 'tested-conductor' : ''
      ]
        .filter(Boolean)
        .join(' ');
      const badge =
        testedOutcome === 'insulator'
          ? '<span class="mat-badge bad">✗ INSULATOR</span>'
          : testedOutcome === 'conductor'
            ? '<span class="mat-badge good">✓ CONDUCTOR</span>'
            : '';

      return `
      <button class="${cls}" data-mat="${mat.id}" type="button">
        <span class="mat-icon">${mat.icon}</span>
        <span class="mat-name">${mat.name}</span>
        ${badge}
      </button>
    `;
    })
    .join('');

  grid.querySelectorAll('.mat-test-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.unlocked) return;
      playComponentSnapSound();
      state.circuit.selectedMaterialId = btn.dataset.mat;
      state.circuit.lastTestedMaterial = null;
      state.circuit.energized = false;

      const mats = getCurrentStationConfig().circuitMaterials || PUBLIC_CIRCUIT_MATERIALS;
      const chosen = mats.find((m) => m.id === state.circuit.selectedMaterialId);
      if (chosen) {
        const vfd = document.getElementById('circuitVfdReadout');
        vfd.className = 'vfd-text';
        vfd.style.color = '';
        vfd.textContent = `CLAMPED [${chosen.name}] INTO ALLIGATOR CLIPS — CLICK ENGAGE BREAKER TO TEST!`;
        appendCrtLog('MAT', `CLAMPED TEST MATERIAL: ${chosen.icon} ${chosen.name}`);
      }
      renderCircuitMaterialsTray(mats);
      renderCircuitLabState();
    });
  });
}

function renderCircuitLabState() {
  const c = state.circuit;
  const mats = getCurrentStationConfig().circuitMaterials || PUBLIC_CIRCUIT_MATERIALS;
  const chosenMat = mats.find((m) => m.id === c.selectedMaterialId) || null;
  const tested = c.lastTestedMaterial;

  const phase1Box = document.getElementById('st3Phase1Box');
  const phase2Box = document.getElementById('st3Phase2Box');
  const phaseHeaderCode = document.getElementById('st3PhaseHeaderCode');
  const statusChip = document.getElementById('circuitStatusChip');

  const foundArr = Array.isArray(c.scavengerFound) ? c.scavengerFound : [false, false, false, false];
  const foundCount = foundArr.filter(Boolean).length;
  const allScavFound = foundCount === 4;

  document.querySelectorAll('#scavengerChecklistGrid .scav-item').forEach((itemEl, idx) => {
    const isFound = !!foundArr[idx];
    itemEl.classList.toggle('found', isFound);
    itemEl.setAttribute('aria-pressed', isFound ? 'true' : 'false');
    const btn = itemEl.querySelector('.scav-check-btn');
    if (btn) {
      btn.textContent = isFound ? '✅ FOUND IN ROOM' : '⬜ MARK FOUND';
    }
  });

  const progCountEl = document.getElementById('scavProgressCount');
  if (progCountEl) progCountEl.textContent = `${foundCount} / 4 ITEMS FOUND`;
  const progFillEl = document.getElementById('scavProgressFill');
  if (progFillEl) {
    progFillEl.style.width = `${(foundCount / 4) * 100}%`;
    progFillEl.classList.toggle('complete', allScavFound);
  }

  const proceedBtn = document.getElementById('proceedToCircuitBtn');
  const proceedLabel = document.getElementById('proceedToCircuitLabel');
  if (proceedBtn && proceedLabel) {
    proceedBtn.disabled = !allScavFound;
    proceedBtn.classList.toggle('disabled-actuator', !allScavFound);
    proceedBtn.classList.toggle('ready-pulse', allScavFound);
    proceedLabel.textContent = allScavFound
      ? '🔓 ALL MATERIALS FOUND — CONSTRUCT CIRCUIT NOW →'
      : `🔒 FIND ALL 4 MATERIALS ABOVE TO CONSTRUCT CIRCUIT (${foundCount}/4)`;
  }

  // Update 3-step mission stepper
  const mstep1 = document.getElementById('mstep-1');
  const mstep2 = document.getElementById('mstep-2');
  const mstep3 = document.getElementById('mstep-3');
  const hardwareReady = c.batteryInstalled && c.wireInstalled && c.bulbInstalled;
  const circuitEnergized = !!(c.energized && tested && tested.isConductor);

  if (mstep1 && mstep2 && mstep3) {
    mstep1.className = 'mstep ' + (c.phase === 1 ? 'active' : 'done');
    mstep2.className = 'mstep ' + (c.phase === 2 ? (hardwareReady ? 'done' : 'active') : '');
    mstep3.className = 'mstep ' + (circuitEnergized ? 'done' : (c.phase === 2 && hardwareReady ? 'active' : ''));
  }

  if (c.phase === 1) {
    phase1Box.classList.remove('hidden');
    phase2Box.classList.add('hidden');
    if (phaseHeaderCode) {
      phaseHeaderCode.textContent = 'MOD-03 // PHASE 1: SCAVENGER MATERIALS CHECKLIST';
    }
    if (statusChip) {
      statusChip.textContent = allScavFound
        ? '✅ 4/4 MATERIALS READY'
        : `📦 LOCATE MATERIALS (${foundCount}/4)`;
      statusChip.className = allScavFound ? 'security-chip unlocked' : 'security-chip locked';
    }
  } else {
    phase1Box.classList.add('hidden');
    phase2Box.classList.remove('hidden');
    if (phaseHeaderCode) {
      phaseHeaderCode.textContent = 'MOD-03 // PHASE 2: SIMPLE CIRCUIT CONSTRUCTION';
    }
    if (statusChip && !circuitEnergized) {
      statusChip.textContent = hardwareReady ? '🔧 BRIDGE GAP & TEST' : '⚡ CIRCUIT DE-ENERGIZED';
      statusChip.className = 'security-chip locked';
    }
  }

  // Node 1: 12V Battery
  const batBtn = document.getElementById('nodeBatteryBtn');
  const batVis = document.getElementById('nodeBatteryVisual');
  const batTag = document.getElementById('nodeBatteryTag');
  batBtn.classList.toggle('installed', c.batteryInstalled);
  batBtn.classList.toggle('next-step-hint', !c.batteryInstalled);
  batVis.textContent = c.batteryInstalled ? '🔋 12V BUNKER CELL MOUNTED' : '🔋 CLICK TO MOUNT 12V BATTERY';
  batTag.textContent = c.batteryInstalled ? '12.0 V READY' : 'EMPTY SOCKET';

  // Node 2: Copper Wire Lead
  const wireBtn = document.getElementById('nodeWireBtn');
  const wireVis = document.getElementById('nodeWireVisual');
  const wireTag = document.getElementById('nodeWireTag');
  wireBtn.classList.toggle('installed', c.wireInstalled);
  wireBtn.classList.toggle('next-step-hint', c.batteryInstalled && !c.wireInstalled);
  wireVis.textContent = c.wireInstalled ? '⚡ COPPER BUS WIRE CONNECTED' : '➕ CLICK TO CONNECT COPPER WIRE';
  wireTag.textContent = c.wireInstalled ? 'CONNECTED' : 'DISCONNECTED';

  // Node 3: Emergency Light Bulb
  const bulbBtn = document.getElementById('nodeBulbBtn');
  const bulbVis = document.getElementById('nodeBulbVisual');
  const bulbTag = document.getElementById('nodeBulbTag');
  bulbBtn.classList.toggle('installed', c.bulbInstalled);
  bulbBtn.classList.toggle('next-step-hint', c.batteryInstalled && c.wireInstalled && !c.bulbInstalled);
  bulbVis.textContent = c.bulbInstalled ? '💡 TUNGSTEN BULB SCREWED IN' : '💡 CLICK TO SCREW IN LIGHT BULB';
  bulbTag.textContent = c.bulbInstalled ? 'MOUNTED' : 'UNINSTALLED';

  // Node 4: Clamped Material Display
  const gapBox = document.getElementById('nodeGapBox');
  const clampedDisp = document.getElementById('clampedMaterialDisplay');
  const trayHousing = document.querySelector('.materials-tray-housing');
  gapBox.classList.toggle('next-step-hint', hardwareReady && !chosenMat);
  if (trayHousing) {
    trayHousing.classList.toggle('tray-active-focus', hardwareReady && !chosenMat);
  }
  if (chosenMat) {
    gapBox.classList.add('installed');
    clampedDisp.innerHTML = `${chosenMat.icon} <strong>${chosenMat.name}</strong> CLAMPED IN GAP`;
  } else {
    gapBox.classList.remove('installed');
    clampedDisp.textContent = '⚠️ WIRE SEVERED — SELECT A MATERIAL BELOW';
  }

  // Segmented SVG traces + Center Bulb Dome
  const segBat = document.getElementById('traceSegBat');
  const segWire = document.getElementById('traceSegWire');
  const segBulb = document.getElementById('traceSegBulb');
  const segGap = document.getElementById('traceSegGap');
  if (segBat) segBat.classList.toggle('seg-active', c.batteryInstalled);
  if (segWire) segWire.classList.toggle('seg-active', c.wireInstalled);
  if (segBulb) segBulb.classList.toggle('seg-active', c.bulbInstalled);
  if (segGap) {
    segGap.classList.toggle('seg-clamped', !!chosenMat && !circuitEnergized);
    segGap.classList.toggle('seg-energized', circuitEnergized);
  }

  const bulbDome = document.getElementById('bulbDome');
  const beaconCap = document.getElementById('beaconCaption');
  const electronTrace = document.getElementById('electronTrace');
  const baseTrace = document.querySelector('.trace-base');
  const crtScreen = document.getElementById('crtScreen');

  if (baseTrace) {
    baseTrace.classList.toggle('assembled-trace', hardwareReady);
  }
  if (crtScreen) {
    crtScreen.classList.toggle('energized-crt', circuitEnergized);
  }

  if (circuitEnergized) {
    bulbDome.className = 'bulb-dome bulb-lit';
    beaconCap.className = 'beacon-caption lit-caption';
    beaconCap.textContent = '✨ BULB IGNITED — DOOR LOCATED! ✨';
    electronTrace.classList.add('flowing');
  } else {
    electronTrace.classList.remove('flowing');
    beaconCap.className = 'beacon-caption';
    if (c.bulbInstalled) {
      bulbDome.className = 'bulb-dome bulb-ready';
      beaconCap.textContent = 'BULB MOUNTED — AWAITING CLOSED CONDUCTIVE LOOP';
    } else {
      bulbDome.className = 'bulb-dome';
      beaconCap.textContent = 'BULB OFFLINE — DARK CORRIDOR';
    }
  }

  // Left Bay Multimeter & Checklist
  document.getElementById('cstep-battery').classList.toggle('done', c.batteryInstalled);
  document.getElementById('cstep-wire').classList.toggle('done', c.wireInstalled);
  document.getElementById('cstep-bulb').classList.toggle('done', c.bulbInstalled);
  document.getElementById('cstep-material').classList.toggle('done', !!(tested && tested.isConductor && c.energized));

  const mVolt = document.getElementById('meterVoltage');
  const mCurr = document.getElementById('meterCurrent');
  const mRes = document.getElementById('meterResistance');
  const mLum = document.getElementById('meterLumens');

  mVolt.textContent = c.batteryInstalled ? '12.0 V' : '0.0 V';
  mRes.textContent = tested ? tested.resistance : '--- Ω';

  if (c.energized && tested && tested.isConductor) {
    mCurr.textContent = '2.40 A';
    mCurr.classList.add('energized');
    mLum.textContent = '1200 LM';
    mLum.classList.add('energized');
  } else {
    mCurr.textContent = '0.00 A';
    mCurr.classList.remove('energized');
    mLum.textContent = '0 LM';
    mLum.classList.remove('energized');
  }
}

async function testCircuitBreaker() {
  if (state.unlocked) return;

  const c = state.circuit;
  const vfd = document.getElementById('circuitVfdReadout');
  const labMod = document.getElementById('circuitLabModule');
  const mats = getCurrentStationConfig().circuitMaterials || PUBLIC_CIRCUIT_MATERIALS;
  const chosenMat = mats.find((m) => m.id === c.selectedMaterialId) || null;

  if (!c.batteryInstalled || !c.wireInstalled || !c.bulbInstalled) {
    playAlarmBuzzer();
    const missing = [];
    if (!c.batteryInstalled) missing.push('SLOT 1 (12V BATTERY)');
    if (!c.wireInstalled) missing.push('SLOT 2 (COPPER WIRE)');
    if (!c.bulbInstalled) missing.push('SLOT 3 (LIGHT BULB)');

    vfd.className = 'vfd-text vfd-error';
    vfd.textContent = `⚠️ CIRCUIT INCOMPLETE! CLICK TO INSTALL: ${missing.join(', ')}`;
    appendCrtLog('ERR', `MISSING CIRCUIT PARTS: ${missing.join(', ')}`);
    triggerConsoleShake(labMod);
    return;
  }

  if (!chosenMat) {
    playAlarmBuzzer();
    vfd.className = 'vfd-text vfd-error';
    vfd.textContent = '⚠️ WIRE GAP OPEN! SELECT A MATERIAL BELOW TO REPLACE THE BROKEN WIRE';
    appendCrtLog('ERR', 'NO MATERIAL CLAMPED IN BROKEN WIRE GAP.');
    triggerConsoleShake(labMod);
    return;
  }

  try {
    const res = await fetch('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stationId: 3,
        materialId: chosenMat.id
      })
    });

    if (res.ok) {
      const result = await res.json();
      const matRes = result.materialResult || {
        id: chosenMat.id,
        name: chosenMat.name,
        isConductor: ['copper', 'nail', 'foil', 'key'].includes(chosenMat.id),
        resistance: ['copper', 'nail', 'foil', 'key'].includes(chosenMat.id) ? '0.04 Ω' : '∞ Ω',
        reason: ['copper', 'nail', 'foil', 'key'].includes(chosenMat.id)
          ? 'Metallic conductor bridges the broken wire!'
          : 'Insulator blocks electrical current.'
      };

      c.lastTestedMaterial = matRes;
      c.testedMaterials = c.testedMaterials || {};
      c.testedMaterials[matRes.id] = result.success ? 'conductor' : 'insulator';

      if (result.success) {
        c.energized = true;
        renderCircuitMaterialsTray(mats);
        renderCircuitLabState();
        playAirlockUnlockSound();

        vfd.className = 'vfd-text';
        vfd.style.color = '#34d399';
        vfd.textContent = `✅ ${matRes.reason.toUpperCase()} — BULB IGNITED!`;
        appendCrtLog('PASS', `${matRes.name} CONDUCTS CURRENT! BULB LIT!`, true);

        const chip = document.getElementById('circuitStatusChip');
        chip.textContent = '💡 CIRCUIT ENERGIZED // BULB LIT';
        chip.className = 'security-chip unlocked';

        updateGreenVerifiedBadges(result.verifiedSlots);

        setTimeout(() => {
          state.solvedStations[3] = true;
          state.unlocked = true;
          updateLandingPageLabels();
          renderConsole();
          if (window.G11CCTV && typeof window.G11CCTV.onStationSolved === 'function') {
            window.G11CCTV.onStationSolved(3, true);
          }
        }, 1600);
      } else {
        c.energized = false;
        renderCircuitMaterialsTray(mats);
        renderCircuitLabState();
        playAlarmBuzzer();
        vfd.className = 'vfd-text vfd-error';
        vfd.textContent = `❌ BULB DID NOT LIGHT: ${matRes.reason.toUpperCase()}`;
        appendCrtLog('FAIL', `${matRes.name} IS AN INSULATOR (0.00 A).`);
        triggerConsoleShake(labMod);
      }
    }
  } catch (err) {
    console.error('Verification error:', err);
  }
}

function resetCircuitLab() {
  playControlClick();
  state.circuit = {
    phase: 1,
    scavengerFound: [false, false, false, false],
    batteryInstalled: false,
    wireInstalled: false,
    bulbInstalled: false,
    selectedMaterialId: null,
    lastTestedMaterial: null,
    testedMaterials: {},
    energized: false
  };
  const vfd = document.getElementById('circuitVfdReadout');
  vfd.className = 'vfd-text';
  vfd.style.color = '';
  vfd.textContent = 'CLICK SLOTS 1, 2 & 3 ON THE CIRCUIT BOARD TO CONSTRUCT THE CIRCUIT...';

  const mats = getCurrentStationConfig().circuitMaterials || PUBLIC_CIRCUIT_MATERIALS;
  renderCircuitMaterialsTray(mats);
  renderCircuitLabState();
}

// ============================================================================
// PROTECTED OPERATOR BACKEND AUTHENTICATION & PORTAL
// ============================================================================
function openBackendAuthPrompt() {
  playControlClick();
  // If already authenticated in this session, open the Backend Portal directly
  if (operatorPasscodeSession && adminData) {
    populateBackendPortalForStation(state.stationId, adminData.stations[state.stationId]);
    document.getElementById('backendModal').classList.remove('hidden');
    return;
  }

  const authModal = document.getElementById('backendAuthModal');
  const passInput = document.getElementById('operatorPasscodeInput');
  const errEl = document.getElementById('authErrorMsg');
  errEl.textContent = '';
  passInput.value = '';
  authModal.classList.remove('hidden');
  setTimeout(() => passInput.focus(), 50);
}

async function authenticateOperator(passcode) {
  const errEl = document.getElementById('authErrorMsg');
  const authBox = document.getElementById('authGateBox');

  try {
    const res = await fetch('/api/admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'fetch', passcode })
    });

    if (res.ok) {
      adminData = await res.json();
      operatorPasscodeSession = passcode;
      playAirlockUnlockSound();
      document.getElementById('backendAuthModal').classList.add('hidden');
      populateBackendPortalForStation(state.stationId, adminData.stations[state.stationId]);
      document.getElementById('backendModal').classList.remove('hidden');
      if (window.G11CCTV && typeof window.G11CCTV.onOperatorAuthenticated === 'function') {
        window.G11CCTV.onOperatorAuthenticated(passcode);
        if (window.G11CCTV.initialIntent && window.G11CCTV.initialIntent.openMonitor) {
          window.G11CCTV.openMonitorTab();
          window.G11CCTV.openCctvWall();
        }
      }
    } else {
      playAlarmBuzzer();
      errEl.textContent = '❌ ACCESS DENIED: INVALID OPERATOR PASSCODE';
      triggerConsoleShake(authBox);
    }
  } catch (err) {
    errEl.textContent = '❌ CONNECTION ERROR';
  }
}

function populateBackendPortalForStation(stId, stCfg) {
  if (!stCfg) return;

  // Tab 1: Printable Clues
  const cluesGrid = document.getElementById('backendCluesGrid');
  const cluesList = stCfg.clues || [];
  cluesGrid.innerHTML = cluesList
    .map(
      (c) => `
      <div class="clue-card-item">
        <span class="clue-card-header">G11-SCB // ${c.title}</span>
        <div class="clue-card-formula">${c.formula}</div>
        <span class="clue-card-note">${c.note || ''}</span>
      </div>
    `
    )
    .join('');

  // Tab 2: Master Answer Key & Materials Checklist
  document.getElementById('akStationLabel').textContent = 'STATION 03 SOLUTION / KEY';
  document.getElementById('backendMasterCode').textContent = 'BATTERY + WIRE + BULB + METAL';
  document.getElementById('backendDirectLink').textContent = `${window.location.origin}/#station-3`;
  const stats = stCfg.stats || { attempts: 0, solves: 0 };
  document.getElementById('backendStatsSummary').textContent =
    `Attempts: ${stats.attempts || 0} | Solves: ${stats.solves || 0}`;

  const matListEl = document.getElementById('backendMaterialsList');
  const mats = stCfg.materials || [];
  matListEl.innerHTML = mats
    .map(
      (m) => `
      <label class="material-row">
        <input type="checkbox" />
        <div class="mat-info">
          <div class="mat-top">
            <span class="mat-title">${m.item}</span>
            <span class="mat-cat">${m.category}</span>
          </div>
          <p class="mat-detail">${m.detail}</p>
        </div>
      </label>
    `
    )
    .join('');

  // Tab 3: Station 03 Settings
  const titleEl = document.getElementById('cfgStationTitle');
  if (titleEl) titleEl.value = stCfg.title || '';
  document.getElementById('cfgVictoryTitle').value = stCfg.victoryTitle || 'ACCESS GRANTED // CIRCUIT ENERGIZED';
  document.getElementById('cfgVictorySubtitle').value = stCfg.victorySubtitle || '';
}

// ============================================================================
// UI RENDER & TERMINAL UPDATES
// ============================================================================
function appendCrtLog(prefix, message, isHighlight = false) {
  const logContainer = document.getElementById('crtLog');
  if (!logContainer) return;

  const p = document.createElement('p');
  p.className = isHighlight ? 'log-line highlight' : 'log-line';
  p.innerHTML = `<span class="log-prefix">[${prefix}]</span> ${message}`;
  logContainer.appendChild(p);

  while (logContainer.children.length > 5) {
    logContainer.removeChild(logContainer.firstChild);
  }
}

function renderConsole() {
  const fullGreenScreen = document.getElementById('fullGreenScreen');
  const doorLamp = document.getElementById('doorStatusLamp');
  const doorText = document.getElementById('doorStatusText');

  if (state.unlocked) {
    fullGreenScreen.classList.remove('hidden');
    doorLamp.className = 'led-lamp led-green';
    doorText.textContent = 'UNSEALED';
  } else {
    fullGreenScreen.classList.add('hidden');
    doorLamp.className = 'led-lamp led-red';
    doorText.textContent = 'LOCKED';
  }
}

function resetAirlockSystem(returnToLanding = true) {
  playControlClick();
  state.unlocked = false;
  resetCircuitLab();
  renderConsole();
  if (window.G11CCTV && typeof window.G11CCTV.onStationSolved === 'function') {
    window.G11CCTV.onStationSolved(3, false);
  }
  if (returnToLanding) {
    showLandingScreen();
  }
}

function triggerConsoleShake(el) {
  el.classList.remove('alarm-flash');
  void el.offsetWidth;
  el.classList.add('alarm-flash');
}

// ============================================================================
// INITIALIZE EVENT LISTENERS
// ============================================================================
document.addEventListener('DOMContentLoaded', () => {
  state.stationId = detectInitialDeviceStation();
  showLandingScreen();
  fetchPublicConfig();
  if (window.G11CCTV && typeof window.G11CCTV.onStationChange === 'function') {
    window.G11CCTV.onStationChange(state.stationId, !!(state.solvedStations && state.solvedStations[state.stationId]));
  }

  // Landing Page -> Launch Station 03 Lab
  document.querySelectorAll('[data-launch-station="3"]').forEach((el) => {
    el.addEventListener('click', () => {
      enterBunkerTerminal();
    });
  });

  // Return to Landing Screen Button in Top Header
  document.getElementById('backToLandingBtn').addEventListener('click', () => {
    playControlClick();
    showLandingScreen();
  });

  // ==================== RESTRICTED OPERATOR AUTH TRIGGERS ====================
  // 1. Stealth Lock Button in Landing Page Footer
  document.getElementById('stealthCrewBtn').addEventListener('click', openBackendAuthPrompt);

  // 2. Triple-click on Hardware Serial Nameplate inside Terminal
  let nameplateClicks = 0;
  let nameplateTimer = null;
  document.getElementById('secretNameplateTrigger').addEventListener('click', () => {
    nameplateClicks += 1;
    clearTimeout(nameplateTimer);
    if (nameplateClicks >= 3) {
      nameplateClicks = 0;
      openBackendAuthPrompt();
    } else {
      nameplateTimer = setTimeout(() => {
        nameplateClicks = 0;
      }, 900);
    }
  });

  // 3. Operator Auth Form Submit
  document.getElementById('operatorAuthForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const pass = document.getElementById('operatorPasscodeInput').value;
    authenticateOperator(pass);
  });

  document.getElementById('cancelAuthBtn').addEventListener('click', () => {
    playControlClick();
    document.getElementById('backendAuthModal').classList.add('hidden');
  });

  document.getElementById('lockBackendBtn').addEventListener('click', () => {
    playControlClick();
    operatorPasscodeSession = null;
    adminData = null;
    document.getElementById('backendModal').classList.add('hidden');
    if (window.G11CCTV && typeof window.G11CCTV.onOperatorLogout === 'function') {
      window.G11CCTV.onOperatorLogout();
    }
  });

  // Device Station Selector Pills inside Authenticated Backend Modal
  document.querySelectorAll('#deviceStationSelector .st-pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      playControlClick();
      const targetSt = parseInt(pill.dataset.st, 10);
      assignDeviceToStation(targetSt);
    });
  });

  // Station 03 Phase 1: Full-card Scavenger Checklist Toggles (Click + Keyboard)
  const scavNames = [
    '12V DC POWER CELL',
    'COPPER WIRE LEADS & CLIPS',
    'EMERGENCY FILAMENT BULB',
    'MYSTERY TEST MATERIALS TRAY'
  ];
  const toggleScavItem = (idx) => {
    if (state.unlocked) return;
    playComponentSnapSound();
    state.circuit.scavengerFound[idx] = !state.circuit.scavengerFound[idx];
    appendCrtLog(
      'SCAV',
      state.circuit.scavengerFound[idx]
        ? `FOUND ITEM #0${idx + 1}: ${scavNames[idx]}`
        : `UNMARKED ITEM #0${idx + 1}`
    );
    renderCircuitLabState();
  };

  document.querySelectorAll('#scavengerChecklistGrid .scav-item').forEach((cardEl) => {
    const idx = parseInt(cardEl.dataset.scav, 10);
    cardEl.addEventListener('click', () => toggleScavItem(idx));
    cardEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleScavItem(idx);
      }
    });
  });

  // Backend Tab 2: Copy Direct Device Link
  document.getElementById('copyDirectLinkBtn')?.addEventListener('click', (e) => {
    const linkText = document.getElementById('backendDirectLink')?.textContent || `${window.location.origin}/#station-3`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(linkText).catch(() => {});
    }
    const btn = e.currentTarget;
    const orig = btn.textContent;
    btn.textContent = '✅ COPIED';
    setTimeout(() => {
      btn.textContent = orig;
    }, 1500);
  });

  document.getElementById('proceedToCircuitBtn').addEventListener('click', () => {
    if (state.circuit.scavengerFound.every(Boolean)) {
      playAirlockUnlockSound();
      state.circuit.phase = 2;
      appendCrtLog('SYS', 'ALL 4 MATERIALS RECOVERED — CIRCUIT WORKBENCH UNLOCKED!', true);
      renderCircuitLabState();
    }
  });

  document.getElementById('backToChecklistBtn').addEventListener('click', () => {
    playControlClick();
    state.circuit.phase = 1;
    renderCircuitLabState();
  });

  // Station 03 Interactive Circuit Nodes (Slots 1, 2, 3)
  document.getElementById('nodeBatteryBtn').addEventListener('click', () => {
    if (state.unlocked) return;
    playComponentSnapSound();
    state.circuit.batteryInstalled = !state.circuit.batteryInstalled;
    state.circuit.energized = false;
    appendCrtLog('CIR', state.circuit.batteryInstalled ? '12V BATTERY CELL INSTALLED.' : '12V BATTERY REMOVED.');
    renderCircuitLabState();
  });

  document.getElementById('nodeWireBtn').addEventListener('click', () => {
    if (state.unlocked) return;
    playComponentSnapSound();
    state.circuit.wireInstalled = !state.circuit.wireInstalled;
    state.circuit.energized = false;
    appendCrtLog('CIR', state.circuit.wireInstalled ? 'COPPER BUS WIRE CONNECTED.' : 'COPPER BUS WIRE DISCONNECTED.');
    renderCircuitLabState();
  });

  document.getElementById('nodeBulbBtn').addEventListener('click', () => {
    if (state.unlocked) return;
    playComponentSnapSound();
    state.circuit.bulbInstalled = !state.circuit.bulbInstalled;
    state.circuit.energized = false;
    appendCrtLog('CIR', state.circuit.bulbInstalled ? 'EMERGENCY FILAMENT BULB MOUNTED.' : 'BULB UNINSTALLED.');
    renderCircuitLabState();
  });

  document.getElementById('testCircuitBreakerBtn').addEventListener('click', testCircuitBreaker);
  document.getElementById('resetCircuitBtn').addEventListener('click', resetCircuitLab);

  // Full-Screen Green Reset Button (Returns to Landing Page for next team)
  document.getElementById('greenResetBtn').addEventListener('click', () => resetAirlockSystem(true));

  // Audio Rocker Switch
  const sfxBtn = document.getElementById('sfxSwitchBtn');
  const sfxLabel = document.getElementById('sfxSwitchLabel');
  sfxBtn.addEventListener('click', () => {
    state.sfxEnabled = !state.sfxEnabled;
    sfxBtn.classList.toggle('active', state.sfxEnabled);
    sfxLabel.textContent = state.sfxEnabled ? 'AUDIO: ON' : 'AUDIO: OFF';
    if (state.sfxEnabled) playControlClick();
  });

  // Fullscreen Rocker Switch
  const fsBtn = document.getElementById('fullscreenSwitchBtn');
  fsBtn.addEventListener('click', () => {
    playControlClick();
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
      fsBtn.classList.add('active');
    } else {
      document.exitFullscreen().catch(() => {});
      fsBtn.classList.remove('active');
    }
  });

  // ==================== BACKEND MODAL CONTROLS ====================
  const backendModal = document.getElementById('backendModal');
  document.getElementById('closeBackendBtn').addEventListener('click', () => {
    playControlClick();
    backendModal.classList.add('hidden');
  });

  document.querySelectorAll('.btab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      playControlClick();
      document.querySelectorAll('.btab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.btab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      const targetPanel = document.getElementById(btn.dataset.btab);
      if (targetPanel) targetPanel.classList.add('active');
    });
  });

  // Save Station 03 Settings to Protected Backend
  document.getElementById('saveBackendConfigBtn').addEventListener('click', async () => {
    if (!operatorPasscodeSession) return;
    const payload = {
      passcode: operatorPasscodeSession,
      stationId: 3,
      title: document.getElementById('cfgStationTitle')?.value.trim() || '',
      victoryTitle: document.getElementById('cfgVictoryTitle').value.trim(),
      victorySubtitle: document.getElementById('cfgVictorySubtitle').value.trim()
    };

    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        adminData = await res.json();
        await fetchPublicConfig();
        assignDeviceToStation(3);
        playAirlockUnlockSound();
        const fb = document.getElementById('backendSaveFeedback');
        fb.textContent = '✅ Station 03 settings saved!';
        setTimeout(() => (fb.textContent = ''), 4000);
      }
    } catch (err) {
      console.error('Failed to save backend config:', err);
    }
  });

  // Restore Default Settings
  document.getElementById('resetDefaultConfigBtn').addEventListener('click', async () => {
    if (!operatorPasscodeSession) return;
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: operatorPasscodeSession, resetDefaults: true })
      });
      if (res.ok) {
        adminData = await res.json();
        await fetchPublicConfig();
        assignDeviceToStation(3);
        playControlClick();
        const fb = document.getElementById('backendSaveFeedback');
        fb.textContent = '✅ Restored Station 03 to factory defaults.';
        setTimeout(() => (fb.textContent = ''), 4000);
      }
    } catch (err) {
      console.error(err);
    }
  });

  // Operator Quick Override: Force Full-Screen Green Access Granted
  document.getElementById('triggerGreenScreenBtn').addEventListener('click', () => {
    backendModal.classList.add('hidden');
    state.onLandingPage = false;
    document.getElementById('bunkerLandingPage').classList.add('hidden');
    document.getElementById('mainChassis').classList.remove('hidden');
    playAirlockUnlockSound();
    if (adminData && adminData.stations[state.stationId]) {
      updateGreenVerifiedBadges(adminData.stations[state.stationId].sequenceSlots);
    }
    state.unlocked = true;
    renderConsole();
  });

  // Operator Quick Override: Force Re-lock
  document.getElementById('forceRelockBtn').addEventListener('click', () => {
    backendModal.classList.add('hidden');
    resetAirlockSystem(false);
  });

  // Physical Keyboard Support & Secret Operator Shortcut (Ctrl+Shift+B or Alt+B)
  window.addEventListener('keydown', (e) => {
    // Secret Operator Shortcut: Ctrl+Shift+B or Alt+B
    if ((e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'b') || (e.altKey && e.key.toLowerCase() === 'b')) {
      e.preventDefault();
      openBackendAuthPrompt();
      return;
    }

    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;

    const cctvWall = document.getElementById('cctvWallOverlay');
    if (cctvWall && !cctvWall.classList.contains('hidden')) {
      if (e.key === 'Escape') {
        document.getElementById('cctvWallCloseBtn')?.click();
      }
      return;
    }

    if (state.unlocked) {
      if (e.key === 'Escape') {
        resetAirlockSystem(true);
      }
      return;
    }

    const authModal = document.getElementById('backendAuthModal');
    if (!authModal.classList.contains('hidden')) {
      if (e.key === 'Escape') authModal.classList.add('hidden');
      return;
    }

    if (!backendModal.classList.contains('hidden')) {
      if (e.key === 'Escape') backendModal.classList.add('hidden');
      return;
    }

    if (state.onLandingPage) {
      if (e.key === 'Enter') {
        enterBunkerTerminal();
      }
      return;
    }

    if (e.key === 'Enter') {
      if (state.circuit.phase === 1 && state.circuit.scavengerFound.every(Boolean)) {
        document.getElementById('proceedToCircuitBtn')?.click();
      } else if (state.circuit.phase === 2) {
        testCircuitBreaker();
      }
    } else if (e.key === 'Escape') {
      resetCircuitLab();
    }
  });

  // If URL ends with #admin, #backend, #cctv, or #monitor, prompt for Operator Passcode first
  if (['#backend', '#admin', '#cctv', '#monitor'].includes(window.location.hash.toLowerCase())) {
    openBackendAuthPrompt();
  }
});
