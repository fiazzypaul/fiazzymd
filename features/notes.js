// .aza notes — quick saved snippets (e.g. account details) keyed by a tag.
//
//   .aza                 -> paste the "main" note
//   .aza2 / .azacrypto1  -> paste the note tagged "2" / "crypto1"
//   .aza save [tag]      -> save (reply to a message, or put text after) under [tag] (default: main)
//   .aza list            -> list all saved notes with their tags
//   .aza del <tag>       -> delete a note
//
// Stored in database/notes.json (gitignored) so account details never hit the repo.

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '../database');
const STORE_FILE = path.join(DATA_DIR, 'notes.json');

function ensureDir() {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadStore() {
    ensureDir();
    try {
        const s = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
        return (s && typeof s === 'object') ? s : {};
    } catch {
        return {};
    }
}

function saveStore(store) {
    ensureDir();
    try {
        fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), 'utf8');
    } catch (e) {
        console.error('❌ notes: failed to save:', e.message);
    }
}

// Normalize a tag: lowercase alphanumerics only; empty -> 'main'
function normalizeTag(tag) {
    const t = String(tag || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    return t || 'main';
}

function saveNote(tag, text) {
    const t = normalizeTag(tag);
    if (!text || !String(text).trim()) return { ok: false, error: 'nothing to save' };
    const store = loadStore();
    store[t] = { text: String(text), savedAt: Date.now() };
    saveStore(store);
    return { ok: true, tag: t };
}

function getNote(tag) {
    const store = loadStore();
    const entry = store[normalizeTag(tag)];
    return entry ? entry.text : null;
}

function deleteNote(tag) {
    const t = normalizeTag(tag);
    const store = loadStore();
    if (!store[t]) return { ok: false, error: `no note tagged '${t}'` };
    delete store[t];
    saveStore(store);
    return { ok: true, tag: t };
}

function listNotes() {
    const store = loadStore();
    return Object.keys(store).map((t) => {
        const preview = String(store[t].text || '').replace(/\s+/g, ' ').slice(0, 40);
        return { tag: t, preview };
    });
}

module.exports = { saveNote, getNote, deleteNote, listNotes, normalizeTag };
