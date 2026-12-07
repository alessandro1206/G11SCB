const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');

const PID_FILE = path.join(__dirname, '.g11scb-server.pid');
const LOG_FILE = path.join(__dirname, 'g11scb-server.log');
const SERVER_SCRIPT = path.join(__dirname, 'server.js');

function readPidState() {
  try {
    if (!fs.existsSync(PID_FILE)) return null;
    const raw = fs.readFileSync(PID_FILE, 'utf-8').trim();
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

function isProcessAlive(pid) {
  if (!pid || typeof pid !== 'number') return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return false;
  }
}

function checkHealth(port, useHttps) {
  return new Promise((resolve) => {
    const client = useHttps ? https : http;
    const req = client.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/config',
        method: 'GET',
        timeout: 1500,
        rejectUnauthorized: false
      },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.end();
  });
}

async function waitForServer(port, useHttps, timeoutMs = 6000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await checkHealth(port, useHttps)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function detectHttps(extraArgs = []) {
  const keyPath = process.env.SSL_KEY_PATH || path.join(__dirname, 'certs', 'key.pem');
  const certPath = process.env.SSL_CERT_PATH || path.join(__dirname, 'certs', 'cert.pem');
  const explicit =
    extraArgs.includes('--https') || process.env.HTTPS === 'true' || process.env.HTTPS === '1';
  const hasCerts = fs.existsSync(keyPath) && fs.existsSync(certPath);
  return (explicit || hasCerts) && hasCerts;
}

async function startBackground(extraArgs = []) {
  const existing = readPidState();
  if (existing && isProcessAlive(existing.pid)) {
    const healthy = await checkHealth(existing.port || 3000, !!existing.https);
    console.log(
      `G11 SCB server is already running in background (PID: ${existing.pid}, Port: ${existing.port || 3000}, Healthy: ${healthy ? 'YES' : 'STARTING'}).`
    );
    return existing;
  }

  const port = parseInt(process.env.PORT, 10) || 3000;
  const useHttps = detectHttps(extraArgs);
  const outFd = fs.openSync(LOG_FILE, 'a');
  const errFd = fs.openSync(LOG_FILE, 'a');

  const child = spawn(process.execPath, [SERVER_SCRIPT, ...extraArgs], {
    cwd: __dirname,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', outFd, errFd],
    env: { ...process.env }
  });

  child.unref();
  try { fs.closeSync(outFd); } catch (e) {}
  try { fs.closeSync(errFd); } catch (e) {}

  const state = {
    pid: child.pid,
    port,
    https: useHttps,
    startedAt: new Date().toISOString()
  };
  fs.writeFileSync(PID_FILE, JSON.stringify(state, null, 2), 'utf-8');

  const ready = await waitForServer(port, useHttps);
  const proto = useHttps ? 'https' : 'http';
  if (ready) {
    console.log(`G11 SCB server started in background (PID: ${child.pid}) at ${proto}://localhost:${port}`);
    console.log(`Logs: ${LOG_FILE}`);
  } else {
    console.log(`G11 SCB background process launched (PID: ${child.pid}). Check logs if unreachable: ${LOG_FILE}`);
  }
  return state;
}

function stopBackground() {
  const existing = readPidState();
  if (!existing || !existing.pid) {
    console.log('G11 SCB background server is not running (no PID file found).');
    return false;
  }

  if (!isProcessAlive(existing.pid)) {
    try { fs.unlinkSync(PID_FILE); } catch (e) {}
    console.log(`Removed stale PID file (process ${existing.pid} already exited).`);
    return false;
  }

  try {
    process.kill(existing.pid, 'SIGTERM');
  } catch (e) {
    try {
      process.kill(existing.pid);
    } catch (err2) {}
  }

  try { fs.unlinkSync(PID_FILE); } catch (e) {}
  console.log(`Stopped G11 SCB background server (PID: ${existing.pid}).`);
  return true;
}

async function statusBackground() {
  const existing = readPidState();
  if (!existing || !existing.pid) {
    console.log('G11 SCB background server: STOPPED');
    return;
  }
  const alive = isProcessAlive(existing.pid);
  const healthy = alive ? await checkHealth(existing.port || 3000, !!existing.https) : false;
  const proto = existing.https ? 'https' : 'http';
  console.log(
    `G11 SCB background server: ${alive ? 'RUNNING' : 'DEAD'} | PID: ${existing.pid} | URL: ${proto}://localhost:${existing.port || 3000} | Health: ${healthy ? 'OK' : 'UNREACHABLE'}`
  );
}

function logsBackground() {
  if (!fs.existsSync(LOG_FILE)) {
    console.log('No log file found yet.');
    return;
  }
  const lines = fs.readFileSync(LOG_FILE, 'utf-8').split(/\r?\n/);
  console.log(lines.slice(-40).join('\n'));
}

if (require.main === module) {
  const cmd = (process.argv[2] || 'start').toLowerCase();
  const rest = process.argv.slice(3);
  if (cmd === 'start') {
    startBackground(rest);
  } else if (cmd === 'stop') {
    stopBackground();
  } else if (cmd === 'status') {
    statusBackground();
  } else if (cmd === 'logs') {
    logsBackground();
  } else {
    console.log('Usage: node bg-runner.js [start|stop|status|logs] [--https]');
  }
}

module.exports = {
  startBackground,
  stopBackground,
  statusBackground,
  logsBackground
};
