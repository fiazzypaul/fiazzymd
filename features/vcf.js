// .vcf — export all members of a group as a contact file for easy import.
//
//   .vcf        -> vCard (.vcf) file of every group member (best for phones:
//                  imports with names automatically)
//   .vcf csv    -> same data as a simple CSV (Name, Phone Number)
//
// IMPORTANT: WhatsApp now addresses many group members by "@lid" (an opaque
// internal id that is NOT a phone number). We must never treat a LID as a
// phone number. Real numbers are resolved in this order:
//   1. participant.id when it is a normal phone JID (@s.whatsapp.net)
//   2. participant.phoneNumber (Baileys attaches the real PN for @lid members)
//   3. signalRepository.lidMapping.getPNForLID(lid) (stored LID→PN mapping)
// If none of these yield a real phone number, that member is SKIPPED (we do
// not export a LID).
//
// The file is built in memory and sent as a document (no temp files on disk).

let baileys = {};
try { baileys = require('@whiskeysockets/baileys'); } catch {}
let names = null;
try { names = require('./names'); } catch {}
const isLidUser = baileys.isLidUser || ((jid) => /@lid$/.test(String(jid || '')));
const isPnUser = baileys.isPnUser || ((jid) => /@s\.whatsapp\.net$/.test(String(jid || '')));
const jidDecode = baileys.jidDecode || ((jid) => {
    const s = String(jid || '');
    const at = s.indexOf('@');
    if (at < 0) return null;
    return { user: s.slice(0, at).split(':')[0], server: s.slice(at + 1) };
});

const isGroupJid = (jid) => typeof jid === 'string' && jid.endsWith('@g.us');

// Bare digits of the "user" part of a JID (no device suffix, no server)
function digitsFromJid(jid) {
    const dec = jidDecode(jid);
    const user = dec && dec.user ? dec.user : String(jid || '').split('@')[0].split(':')[0];
    return String(user).replace(/[^0-9]/g, '');
}

