const { exec } = require('child_process');
const util = require('util');
const execPromise = util.promisify(exec);

function formatUptime(seconds) {
  function pad(s) { return (s < 10 ? '0' : '') + s; }
  const days = Math.floor(seconds / 86400);
  seconds %= 86400;
  const hours = Math.floor(seconds / 3600);
  seconds %= 3600;
  const minutes = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  if (days === 0 && hours === 0) {
    return `${pad(minutes)} Minutes, ${pad(secs)} Seconds`;
  }
  const parts = [];
  if (days > 0) parts.push(`${days} Days`);
  parts.push(`${pad(hours)} Hours`);
  parts.push(`${pad(minutes)} Minutes`);
  parts.push(`${pad(secs)} Seconds`);
  return parts.join(', ');
}

function getUptime() {
  return formatUptime(process.uptime());
}

function restartBot() {
  process.exit(0);
}

// Fetch PM2 process list (via `pm2 jlist`) and summarize into a printable dashboard.
async function getPm2Status() {
  try {
    const { stdout } = await execPromise('pm2 jlist', { maxBuffer: 1024 * 1024 });
    const list = JSON.parse(stdout);
    if (!Array.isArray(list) || list.length === 0) {
      return { ok: true, managed: false, apps: [] };
    }
    const apps = list.map((proc) => {
      const pm = proc.pm2_env || {};
      const monit = proc.monit || {};
      const upSince = pm.pm_uptime ? Math.floor((Date.now() - pm.pm_uptime) / 1000) : 0;
      const cpu = typeof monit.cpu === 'number' ? monit.cpu : 0;
      const memMB = typeof monit.memory === 'number' ? (monit.memory / (1024 * 1024)).toFixed(1) : '0';
      return {
        name: pm.name || proc.name || 'unknown',
        id: pm.pm_id !== undefined ? pm.pm_id : (proc.pm_id !== undefined ? proc.pm_id : '-'),
        status: pm.status || 'unknown',
        restarts: typeof pm.restart_time === 'number' ? pm.restart_time : 0,
        uptime: upSince,
        cpu,
        memMB,
        version: pm.version || '',
        execMode: pm.exec_mode || '',
        nodeVersion: pm.node_version || (pm.nodeVersion || ''),
        env: pm.env || {}
      };
    });
    return { ok: true, managed: true, apps };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function formatPm2Uptime(sec) {
  if (!sec || sec < 0) return '-';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const parts = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(' ');
}

function isManagedByPM2() {
  return !!process.env.pm_id;
}

async function ensureOrigin() {
  try {
    const { stdout } = await execPromise('git remote get-url origin');
    const url = stdout.trim();
    if (url !== 'https://github.com/fiazzypaul/fiazzymd.git') {
      await execPromise('git remote set-url origin https://github.com/fiazzypaul/fiazzymd.git');
    }
  } catch {
    await execPromise('git remote add origin https://github.com/fiazzypaul/fiazzymd.git');
  }
}

async function updateAndRestart() {
  try {
    await ensureOrigin();
    
    // Force update strategy: Fetch all and reset hard to origin/HEAD
    // This overwrites local tracked changes but preserves ignored files (sessions, .env, etc.)
    await execPromise('git fetch --all');
    await execPromise('git reset --hard origin/HEAD');
    
    await execPromise('npm install');
    restartBot();
    return { success: true, message: '✅ Successfully updated and restarting...' };
  } catch (e) {
    return { success: false, message: `❌ Update error: ${e.message}` };
  }
}

async function checkForUpdates() {
  try {
    await ensureOrigin();
    await execPromise('git fetch');
    const { stdout: local } = await execPromise('git rev-parse HEAD');
    const { stdout: remote } = await execPromise('git rev-parse origin/HEAD');
    const remoteCommit = remote.trim();
    const localCommit = local.trim();

    if (localCommit !== remoteCommit) {
      const { stdout: ahead } = await execPromise('git rev-list --left-right --count HEAD...origin/HEAD');
      const parts = ahead.trim().split('\t');
      const behind = parseInt(parts[1] || '0', 10);
      return {
        hasUpdates: true,
        aheadBy: behind,
        remoteCommit: remoteCommit,
        message: `📦 Updates available: ${behind} commit${behind > 1 ? 's' : ''}. Run .update`
      };
    }
    return { hasUpdates: false, aheadBy: 0, remoteCommit: remoteCommit, message: 'Up to date' };
  } catch (e) {
    return { hasUpdates: false, aheadBy: 0, remoteCommit: null, message: `Update check failed: ${e.message}` };
  }
}

module.exports = { getUptime, restartBot, updateAndRestart, checkForUpdates, isManagedByPM2, getPm2Status, formatPm2Uptime };