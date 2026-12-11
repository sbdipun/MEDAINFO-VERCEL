import mediaInfoFactory from 'mediainfo.js';
import fetch from 'node-fetch';
import Busboy from 'busboy';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const config = {
  api: {
    bodyParser: false,
    responseLimit: '50mb'
  }
};

export default async function handler(req, res) {
  // Set CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  // Handle preflight
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    // Handle different request types
    if (req.method === 'POST') {
      const contentType = req.headers['content-type'] || '';

      const bodyChunks = [];
      for await (const chunk of req) {
        bodyChunks.push(chunk);
      }
      const bodyBuffer = Buffer.concat(bodyChunks);

      if (contentType.includes('multipart/form-data')) {
        // Handle file upload - reconstruct request with body
        const busboy = Busboy({ headers: req.headers });
        const chunks = [];
        let filename = '';

        busboy.on('file', (fieldname, file, info) => {
          filename = info.filename;
          file.on('data', (data) => {
            chunks.push(data);
          });
        });

        return new Promise((resolve) => {
          busboy.on('finish', async () => {
            try {
              const buffer = Buffer.concat(chunks);
              const mediaInfo = await analyzeWithMediaInfo(buffer);
              const fileInfo = {
                filename: filename,
                size: buffer.length,
                sizeFormatted: formatBytes(buffer.length),
                type: 'upload'
              };
              resolve(res.status(200).json({
                success: true,
                fileInfo: fileInfo,
                data: mediaInfo
              }));
            } catch (error) {
              resolve(res.status(500).json({ error: error.message }));
            }
          });
          busboy.write(bodyBuffer);
          busboy.end();
        });
      } else {
        // Handle JSON with URL
        return await handleUrlAnalysis(bodyBuffer, res);
      }
    } else if (req.method === 'GET') {
      // Health check
      return res.status(200).json({
        status: 'ok',
        message: 'MediaInfo API is running',
        version: '1.0.0',
        endpoints: {
          POST: '/api/mediainfo - Upload file or send JSON with URL'
        }
      });
    }

    return res.status(405).json({ error: 'Method not allowed' });

  } catch (error) {
    console.error('API Error:', error);
    return res.status(500).json({
      error: 'Internal server error',
      message: error.message
    });
  }
}

async function handleFileUpload(req, res) {
  return new Promise((resolve, reject) => {
    const busboy = Busboy({ headers: req.headers });
    const chunks = [];
    let filename = '';

    busboy.on('file', (fieldname, file, info) => {
      filename = info.filename;
      file.on('data', (data) => {
        chunks.push(data);
      });
    });

    busboy.on('finish', async () => {
      try {
        const buffer = Buffer.concat(chunks);

        // Analyze with MediaInfo
        const mediaInfo = await analyzeWithMediaInfo(buffer);

        // Get file info
        const fileInfo = {
          filename: filename,
          size: buffer.length,
          sizeFormatted: formatBytes(buffer.length),
          type: 'upload'
        };

        resolve(res.status(200).json({
          success: true,
          fileInfo: fileInfo,
          data: mediaInfo
        }));
      } catch (error) {
        reject(res.status(500).json({ error: error.message }));
      }
    });

    req.pipe(busboy);
  });
}

