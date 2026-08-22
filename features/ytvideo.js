const axios = require('axios');
const fs = require('fs');
const fsPromises = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const ffmpegPath = require('@ffmpeg-installer/ffmpeg').path;

// UA for API requests
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

const AXIOS_DEFAULTS = {
    timeout: 180000, // Increased to 180s
    headers: {
        'User-Agent': UA,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
        'Accept-Encoding': 'identity',
        'Accept-Language': 'en-US,en;q=0.9',
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
        'Referer': 'https://apis.davidcyril.name.ng/endpoints/search.html'
    }
};

// Store user search sessions
const searchSessions = new Map();

// Downloads directory
const downloadsDir = './downloads';
if (!fs.existsSync(downloadsDir)) {
    fs.mkdirSync(downloadsDir, { recursive: true });
}

/**
 * Search YouTube using David Cyril API
 * @param {string} query - Search query
 * @returns {Promise<Array>} Search results
 */
async function searchYouTube(query) {
    const url = `https://apis.davidcyril.name.ng/youtube/search?query=${encodeURIComponent(query)}`;
    try {
        const response = await axios.get(url, AXIOS_DEFAULTS);
        if (response.data && response.data.status && response.data.results) {
            return response.data.results;
        }
        throw new Error('No results found or API error');
    } catch (error) {
        console.error('David Cyril YouTube search error:', error.message);
        throw new Error('Failed to search YouTube');
    }
}

const RAPID_DOWNLOAD_API = 'https://apis.davidcyril.name.ng/download/ytdl-rapid';

/**
 * Get a direct download URL from David Cyril's ytdl-rapid response.
 * The API exposes separate adaptive audio/video formats. For MP3, prefer
 * audio, but return the best video stream when audio is unavailable so it
 * can be extracted locally.
 * @param {string} videoUrl - YouTube video URL
 * @param {'audio'|'video'} mediaType - Requested media type
 * @returns {Promise<Object>} Download data compatible with existing callers
 */
async function getRapidDownload(videoUrl, mediaType) {
    try {
        const response = await axios.get(RAPID_DOWNLOAD_API, {
            ...AXIOS_DEFAULTS,
            params: { url: videoUrl }
        });
        const payload = response.data;
        const data = payload && payload.data;
        const formats = Array.isArray(data?.adaptiveFormats)
            ? data.adaptiveFormats
            : Array.isArray(data?.formats) ? data.formats : [];

        if (!payload?.success || !data) {
            throw new Error('No usable download format returned by API');
        }

        const audioCandidates = formats.filter((format) => {
            const mimeType = String(format?.mimeType || '').toLowerCase();
            return typeof format?.url === 'string' && format.url && mimeType.startsWith('audio/');
        });
        const videoCandidates = formats.filter((format) => {
            const mimeType = String(format?.mimeType || '').toLowerCase();
            return typeof format?.url === 'string' && format.url && mimeType.startsWith('video/');
        });
        const candidates = mediaType === 'audio' && audioCandidates.length > 0
            ? audioCandidates
            : mediaType === 'audio' ? videoCandidates : videoCandidates;

        if (candidates.length === 0) {
            throw new Error('No usable download format returned by API');
        }

        const selected = candidates.reduce((best, format) => {
            const bestScore = mediaType === 'audio' && audioCandidates.length > 0
                ? (best.bitrate || best.averageBitrate || 0)
                : ((best.height || 0) * 1000000) + (best.width || 0) + (best.bitrate || best.averageBitrate || 0);
            const formatScore = mediaType === 'audio' && audioCandidates.length > 0
                ? (format.bitrate || format.averageBitrate || 0)
                : ((format.height || 0) * 1000000) + (format.width || 0) + (format.bitrate || format.averageBitrate || 0);
            return formatScore > bestScore ? format : best;
        }, candidates[0]);

        return {
            url: selected.url,
            download_url: selected.url,
            title: data.title || 'YouTube Download',
            format: selected,
            needsAudioExtraction: mediaType === 'audio' && audioCandidates.length === 0
        };
    } catch (error) {
        console.error(`David Cyril ytdl-rapid ${mediaType} API error:`, error.message);
        throw new Error(`Failed to get ${mediaType === 'audio' ? 'MP3' : 'MP4'} download link`);
    }
}

/**
 * Get MP3 download URL from David Cyril's ytdl-rapid API.
 * @param {string} videoUrl - YouTube video URL
 * @returns {Promise<Object>} Download data
 */
async function getMp3DownloadUrl(videoUrl) {
    return getRapidDownload(videoUrl, 'audio');
}


