const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const util = require('util');
const execPromise = util.promisify(exec);

// Get ffmpeg path
let ffmpegPath = null;
try {
    ffmpegPath = require('@ffmpeg-installer/ffmpeg').path;
} catch (e) {
    console.warn('ffmpeg-installer not found, relying on system ffmpeg');
    ffmpegPath = 'ffmpeg';
}

const tempDir = path.join(__dirname, '../temp');
if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
}

// Fetch a reaction GIF: nekos.best v2 (primary) with OtakuGIFs as fallback
const getRandomGif = async (action) => {
    const target = String(action || '').toLowerCase().trim();

    // Remap commands the providers don't support to supported equivalents
    const actionMap = {
        'party': 'dance',  // Both providers support "dance"
        'winner': 'happy'  // Both providers support "happy"
    };
    const resolved = actionMap[target] || target;

    // Primary: nekos.best API v2 (requires a User-Agent header)
    try {
        const response = await fetch(`https://nekos.best/api/v2/${encodeURIComponent(resolved)}`, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'application/json'
            }
        });
        if (response.ok) {
            const data = await response.json();
            if (data.results && data.results[0]?.url) {
                return data.results[0].url;
            }
        }
    } catch (err) {
        // Primary failed, proceed quietly to fallback
    }

    // Fallback: OtakuGIFs API
    try {
        const response = await fetch(`https://api.otakugifs.xyz/gif?reaction=${encodeURIComponent(resolved)}`);
        if (response.ok) {
            const data = await response.json();
            if (data.url) {
                return data.url;
            }
        }
    } catch (err) {
        // Both failed
    }

    return null;
};

const convertGifToMp4 = async (gifUrl) => {
    const timestamp = Date.now();
    const inputPath = path.join(tempDir, `${timestamp}.gif`);
    const outputPath = path.join(tempDir, `${timestamp}.mp4`);

    try {
        // Download GIF
        const response = await axios.get(gifUrl, { 
            responseType: 'arraybuffer',
            headers: { 'Accept-Encoding': 'identity' }
        });
        fs.writeFileSync(inputPath, response.data);

        // Convert to MP4
        // -pix_fmt yuv420p is required for WhatsApp compatibility
        // -vf scale ensures even dimensions (divisible by 2)
        // -movflags faststart optimizes for streaming/playback
        const command = `"${ffmpegPath}" -i "${inputPath}" -movflags faststart -pix_fmt yuv420p -vf "scale=trunc(iw/2)*2:trunc(ih/2)*2" "${outputPath}"`;
        
        await execPromise(command);
        
        return { mp4Path: outputPath, inputPath };
    } catch (error) {
        console.error('Error converting GIF to MP4:', error);
        // Cleanup on error
        if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
        if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
        throw error;
    }
};

const registerMemeCommands = ({ registerCommand, sock, config }) => {
    const commands = ['hug', 'kiss', 'slap', 'punch', 'party', 'winner', 'cry', 'bite', 'happy', 'pat'];

    commands.forEach(cmd => {
        registerCommand(cmd, `Send a ${cmd} GIF`, async (sock, msg, args) => {
            const chatId = msg.key.remoteJid;
            const senderJid = msg.key.participant || msg.key.remoteJid;
            const senderName = senderJid.split('@')[0];

            let targetJid = null;
            let targetName = null;

            // Check for reply
            const quotedMsg = msg.message?.extendedTextMessage?.contextInfo;
            if (quotedMsg?.participant) {
                targetJid = quotedMsg.participant;
                targetName = targetJid.split('@')[0];
            } 
            // Check for mentions
            else if (quotedMsg?.mentionedJid && quotedMsg.mentionedJid.length > 0) {
                targetJid = quotedMsg.mentionedJid[0];
                targetName = targetJid.split('@')[0];
            }
            // Check for args (numbers)
            else if (args.length > 0) {
                const cleanNum = args[0].replace(/[^0-9]/g, '');
                if (cleanNum) {
                    targetJid = `${cleanNum}@s.whatsapp.net`;
                    targetName = cleanNum;
                }
            }

            // Construct caption based on command type and target
            let caption = '';
            const mentions = [senderJid];
            if (targetJid) mentions.push(targetJid);

            switch (cmd) {
                case 'party':
                    caption = `🎉 @${senderName} is partying!`;
                    break;
                case 'winner':
                    caption = targetJid 
                        ? `🏆 @${senderName} declares @${targetName} the winner!` 
                        : `🏆 @${senderName} is the winner!`;
                    break;
                case 'hug':
                    caption = targetJid 
                        ? `🫂 @${senderName} hugged @${targetName}!` 
                        : `🫂 @${senderName} needs a hug!`;
                    break;
                case 'kiss':
                    caption = targetJid 
                        ? `💋 @${senderName} kissed @${targetName}!` 
                        : `💋 @${senderName} blew a kiss!`;
                    break;
                case 'slap':
                    caption = targetJid 
                        ? `👋 @${senderName} slapped @${targetName}!` 
                        : `👋 @${senderName} is slapping everyone!`;
                    break;
                case 'punch':
                    caption = targetJid 
                        ? `👊 @${senderName} punched @${targetName}!` 
                        : `👊 @${senderName} is throwing punches!`;
                    break;
                case 'cry':
                    caption = targetJid 
                        ? `😢 @${senderName} is crying over @${targetName}!` 
                        : `😢 @${senderName} is crying!`;
                    break;
                case 'bite':
                    caption = targetJid 
                        ? `🦷 @${senderName} bit @${targetName}!` 
                        : `🦷 @${senderName} is biting!`;
                    break;
                case 'happy':
                    caption = targetJid 
                        ? `😄 @${senderName} is happy with @${targetName}!` 
                        : `😄 @${senderName} is happy!`;
                    break;
                case 'pat':
                    caption = targetJid 
                        ? `👋 @${senderName} patted @${targetName}!` 
                        : `👋 @${senderName} is patting!`;
                    break;
                default:
                    caption = `✨ @${senderName} used ${cmd}!`;
            }

            // Send composing presence
            try { await sock.sendPresenceUpdate('composing', chatId); } catch {}

            try {
                // Fetch GIF URL
                const gifUrl = await getRandomGif(cmd);

                if (gifUrl) {
                    // Convert GIF to MP4
                    const { mp4Path, inputPath } = await convertGifToMp4(gifUrl);

                    // Send as video with gifPlayback: true
                    await sock.sendMessage(chatId, { 
                        video: { url: mp4Path },
                        caption: caption,
                        gifPlayback: true,
                        mentions: mentions
                    });

                    // Cleanup temp files
                    fs.unlinkSync(inputPath);
                    fs.unlinkSync(mp4Path);
                } else {
                    await sock.sendMessage(chatId, { text: `❌ Failed to find a ${cmd} GIF.` });
                }
            } catch (error) {
                console.error(`Error executing ${cmd}:`, error);
                await sock.sendMessage(chatId, { text: `❌ An error occurred while processing the GIF.` });
            }
        });
    });
};

module.exports = registerMemeCommands;