async function handleUrlAnalysis(bodyBuffer, res) {
  try {
    if (!bodyBuffer || bodyBuffer.length === 0) {
      return res.status(400).json({ error: 'Empty request body' });
    }

    let body;
    try {
      body = JSON.parse(bodyBuffer.toString());
    } catch (parseError) {
      return res.status(400).json({
        error: 'Invalid JSON in request body',
        details: parseError.message
      });
    }

    const { url } = body;

    if (!url) {
      return res.status(400).json({ error: 'URL is required' });
    }

    // Validate URL and check for SSRF
    let parsedUrl;
    try {
      parsedUrl = new URL(url);
    } catch {
      return res.status(400).json({ error: 'Invalid URL' });
    }

    if (isPrivateUrl(parsedUrl)) {
      return res.status(400).json({ error: 'Access to private/internal URLs is forbidden' });
    }

    // Convert Google Drive links to direct download
    let downloadUrl = url;
    if (url.includes('drive.google.com') || url.includes('docs.google.com')) {
      // NOTE: Removed hardcoded proxy for stability. 
      // Users should provide direct links or use a reputable generator.
      // Keeping original URL but logged logic for reference.
      const patterns = [
        /\/file\/d\/([a-zA-Z0-9-_]+)/,
        /id=([a-zA-Z0-9-_]+)/,
        /\/open\?id=([a-zA-Z0-9-_]+)/
      ];
      let fileId = null;
      for (const pattern of patterns) {
        const match = url.match(pattern);
        if (match) {
          fileId = match[1];
          break;
        }
      }
      if (fileId) {
         // Optionally confirm with user if they want to use a specific proxy
         // downloadUrl = `https://drive.usercontent.google.com/download?id=${fileId}&export=download`;
         // For now, treat as normal URL to avoid breaking if proxy is down
      }
    }

    // Create range-backed remote reader so MediaInfo gets the actual file size and can seek to headers/tail
    const remote = await createRemoteMediaReader(downloadUrl);

    // Analyze with MediaInfo using actual file size + on-demand range reads
    const mediaInfo = await analyzeWithMediaInfo({
      getSize: remote.getSize,
      readChunk: remote.readChunk
    });

    // Fix fragmented MP4 (DASH/CMAF) audio-only files where MediaInfo stops after the first fragment
    await refineFragmentedAudioMediaInfo(mediaInfo, remote);

    // Get file info
    const fileInfo = {
      url: url,
      filename: remote.filename,
      size: remote.fileSize,
      sizeFormatted: formatBytes(remote.fileSize),
      type: 'url',
      isPartial: remote.isPartial()
    };

    return res.status(200).json({
      success: true,
      fileInfo: fileInfo,
      data: mediaInfo
    });

  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}

function isPrivateUrl(parsedUrl) {
  const hostname = parsedUrl.hostname;
  
  // Localhost
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;

  // IPv4 Private Ranges
  // 127.0.0.0/8
  if (hostname.startsWith('127.')) return true;
  // 10.0.0.0/8
  if (hostname.startsWith('10.')) return true;
  // 172.16.0.0/12 (172.16.x.x - 172.31.x.x)
  if (hostname.startsWith('172.')) {
    const secondOctet = parseInt(hostname.split('.')[1]);
    if (secondOctet >= 16 && secondOctet <= 31) return true;
  }
  // 192.168.0.0/16
  if (hostname.startsWith('192.168.')) return true;
  // 0.0.0.0/8
  if (hostname.startsWith('0.')) return true;
  // 169.254.0.0/16 (Link-local)
  if (hostname.startsWith('169.254.')) return true;

  // IPv6 checks (simple)
  if (hostname === '[::1]' || hostname === '::1') return true;
  
  return false;
}
function parseFilenameFromResponse(response, url) {
  const contentDisposition = response.headers.get('content-disposition');
  if (contentDisposition) {
    const filenameMatch = contentDisposition.match(/filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/);
    if (filenameMatch && filenameMatch[1]) {
      return filenameMatch[1].replace(/['"]/g, '');
    }
  }

  const urlPath = new URL(url).pathname;
  const rawName = urlPath.split('/').pop() || 'unknown';
  try {
    return decodeURIComponent(rawName);
  } catch {
    return rawName;
  }
}

function parseTotalSizeFromResponse(response) {
  const contentRange = response.headers.get('content-range');
  if (contentRange) {
    const match = contentRange.match(/bytes\s+\d+-\d+\/(\d+|\*)/i);
    if (match && match[1] !== '*') {
      const parsed = parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }

  const contentLength = response.headers.get('content-length');
  if (contentLength) {
    const parsed = parseInt(contentLength, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  return null;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function createRemoteMediaReader(url) {
  const INITIAL_CHUNK_SIZE = 512 * 1024; // 512KB head prefetch
  const RANGE_READ_AHEAD = 256 * 1024;   // 256KB minimum per on-demand range fetch
  const MAX_FULL_FALLBACK_SIZE = 25 * 1024 * 1024; // 25MB cap when Range is unsupported
  const MAX_TOTAL_RANGE_BYTES = 25 * 1024 * 1024;  // 25MB cap across all range fetches
  const headersBase = {
    'User-Agent': 'Mozilla/5.0 (compatible; MediaInfo-Bot/1.0)'
  };

  console.log('Starting remote media probe:', url);
  const headResponse = await fetchWithTimeout(url, {
    headers: {
      ...headersBase,
      'Range': `bytes=0-${INITIAL_CHUNK_SIZE - 1}`
    }
  }, 45000);

  if (!headResponse.ok && headResponse.status !== 206) {
    throw new Error(`HTTP ${headResponse.status}: ${headResponse.statusText}`);
  }

  const filename = parseFilenameFromResponse(headResponse, url);
  const supportsRange = headResponse.status === 206;
  const headerTotalSize = parseTotalSizeFromResponse(headResponse);

  const headArrayBuffer = await headResponse.arrayBuffer();
  let headBuffer = Buffer.from(headArrayBuffer);

  if (!supportsRange && headBuffer.length > MAX_FULL_FALLBACK_SIZE) {
    headBuffer = headBuffer.subarray(0, MAX_FULL_FALLBACK_SIZE);
  }

  const fileSize = headerTotalSize || headBuffer.length;
  const cachedRanges = [{ start: 0, end: headBuffer.length, buffer: headBuffer }];
  let totalDownloaded = headBuffer.length;

  function findCachedSlice(offset, end) {
    for (const entry of cachedRanges) {
      if (offset >= entry.start && end <= entry.end) {
        const relStart = offset - entry.start;
        const relEnd = end - entry.start;
        return new Uint8Array(entry.buffer.subarray(relStart, relEnd));
      }
    }
    return null;
  }

  async function readChunk(chunkSize, offset) {
    if (chunkSize <= 0 || offset >= fileSize) {
      return new Uint8Array(0);
    }

    const end = Math.min(offset + chunkSize, fileSize);
    const cached = findCachedSlice(offset, end);
    if (cached) {
      return cached;
    }

    if (!supportsRange || totalDownloaded >= MAX_TOTAL_RANGE_BYTES) {
      return new Uint8Array(0);
    }

    // Fetch at least RANGE_READ_AHEAD bytes; if seeking near EOF, align to include the tail
    const fetchSize = Math.max(end - offset, RANGE_READ_AHEAD);
    let fetchStart = offset;
    let fetchEnd = Math.min(fileSize, fetchStart + fetchSize);
    if (fetchEnd === fileSize && fileSize > fetchSize) {
      fetchStart = Math.max(0, fileSize - fetchSize);
    }

    const rangeResponse = await fetchWithTimeout(url, {
      headers: {
        ...headersBase,
        'Range': `bytes=${fetchStart}-${fetchEnd - 1}`
      }
    }, 30000);

    if (!rangeResponse.ok && rangeResponse.status !== 206) {
      return new Uint8Array(0);
    }

    const rangeBuf = Buffer.from(await rangeResponse.arrayBuffer());
    totalDownloaded += rangeBuf.length;

    const actualStart = rangeResponse.status === 206 ? fetchStart : 0;
    const actualEnd = actualStart + rangeBuf.length;
    cachedRanges.push({ start: actualStart, end: actualEnd, buffer: rangeBuf });

    if (offset >= actualStart && end <= actualEnd) {
      return new Uint8Array(rangeBuf.subarray(offset - actualStart, end - actualStart));
    }

    return new Uint8Array(0);
  }

  return {
    filename,
    fileSize,
    getSize: () => fileSize,
    readChunk,
    getHeadBuffer: () => headBuffer,
    isPartial: () => totalDownloaded < fileSize
  };
}

function parseMp4BoxesInBuffer(buf) {
  const boxes = [];
  let pos = 0;
  while (pos + 8 <= buf.length) {
    let size = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    let headerLen = 8;
    if (size === 1) {
      if (pos + 16 > buf.length) break;
      size = Number(buf.readBigUInt64BE(pos + 8));
      headerLen = 16;
    } else if (size === 0) {
      size = buf.length - pos;
    }
    if (size < headerLen) break;
    boxes.push({ type, start: pos, size, headerLen, payloadStart: pos + headerLen });
    pos += size;
  }
  return boxes;
}

function detectEac3BitrateFromMdat(buf, mdatStart, mdatEnd) {
  const scanEnd = Math.min(buf.length, mdatEnd);
  const sampleRates = [48000, 44100, 32000];
  const reducedRates = [24000, 22050, 16000];
  const blockCounts = [1, 2, 3, 6];

  for (let i = mdatStart; i + 6 < scanEnd; i++) {
    if (buf[i] !== 0x0b || buf[i + 1] !== 0x77) continue;

    const word1 = buf.readUInt16BE(i + 2);
    const strmtyp = (word1 >> 14) & 0x03;
    if (strmtyp === 3) continue;

    const frameBytes = ((word1 & 0x07ff) + 1) * 2;
    if (frameBytes < 8 || i + frameBytes + 2 > scanEnd) continue;

    const byte4 = buf[i + 4];
    const fscod = (byte4 >> 6) & 0x03;
    const fscod2OrBlocks = (byte4 >> 4) & 0x03;
    const bsid = (buf[i + 5] >> 3) & 0x1f;

    // E-AC-3 uses bsid 11..16
    if (bsid < 11 || bsid > 16) continue;

    // Confirm consecutive syncword at i + frameBytes
    if (buf[i + frameBytes] !== 0x0b || buf[i + frameBytes + 1] !== 0x77) continue;

    let sampleRate;
    let blocks;
    if (fscod === 3) {
      if (fscod2OrBlocks === 3) continue;
      sampleRate = reducedRates[fscod2OrBlocks];
      blocks = 6;
    } else {
      sampleRate = sampleRates[fscod];
      blocks = blockCounts[fscod2OrBlocks];
    }

    const samplesPerFrame = 256 * blocks;
    const bitRate = Math.round((frameBytes * 8 * sampleRate) / samplesPerFrame);
    return { bitRate, sampleRate, samplesPerFrame, frameBytes };
  }
  return null;
}

async function refineFragmentedAudioMediaInfo(mediaInfo, remote) {
  const tracks = mediaInfo?.media?.track;
  if (!Array.isArray(tracks) || !tracks.length) return;

  const general = tracks.find((t) => t['@type'] === 'General');
  const audioTracks = tracks.filter((t) => t['@type'] === 'Audio');
  const hasVideo = tracks.some((t) => t['@type'] === 'Video');

  if (!general || hasVideo || audioTracks.length !== 1) return;
  if (general.Format !== 'MPEG-4') return;

  const footerSize = Number(general.FooterSize || 0);
  const dataSize = Number(general.DataSize || 0);
  if (!(footerSize > 0 && footerSize > dataSize * 5 && remote.fileSize > 1024 * 1024)) {
    return;
  }

  const audio = audioTracks[0];
  if (audio.Format !== 'E-AC-3' || audio.BitRate) return;

  const headBuf = remote.getHeadBuffer ? remote.getHeadBuffer() : null;
  if (!headBuf || !headBuf.length) return;

  const boxes = parseMp4BoxesInBuffer(headBuf);
  const moofBox = boxes.find((b) => b.type === 'moof');
  const mdatBox = boxes.find((b) => b.type === 'mdat');
  if (!mdatBox) return;

  const eac3 = detectEac3BitrateFromMdat(headBuf, mdatBox.payloadStart, mdatBox.start + mdatBox.size);
  if (!eac3 || !eac3.bitRate) return;

  // Estimate container overhead ratio from the first moof + mdat fragment
  let payloadRatio = 0.992;
  if (moofBox && mdatBox.size > mdatBox.headerLen) {
    const payloadBytes = mdatBox.size - mdatBox.headerLen;
    const fragmentBytes = moofBox.size + mdatBox.size;
    if (fragmentBytes > 0 && payloadBytes > 0) {
      payloadRatio = payloadBytes / fragmentBytes;
    }
  }

  const headerSize = Number(general.HeaderSize || 0);
  const effectivePayloadBytes = Math.max(0, remote.fileSize - headerSize) * payloadRatio;
  const actualDuration = (effectivePayloadBytes * 8) / eac3.bitRate;
  if (!Number.isFinite(actualDuration) || actualDuration <= 0) return;

  const durationStr = actualDuration.toFixed(3);
  const overallBitRate = Math.round((remote.fileSize * 8) / actualDuration);
  const samplingCount = Math.round(actualDuration * eac3.sampleRate);
  const frameCount = Math.round(samplingCount / eac3.samplesPerFrame);

  general.Duration = durationStr;
  general.OverallBitRate = String(overallBitRate);
  audio.Duration = durationStr;
  audio.BitRate = String(eac3.bitRate);
  audio.SamplingCount = String(samplingCount);
  audio.FrameCount = String(frameCount);
}

async function analyzeWithMediaInfo(source) {
  let mediaInfo = null;

  try {
    const isBuffer = Buffer.isBuffer(source);
    if (isBuffer && source.length === 0) {
      throw new Error('Empty or invalid buffer provided');
    }

    const getSize = isBuffer ? () => source.length : source.getSize;
    const readChunk = isBuffer
      ? (chunkSize, offset) => {
          const end = Math.min(offset + chunkSize, source.length);
          return new Uint8Array(source.slice(offset, end));
        }
      : source.readChunk;

    console.log('=== MediaInfo Initialization Start ===');
    console.log('Total size:', await getSize());
    console.log('Current directory:', process.cwd());
    console.log('__dirname:', __dirname);

    // Initialize MediaInfo using factory function with locateFile option
    mediaInfo = await mediaInfoFactory({
      format: 'object', // Return as object (default)
      locateFile: (filename) => {
        console.log('MediaInfo requesting file:', filename);

        // Try multiple possible locations
        const possiblePaths = [
          path.join(process.cwd(), 'node_modules', 'mediainfo.js', 'dist', filename),
          path.join(__dirname, '..', 'node_modules', 'mediainfo.js', 'dist', filename),
          path.join('/var/task', 'node_modules', 'mediainfo.js', 'dist', filename),
          filename
        ];

        console.log('Checking paths for WASM file:');

        // Check if fs module is available
        let fs;
        try {
          fs = require('fs'); // Use require for synchronous loading in Node.js context
        } catch (e) {
          console.log('fs module not available, using first path');
          return possiblePaths[0];
        }

        for (const testPath of possiblePaths) {
          console.log(`  - ${testPath}`);
          try {
            if (fs.existsSync(testPath)) {
              console.log(`  [ok] Found at: ${testPath}`);
              return testPath;
            }
          } catch (e) {
            console.log(`  [x] Error checking: ${e.message}`);
          }
        }

        console.log('WASM file not found in any location, using first path as fallback');
        return possiblePaths[0];
      }
    });

    console.log('MediaInfo factory completed successfully');

    console.log('Starting media analysis...');

    // Analyze data using official API
    const result = await mediaInfo.analyzeData(getSize, readChunk);

    console.log('Analysis complete, result type:', typeof result);

    if (!result) {
      throw new Error('MediaInfo returned no data');
    }

    // Result is already an object when format: 'object' is used
    return result;

  } catch (error) {
    console.error('MediaInfo analysis error:', error);
    console.error('Error stack:', error.stack);
    throw new Error(`Analysis failed: ${error.message}`);
  } finally {
    // Always close MediaInfo instance to free resources
    if (mediaInfo) {
      try {
        mediaInfo.close();
        console.log('MediaInfo instance closed');
      } catch (closeError) {
        console.error('Error closing MediaInfo:', closeError);
      }
    }
  }
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

