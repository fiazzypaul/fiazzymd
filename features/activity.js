// Activity tracker + autoreact manager
// - Tracks who is "active" (sends a message OR reacts to a post) per group, globally.
// - Data lives in a TEMP file (temp/activity.json) and is auto-wiped every 24 hours.
// - Autoreact settings (per-group + global) are persisted separately from the 24h wipe.

const fs = require('fs');
const path = require('path');

const TEMP_DIR = path.join(__dirname, '../temp');
const STORE_FILE = path.join(TEMP_DIR, 'activity.json');
const WIPE_MS = 24 * 60 * 60 * 1000; // 24 hours

// Emojis used by autoreact (a random one is picked per message)
const REACT_EMOJIS = ['❤️', '🔥', '😂', '👍', '🎉', '💯', '👏', '😍', '🙌', '⚡'];

function ensureDir() {
    if (!fs.existsSync(TEMP_DIR)) {
        fs.mkdirSync(TEMP_DIR, { recursive: true });
    }
}

function defaultStore() {
    return {
        startedAt: Date.now(),
        groups: {},              // { [groupJid]: { [number]: lastSeenTs } }
        autoreact: {
            global: false,
            groups: {}           // { [groupJid]: true }
        }
    };
}

function loadStore() {
    ensureDir();
    let store;
    try {
        store = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    } catch {
        store = defaultStore();
    }
    // Normalize shape
    if (!store || typeof store !== 'object') store = defaultStore();
    if (typeof store.startedAt !== 'number') store.startedAt = Date.now();
    if (!store.groups || typeof store.groups !== 'object') store.groups = {};
    if (!store.autoreact || typeof store.autoreact !== 'object') store.autoreact = { global: false, groups: {} };
    if (typeof store.autoreact.global !== 'boolean') store.autoreact.global = false;
    if (!store.autoreact.groups || typeof store.autoreact.groups !== 'object') store.autoreact.groups = {};

    // 24h wipe: clear activity data only, preserve autoreact settings
    if (Date.now() - store.startedAt >= WIPE_MS) {
        store.startedAt = Date.now();
        store.groups = {};
    }
    return store;
}

function saveStore(store) {
    ensureDir();
    try {
        fs.writeFileSync(STORE_FILE, JSON.stringify(store), 'utf8');
    } catch (e) {
        console.error('❌ activity: failed to save store:', e.message);
    }
}

// Extract bare digits from a JID (handles @s.whatsapp.net and @lid)
function numberFromJid(jid) {
    if (!jid) return '';
    return String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

// Record that a user was active in a group (message or reaction)
function recordActivity(groupJid, jid) {
    if (!groupJid || !jid) return;
    if (!String(groupJid).endsWith('@g.us')) return;
    const number = numberFromJid(jid);
    if (!number) return;
    const store = loadStore();
    if (!store.groups[groupJid]) store.groups[groupJid] = {};
    store.groups[groupJid][number] = Date.now();
    saveStore(store);
}

// Returns a Set of active numbers for a group within the last 24h
function getActiveNumbers(groupJid) {
    const store = loadStore();
    const rec = store.groups[groupJid] || {};
    const active = new Set();
    const cutoff = Date.now() - WIPE_MS;
    for (const [num, ts] of Object.entries(rec)) {
        if (ts >= cutoff) active.add(num);
    }
    return active;
}

// Given group metadata participants, return the inactive ones (no activity in 24h)
// options: { excludeAdmins: bool, botJid: string }
function getInactiveParticipants(groupJid, participants, options = {}) {
    const { excludeAdmins = true, botJid = '' } = options;
    const active = getActiveNumbers(groupJid);
    const botNum = numberFromJid(botJid);
    const inactive = [];
    for (const p of participants || []) {
        const num = numberFromJid(p.id);
        if (!num) continue;
        if (num === botNum) continue;                          // never the bot
        if (excludeAdmins && (p.admin === 'admin' || p.admin === 'superadmin')) continue;
        if (!active.has(num)) inactive.push(p.id);
    }
    return inactive;
}

// ---- Autoreact settings ----

function isAutoreactEnabled(groupJid) {
    const store = loadStore();
    if (store.autoreact.global) return true;
    return !!store.autoreact.groups[groupJid];
}

function setAutoreactGroup(groupJid, enabled) {
    const store = loadStore();
    if (enabled) store.autoreact.groups[groupJid] = true;
    else delete store.autoreact.groups[groupJid];
    saveStore(store);
}

function setAutoreactGlobal(enabled) {
    const store = loadStore();
    store.autoreact.global = !!enabled;
    saveStore(store);
}

function getAutoreactStatus(groupJid) {
    const store = loadStore();
    return {
        global: store.autoreact.global,
        group: !!store.autoreact.groups[groupJid]
    };
}

function pickReactEmoji() {
    return REACT_EMOJIS[Math.floor(Math.random() * REACT_EMOJIS.length)];
}

module.exports = {
    recordActivity,
    getActiveNumbers,
    getInactiveParticipants,
    numberFromJid,
    isAutoreactEnabled,
    setAutoreactGroup,
    setAutoreactGlobal,
    getAutoreactStatus,
    pickReactEmoji,
};