// Make a string safe to embed in a vCard FN/N line
function sanitizeName(name) {
    return String(name || '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/;/g, ' ')
        .replace(/,/g, ' ')
        .replace(/\\/g, ' ')
        .trim();
}

// Make a string safe to use as a filename
function safeFileName(name) {
    const base = String(name || 'group')
        .replace(/[\\/:*?"<>|]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60) || 'group';
    return base;
}

// A single CSV field, quoted if it contains commas/quotes/newlines
function csvField(value) {
    const s = String(value == null ? '' : value);
    if (/[",\r\n]/.test(s)) {
        return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
}

// Resolve a participant to a REAL phone number (digits only), or null.
async function resolvePhoneNumber(sock, participant) {
    const id = participant && participant.id;
    if (!id) return null;

    // 1. id is already a normal phone JID
    if (isPnUser(id)) {
        const d = digitsFromJid(id);
        return d || null;
    }

    // 2. Baileys attaches the real phone number for @lid members
    if (participant.phoneNumber && isPnUser(participant.phoneNumber)) {
        const d = digitsFromJid(participant.phoneNumber);
        if (d) return d;
    }
    if (participant.jid && isPnUser(participant.jid)) {
        const d = digitsFromJid(participant.jid);
        if (d) return d;
    }

    // 3. Ask the signal store to map LID -> PN
    if (isLidUser(id)) {
        try {
            const store = sock && sock.signalRepository && sock.signalRepository.lidMapping;
            if (store && typeof store.getPNForLID === 'function') {
                const pn = await store.getPNForLID(id);
                if (pn && isPnUser(pn)) {
                    const d = digitsFromJid(pn);
                    if (d) return d;
                }
            }
        } catch {}
    }

    // Could not resolve to a real number -> skip (never emit a LID)
    return null;
}

// Try hard to find a human-friendly name for a participant.
function resolveName(sock, participant, contactsMap, number, fallback) {
    const id = participant && participant.id;
    const candidates = [];

    // 1. Highest priority: our persistent pushName/contact store (by number, then LID)
    if (names && typeof names.getName === 'function') {
        try {
            const lidJid = id && String(id).endsWith('@lid') ? id : (participant && participant.lid);
            const stored = names.getName({ number, lidJid });
            if (stored) candidates.push(stored);
        } catch {}
    }

    // 2. Anything the group metadata itself carried
    if (participant) {
        candidates.push(participant.name, participant.notify, participant.verifiedName, participant.subject);
    }

    // 3. The socket's live contact store, when available (by lid or pn key)
    if (contactsMap) {
        for (const key of [id, participant && participant.phoneNumber, participant && participant.jid]) {
            if (key && contactsMap[key]) {
                const c = contactsMap[key];
                candidates.push(c.name, c.notify, c.verifiedName);
            }
        }
    }

    for (const c of candidates) {
        const cleaned = sanitizeName(c);
        if (cleaned && !/^\+?\d+$/.test(cleaned)) return { name: cleaned, real: true }; // ignore empty / pure-number labels
    }

    return { name: sanitizeName(fallback), real: false };
}

// Build a contacts map from whatever the socket exposes (best effort, never throws)
function getContactsMap(sock) {
    try {
        if (sock && sock.contacts && typeof sock.contacts === 'object') return sock.contacts;
        if (sock && sock.store && sock.store.contacts && typeof sock.store.contacts === 'object') return sock.store.contacts;
    } catch {}
    return null;
}

// Produce { vcf, csv, count, skipped, total, subject } from group metadata
async function buildExports(sock, groupJid) {
    const meta = await sock.groupMetadata(groupJid);
    const subject = sanitizeName(meta.subject) || 'Group';
    const participants = meta.participants || [];
    const contactsMap = getContactsMap(sock);

    const rows = [];
    const seen = new Set();
    let idx = 0;
    let skipped = 0;
    let named = 0;

    for (const p of participants) {
        const number = await resolvePhoneNumber(sock, p);
        if (!number) { skipped += 1; continue; }   // LID with no known phone number
        if (seen.has(number)) continue;
        seen.add(number);
        idx += 1;

        // If this member is LID-addressed, remember the LID->number link so a
        // name we captured under the LID can attach to the real number.
        try {
            const pid = p && p.id;
            if (names && pid && String(pid).endsWith('@lid')) {
                names.linkLidToNumber(pid, `${number}@s.whatsapp.net`);
            }
        } catch {}

        const fallback = `${subject} ${idx}`;
        const res = resolveName(sock, p, contactsMap, number, fallback);
        if (res.real) named += 1;
        rows.push({ name: res.name || fallback, number });
    }

    // vCard 3.0 — waid helps WhatsApp match the contact; +number for phone import
    const vcards = rows.map((r) => {
        const tel = `+${r.number}`;
        return [
            'BEGIN:VCARD',
            'VERSION:3.0',
            `N:;${r.name};;;`,
            `FN:${r.name}`,
            `TEL;type=CELL;type=VOICE;waid=${r.number}:${tel}`,
            'END:VCARD'
        ].join('\r\n');
    });
    const vcf = vcards.join('\r\n') + (vcards.length ? '\r\n' : '');

    const csvLines = ['Name,Phone Number'];
    for (const r of rows) {
        csvLines.push(`${csvField(r.name)},${csvField('+' + r.number)}`);
    }
    const csv = csvLines.join('\r\n') + '\r\n';

    return { vcf, csv, count: rows.length, named, skipped, total: participants.length, subject };
}

function registerVcfCommand({ registerCommand, config }) {
    const prefix = (config && config.prefix) || '.';

    registerCommand('vcf', 'Export group members as a contact file (.vcf, or .vcf csv)', async (sock, msg, args) => {
        const jid = msg.key.remoteJid;

        if (!isGroupJid(jid)) {
            await sock.sendMessage(jid, { text: '❌ This command only works in groups!' });
            return;
        }

        const mode = (args[0] || '').toLowerCase();
        const wantCsv = mode === 'csv';

        try {
            await sock.sendMessage(jid, { text: '📇 Building contact file from group members...' });

            const { vcf, csv, count, named, skipped, subject } = await buildExports(sock, jid);

            if (!count) {
                await sock.sendMessage(jid, { text: '❌ Could not resolve any real phone numbers for this group.\n\n💡 WhatsApp hides some members behind internal IDs (LIDs). Numbers usually become resolvable once those members have interacted in the chat.' });
                return;
            }

            const baseName = safeFileName(subject);
            const skippedNote = skipped ? `\n⚠️ Skipped ${skipped} member(s) whose real number couldn't be resolved (hidden behind a LID).` : '';
            const unnamed = count - named;
            const nameNote = unnamed > 0
                ? `\n🏷️ ${named}/${count} have real names; ${unnamed} fell back to "${subject} N" (that member hasn't sent a message since the bot came online, so WhatsApp never revealed their name).`
                : `\n🏷️ All ${count} contacts have real names.`;

            if (wantCsv) {
                await sock.sendMessage(jid, {
                    document: Buffer.from(csv, 'utf8'),
                    mimetype: 'text/csv',
                    fileName: `${baseName}.csv`,
                    caption: `✅ Exported *${count}* contacts as CSV.${nameNote}${skippedNote}\n\n💡 Tip: send *${prefix}vcf* for a .vcf file that imports with names automatically.`
                });
            } else {
                await sock.sendMessage(jid, {
                    document: Buffer.from(vcf, 'utf8'),
                    mimetype: 'text/vcard',
                    fileName: `${baseName}.vcf`,
                    caption: `✅ Exported *${count}* contacts as VCF.${nameNote}${skippedNote}\n\n📥 Open the file on your phone to import all members.\n💡 Prefer a spreadsheet? Use *${prefix}vcf csv*.`
                });
            }
        } catch (e) {
            await sock.sendMessage(jid, { text: `❌ Failed to build contact file: ${e.message}` });
        }
    });
}

module.exports = registerVcfCommand;
module.exports.buildExports = buildExports;
module.exports.resolvePhoneNumber = resolvePhoneNumber;
