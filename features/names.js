// features/names.js — a small, persistent "who is this number" store.
//
// WhatsApp group metadata does NOT include members' display names, and this
// bot doesn't sync the phone's address book. The only reliable name we can
// see is the sender's self-set *pushName*, which rides along on every message
// they send while the bot is online (plus contact upserts Baileys emits).
//
// We capture those names here and key them by BOTH the real phone number and
// the LID, so features like .vcf can look a member up no matter how the group
// addresses them.
//
// Stored in database/names.json (gitignored). Best-effort: never throws.

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'database');
const STORE_FILE = path.join(DATA_DIR, 'names.json');

let cache = null; // { numbers: { [digits]: {name, ts} }, lids: { [lidUser]: digits } }

function ensureDir() {
    try { if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true }); } catch {}
}

function defaultStore() {
    return { numbers: {}, lids: {} };
}

function load() {
    if (cache) return cache;
    ensureDir();
    try {
        const s = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
        cache = (s && typeof s === 'object') ? s : defaultStore();
    } catch {
        cache = defaultStore();
    }
    if (!cache.numbers || typeof cache.numbers !== 'object') cache.numbers = {};
    if (!cache.lids || typeof cache.lids !== 'object') cache.lids = {};
    return cache;
}

let saveTimer = null;
function save() {
    ensureDir();
    // Debounce writes: names arrive on a hot path (every message)
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try { fs.writeFileSync(STORE_FILE, JSON.stringify(cache || defaultStore()), 'utf8'); }
        catch (e) { console.error('❌ names: failed to save:', e.message); }
    }, 1500);
}

// Bare digits of a JID's user part (drops device + server)
function digitsOf(jid) {
    if (!jid) return '';
    return String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

// LID "user" part (the numeric portion before @lid), used as the map key
function lidUserOf(jid) {
    if (!jid || !String(jid).endsWith('@lid')) return '';
    return String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

// A pushName is only useful if it isn't just a phone number / empty
function isUsableName(name) {
    const n = String(name || '').trim();
    if (!n) return false;
    if (/^\+?\d[\d\s\-()]*$/.test(n)) return false; // looks like a phone number
    return true;
}

// Record a name for a sender. Any of pnJid / lidJid may be provided.
// - pnJid:  a real phone JID (…@s.whatsapp.net)
// - lidJid: a LID JID (…@lid)
function recordName(name, { pnJid, lidJid } = {}) {
    if (!isUsableName(name)) return;
    const store = load();
    const clean = String(name).trim().slice(0, 100);
    const number = digitsOf(pnJid);
    const lidUser = lidUserOf(lidJid);

    if (number) {
        const prev = store.numbers[number];
        // Only overwrite if changed (keep freshest name)
        if (!prev || prev.name !== clean) store.numbers[number] = { name: clean, ts: Date.now() };
    }

    // Map LID -> number so we can resolve names for LID-addressed members.
    if (lidUser && number) {
        store.lids[lidUser] = number;
    }

    // If we only have a LID (no number yet), stash the name under the LID key
    // so it isn't lost; it will be linked to a number once we learn one.
    if (!number && lidUser) {
        const key = `lid:${lidUser}`;
        const prev = store.numbers[key];
        if (!prev || prev.name !== clean) store.numbers[key] = { name: clean, ts: Date.now() };
    }

    save();
}

// Link a LID to a real number (e.g. learned from group metadata phoneNumber).
function linkLidToNumber(lidJid, pnJid) {
    const lidUser = lidUserOf(lidJid);
    const number = digitsOf(pnJid);
    if (!lidUser || !number) return;
    const store = load();
    store.lids[lidUser] = number;
    // Promote any name we stashed under the bare LID to the number.
    const stash = store.numbers[`lid:${lidUser}`];
    if (stash && (!store.numbers[number] || store.numbers[number].name !== stash.name)) {
        store.numbers[number] = { name: stash.name, ts: stash.ts || Date.now() };
    }
    save();
}

// Look up a stored name. Provide a number and/or a LID; returns string|null.
function getName({ number, lidJid } = {}) {
    const store = load();
    const digits = String(number || '').replace(/[^0-9]/g, '');
    if (digits && store.numbers[digits]) return store.numbers[digits].name;

    const lidUser = lidUserOf(lidJid);
    if (lidUser) {
        const mapped = store.lids[lidUser];
        if (mapped && store.numbers[mapped]) return store.numbers[mapped].name;
        const stash = store.numbers[`lid:${lidUser}`];
        if (stash) return stash.name;
    }
    return null;
}

function stats() {
    const store = load();
    const realNames = Object.keys(store.numbers).filter(k => !k.startsWith('lid:')).length;
    return { names: realNames, lidLinks: Object.keys(store.lids).length };
}

module.exports = { recordName, linkLidToNumber, getName, stats, digitsOf, lidUserOf, isUsableName };