async function extractAudioToMp3(inputPath, title) {
    const outputPath = path.join(downloadsDir, `${title.replace(/[^\w\s-]/g, '').trim().substring(0, 100) || 'audio'}_${Date.now()}.mp3`);

    await new Promise((resolve, reject) => {
        const process = spawn(ffmpegPath, ['-y', '-i', inputPath, '-vn', '-acodec', 'libmp3lame', '-q:a', '2', outputPath], { windowsHide: true });
        let errorOutput = '';
        process.stderr.on('data', (chunk) => { errorOutput += chunk.toString(); });
        process.on('error', reject);
        process.on('close', (code) => code === 0 ? resolve() : reject(new Error(errorOutput.trim() || `FFmpeg exited with code ${code}`)));
    });

    await fsPromises.unlink(inputPath).catch(() => {});
    return {
        filePath: outputPath,
        title,
        cleanup: async () => fsPromises.unlink(outputPath).catch(() => {})
    };
}

/**
 * Download a direct URL and optionally extract audio from a video-only stream.
 */
async function downloadFile(url, title, ext = '.mp3', options = {}) {
    try {
        const safeTitle = title.replace(/[^\w\s-]/g, '').trim().substring(0, 100) || 'file';
        const timestamp = Date.now();
        const filename = `${safeTitle}_${timestamp}${ext}`;
        const filePath = path.join(downloadsDir, filename);

        const sourceExt = String(options.mimeType || '').includes('webm') ? '.webm' : '.mp4';
        const sourcePath = path.join(downloadsDir, `${safeTitle}_${timestamp}${sourceExt}`);
        const targetPath = options.extractAudio ? sourcePath : filePath;

        const response = await axios.get(url, {
            responseType: 'stream',
            timeout: 300000, // Increased to 300s for large files
            headers: {
                'User-Agent': UA,
                'Accept': '*/*',
                'Accept-Encoding': 'identity'
            }
        });

        const writer = fs.createWriteStream(targetPath);
        response.data.pipe(writer);

        await new Promise((resolve, reject) => {
            writer.on('finish', resolve);
            writer.on('error', reject);
        });

        if (options.extractAudio) {
            return extractAudioToMp3(sourcePath, title);
        }

        return {
            filePath: filePath,
            title: title,
            cleanup: async () => {
                try {
                    if (fs.existsSync(filePath)) {
                        await fsPromises.unlink(filePath);
                    }
                } catch (err) {
                    console.error('Failed to delete file:', err);
                }
            }
        };
    } catch (error) {
        console.error('Download error:', error.message);
        throw new Error('Failed to download file');
    }
}

/**
 * Store search session for a user
 * @param {string} userId - User JID
 * @param {Array} results - Search results
 * @param {string} command - Originating command (yts or ytvideo)
 */
function storeSearchSession(userId, results, command = 'yts') {
    searchSessions.set(userId, {
        results: results,
        command: command,
        timestamp: Date.now()
    });

    // Auto-clear session after 5 minutes
    setTimeout(() => {
        searchSessions.delete(userId);
    }, 5 * 60 * 1000);
}

/**
 * Get search session for a user
 * @param {string} userId - User JID
 * @returns {Object|null} Search session or null
 */
function getSearchSession(userId) {
    return searchSessions.get(userId) || null;
}

/**
 * Clear search session for a user
 * @param {string} userId - User JID
 */
function clearSearchSession(userId) {
    searchSessions.delete(userId);
}

/**
 * Format search results for display
 * @param {Array} results - Search results
 * @param {string} query - Original search query
 * @returns {string} Formatted message
 */
function formatSearchResults(results, query) {
    let message = '🎬 *YOUTUBE SEARCH*\n\n';
    message += `📝 *Query:* "${query}"\n\n`;

    results.forEach((item, index) => {
        message += `*${index + 1}.* ${item.title}\n`;
        message += `   ⏱️ *Duration:* ${item.duration}\n`;
        message += `   👤 *Author:* YouTube\n\n`;
    });

    message += '━━━━━━━━━━━━━━━━━━━━\n\n';
    message += '💡 *Reply with a number (1-10) to download*';

    return message;
}

/**
 * Get MP4 download URL from David Cyril API
 * @param {string} videoUrl - YouTube video URL
 * @returns {Promise<Object>} Download data
 */
async function getMp4DownloadUrl(videoUrl) {
    return getRapidDownload(videoUrl, 'video');
}

module.exports = {
    searchYouTube,
    getMp3DownloadUrl,
    getMp4DownloadUrl,
    downloadFile,
    storeSearchSession,
    getSearchSession,
    clearSearchSession,
    formatSearchResults
};
