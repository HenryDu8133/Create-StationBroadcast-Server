
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const os = require('os');
const path = require('path');
const bodyParser = require('body-parser');
const multer = require('multer');
const fs = require('fs');
const { execSync, spawn } = require('child_process');
const dfpwm = require('dfpwm');
const { fetch } = require('undici');
const crypto = require('crypto');
const OpenCC = require('opencc-js');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = Number(process.env.PORT || '8999');
const DEFAULT_TTS_MODEL = process.env.TTS_MODEL || 's2.1-pro-free';
// TTS 音色（fish.audio 的 reference_id）由部署方通过环境变量提供，仓库内不内置任何默认音色
const DEFAULT_ZH_REFERENCE_ID = process.env.ZH_REFERENCE_ID || '';
const DEFAULT_JA_REFERENCE_ID = process.env.JA_REFERENCE_ID || process.env.EN_REFERENCE_ID || '';

// 管理台地址（可选）；未配置时相关联动功能不可用
const STABROADCAST_API_BASE = process.env.STABROADCAST_API_BASE || '';
// 模组对接 API 的对外域名；留空则清单里返回相对地址，由模组按自身配置拼接绝对地址
const STABROADCAST_AUDIO_API_BASE = process.env.STABROADCAST_AUDIO_API_BASE !== undefined
    ? String(process.env.STABROADCAST_AUDIO_API_BASE)
    : '';

// 模组上行信号：mod 节点无 WS 断线事件，超过该时长未上报即视为离线
const MOD_NODE_TTL_MS = Number(process.env.MOD_NODE_TTL_MS || 90000);
// 模组上行鉴权 Token（可选，留空则不校验）
const MOD_API_TOKEN = String(process.env.MOD_API_TOKEN || '');

// 资源根目录：Audio、list.txt、StaNam.txt、LineNam.txt、temp-broadcast 均内置于本 CloudServer 目录
const appRootDir = __dirname;
const tmpDir = path.join(__dirname, 'tmp');
if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });


const uploadDir = path.join(__dirname, 'public', 'uploads');
const audioRootDir = path.join(appRootDir, 'Audio');
const audioMusicDir = path.join(audioRootDir, 'music');
const audioVoiceDir = path.join(audioRootDir, 'voice');
const audioLineDir = path.join(audioRootDir, 'line');
const audioBeepDir = path.join(audioRootDir, 'beep');
const audioGeneralLegacyDir = path.join(audioRootDir, 'general');
const audioStationDir = path.join(audioRootDir, 'station');
const audioTrainDir = path.join(audioRootDir, 'Train');
const audioPresetsDir = path.join(audioRootDir, 'presets');
const listFilePath = path.join(appRootDir, 'list.txt');
const tempBroadcastDir = path.join(appRootDir, 'temp-broadcast');
const STREAMABLE_AUDIO_EXTENSIONS = ['.wav', '.mp3', '.ogg', '.flac', '.m4a', '.aac', '.opus'];
const MUSIC_AUDIO_EXTENSIONS = [...STREAMABLE_AUDIO_EXTENSIONS, '.dfpwm'];

if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
if (!fs.existsSync(audioRootDir)) fs.mkdirSync(audioRootDir, { recursive: true });
if (!fs.existsSync(audioMusicDir)) fs.mkdirSync(audioMusicDir, { recursive: true });
if (!fs.existsSync(audioVoiceDir)) fs.mkdirSync(audioVoiceDir, { recursive: true });
if (!fs.existsSync(audioLineDir)) fs.mkdirSync(audioLineDir, { recursive: true });
if (!fs.existsSync(audioBeepDir)) fs.mkdirSync(audioBeepDir, { recursive: true });
if (!fs.existsSync(audioStationDir)) fs.mkdirSync(audioStationDir, { recursive: true });
if (!fs.existsSync(audioTrainDir)) fs.mkdirSync(audioTrainDir, { recursive: true });
if (!fs.existsSync(audioPresetsDir)) fs.mkdirSync(audioPresetsDir, { recursive: true });
if (!fs.existsSync(tempBroadcastDir)) fs.mkdirSync(tempBroadcastDir, { recursive: true });

function getBeepAudioDirs() {
    const dirs = [audioBeepDir];
    if (audioGeneralLegacyDir !== audioBeepDir && fs.existsSync(audioGeneralLegacyDir)) {
        dirs.push(audioGeneralLegacyDir);
    }
    return dirs;
}

function sendBinaryFileFromCandidates(res, candidates) {
    for (const filePath of candidates) {
        if (fs.existsSync(filePath)) {
            return res.sendFile(filePath);
        }
    }
    return res.status(404).send('Not found');
}

// Multer storage configuration
const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        if (file.fieldname === 'listFile') {
            cb(null, appRootDir);
        } else if (file.fieldname === 'musicAudioFiles') {
            cb(null, audioMusicDir);
        } else if (file.fieldname === 'voiceAudioFiles') {
            cb(null, audioVoiceDir);
        } else if (file.fieldname === 'lineAudioFiles') {
            cb(null, audioLineDir);
        } else if (file.fieldname === 'generalAudioFiles') {
            cb(null, audioBeepDir);
        } else if (file.fieldname === 'stationAudioFiles') {
            cb(null, audioStationDir);
        } else if (file.fieldname === 'trainAudioFiles') {
            cb(null, audioTrainDir);
        } else if (file.fieldname === 'presetsAudioFiles') {
            cb(null, audioPresetsDir);
        } else {
            cb(null, uploadDir);
        }
    },
    filename: function (req, file, cb) {
        if (file.fieldname === 'listFile') {
            cb(null, 'list.txt');
        } else {
            // Use original name, handle encoding if needed (multer handles basic utf8)
            file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
            cb(null, file.originalname);
        }
    }
});

const upload = multer({ storage: storage });

// Middleware
app.use(bodyParser.json());
app.use((req, res, next) => {
    if (req.path.endsWith('.m3u8')) res.type('application/vnd.apple.mpegurl');
    else if (req.path.endsWith('.ts')) res.type('video/mp2t');
    next();
});

function sendListFile(res) {
    if (!fs.existsSync(listFilePath)) {
        return res.status(404).send('list.txt not found');
    }
    res.type('text/plain; charset=utf-8');
    res.send(fs.readFileSync(listFilePath, 'utf8'));
}

app.get('/list.txt', (req, res) => sendListFile(res));
app.get('/uploads/list.txt', (req, res) => sendListFile(res));

function sendBinaryFile(res, filePath) {
    if (!fs.existsSync(filePath)) return res.status(404).send('Not found');
    res.sendFile(filePath);
}

function safeRelativeToBase(baseDir, relativePath) {
    const clean = String(relativePath || '').replace(/\.\./g, '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean) return null;
    const parts = clean.split('/').filter(Boolean);
    if (parts.length === 0) return null;
    const full = path.join(baseDir, ...parts);
    if (!full.startsWith(baseDir)) return null;
    return full;
}

app.use('/media/audio/general', (req, res, next) => {
    if (req.method && String(req.method).toUpperCase() !== 'GET') return next();
    const dirs = getBeepAudioDirs();
    const rel = decodeURIComponent(String(req.path || '/').replace(/^\/+/, ''));
    let i = 0;
    const tryNext = () => {
        if (i >= dirs.length) {
            const candidates = (dirs || []).map(dir => safeRelativeToBase(dir, rel)).filter(Boolean);
            if (candidates && candidates.length) return sendBinaryFileFromCandidates(res, candidates);
            return next();
        }
        const dir = String(dirs[i++] || '');
        if (!dir) return tryNext();
        express.static(dir, { fallthrough: true })(req, res, tryNext);
    };
    tryNext();
});
app.use('/media/audio/beep', (req, res, next) => {
    if (req.method && String(req.method).toUpperCase() !== 'GET') return next();
    const dirs = getBeepAudioDirs();
    const rel = decodeURIComponent(String(req.path || '/').replace(/^\/+/, ''));
    let i = 0;
    const tryNext = () => {
        if (i >= dirs.length) {
            const candidates = (dirs || []).map(dir => safeRelativeToBase(dir, rel)).filter(Boolean);
            if (candidates && candidates.length) return sendBinaryFileFromCandidates(res, candidates);
            return next();
        }
        const dir = String(dirs[i++] || '');
        if (!dir) return tryNext();
        express.static(dir, { fallthrough: true })(req, res, tryNext);
    };
    tryNext();
});
app.use('/media/audio/music', (req, res, next) => {
    if (req.method && String(req.method).toUpperCase() !== 'GET') return next();
    const rel = decodeURIComponent(String(req.path || '/').replace(/^\/+/, ''));
    const base = String(audioMusicDir || '');
    express.static(base, { fallthrough: true })(req, res, () => {
        const full = base ? safeRelativeToBase(base, rel) : null;
        if (!full) return res.status(404).end();
        sendBinaryFile(res, full);
    });
});
app.use('/media/audio/voice', (req, res, next) => {
    if (req.method && String(req.method).toUpperCase() !== 'GET') return next();
    const rel = decodeURIComponent(String(req.path || '/').replace(/^\/+/, ''));
    const base = String(audioVoiceDir || '');
    express.static(base, { fallthrough: true })(req, res, () => {
        const full = base ? safeRelativeToBase(base, rel) : null;
        if (!full) return res.status(404).end();
        sendBinaryFile(res, full);
    });
});
app.use('/media/audio/line', (req, res, next) => {
    if (req.method && String(req.method).toUpperCase() !== 'GET') return next();
    const rel = decodeURIComponent(String(req.path || '/').replace(/^\/+/, ''));
    const base = String(audioLineDir || '');
    express.static(base, { fallthrough: true })(req, res, () => {
        const full = base ? safeRelativeToBase(base, rel) : null;
        if (!full) return res.status(404).end();
        sendBinaryFile(res, full);
    });
});
app.use('/media/audio/station', (req, res, next) => {
    if (req.method && String(req.method).toUpperCase() !== 'GET') return next();
    const rel = decodeURIComponent(String(req.path || '/').replace(/^\/+/, ''));
    const base = String(audioStationDir || '');
    express.static(base, { fallthrough: true })(req, res, () => {
        const full = base ? safeRelativeToBase(base, rel) : null;
        if (!full) return res.status(404).end();
        sendBinaryFile(res, full);
    });
});
app.use('/media/audio/Train', (req, res, next) => {
    if (req.method && String(req.method).toUpperCase() !== 'GET') return next();
    const rel = decodeURIComponent(String(req.path || '/').replace(/^\/+/, ''));
    const base = String(audioTrainDir || '');
    express.static(base, { fallthrough: true })(req, res, () => {
        const full = base ? safeRelativeToBase(base, rel) : null;
        if (!full) return res.status(404).end();
        sendBinaryFile(res, full);
    });
});
app.use('/media/audio/presets', (req, res, next) => {
    if (req.method && String(req.method).toUpperCase() !== 'GET') return next();
    const rel = decodeURIComponent(String(req.path || '/').replace(/^\/+/, ''));
    const base = String(audioPresetsDir || '');
    express.static(base, { fallthrough: true })(req, res, () => {
        const full = base ? safeRelativeToBase(base, rel) : null;
        if (!full) return res.status(404).end();
        sendBinaryFile(res, full);
    });
});
app.use('/media/temp', (req, res, next) => {
    if (req.method && String(req.method).toUpperCase() !== 'GET') return next();
    const rel = decodeURIComponent(String(req.path || '/').replace(/^\/+/, ''));
    const base = String(tempBroadcastDir || '');
    express.static(base, { fallthrough: true })(req, res, () => {
        const full = base ? safeRelativeToBase(base, rel) : null;
        if (!full) return res.status(404).end();
        sendBinaryFile(res, full);
    });
});

app.get('/media', (req, res) => {
    res.json({
        success: true,
        message: 'Use a concrete media path',
        routes: [
            '/media/audio/music/:file',
            '/media/audio/voice/:file',
            '/media/audio/line/:file',
            '/media/audio/beep/:file',
            '/media/audio/general/:file',
            '/media/audio/station/:file',
            '/media/audio/Train/:file',
            '/media/audio/presets/:file',
            '/media/temp/:file'
        ]
    });
});

app.use(express.static(path.join(__dirname, 'public')));
app.set('view engine', 'ejs');

// Data Store (In-memory)
// stations[name] = { name, code, platform, version, lastSeen, upcomingTrains, upcomingCount, currentTrain, nodes: [] }
// nodes[]: { ws, hasStationPeripheral, stationPeripheralSide, hasBlockReader, hasCreateTarget, identityMode, nodeId, wsId, connectedAt }
let stations = {};
let stationLogs = [];

const DATA_FILE = path.join(__dirname, 'server-data.json');

// 车站 / 线路名称映射配置文件（纯文本，格式：CODE==中文名==英文名）
const NAME_MAP_FILES = {
    stations: path.join(appRootDir, 'StaNam.txt'),
    lines: path.join(appRootDir, 'LineNam.txt')
};
let nameMaps = { stations: new Map(), lines: new Map() };
let nameMapVersions = { stations: '', lines: '' };

const stationAudioQueues = new Map();

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// ===== A1 Core Helpers =====
function generateNodeId() {
    return 'n_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function generateWsId(ws) {
    if (!ws) return '';
    if (ws.__wsId) return ws.__wsId;
    ws.__wsId = 'ws_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    return ws.__wsId;
}

function getGroupKeyForStation(stationOrName) {
    if (!stationOrName) return null;
    if (typeof stationOrName === 'string') {
        const clean = String(stationOrName || '').trim();
        return clean || null;
    }
    const name = String(stationOrName?.name || '').trim();
    return name || null;
}

function getStationGroupMembers(stationName) {
    const key = getGroupKeyForStation(stationName);
    if (!key) return [];
    const st = stations[key];
    if (!st || !Array.isArray(st.nodes)) return [];
    return st.nodes.slice();
}

function isNodeOnline(node) {
    if (!node) return false;
    // 模组节点没有 ws，按最后一次上报时间做 TTL 判定
    if (node.source === 'mod') {
        return (Date.now() - Number(node.lastSeen || 0)) < MOD_NODE_TTL_MS;
    }
    return !!(node.ws && node.ws.readyState === WebSocket.OPEN);
}

function getStationMaster(stationName) {
    const key = getGroupKeyForStation(stationName);
    if (!key) return { master: null, ws: null };
    const st = stations[key];
    if (!st || !Array.isArray(st.nodes) || st.nodes.length === 0) return { master: null, ws: null };

    const now = Date.now();
    // First pass: open WS + hasStationPeripheral priority, weighted by lastSeen
    // （master 需要 ws 作为音频下行通道，因此这里仅在有 ws 的在线节点中挑选）
    let bestScore = -Infinity;
    let bestNode = null;
    for (const node of st.nodes) {
        if (!node.ws || !isNodeOnline(node)) continue;
        let score = (Number(node.lastSeen || st.lastSeen || now) % 1000000) / 1000000.0;
        if (node.hasStationPeripheral) score += 1000;
        if (score > bestScore) {
            bestScore = score;
            bestNode = node;
        }
    }
    if (bestNode) return { master: bestNode, ws: bestNode.ws };

    // Second pass: any online node with ws (even without station peripheral)
    for (const node of st.nodes) {
        if (node.ws && isNodeOnline(node)) {
            return { master: node, ws: node.ws };
        }
    }

    // Third pass: 模组（无 ws）数据源节点，仅供状态展示，不作为下行通道
    for (const node of st.nodes) {
        if (isNodeOnline(node)) {
            return { master: node, ws: null };
        }
    }
    return { master: null, ws: null };
}

function getAllStationConnections(stationName) {
    const out = [];
    for (const node of getStationGroupMembers(stationName)) {
        if (node.ws && node.ws.readyState === WebSocket.OPEN) out.push(node.ws);
    }
    return out;
}

function ensureStationRecord(name) {
    const clean = String(name || '').trim();
    if (!clean) return null;
    if (!stations[clean]) {
        stations[clean] = {
            name: clean,
            code: '',
            platform: getPlatformNumberFromName(clean),
            version: '',
            lastSeen: Date.now(),
            nodes: []
        };
        normalizeStationRecord(stations[clean]);
    }
    if (!Array.isArray(stations[clean].nodes)) {
        stations[clean].nodes = [];
    }
    return stations[clean];
}

function upsertStationNode(stationName, ws, data) {
    const clean = String(stationName || '').trim();
    if (!clean) return null;
    const st = ensureStationRecord(clean);
    if (!st) return null;

    // 模组（HTTP 上报）节点无 ws；CC 通道已停用，节点恒为 source=mod
    const source = (!ws || String(data?.source || '').toLowerCase() === 'mod') ? 'mod' : 'cc';
    // 模组节点用稳定合成 wsId，避免与磁盘还原后 ws=null 的 CC 节点互相串号
    const wsId = ws ? generateWsId(ws) : ('mod:' + clean);
    const now = Date.now();

    // 车站级字段：模组为主来源；已存在模组节点时，CC 上报不再覆盖站码/站台/版本
    const hasModNode = st.nodes.some(n => n.source === 'mod');
    st.lastSeen = now;
    if (source === 'mod' || !hasModNode) {
        if (data?.stationCode) st.code = String(data.stationCode);
        if (data?.stationPlatform) st.platform = String(data.stationPlatform);
        if (data?.stationVersion) st.version = String(data.stationVersion);
    }

    // Create node-level fields
    const nodeFields = {
        source,
        hasStationPeripheral: false,
        stationPeripheralSide: '',
        hasBlockReader: false,
        hasCreateTarget: false,
        identityMode: '',
        upcomingTrains: [],
        upcomingCount: 0,
        currentTrain: null,
        tickRate: 20,
        syncedAt: 0
    };
    if (data?.hasStationPeripheral !== undefined) nodeFields.hasStationPeripheral = Boolean(data.hasStationPeripheral);
    if (data?.stationPeripheralSide !== undefined) nodeFields.stationPeripheralSide = String(data.stationPeripheralSide || '');
    if (data?.hasBlockReader !== undefined) nodeFields.hasBlockReader = Boolean(data.hasBlockReader);
    if (data?.hasCreateTarget !== undefined) nodeFields.hasCreateTarget = Boolean(data.hasCreateTarget);
    if (data?.identityMode !== undefined) nodeFields.identityMode = String(data.identityMode || '');
    if (data?.upcomingTrains !== undefined) nodeFields.upcomingTrains = Array.isArray(data.upcomingTrains) ? data.upcomingTrains : [];
    if (data?.upcomingCount !== undefined) nodeFields.upcomingCount = Number(data.upcomingCount) || 0;
    if (data?.currentTrain !== undefined) nodeFields.currentTrain = data.currentTrain || null;
    if (data?.tickRate !== undefined) nodeFields.tickRate = Number(data.tickRate) || 20;
    if (data?.syncedAt !== undefined) nodeFields.syncedAt = Number(data.syncedAt) || now;
    nodeFields.lastSeen = now;

    // Upsert by wsId（模组节点只按合成 wsId 匹配；ws 匹配仅对 CC 节点生效）
    let node = st.nodes.find(n => n.wsId === wsId);
    if (!node && ws) {
        // Also try to find by ws object (in case wsId was reset)
        node = st.nodes.find(n => n.ws === ws);
    }
    if (node) {
        Object.assign(node, nodeFields);
        node.ws = ws;
        node.connectedAt = node.connectedAt || now;
        node.lastSeen = now;
    } else {
        node = {
            ...nodeFields,
            ws,
            wsId,
            nodeId: generateNodeId(),
            connectedAt: now,
            lastSeen: now
        };
        st.nodes.push(node);
    }

    // Aggregate station-level schedule: 模组节点优先，其次取最新 syncedAt
    let bestWeight = -1;
    let bestNode = null;
    let bestSynced = 0;
    for (const n of st.nodes) {
        const ts = Number(n.syncedAt) || 0;
        const weight = (n.source === 'mod' ? 1e15 : 0) + ts;
        if (weight > bestWeight) {
            bestWeight = weight;
            bestNode = n;
            bestSynced = ts;
        }
    }
    if (bestNode) {
        st.upcomingTrains = bestNode.upcomingTrains || [];
        st.upcomingCount = bestNode.upcomingCount || 0;
        st.currentTrain = bestNode.currentTrain || null;
        st.lastScheduleSyncedAt = bestSynced;
    }

    normalizeStationRecord(st);
    return { st, node };
}

function removeStationWs(ws) {
    const wsId = generateWsId(ws);
    const affected = [];
    for (const name of Object.keys(stations)) {
        const st = stations[name];
        if (!st || !Array.isArray(st.nodes)) continue;
        const before = st.nodes.length;
        st.nodes = st.nodes.filter(n => n.ws !== ws && n.wsId !== wsId);
        if (before !== st.nodes.length) {
            affected.push(name);
        }
    }
    // Notify affected groups (send station_group_state to remaining members)
    for (const name of affected) {
        sendStationGroupState(name);
    }
    return affected;
}


function sendWsToAllConnectionsOfStation(stationName, msgObj) {
    const clean = String(stationName || '').trim();
    if (!clean) return 0;
    const jsonStr = (typeof msgObj === 'string') ? msgObj : JSON.stringify(msgObj);
    let sent = 0;
    for (const ws of getAllStationConnections(clean)) {
        try { ws.send(jsonStr); sent++; } catch (e) {}
    }
    return sent;
}

function sendBinaryToAllConnectionsOfStation(stationName, buf) {
    let sent = 0;
    for (const ws of getAllStationConnections(stationName)) {
        try { ws.send(buf); sent++; } catch (e) {}
    }
    return sent;
}

function sendWsToStationMaster(stationName, msgObj) {
    const { ws } = getStationMaster(stationName);
    if (!ws || ws.readyState !== WebSocket.OPEN) return 0;
    try { ws.send(JSON.stringify(msgObj)); return 1; } catch { return 0; }
}

function sendStationGroupState(stationName) {
    const clean = String(stationName || '').trim();
    if (!clean) return;
    const groupKey = getGroupKeyForStation(clean);
    const members = getStationGroupMembers(clean);
    const { master } = getStationMaster(clean);
    const msg = {
        type: 'station_group_state',
        groupKey,
        memberCount: members.length,
        masterNodeId: master?.nodeId || ''
    };
    for (const node of members) {
        if (node.ws && node.ws.readyState === WebSocket.OPEN) {
            try { node.ws.send(JSON.stringify(msg)); } catch {}
        }
    }
}


function getInterruptModeForPriority(priority) {
    if (priority >= 3) return 'all';
    if (priority >= 1) return 'ifLower';
    return 'none';
}

function insertTaskByPriority(queue, task) {
    const p = Number(task?.priority || 0);
    let idx = 0;
    while (idx < queue.length) {
        const q = queue[idx];
        const qp = Number(q?.priority || 0);
        if (p > qp) break;
        idx++;
    }
    queue.splice(idx, 0, task);
}

function getStationData(stationName) {
    const cleanName = String(stationName || '').trim();
    if (Object.prototype.hasOwnProperty.call(stations, cleanName)) return stations[cleanName];

    // Try matching by code and platform if no direct name match
    const targetCode = getStationCodeFromName(cleanName); // Already lowercase and normalized
    const targetPlatform = getPlatformNumberFromName(cleanName);

    if (targetCode) {
        for (const k in stations) {
            if (!Object.prototype.hasOwnProperty.call(stations, k)) continue;
            const st = stations[k];
            // Normalize st.code similarly to how targetCode was generated
            const stCodeRaw = st.code || getStationCodeFromName(st.name) || '';
            const stCode = stCodeRaw.replace(/_/g, '-').toLowerCase();
            
            const stPlatform = getPlatformNumberFromName(st.name);
            if (stCode === targetCode && stPlatform === targetPlatform) {
                return st;
            }
        }
    }
    return null;
}

function getStationWs(stationName, fallbackWs) {
    const { ws } = getStationMaster(stationName);
    if (ws && ws.readyState === WebSocket.OPEN) return ws;
    if (fallbackWs && fallbackWs.readyState === WebSocket.OPEN) return fallbackWs;
    return null;
}

function getStationGroupKey(station) {
    if (!station) return null;
    const name = String(station.name || '').trim();
    return name || null;
}

function getStationGroupTarget(station) {
    const groupKey = getGroupKeyForStation(station);
    return groupKey ? `group:${groupKey}` : null;
}

function getStationGroups() {
    const groups = new Map();

    for (const k in stations) {
        if (!Object.prototype.hasOwnProperty.call(stations, k)) continue;
        const st = stations[k];
        const key = getGroupKeyForStation(st);
        if (!key) continue;
        if (groups.has(key)) continue; // already processed by exact name

        const code = normalizeStationCode(st.code || getStationCodeFromName(st.name)) || '';
        const platform = normalizeStationPlatform(st.platform || getPlatformNumberFromName(st.name));
        const nameEntry = lookupNameEntry('stations', code);
        const { master } = getStationMaster(st.name);
        const nodes = Array.isArray(st.nodes) ? st.nodes : [];

        let hostCount = 0;
        let slaveCount = 0;
        let hasAnyStationPeripheral = false;
        let hasBlockReader = false;
        let hasCreateTarget = false;
        let lastSeen = st.lastSeen || 0;

        const membersArr = nodes.map((node) => {
            const isOnline = isNodeOnline(node);
            const nodeSource = node.source === 'mod' ? 'mod' : 'cc';
            const isHost = Boolean(node.hasStationPeripheral);
            if (isHost) {
                hostCount++;
                hasAnyStationPeripheral = true;
            } else {
                slaveCount++;
            }
            if (node.hasBlockReader) hasBlockReader = true;
            if (node.hasCreateTarget) hasCreateTarget = true;
            const nodeLastSeen = Number(node.lastSeen || 0);
            if (nodeLastSeen > lastSeen) lastSeen = nodeLastSeen;
            const tags = [];
            tags.push(nodeSource === 'mod' ? 'MOD' : 'CC');
            if (isOnline) tags.push('ONLINE');
            if (node.hasStationPeripheral) tags.push('STATION');
            if (node.hasBlockReader) tags.push('BLOCKREADER');
            if (node.hasCreateTarget) tags.push('TARGET');
            return {
                nodeId: node.nodeId || '',
                wsId: node.wsId || '',
                online: isOnline,
                source: nodeSource,
                isMaster: master && master.nodeId === node.nodeId,
                connectedAt: Number(node.connectedAt) || 0,
                lastSeen: nodeLastSeen,
                hasStationPeripheral: isHost,
                stationPeripheralSide: node.stationPeripheralSide || '',
                hasBlockReader: Boolean(node.hasBlockReader),
                hasCreateTarget: Boolean(node.hasCreateTarget),
                identityMode: node.identityMode || '',
                tickRate: Number(node.tickRate) || 20,
                memberTags: tags
            };
        });

        // 数据主来源：只要存在模组节点，即以模组为准，CC 退居次要通道
        const hasModNode = nodes.some(n => n.source === 'mod');
        const groupSource = hasModNode ? 'mod' : 'cc';
        const memberNames = [st.name];
        const mergedTags = [groupSource === 'mod' ? 'MOD' : 'CC'];
        if (hostCount > 0) mergedTags.push(`HOST:${hostCount}`);
        if (slaveCount > 0) mergedTags.push(`SLAVE:${slaveCount}`);
        if (nodes.length > 1) mergedTags.push(`GROUP:${nodes.length}`);
        if (hasAnyStationPeripheral) mergedTags.push('HAS_STATION');
        if (hasBlockReader) mergedTags.push('HAS_BLOCKREADER');
        if (hasCreateTarget) mergedTags.push('HAS_TARGET');

        groups.set(key, {
            key,
            target: `group:${key}`,
            name: st.name,
            code,
            platform,
            zhName: nameEntry?.zh || '',
            enName: nameEntry?.en || '',
            lastSeen,
            version: st.version || '',
            source: groupSource,
            tags: mergedTags,
            memberNames,
            memberCount: nodes.length,
            primaryName: st.name,
            hasStationPeripheral: Boolean(master?.hasStationPeripheral),
            hasBlockReader,
            hasCreateTarget,
            hasAnyStationPeripheral,
            hostCount,
            slaveCount,
            upcomingCount: Number(st.upcomingCount) || 0,
            upcomingTrains: Array.isArray(st.upcomingTrains) ? st.upcomingTrains.slice() : [],
            currentTrain: st.currentTrain || null,
            members: membersArr,
            nodes: membersArr,
            masterNodeId: master?.nodeId || ''
        });
    }

    return Array.from(groups.values());
}

function resolveStationGroup(selector) {
    const clean = String(selector || '').trim();
    if (!clean) return null;

    if (Object.prototype.hasOwnProperty.call(stations, clean)) {
        const st = stations[clean];
        const nodes = Array.isArray(st.nodes) ? st.nodes : [];
        const code = normalizeStationCode(st.code || getStationCodeFromName(st.name)) || '';
        const platform = normalizeStationPlatform(st.platform || getPlatformNumberFromName(st.name));
        const nameEntry = lookupNameEntry('stations', code);
        const { master } = getStationMaster(clean);
        return {
            target: `group:${clean}`,
            name: st.name,
            code,
            platform,
            zhName: nameEntry?.zh || '',
            enName: nameEntry?.en || '',
            memberNames: [st.name],
            memberCount: nodes.length,
            primaryName: st.name,
            masterNodeId: master?.nodeId || ''
        };
    }

    for (const group of getStationGroups()) {
        if (group.target === clean || group.name === clean || group.key === clean) {
            return group;
        }
    }

    return null;
}

function expandStationTargets(selectors) {
    const groups = [];
    const seenTargets = new Set();

    for (const raw of Array.isArray(selectors) ? selectors : []) {
        const group = resolveStationGroup(raw);
        if (!group) continue;
        const target = String(group.target || group.name || '').trim();
        if (!target || seenTargets.has(target)) continue;
        seenTargets.add(target);
        groups.push(group);
    }

    return groups;
}

function getMergedStationList() {
    return getStationGroups();
}

function sendAudioControl(stationName, msg, fallbackWs) {
    const allWs = getAllStationConnections(stationName);
    if (allWs.length === 0) {
        if (fallbackWs && fallbackWs.readyState === WebSocket.OPEN) {
            try { fallbackWs.send(JSON.stringify(msg)); return true; } catch { return false; }
        }
        return false;
    }
    let ok = false;
    const payload = JSON.stringify(msg);
    for (const ws of allWs) {
        try { ws.send(payload); ok = true; } catch {}
    }
    return ok;
}

async function sendAudioBufferToStation(stationName, fallbackWs, task) {
    const { ws: targetWs } = getStationMaster(stationName);
    const masterWs = targetWs || (fallbackWs && fallbackWs.readyState === WebSocket.OPEN ? fallbackWs : null);
    const allTargets = getAllStationConnections(stationName);
    if (!masterWs && allTargets.length === 0) throw new Error(`Station "${stationName}" not connected`);

    const audioId = String(task.audioId || `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const prio = Number(task.priority || 0);
    const durationSec = Number(task.durationSec || 0);

    const buf = task.buffer || null;
    const audioFormat = String(task.audioFormat || 'dfpwm').toLowerCase();
    const streamUrl = task.streamUrl ? String(task.streamUrl) : null;

    const startMsg = JSON.stringify({
        type: 'audio_start',
        stationName,
        audioId,
        byteLength: buf ? buf.length : 0,
        sampleRate: Number(task.sampleRate || 48000),
        channels: Number(task.channels || 1),
        audioFormat,
        streamUrl,
        loop: !!task.loop,
        priority: prio,
        interruptMode: task.interruptMode || getInterruptModeForPriority(prio),
        source: task.source || 'unknown'
    });
    sendWsToAllConnectionsOfStation(stationName, startMsg);

    if (streamUrl) {
        return { audioId, cancelled: false, durationSec };
    }

    const token = task.cancelToken;
    const SINGLE_SEND_LIMIT = 32 * 1024;
    const CHUNK_SIZE = 16 * 1024;

    if (buf.length <= SINGLE_SEND_LIMIT) {
        if (token && token.cancelled) return { audioId, cancelled: true, durationSec };
        sendBinaryToAllConnectionsOfStation(stationName, buf);
    } else {
        for (let offset = 0; offset < buf.length; offset += CHUNK_SIZE) {
            if (token && token.cancelled) return { audioId, cancelled: true, durationSec };
            const end = Math.min(offset + CHUNK_SIZE, buf.length);
            sendBinaryToAllConnectionsOfStation(stationName, buf.slice(offset, end));
            const isInitial = offset < CHUNK_SIZE * 4;
            await delay(isInitial ? 20 : 60);
        }
    }

    if (token && token.cancelled) return { audioId, cancelled: true, durationSec };

    sendWsToAllConnectionsOfStation(stationName, {
        type: 'audio_end',
        stationName,
        audioId,
        durationSec
    });

    return { audioId, cancelled: false, durationSec };
}

function buildWavChunkFromPcm(buffer, sampleRate = 48000, channels = 1, bitsPerSample = 16) {
    const dataSize = buffer.length;
    const header = Buffer.alloc(44);
    const byteRate = sampleRate * channels * (bitsPerSample / 8);
    const blockAlign = channels * (bitsPerSample / 8);

    header.write('RIFF', 0, 4, 'ascii');
    header.writeUInt32LE(36 + dataSize, 4);
    header.write('WAVE', 8, 4, 'ascii');
    header.write('fmt ', 12, 4, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write('data', 36, 4, 'ascii');
    header.writeUInt32LE(dataSize, 40);

    return Buffer.concat([header, buffer]);
}

async function sendLiveWavChunksToStation(stationName, fallbackWs, task) {
    const { ws: targetWs } = getStationMaster(stationName);
    const masterWs = targetWs || (fallbackWs && fallbackWs.readyState === WebSocket.OPEN ? fallbackWs : null);
    const allTargets = getAllStationConnections(stationName);
    if (!masterWs && allTargets.length === 0) throw new Error(`Station "${stationName}" not connected`);

    const audioId = String(task.audioId || `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const prio = Number(task.priority || 0);
    const durationSec = Number(task.durationSec || 0);

    const sourcePath = String(task.sourcePath || '').trim();
    if (!sourcePath) {
        throw new Error('Live WAV sourcePath required');
    }
    if (!fs.existsSync(sourcePath)) {
        throw new Error(`Live WAV source missing: ${sourcePath}`);
    }

    const loop = !!task.loop;
    const token = task.cancelToken;
    const sampleRate = 48000;
    const channels = 1;
    const bitsPerSample = 16;
    const chunkDurationSec = 0.25;
    const chunkBytes = Math.max(4096, Math.floor(sampleRate * channels * (bitsPerSample / 8) * chunkDurationSec));

    sendWsToAllConnectionsOfStation(stationName, {
        type: 'audio_start',
        stationName,
        audioId,
        byteLength: 0,
        sampleRate,
        channels,
        audioFormat: 'wav-stream',
        loop,
        priority: prio,
        interruptMode: task.interruptMode || getInterruptModeForPriority(prio),
        source: task.source || 'unknown'
    });

    const ffmpegArgs = ['-hide_banner', '-loglevel', 'error'];
    if (loop) ffmpegArgs.push('-stream_loop', '-1');
    ffmpegArgs.push('-re', '-i', sourcePath, '-f', 's16le', '-acodec', 'pcm_s16le', '-ac', String(channels), '-ar', String(sampleRate), 'pipe:1');
    log('INFO', `Live WAV chunk stream start for ${stationName}: ${path.basename(sourcePath)}${loop ? ' (loop)' : ''} chunk=${chunkDurationSec}s liveTargets=${allTargets.length}`);

    return await new Promise((resolve, reject) => {
        let stderr = '';
        let settled = false;
        let proc = null;
        let pcmPending = Buffer.alloc(0);

        const finish = (result, error) => {
            if (settled) return;
            settled = true;
            if (task.onCancel === cancelStream) task.onCancel = null;
            if (error) {
                reject(error);
                return;
            }
            try {
                sendWsToAllConnectionsOfStation(stationName, {
                    type: 'audio_end',
                    stationName,
                    audioId,
                    durationSec: result.durationSec
                });
            } catch {}
            resolve(result);
        };

        const cancelStream = () => {
            if (token) token.cancelled = true;
            if (proc && !proc.killed) {
                try { proc.kill('SIGKILL'); } catch {}
            }
        };

        task.onCancel = cancelStream;

        try {
            proc = spawn('ffmpeg', ffmpegArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (err) {
            finish(null, err);
            return;
        }

        const flushChunk = (pcmChunk) => {
            if (!pcmChunk || !pcmChunk.length) return;
            const alive = getAllStationConnections(stationName);
            if (alive.length === 0) {
                cancelStream();
                return;
            }
            try {
                const framed = buildWavChunkFromPcm(pcmChunk, sampleRate, channels, bitsPerSample);
                sendBinaryToAllConnectionsOfStation(stationName, framed);
            } catch (err) {
                finish(null, err);
            }
        };

        proc.stdout.on('data', (chunk) => {
            if (!chunk || !chunk.length || settled) return;
            if (token && token.cancelled) {
                cancelStream();
                return;
            }

            pcmPending = pcmPending.length > 0 ? Buffer.concat([pcmPending, chunk]) : Buffer.from(chunk);
            while (pcmPending.length >= chunkBytes && !settled) {
                const part = pcmPending.subarray(0, chunkBytes);
                pcmPending = pcmPending.subarray(chunkBytes);
                flushChunk(part);
            }
        });

        proc.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
        });

        proc.on('error', (err) => {
            finish(null, err);
        });

        proc.on('close', (code, signal) => {
            const cancelled = token && token.cancelled;
            if (!cancelled && pcmPending.length > 0) {
                flushChunk(pcmPending);
                pcmPending = Buffer.alloc(0);
            }
            log(cancelled ? 'INFO' : 'SUCCESS', `Live WAV chunk stream end for ${stationName}: ${path.basename(sourcePath)}${cancelled ? ' (cancelled)' : ''}`);
            if (!cancelled && code !== 0) {
                finish(null, new Error((stderr || `ffmpeg exited with code ${code ?? 'unknown'} signal ${signal ?? 'none'}`).trim()));
                return;
            }
            finish({ audioId, cancelled: !!cancelled, durationSec: loop ? 0 : durationSec });
        });
    });
}

const stationMusicStates = new Map();

function hasSupportedAudioExtension(name, exts = MUSIC_AUDIO_EXTENSIONS) {
    const lower = String(name || '').trim().toLowerCase();
    return exts.some(ext => lower.endsWith(ext));
}

function stripSupportedAudioExtension(name, exts = MUSIC_AUDIO_EXTENSIONS) {
    const value = String(name || '').trim();
    for (const ext of exts) {
        if (value.toLowerCase().endsWith(ext)) {
            return value.slice(0, -ext.length).trim();
        }
    }
    return value;
}

function normalizeBaseName(name) {
    const s = stripSupportedAudioExtension(name);
    if (!s) return null;
    const base = s.trim();
    return base || null;
}

function getApiBaseUrl() {
    return String(STABROADCAST_API_BASE || '').replace(/\/+$/g, '');
}

function getManagedMediaUrl(kind, fileName) {
    const base = getApiBaseUrl();
    return `${base}/media/${kind}/${encodeURIComponent(fileName)}`;
}

function listMusicTracks() {
    const out = new Set();

    const addTracksFromDir = (dir) => {
        if (!dir || !fs.existsSync(dir)) return;
        for (const file of fs.readdirSync(dir)) {
            if (!file || file.startsWith('.')) continue;
            const full = path.join(dir, file);
            if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
            if (!hasSupportedAudioExtension(file)) continue;
            const base = normalizeBaseName(file);
            if (base) out.add(base);
        }
    };

    addTracksFromDir(audioMusicDir);
    // NOTE: DO NOT fallback to beep/station/line dirs — those are short ~1s
    // announcement stingers. Users see "fc1/ksts" in music list, select them,
    // the API returns success -> plays 0.25s of stinger -> user thinks music
    // player is broken / didn't play at all. Music list = only music dir tracks.
    return Array.from(out).sort((a, b) => a.localeCompare(b));
}

function getWavDurationSec(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 44) return 0;
    if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return 0;

    let offset = 12;
    let sampleRate = 0;
    let channels = 0;
    let bitsPerSample = 0;
    let dataSize = 0;

    while (offset + 8 <= buffer.length) {
        const chunkId = buffer.toString('ascii', offset, offset + 4);
        const chunkSize = buffer.readUInt32LE(offset + 4);
        const dataOffset = offset + 8;
        if (dataOffset + chunkSize > buffer.length) break;

        if (chunkId === 'fmt ' && chunkSize >= 16) {
            channels = buffer.readUInt16LE(dataOffset + 2);
            sampleRate = buffer.readUInt32LE(dataOffset + 4);
            bitsPerSample = buffer.readUInt16LE(dataOffset + 14);
        } else if (chunkId === 'data') {
            dataSize = chunkSize;
            break;
        }

        offset = dataOffset + chunkSize + (chunkSize % 2);
    }

    if (!sampleRate || !channels || !bitsPerSample || !dataSize) return 0;
    return dataSize / (sampleRate * channels * (bitsPerSample / 8));
}

function resolveAudioPathWithFuzzy(dir, base, ext) {
    const filename = `${base}${ext}`;
    const direct = path.join(dir, filename);
    if (fs.existsSync(direct)) return direct;
    const result = findFileCaseInsensitive(dir, filename);
    return result || null;
}

function getPlaybackAudioByBaseName(baseName) {
    const base = normalizeBaseName(baseName);
    if (!base) throw new Error('Invalid track name');
    const SEARCH_KINDS = STREAMABLE_AUDIO_EXTENSIONS;

    // Music tracks only live in audio/music. Users historically got confused when
    // music list showed station beeps (fc1/ksts via empty-dir fallback), clicked them,
    // and received a successful HTTP response that actually played a 0.25s stinger —
    // the UX looked like "music failed". Force music tracks to resolve only inside
    // audioMusicDir; missing songs → 404 explicitly instead of silent fallback to
    // audio/beep or audio/station.
    const kindTag = 'audio/music';
    for (const ext of SEARCH_KINDS) {
        const p = resolveAudioPathWithFuzzy(audioMusicDir, base, ext);
        if (!p) continue;
        let durationSec = 0;
        if (ext === '.wav') {
            const buffer = fs.readFileSync(p);
            durationSec = getWavDurationSec(buffer) || 0;
        }
        return {
            sourcePath: p,
            audioFormat: 'stream',
            streamUrl: getManagedMediaUrl(kindTag, path.basename(p)),
            durationSec
        };
    }

    // dfpwm fallback only inside audio/music too
    const pd = resolveAudioPathWithFuzzy(audioMusicDir, base, '.dfpwm');
    if (pd) {
        const buffer = fs.readFileSync(pd);
        return { buffer, audioFormat: 'dfpwm', durationSec: buffer.length / 6000 };
    }

    throw new Error(`Music track not found in audio/music/: ${base} (upload .wav files to audio/music/ directory)`);
}

function cancelStationAudioTask(task) {
    if (!task) return;
    if (task.cancelToken) task.cancelToken.cancelled = true;
    if (typeof task.onCancel === 'function') {
        try { task.onCancel(); } catch {}
    }
    if (task.endTimer) {
        try { clearTimeout(task.endTimer); } catch {}
        task.endTimer = null;
    }
}

function stopStationMusic(stationName, fallbackWs) {
    const cleanStation = String(stationName || '').trim();
    const q = getStationAudioQueue(cleanStation);

    q.queue = q.queue.filter(t => t?.source !== 'music');

    if (q.current && q.current.source === 'music') {
        cancelStationAudioTask(q.current);
    }
    sendAudioControl(cleanStation, { type: 'audio_stop', scope: 'music', mode: 'current', reason: 'music_stop' }, fallbackWs);
}

function getStationAudioQueue(stationName) {
    const st = getStationData(stationName);
    const key = st ? st.name : String(stationName || '').trim();

    if (!stationAudioQueues.has(key)) {
        stationAudioQueues.set(key, {
            processing: false,
            current: null,
            queue: []
        });
    }
    return stationAudioQueues.get(key);
}

function enqueueStationAudioTask(stationName, fallbackWs, task) {
    const cleanStation = String(stationName || '').trim();
    const q = getStationAudioQueue(cleanStation);
    const newP = Number(task.priority || 0);
    const cur = q.current;

    if (task.interruptMode === 'all') {
        cancelStationAudioTask(cur);
        q.queue.length = 0;
        sendAudioControl(cleanStation, { type: 'audio_stop', mode: 'all', reason: 'emergency' }, fallbackWs);
    } else if (cur) {
        const curP = Number(cur.priority || 0);
        if (newP > curP) {
            cancelStationAudioTask(cur);
            sendAudioControl(cleanStation, { type: 'audio_stop', mode: 'current', flushBelow: newP, reason: 'preempt' }, fallbackWs);
            if (cur.requeueOnPreempt) {
                const replay = { ...cur, cancelToken: null };
                replay.audioId = `${String(replay.audioId || '')}-replay-${Date.now()}`;
                insertTaskByPriority(q.queue, replay);
            }
        }
    }

    insertTaskByPriority(q.queue, task);
    processStationAudioQueue(cleanStation, fallbackWs).catch(() => {});
}

async function processStationAudioQueue(stationName, fallbackWs) {
    const cleanStation = String(stationName || '').trim();
    const q = getStationAudioQueue(cleanStation);
    if (q.processing) return;
    q.processing = true;
    try {
        while (q.queue.length > 0) {
            const task = q.queue.shift();
            task.cancelToken = { cancelled: false };
            q.current = task;

            try {
                const result = task.audioFormat === 'wav-stream-live'
                    ? await sendLiveWavChunksToStation(cleanStation, fallbackWs, task)
                    : await sendAudioBufferToStation(cleanStation, fallbackWs, task);
                if (task.onDone) task.onDone({ ...result, stationName: cleanStation });
            } catch (e) {
                if (task.onDone) task.onDone({ cancelled: true, error: e?.message || String(e), stationName: cleanStation });
            } finally {
                q.current = null;
            }
        }
    } finally {
        q.processing = false;
    }
}

// 清除所有 source=cc 的节点；若某站清除后无任何节点，删除整条车站记录。返回删除的节点数。
function purgeCcNodes() {
    let removed = 0;
    for (const key of Object.keys(stations)) {
        const st = stations[key];
        if (!st || !Array.isArray(st.nodes)) continue;
        const before = st.nodes.length;
        st.nodes = st.nodes.filter(n => n && n.source !== 'cc');
        removed += (before - st.nodes.length);
        if (st.nodes.length === 0) {
            delete stations[key];
        } else {
            normalizeStationRecord(st);
        }
    }
    refreshStationIndex();
    return removed;
}

function loadData() {
    if (fs.existsSync(DATA_FILE)) {
        try {
            const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
            if (data.stations && typeof data.stations === 'object') {
                const raw = data.stations;
                const newStations = {};
                for (const key of Object.keys(raw)) {
                    const old = raw[key];
                    if (!old) continue;
                    const name = String(old.name || key).trim();
                    newStations[name] = {
                        name,
                        code: String(old.code || ''),
                        platform: String(old.platform || getPlatformNumberFromName(name)),
                        version: String(old.version || ''),
                        lastSeen: Number(old.lastSeen || Date.now()),
                        upcomingCount: Number(old.upcomingCount || 0),
                        upcomingTrains: Array.isArray(old.upcomingTrains) ? old.upcomingTrains : [],
                        currentTrain: old.currentTrain || null,
                        nodes: Array.isArray(old.nodes) ? old.nodes.map(n => ({
                            ...n,
                            ws: null,
                            nodeId: n.nodeId || generateNodeId(),
                            wsId: n.wsId || '',
                            connectedAt: Number(n.connectedAt || 0),
                            lastSeen: Number(n.lastSeen || 0)
                        })) : []
                    };
                    normalizeStationRecord(newStations[name]);
                }
                stations = newStations;
            }
            refreshStationIndex();
            // CC 通道已完全停用：从内存与磁盘中清除所有 source=cc 的节点，无模组节点的整条车站一并删除
            const removed = purgeCcNodes();
            if (removed > 0) {
                log('INFO', `已清除 ${removed} 个失效的 CC 车站节点（CC 通道已停用）`);
                saveData();
            }
            log('INFO', 'Data loaded from disk');
        } catch (e) {
            log('ERROR', `Failed to load data: ${e.message}`);
        }
    }
}

function saveData() {
    try {
        const stationsToSave = {};
        for (const key in stations) {
            const st = stations[key];
            if (!st) continue;
            const strippedNodes = Array.isArray(st.nodes)
                ? st.nodes.map(n => {
                    const { ws: _w, ...rest } = n;
                    return rest;
                })
                : [];
            stationsToSave[key] = {
                name: st.name,
                code: st.code || '',
                platform: st.platform || '',
                version: st.version || '',
                lastSeen: st.lastSeen || 0,
                upcomingCount: Number(st.upcomingCount) || 0,
                upcomingTrains: Array.isArray(st.upcomingTrains) ? st.upcomingTrains : [],
                currentTrain: st.currentTrain || null,
                nodes: strippedNodes
            };
        }

        const data = {
            stations: stationsToSave
        };
        fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
    } catch (e) {
        log('ERROR', `Failed to save data: ${e.message}`);
    }
}


function resolveManagedPath(inputPath) {
    const normalized = String(inputPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!normalized) return null;

    if (normalized === 'list.txt' || normalized === 'uploads/list.txt') {
        return { logicalPath: 'list.txt', fullPath: listFilePath };
    }

    if (normalized === 'StaNam.txt' || normalized === 'stationnam.txt' || normalized === 'uploads/StaNam.txt') {
        return { logicalPath: 'StaNam.txt', fullPath: NAME_MAP_FILES.stations, kind: 'stations' };
    }

    if (normalized === 'LineNam.txt' || normalized === 'linenam.txt' || normalized === 'uploads/LineNam.txt') {
        return { logicalPath: 'LineNam.txt', fullPath: NAME_MAP_FILES.lines, kind: 'lines' };
    }

    if (
        normalized === 'Audio/beep/line.txt' ||
        normalized === 'uploads/audio/beep/line.txt' ||
        normalized === 'Audio/general/line.txt' ||
        normalized === 'uploads/audio/general/line.txt'
    ) {
        const fullPath = fs.existsSync(path.join(audioBeepDir, 'line.txt'))
            ? path.join(audioBeepDir, 'line.txt')
            : path.join(audioGeneralLegacyDir, 'line.txt');
        return { logicalPath: 'Audio/beep/line.txt', fullPath };
    }

    const prefixes = [
        { prefix: 'Audio/music/', baseDir: audioMusicDir, logicalPrefix: 'Audio/music/' },
        { prefix: 'Audio/voice/', baseDir: audioVoiceDir, logicalPrefix: 'Audio/voice/' },
        { prefix: 'Audio/beep/', baseDir: audioBeepDir, logicalPrefix: 'Audio/beep/' },
        { prefix: 'Audio/general/', baseDir: audioGeneralLegacyDir, logicalPrefix: 'Audio/beep/' },
        { prefix: 'uploads/audio/music/', baseDir: audioMusicDir, logicalPrefix: 'Audio/music/' },
        { prefix: 'uploads/audio/voice/', baseDir: audioVoiceDir, logicalPrefix: 'Audio/voice/' },
        { prefix: 'uploads/audio/beep/', baseDir: audioBeepDir, logicalPrefix: 'Audio/beep/' },
        { prefix: 'uploads/audio/general/', baseDir: audioGeneralLegacyDir, logicalPrefix: 'Audio/beep/' },
        { prefix: 'Audio/line/', baseDir: audioLineDir, logicalPrefix: 'Audio/line/' },
        { prefix: 'uploads/audio/line/', baseDir: audioLineDir, logicalPrefix: 'Audio/line/' },
        { prefix: 'Audio/station/', baseDir: audioStationDir, logicalPrefix: 'Audio/station/' },
        { prefix: 'uploads/audio/station/', baseDir: audioStationDir, logicalPrefix: 'Audio/station/' },
        { prefix: 'Audio/Train/', baseDir: audioTrainDir, logicalPrefix: 'Audio/Train/' },
        { prefix: 'uploads/audio/Train/', baseDir: audioTrainDir, logicalPrefix: 'Audio/Train/' },
        { prefix: 'Audio/presets/', baseDir: audioPresetsDir, logicalPrefix: 'Audio/presets/' },
        { prefix: 'uploads/audio/presets/', baseDir: audioPresetsDir, logicalPrefix: 'Audio/presets/' }
    ];

    for (const entry of prefixes) {
        if (!normalized.startsWith(entry.prefix)) continue;
        let relativeName = normalized.slice(entry.prefix.length).trim();
        if (!relativeName) return null;
        relativeName = relativeName.replace(/\.\./g, '');
        if (!relativeName) return null;
        return {
            logicalPath: `${entry.logicalPrefix}${relativeName}`,
            fullPath: path.join(entry.baseDir, ...relativeName.split('/'))
        };
    }

    return null;
}

function scanDirFiles(baseDir, logicalPrefix, fileType, files, seenNames) {
    if (!fs.existsSync(baseDir)) return;
    const all = listAllFilesRecursive(baseDir, []);
    for (const fullPath of all) {
        let relative = path.relative(baseDir, fullPath).replace(/\\/g, '/');
        const name = path.basename(relative);
        if (name.endsWith('.dfpwm')) {
            const wavName = name.replace(/\.dfpwm$/, '.wav');
            const wavRelative = relative.replace(/\.dfpwm$/, '.wav');
            if (fs.existsSync(path.join(baseDir, ...wavRelative.split('/')))) continue;
        }
        if (seenNames) {
            if (seenNames.has(relative)) continue;
            seenNames.add(relative);
        }
        const stats = fs.statSync(fullPath);
        files.push({
            name: relative,
            path: `${logicalPrefix}${relative}`,
            type: fileType,
            size: stats.size,
            mtime: stats.mtimeMs
        });
    }
}

function getManagedFiles() {
    const files = [];

    if (fs.existsSync(listFilePath)) {
        const stats = fs.statSync(listFilePath);
        files.push({
            name: 'list.txt',
            path: 'list.txt',
            type: 'config',
            size: stats.size,
            mtime: stats.mtimeMs
        });
    }

    // 车站 / 线路名称映射文件，纳入文件管理器后可在线编辑并在保存时自动转标准格式
    for (const [logicalName, fullPath] of [
        ['StaNam.txt', NAME_MAP_FILES.stations],
        ['LineNam.txt', NAME_MAP_FILES.lines]
    ]) {
        if (!fs.existsSync(fullPath)) continue;
        const stats = fs.statSync(fullPath);
        files.push({
            name: logicalName,
            path: logicalName,
            type: 'config',
            size: stats.size,
            mtime: stats.mtimeMs
        });
    }

    scanDirFiles(audioMusicDir, 'Audio/music/', 'music', files);
    scanDirFiles(audioVoiceDir, 'Audio/voice/', 'voice', files);
    scanDirFiles(audioLineDir, 'Audio/line/', 'line', files);
    scanDirFiles(audioStationDir, 'Audio/station/', 'station', files);
    scanDirFiles(audioTrainDir, 'Audio/Train/', 'train', files);
    scanDirFiles(audioPresetsDir, 'Audio/presets/', 'presets', files);

    const beepSeen = new Set();
    for (const dir of getBeepAudioDirs()) {
        if (!fs.existsSync(dir)) continue;
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (!entry.isFile()) continue;
            const name = entry.name;
            if (beepSeen.has(name)) continue;
            beepSeen.add(name);
            if (name.endsWith('.dfpwm')) {
                const wavName = name.replace(/\.dfpwm$/, '.wav');
                if (beepSeen.has(wavName) || fs.existsSync(path.join(dir, wavName))) continue;
            }
            const filePath = path.join(dir, name);
            const stats = fs.statSync(filePath);
            files.push({
                name: name,
                path: `Audio/beep/${name}`,
                type: name === 'line.txt' ? 'config' : 'beep',
                size: stats.size,
                mtime: stats.mtimeMs
            });
        }
    }

    return files;
}

// ===== Mod 对接：音频清单 / 下载辅助 =====
const modFileHashCache = new Map(); // cacheKey -> md5，避免每次请求重算大文件哈希

function computeFileHashCached(fullPath, stats) {
    const cacheKey = `${fullPath}|${stats.size}|${Math.round(stats.mtimeMs)}`;
    const cached = modFileHashCache.get(cacheKey);
    if (cached !== undefined) return cached;
    let hash = '';
    try {
        hash = crypto.createHash('md5').update(fs.readFileSync(fullPath)).digest('hex');
    } catch (e) {
        hash = '';
    }
    if (modFileHashCache.size > 5000) modFileHashCache.clear();
    modFileHashCache.set(cacheKey, hash);
    return hash;
}

function buildManagedFileDownloadUrl(file) {
    const rel = String(file.name || '').split('/').map(encodeURIComponent).join('/');
    switch (file.type) {
        case 'music': return `/media/audio/music/${rel}`;
        case 'voice': return `/media/audio/voice/${rel}`;
        case 'line': return `/media/audio/line/${rel}`;
        case 'station': return `/media/audio/station/${rel}`;
        case 'train': return `/media/audio/Train/${rel}`;
        case 'presets': return `/media/audio/presets/${rel}`;
        case 'beep': return `/media/audio/beep/${rel}`;
        case 'config':
            if (file.name === 'list.txt') return '/list.txt';
            if (file.name === 'line.txt') return '/media/audio/beep/line.txt';
            return null;
        default: return null;
    }
}

// 拼接模组对接 API 的绝对地址；未配置域名时返回原相对路径
function buildModAudioApiUrl(relativeUrl) {
    const base = String(STABROADCAST_AUDIO_API_BASE || '').replace(/\/+$/g, '');
    if (!base) return relativeUrl;
    return `${base}${relativeUrl}`;
}

function buildModAudioEntry(file, includeHash) {
    const resolved = resolveManagedPath(file.path);
    const fullPath = resolved ? resolved.fullPath : null;
    let size = file.size;
    let mtime = file.mtime;
    let hash = '';
    if (fullPath && fs.existsSync(fullPath)) {
        const stats = fs.statSync(fullPath);
        size = stats.size;
        mtime = stats.mtimeMs;
        if (includeHash) hash = computeFileHashCached(fullPath, stats);
    }
    const relativeUrl = buildManagedFileDownloadUrl(file);
    const entry = {
        token: String(file.name || '').replace(/\.[^.]+$/, ''),
        name: file.name,
        category: file.type,
        path: file.path,
        size,
        mtime,
        hash,
        url: relativeUrl ? buildModAudioApiUrl(relativeUrl) : null
    };
    if (file.type === 'train') {
        const trainName = entry.token.replace(/^(ch|ja)-/i, '');
        entry.trainNo = trainName;
        entry.trainName = trainName;
    }
    return entry;
}

function computeAudioLibraryVersion(files) {
    const h = crypto.createHash('md5');
    for (const f of files) {
        h.update(`${f.path}|${f.size}|${Math.round(f.mtime)}\n`);
    }
    return h.digest('hex').slice(0, 16);
}


function log(type, message) {
    const timestamp = new Date().toISOString();
    const logEntry = `[${timestamp}] [${type}] ${message}`;
    console.log(logEntry);
    stationLogs.unshift(logEntry);
    if (stationLogs.length > 100) stationLogs.pop();
    
    // Broadcast logs to web console
    broadcastToConsole({ type: 'log', data: logEntry });
}

function normalizeName(value) {
    return String(value || '').trim();
}

// ===== 车站 / 线路名称映射（StaNam.txt / LineNam.txt）=====
// 文件每行：CODE==中文名==英文名
// 同时兼容直接粘贴的 CODE<Tab>中文<Tab>英文、CODE,中文,英文、CODE==中文|英文 等格式。
function splitNamePair(value) {
    const text = String(value || '').trim();
    if (!text) return ['', ''];
    if (text.includes('|')) {
        const parts = text.split('|').map(s => s.trim());
        return [parts[0] || '', parts.slice(1).join('|').trim()];
    }
    if (text.includes(',')) {
        const parts = text.split(',');
        return [parts[0].trim(), parts.slice(1).join(',').trim()];
    }
    if (text.includes('\t')) {
        const parts = text.split(/\t+/);
        return [parts[0].trim(), parts.slice(1).join(' ').trim()];
    }
    const m = text.match(/^(.+?)\s{2,}(.+)$/);
    if (m) return [m[1].trim(), m[2].trim()];
    return [text, ''];
}

function parseNameMapLine(line) {
    const raw = String(line || '').trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('//')) return null;

    let code = '';
    let zh = '';
    let en = '';

    if (raw.includes('==')) {
        const parts = raw.split('==').map(s => s.trim());
        code = parts.shift() || '';
        if (parts.length >= 2) {
            zh = parts[0];
            en = parts.slice(1).join('==').trim();
        } else if (parts.length === 1) {
            const pair = splitNamePair(parts[0]);
            zh = pair[0];
            en = pair[1];
        }
    } else if (raw.includes('\t')) {
        const parts = raw.split(/\t+/).map(s => s.trim());
        code = parts[0] || '';
        zh = parts[1] || '';
        en = parts.slice(2).join(' ').trim();
    } else if (raw.includes(',')) {
        const parts = raw.split(',').map(s => s.trim());
        code = parts[0] || '';
        zh = parts[1] || '';
        en = parts.slice(2).join(',').trim();
    } else {
        const m = raw.match(/^(\S+)\s{2,}(.+)$/);
        if (!m) return null;
        code = m[1];
        const pair = splitNamePair(m[2]);
        zh = pair[0];
        en = pair[1];
    }

    code = String(code || '').trim();
    if (!code) return null;
    return { code, zh: String(zh || '').trim(), en: String(en || '').trim() };
}

function parseNameMapContent(content) {
    const entries = [];
    const headerLines = [];
    let seenEntry = false;

    for (const rawLine of String(content || '').split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('#') || line.startsWith('//')) {
            if (!seenEntry) headerLines.push(line);
            continue;
        }
        const entry = parseNameMapLine(line);
        if (!entry) continue;
        seenEntry = true;
        entries.push(entry);
    }

    return { headerLines, entries };
}

function formatNameMapContent(headerLines, entries) {
    const lines = [];
    for (const header of Array.isArray(headerLines) ? headerLines : []) {
        const text = String(header || '').trim();
        if (text) lines.push(text);
    }
    for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry || !entry.code) continue;
        lines.push(`${entry.code}==${entry.zh || ''}==${entry.en || ''}`);
    }
    return lines.length ? lines.join('\n') + '\n' : '';
}

function normalizeNameMapContent(content) {
    const { headerLines, entries } = parseNameMapContent(content);
    return formatNameMapContent(headerLines, entries);
}

function normalizeNameMapKey(code) {
    return String(code || '').trim().toUpperCase();
}

const NAME_MAP_DEFAULT_CONTENT = {
    stations: [
        '# 车站名称映射（StaNam.txt）',
        '# 标准格式：车站编号==中文名==英文名',
        '# 也可直接粘贴下面任一格式，保存时会自动转换为标准格式：',
        '#   01-01\t千叶\tChiba',
        '#   01-01,千叶,Chiba',
        '#   01-01==千叶|Chiba',
        '# 以 # 或 // 开头的行会被忽略。'
    ].join('\n') + '\n',
    lines: [
        '# 线路名称映射（LineNam.txt）',
        '# 标准格式：线路编号==中文名==英文名',
        '# 也可直接粘贴下面任一格式，保存时会自动转换为标准格式：',
        '#   CE\t中央线\tChuo Line',
        '#   CE,中央线,Chuo Line',
        '#   CE==中央线|Chuo Line',
        '# 以 # 或 // 开头的行会被忽略。'
    ].join('\n') + '\n'
};

/** 首次启动时自动创建名称映射文件，确保文件管理器 Configuration 中可见。 */
function ensureNameMapFiles() {
    for (const kind of Object.keys(NAME_MAP_FILES)) {
        const filePath = NAME_MAP_FILES[kind];
        if (fs.existsSync(filePath)) continue;
        try {
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(filePath, NAME_MAP_DEFAULT_CONTENT[kind] || '', 'utf8');
            log('INFO', `Created name map file: ${path.basename(filePath)}`);
        } catch (e) {
            log('WARN', `Failed to create name map file ${path.basename(filePath)}: ${e.message}`);
        }
    }
}

function loadNameMaps() {
    for (const kind of Object.keys(NAME_MAP_FILES)) {
        const map = new Map();
        let version = '';
        const filePath = NAME_MAP_FILES[kind];
        if (fs.existsSync(filePath)) {
            try {
                const content = fs.readFileSync(filePath, 'utf8');
                version = crypto.createHash('md5').update(content).digest('hex').slice(0, 16);
                for (const entry of parseNameMapContent(content).entries) {
                    map.set(normalizeNameMapKey(entry.code), entry);
                }
            } catch (e) {
                log('ERROR', `Failed to load name map ${path.basename(filePath)}: ${e.message}`);
            }
        }
        nameMaps[kind] = map;
        nameMapVersions[kind] = version;
    }
}

function lookupNameEntry(kind, code) {
    const map = nameMaps[kind];
    if (!map) return null;
    const key = normalizeNameMapKey(code);
    return key ? (map.get(key) || null) : null;
}

/** 监听名称映射文件的外部保存（例如直接改文件 / FTP 上传），自动重载。 */
function watchNameMapFiles() {
    try {
        let timer = null;
        fs.watch(appRootDir, { persistent: false }, (eventType, filename) => {
            const name = String(filename || '').toLowerCase();
            if (name !== 'stanam.txt' && name !== 'linenam.txt') return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                loadNameMaps();
                log('INFO', 'Name map files reloaded');
            }, 300);
        });
    } catch (e) {
        log('WARN', `Failed to watch name map files: ${e.message}`);
    }
}

function getNameMapPayload(kind) {
    const result = {};
    for (const entry of nameMaps[kind].values()) {
        result[entry.code] = { code: entry.code, zh: entry.zh || '', en: entry.en || '' };
    }
    return result;
}

function getStationCodeFromName(name) {
    if (!name) return null;

    // 1. Try to find ID in parentheses or brackets (e.g. "Station (01-01/01-02)")
    const parenMatch = name.match(/[\(\[]([a-zA-Z0-9\-\/]+)[\)\]]/);
    if (parenMatch) return parenMatch[1].split('/')[0].replace('_', '-').trim().toLowerCase();

    // 2. Try extraction from anywhere in string (e.g. "01-01" or "01_01")
    const m = name.match(/([a-zA-Z0-9]+[-_][a-zA-Z0-9]+)/);
    if (m) return m[1].replace('_', '-').toLowerCase(); 

    // 3. Fallback to first part of name if it looks like a code or a name
    const parts = name.split(/[\s?]+/);
    const firstPart = parts[0];
    
    // Ignore common generic parts
    if (firstPart === 'Station' || firstPart === 'Platform' || firstPart === 'Track') {
        if (parts[1]) return parts[1].toLowerCase();
    }
    
    if (firstPart && firstPart.length > 0) {
        const code = firstPart.replace('_', '-').toLowerCase();
        // log('DEBUG', `Extracted code "${code}" from "${name}"`);
        return code;
    }

    return null;
}

function getPlatformNumberFromName(name) {
    if (!name) return "1";
    // 1. Try "Platform X" or "Track X" (case insensitive)
    const m1 = name.match(/(?:platform|track)\s*([0-9]+[a-zA-Z]?)/i);
    if (m1) return m1[1];
    
    // 2. Fallback to digits at the end
    const m2 = name.match(/([0-9]+[a-zA-Z]?)$/);
    return m2 ? m2[1] : "1";
}

function normalizeStationCode(code) {
    const value = String(code || '').trim().replace(/_/g, '-').toLowerCase();
    return value || null;
}

function normalizeStationPlatform(platform) {
    const value = String(platform || '').trim().toLowerCase();
    return value || '1';
}

function normalizeStationRecord(station) {
    if (!station || !station.name) return;
    station.platform = normalizeStationPlatform(station.platform || getPlatformNumberFromName(station.name));
    station.code = normalizeStationCode(station.code || getStationCodeFromName(station.name)) || station.code || '';
    if (station.lastScheduleSyncedAt === undefined) station.lastScheduleSyncedAt = 0;
}

function refreshStationIndex() {
    for (const station of Object.values(stations)) {
        normalizeStationRecord(station);
    }
}


function listAllFilesRecursive(dir, extensions) {
    if (!fs.existsSync(dir)) return [];
    const results = [];
    function walk(currentDir) {
        let entries;
        try {
            entries = fs.readdirSync(currentDir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const fullPath = path.join(currentDir, entry.name);
            if (entry.isDirectory()) {
                walk(fullPath);
            } else if (entry.isFile()) {
                if (!extensions || extensions.length === 0) {
                    results.push(fullPath);
                } else {
                    const ext = path.extname(entry.name).toLowerCase();
                    if (extensions.includes(ext)) {
                        results.push(fullPath);
                    }
                }
            }
        }
    }
    walk(dir);
    return results;
}

function findFileCaseInsensitive(dir, filename) {
    if (!fs.existsSync(dir)) return null;
    const lowerFilename = filename.toLowerCase();
    const ext = path.extname(lowerFilename);
    const baseWithoutExt = lowerFilename.slice(0, lowerFilename.length - ext.length);
    const suffixMatchPattern = '/' + baseWithoutExt + ext;
    const suffixMatchPattern2 = '\\' + baseWithoutExt + ext;

    try {
        const files = fs.readdirSync(dir);
        const directMatch = files.find(f => f.toLowerCase() === lowerFilename);
        if (directMatch) {
            return path.join(dir, directMatch);
        }
    } catch {}

    const allFiles = listAllFilesRecursive(dir, [ext]);
    for (const fullPath of allFiles) {
        const normalized = fullPath.toLowerCase();
        if (normalized.endsWith(suffixMatchPattern) || normalized.endsWith(suffixMatchPattern2)) {
            return fullPath;
        }
    }
    return null;
}


// WebSocket handling
wss.on('connection', (ws, req) => {
    const ip = req.socket.remoteAddress;
    

    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message);
            handleMessage(ws, data);
        } catch (e) {
            log('ERROR', `Failed to parse message: ${e.message}`);
        }
    });

    ws.on('close', () => {
        removeStationWs(ws);
    });
});

function handleMessage(ws, data) {
    if (data.type === 'console_connect') {
        ws.isConsole = true;
        ws.send(JSON.stringify({
            type: 'init_state',
            stations: getMergedStationList(),
            logs: stationLogs
        }));
        return;
    }

    // 车站数据唯一来源为模组（HTTP 上报），CC 通道已完全停用，
    // 来自 CC 的所有消息（station_register / heartbeat / station_schedule_sync / train_* 等）一律静默丢弃
}


function getBaseName(name) {
    if (!name) return "";
    return String(name).toLowerCase()
        .replace(/^[\d\w]+[-_][\d\w]+\s+/, '') // Strip leading code "01-01 "
        .replace(/\s*platform\s*[\d\w]+/gi, '')
        .replace(/\s*track\s*[\d\w]+/gi, '')
        .replace(/\s*站台\s*[\d\w]+/gi, '')
        .replace(/\s*股道\s*[\d\w]+/gi, '')
        .replace(/@/g, ' ')
        .replace(/\s*(station|站|tread|track)$/gi, '')
        .replace(/[\(\[].*?[\)\]]/g, ' ')
        .replace(/\s+\d+$/g, '')
        .replace(/[^\w\s\u4e00-\u9fa5]/g, ' ') 
        .replace(/\s+/g, ' ')
        .trim();
}

function isFuzzyMatch(str, pattern) {
    if (!str || !pattern) return false;
    const s = String(str).toLowerCase().trim();
    const p = String(pattern).toLowerCase().trim();

    if (s === p) return true;

    // 1. Wildcard match
    if (p.includes('*')) {
        const regex = new RegExp('^' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*') + '$', 'i');
        if (regex.test(s)) return true;
    }

    // 2. Base name comparison
    const b1 = getBaseName(s);
    const b2 = getBaseName(p);
    if (b1 && b2 && b1 === b2) return true;
    
    // 3. Substring match of base names (if one is long enough)
    if (b1 && b2) {
        if (b1.length >= 4 && b2.length >= 4) {
            if (b1.includes(b2) || b2.includes(b1)) return true;
        }
    }

    // 4. Stripped comparison
    const s1 = s.replace(/[\s\-\._\(\)\[\]]/g, '');
    const s2 = p.replace(/[\s\-\._\(\)\[\]]/g, '');
    if (s1 && s2 && s1 === s2) return true;

    // 5. Station code comparison
    const c1 = getStationCodeFromName(s);
    const c2 = getStationCodeFromName(p);
    if (c1 && c2 && c1 === c2) {
        // Only trust code match if it looks like a real code (contains numbers or is very short)
        const isRealCode = (str) => /[\d]/.test(str) || str.length <= 4;
        if (isRealCode(c1)) return true;
        
        // If it's a long name-based code, also require base name similarity
        if (b1 && b2 && (b1.includes(b2) || b2.includes(b1))) return true;
    }

    return false;
}

function findStationByFlexibleName(targetName) {
    if (!targetName) return null;

    // 1. Try exact match
    if (stations[targetName]) return stations[targetName];

    // 2. Search through registered stations using fuzzy match
    for (const [regName, data] of Object.entries(stations)) {
        if (isFuzzyMatch(regName, targetName)) {
            // log('DEBUG', `[Station-Search] Matched "${targetName}" to registered "${regName}"`);
            return data;
        }
    }
    
    // Log available stations for debugging
    const available = Object.keys(stations).map(k => `"${k}" (base: "${getBaseName(k)}")`).join(', ');
    log('DEBUG', `[Station-Search] Could not find match for "${targetName}" (base: "${getBaseName(targetName)}"). Available: [${available}]`);
    return null;
}


function broadcastToConsole(msg) {
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN && client.isConsole) {
            client.send(JSON.stringify(msg));
        }
    });
}

function broadcastUpdate() {
    const list = getMergedStationList().sort((a, b) => a.name.localeCompare(b.name));

    const state = {
        type: 'state_update',
        stations: list
    };
    broadcastToConsole(state);
}

// 模组节点没有 ws 断线事件，需按 TTL 周期性检测在线状态变化，变化时推送前端刷新
let lastModOnlineSignature = null;
function computeModOnlineSignature() {
    const parts = [];
    for (const name of Object.keys(stations)) {
        const st = stations[name];
        if (!st || !Array.isArray(st.nodes)) continue;
        for (const n of st.nodes) {
            if (n.source !== 'mod') continue;
            parts.push(`${name}#${n.nodeId || n.wsId || ''}=${isNodeOnline(n) ? 1 : 0}`);
        }
    }
    parts.sort();
    return parts.join('|');
}
function sweepModNodePresence() {
    const sig = computeModOnlineSignature();
    if (lastModOnlineSignature === null) {
        lastModOnlineSignature = sig;
        return;
    }
    if (sig !== lastModOnlineSignature) {
        lastModOnlineSignature = sig;
        broadcastUpdate();
    }
}



// Routes for direct API access if needed
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

function convertToDfpwm(filePath) {
    try {
        if (!filePath.toLowerCase().endsWith('.wav')) return;
        
        const rawPath = filePath.replace(/\.wav$/i, '.raw');
        const dfpwmPath = filePath.replace(/\.wav$/i, '.dfpwm');
        
        // Convert to raw signed 8-bit 48kHz mono using FFmpeg
        // -y: overwrite output
        // -v quiet: suppress output
        // -f s8: signed 8-bit pcm
        // -ac 1: mono
        // -ar 48000: 48kHz
        execSync(`ffmpeg -y -v quiet -i "${filePath}" -f s8 -acodec pcm_s8 -ac 1 -ar 48000 "${rawPath}"`);
        
        if (fs.existsSync(rawPath)) {
            const buffer = fs.readFileSync(rawPath);
            
            // dfpwm.Encoder.encode requires a Buffer in Node.js
            const encoder = new dfpwm.Encoder();
            
            // We need to pass the raw buffer to the encoder. The buffer already contains 8-bit PCM data.
            // Some versions of dfpwm throw "Argument #1 must be a Buffer" if it's an Array or TypedArray.
            const encoded = encoder.encode(buffer);
            
            fs.writeFileSync(dfpwmPath, encoded);
            fs.unlinkSync(rawPath); // Clean up temp file
            
            log('SUCCESS', `Converted ${path.basename(filePath)} to DFPWM (FFmpeg)`);
        } else {
            log('ERROR', `FFmpeg failed to generate raw file for ${path.basename(filePath)}`);
        }
        
    } catch (e) {
        log('ERROR', `DFPWM conversion failed for ${path.basename(filePath)}: ${e.message}`);
    }
}

// Routes

app.post('/api/save-data', (req, res) => {
    saveData();
    log('INFO', 'Manual data save triggered');
    res.json({ success: true });
});

app.post('/api/upload/list', upload.single('listFile'), (req, res) => {
    log('SUCCESS', 'Updated list.txt');
    res.json({ success: true, message: 'list.txt updated' });
});

app.post('/api/upload/general-audio', upload.array('generalAudioFiles'), (req, res) => {
    const files = req.files || [];
    log('SUCCESS', `Uploaded ${files.length} beep audio files`);
    res.json({ success: true, message: `${files.length} beep audio files uploaded` });
});

app.post('/api/upload/music-audio', upload.array('musicAudioFiles'), (req, res) => {
    const files = req.files || [];
    log('SUCCESS', `Uploaded ${files.length} music audio files`);
    res.json({ success: true, message: `${files.length} music audio files uploaded` });
});

app.post('/api/upload/voice-audio', upload.array('voiceAudioFiles'), (req, res) => {
    const files = req.files || [];
    log('SUCCESS', `Uploaded ${files.length} voice audio files`);
    res.json({ success: true, message: `${files.length} voice audio files uploaded` });
});

app.post('/api/upload/line-audio', upload.array('lineAudioFiles'), (req, res) => {
    const files = req.files || [];
    log('SUCCESS', `Uploaded ${files.length} line audio files`);
    res.json({ success: true, message: `${files.length} line audio files uploaded` });
});

app.post('/api/upload/station-audio', upload.array('stationAudioFiles'), (req, res) => {
    const files = req.files || [];
    log('SUCCESS', `Uploaded ${files.length} station audio files`);
    res.json({ success: true, message: `${files.length} station audio files uploaded` });
});

app.post('/api/upload/presets-audio', upload.array('presetsAudioFiles'), (req, res) => {
    const files = req.files || [];
    log('SUCCESS', `Uploaded ${files.length} presets audio files`);
    res.json({ success: true, message: `${files.length} presets audio files uploaded` });
});

app.post('/api/upload/train-audio', upload.array('trainAudioFiles'), (req, res) => {
    const files = req.files || [];
    log('SUCCESS', `Uploaded ${files.length} train audio files`);
    res.json({ success: true, message: `${files.length} train audio files uploaded` });
});

app.get('/api/files', (req, res) => {
    res.json({ files: getManagedFiles() });
});

// ===== UI 配置：供前台页面读取音色 / 模型等（避免写死在前端，由部署方通过环境变量配置）=====
app.get('/api/ui-config', (req, res) => {
    res.json({
        success: true,
        ttsModel: DEFAULT_TTS_MODEL,
        zhReferenceId: DEFAULT_ZH_REFERENCE_ID,
        jaReferenceId: DEFAULT_JA_REFERENCE_ID
    });
});

// ===== Mod 对接 API：音频库清单（清单 + 增量同步）=====
// GET /api/mod/audio-index[?category=voice&hash=0&version=<上次的 version>]
// 返回整个音频库的清单（token/路径/大小/时间/哈希/下载地址）与库版本号。
// 模组首次全量下载，之后带上 version 或 If-None-Match 比对，未变化则返回 {unchanged:true}，
// 否则按 hash 差异只下载变化的文件，实际字节走清单里的 url（复用 /media/audio/* 路由）。
app.get('/api/mod/audio-index', (req, res) => {
    const category = String(req.query.category || '').trim();
    const includeHash = String(req.query.hash === undefined ? '1' : req.query.hash) !== '0';

    const allFiles = getManagedFiles();
    const version = computeAudioLibraryVersion(allFiles);

    const sourceUrl = String(STABROADCAST_AUDIO_API_BASE || '').replace(/\/+$/g, '');

    const clientVersion = String(req.headers['if-none-match'] || req.query.version || '')
        .replace(/"/g, '')
        .trim();
    res.set('ETag', `"${version}"`);
    if (clientVersion && clientVersion === version) {
        return res.json({
            success: true,
            unchanged: true,
            version,
            sourceUrl,
            notice: '无需更新',
            categorizedTokens: {}
        });
    }

    const files = [];
    const categorizedTokens = { voice: [], beep: [], station: [], train: [], music: [], presets: [] };
    for (const f of allFiles) {
        if (category && f.type !== category) continue;
        const entry = buildModAudioEntry(f, includeHash);
        if (!entry.url) continue;
        files.push(entry);
        if (entry.token) {
            if (!Array.isArray(categorizedTokens[entry.category])) categorizedTokens[entry.category] = [];
            categorizedTokens[entry.category].push(entry.token);
        }
    }

    res.json({
        success: true,
        unchanged: false,
        version,
        sourceUrl,
        notice: '音频清单同步成功',
        categorizedTokens,
        generatedAt: Date.now(),
        baseUrl: sourceUrl,
        basePath: '/media/audio',
        count: files.length,
        totalBytes: files.reduce((sum, f) => sum + (f.size || 0), 0),
        files
    });
});

// ===== 车站 / 线路名称映射 API =====
// GET /api/names — 服务端网页查询
app.get('/api/names', (req, res) => {
    res.json({
        success: true,
        stations: getNameMapPayload('stations'),
        lines: getNameMapPayload('lines'),
        versions: { ...nameMapVersions }
    });
});

// GET /api/mod/name-map — 模组同步车站 / 线路中英文名
app.get('/api/mod/name-map', (req, res) => {
    if (!checkModAuth(req, res)) return;
    const version = `${nameMapVersions.stations}-${nameMapVersions.lines}`;
    const clientVersion = String(req.headers['if-none-match'] || req.query.version || '')
        .replace(/"/g, '')
        .trim();
    res.set('ETag', `"${version}"`);
    if (clientVersion && clientVersion === version) {
        return res.json({ success: true, unchanged: true, version });
    }
    res.json({
        success: true,
        unchanged: false,
        version,
        stations: getNameMapPayload('stations'),
        lines: getNameMapPayload('lines')
    });
});

// ===== Mod 上行信号 API：车站注册 / 心跳 / 离线 / 广播触发事件 =====
// 模组通过 HTTP 上报，是车站数据的唯一来源；CC 通道已停用，不再受理其上报。
// 所有接口都走可选的 MOD_API_TOKEN 鉴权（header: x-mod-token 或 body.token）。
function checkModAuth(req, res) {
    if (!MOD_API_TOKEN) return true;
    const token = String(
        req.headers['x-mod-token'] ||
        req.query.token ||
        (req.body && req.body.token) ||
        ''
    ).trim();
    if (token !== MOD_API_TOKEN) {
        res.status(401).json({ success: false, message: 'invalid mod token' });
        return false;
    }
    return true;
}

// 应用一条模组车站上报（无 ws，source=mod）
function applyModStationReport(payload) {
    const stationName = String(payload?.stationName || payload?.name || '').trim();
    if (!stationName) return null;
    const existed = !!stations[stationName];
    const data = { ...(payload || {}), source: 'mod' };
    if (data.stationCode === undefined && payload?.code !== undefined) data.stationCode = payload.code;
    if (data.stationVersion === undefined && payload?.version !== undefined) data.stationVersion = payload.version;
    const result = upsertStationNode(stationName, null, data);
    if (!result) return null;
    return { st: result.st, node: result.node, wasNew: !existed };
}

// 单条上报：车站注册 + 心跳（含站码/站台/时刻表/设备状态）
app.post('/api/mod/station-report', (req, res) => {
    if (!checkModAuth(req, res)) return;
    const applied = applyModStationReport(req.body);
    if (!applied) return res.status(400).json({ success: false, message: 'stationName required' });
    const { st, node, wasNew } = applied;
    if (wasNew) {
        log('SUCCESS', `[MOD] Station registered: "${st.name}"${st.code ? ` (${st.code})` : ''} nodeId=${node.nodeId}`);
    }
    saveData();
    sendStationGroupState(st.name);
    broadcastUpdate();
    res.json({
        success: true,
        stationName: st.name,
        nodeId: node.nodeId,
        online: isNodeOnline(node),
        lastSeen: node.lastSeen
    });
});

// 批量上报：一次提交多个车站
app.post('/api/mod/station-report/batch', (req, res) => {
    if (!checkModAuth(req, res)) return;
    const list = Array.isArray(req.body?.stations) ? req.body.stations : [];
    if (!list.length) return res.status(400).json({ success: false, message: 'stations array required' });
    const results = [];
    for (const payload of list) {
        const applied = applyModStationReport(payload);
        if (!applied) {
            results.push({ stationName: String(payload?.stationName || payload?.name || ''), success: false, message: 'stationName required' });
            continue;
        }
        if (applied.wasNew) {
            log('SUCCESS', `[MOD] Station registered: "${applied.st.name}" nodeId=${applied.node.nodeId}`);
        }
        results.push({
            stationName: applied.st.name,
            nodeId: applied.node.nodeId,
            success: true,
            online: isNodeOnline(applied.node)
        });
    }
    saveData();
    for (const r of results) {
        if (r.success) sendStationGroupState(r.stationName);
    }
    broadcastUpdate();
    res.json({ success: true, count: results.length, results });
});

// 车站离线：模组节点无 ws 断线事件，由模组显式通知
app.post('/api/mod/station-offline', (req, res) => {
    if (!checkModAuth(req, res)) return;
    const stationName = String(req.body?.stationName || req.body?.name || '').trim();
    if (!stationName) return res.status(400).json({ success: false, message: 'stationName required' });
    const st = stations[stationName];
    if (!st || !Array.isArray(st.nodes)) return res.status(404).json({ success: false, message: 'station not found' });
    let affected = 0;
    for (const n of st.nodes) {
        if (n.source === 'mod') {
            n.lastSeen = 0;
            affected++;
        }
    }
    saveData();
    sendStationGroupState(stationName);
    broadcastUpdate();
    res.json({ success: true, stationName, affected });
});

// ===== 列车名音频（Audio/Train）：模组上报列车名 → 异步 TTS 生成 ch-/ja- 两份 =====
// 列车名即唯一标识（trainNo 与 trainName 等价），文件名为 ch-<列车名>.wav / ja-<列车名>.wav
const trainTtsQueue = [];
const trainTtsPending = new Set();
let trainTtsRunning = false;

function sanitizeTrainKey(value) {
    return String(value || '')
        .trim()
        .replace(/\.[^.]+$/, '')
        .replace(/\\/g, '')
        .replace(/\.\./g, '')
        .replace(/[<>:"|?*\/]/g, '')
        .trim();
}

function getTrainAudioTokens(trainKey) {
    return { ch: `ch-${trainKey}`, ja: `ja-${trainKey}` };
}

function getMissingTrainAudioTokens(tokens) {
    return Object.values(tokens).filter(t => !fs.existsSync(path.join(audioTrainDir, `${t}.wav`)));
}

// TTS 前把数字逐位拆开，并在字母与数字之间补空格（如 G1150 → G 1 1 5 0），
// 避免被读成"一千一百五十"
function formatTrainTtsText(text) {
    return String(text || '')
        .replace(/\d+/g, m => m.split('').join(' '))
        .replace(/([A-Za-z])\s*(?=\d)/g, '$1 ')
        .replace(/(\d)\s*(?=[A-Za-z])/g, '$1 ');
}

// 含中文的列车名用 OpenCC 转成日文汉字（如 银河号 → 銀河号），供 ja- 音频使用
const trainJaConverter = OpenCC.Converter({ from: 'cn', to: 'jp' });
function toJapaneseTrainName(text) {
    const raw = String(text || '');
    if (!/[\u4e00-\u9fff]/.test(raw)) return raw;
    try {
        return trainJaConverter(raw);
    } catch (e) {
        log('ERROR', `[TRAIN] OpenCC convert failed: ${e.message}`);
        return raw;
    }
}

async function generateTrainAudio(job) {
    const chText = formatTrainTtsText(job.trainName);
    const jaText = formatTrainTtsText(toJapaneseTrainName(job.trainName));
    for (const [lang, referenceId, ttsText] of [
        ['ch', DEFAULT_ZH_REFERENCE_ID, chText],
        ['ja', DEFAULT_JA_REFERENCE_ID, jaText]
    ]) {
        const token = job.tokens[lang];
        const dest = path.join(audioTrainDir, `${token}.wav`);
        if (fs.existsSync(dest)) continue;
        try {
            const tts = await generateTtsWavToTemp(ttsText, referenceId);
            fs.copyFileSync(tts.tempPath, dest);
            try { fs.unlinkSync(tts.tempPath); } catch {}
            log('SUCCESS', `[TRAIN] Generated ${token}.wav for "${job.trainName}"`);
        } catch (e) {
            log('ERROR', `[TRAIN] TTS failed for ${token} ("${job.trainName}"): ${e.message}`);
        }
    }
}

async function pumpTrainTtsQueue() {
    if (trainTtsRunning) return;
    trainTtsRunning = true;
    while (trainTtsQueue.length) {
        const job = trainTtsQueue.shift();
        try {
            await generateTrainAudio(job);
        } catch (e) {
            log('ERROR', `[TRAIN] Generate failed for ${job.trainKey}: ${e.message}`);
        } finally {
            trainTtsPending.delete(job.trainKey);
        }
    }
    trainTtsRunning = false;
}

// POST /api/mod/train-report
// body: { trainName }（trainNo 等价）或 { trains: [{ trainName }, ...] }
// 已存在的 ch-/ja- 音频直接跳过，缺失的进入后台队列按顺序生成
app.post('/api/mod/train-report', (req, res) => {
    if (!checkModAuth(req, res)) return;
    const rawList = Array.isArray(req.body?.trains) ? req.body.trains : [req.body];
    const results = [];
    let queued = 0;
    let validCount = 0;

    for (const raw of rawList) {
        if (!raw || typeof raw !== 'object') continue;
        const trainName = String(raw.trainName ?? raw.name ?? raw.trainNo ?? raw.no ?? raw.code ?? raw.trainId ?? '').trim();
        const trainKey = sanitizeTrainKey(trainName);
        if (!trainName || !trainKey) {
            results.push({ success: false, message: 'trainName required' });
            continue;
        }
        validCount++;
        const tokens = getTrainAudioTokens(trainKey);
        const missing = getMissingTrainAudioTokens(tokens);
        if (!missing.length) {
            results.push({ success: true, trainNo: trainKey, trainName, status: 'exists', tokens });
            continue;
        }
        const alreadyPending = trainTtsPending.has(trainKey);
        if (!alreadyPending) {
            trainTtsPending.add(trainKey);
            trainTtsQueue.push({ trainKey, trainName, tokens });
            queued++;
        }
        results.push({
            success: true,
            trainNo: trainKey,
            trainName,
            status: alreadyPending ? 'generating' : 'queued',
            missing,
            tokens
        });
    }

    if (!validCount) {
        return res.status(400).json({ success: false, message: 'trainName required', results });
    }
    if (queued) {
        pumpTrainTtsQueue().catch(e => log('ERROR', `[TRAIN] Queue error: ${e.message}`));
    }
    res.json({ success: true, count: results.length, queued, results });
});

// 广播触发事件：仅接收并记录（approaching / arrived / delayed / departing）
const MOD_EVENT_TYPES = new Set(['approaching', 'arrived', 'delayed', 'departing']);
app.post('/api/mod/event', (req, res) => {
    if (!checkModAuth(req, res)) return;
    const event = String(req.body?.event || req.body?.type || '').trim();
    const stationName = String(req.body?.stationName || req.body?.name || '').trim();
    if (!event) return res.status(400).json({ success: false, message: 'event required' });
    const trainTag = req.body?.trainNo || req.body?.trainName || (req.body?.train && (req.body.train.no || req.body.train.name)) || '';
    const known = MOD_EVENT_TYPES.has(event);
    log('INFO', `[MOD][EVENT] ${event}${stationName ? ` @ "${stationName}"` : ''}${trainTag ? ` train=${trainTag}` : ''}${known ? '' : ' (未识别事件，仅记录)'}`);
    res.json({ success: true, received: event, stationName, recorded: true });
});

app.delete('/api/files', (req, res) => {
    const filePath = req.query.path;
    if (!filePath) return res.status(400).json({ success: false, message: 'Path required' });
    
    const resolved = resolveManagedPath(filePath);
    if (!resolved) return res.status(403).json({ success: false, message: 'Invalid path' });
    const { fullPath, logicalPath } = resolved;
    
    if (fs.existsSync(fullPath)) {
        try {
            fs.unlinkSync(fullPath);
            log('INFO', `Deleted file: ${logicalPath}`);
            
            // Also try to delete counterpart (.dfpwm if .wav deleted, or vice versa)
            if (logicalPath.endsWith('.wav')) {
                const dfpwmPath = fullPath.replace(/\.wav$/, '.dfpwm');
                if (fs.existsSync(dfpwmPath)) fs.unlinkSync(dfpwmPath);
            } else if (logicalPath.endsWith('.dfpwm')) {
                const wavPath = fullPath.replace(/\.dfpwm$/, '.wav');
                if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath);
            }

            res.json({ success: true });
        } catch (e) {
            res.status(500).json({ success: false, message: e.message });
        }
    } else {
        res.status(404).json({ success: false, message: 'File not found' });
    }
});

app.get('/api/stations', (req, res) => {
    const list = getMergedStationList()
        .sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')) || String(a.name || '').localeCompare(String(b.name || '')));
    res.json({ success: true, stations: list });
});

app.post('/api/stations', express.json(), (req, res) => {
    const name = String(req.body?.name || '').trim();
    const code = req.body?.code === undefined ? '' : String(req.body.code).trim();
    if (!name) return res.status(400).json({ success: false, message: 'Station name required' });
    if (stations[name]) return res.status(409).json({ success: false, message: 'Station already exists' });

    stations[name] = {
        name,
        code,
        platform: getPlatformNumberFromName(name),
        version: '',
        lastSeen: Date.now(),
        upcomingCount: 0,
        upcomingTrains: [],
        currentTrain: null,
        nodes: [],
        lastScheduleSyncedAt: 0
    };
    normalizeStationRecord(stations[name]);
    saveData();
    broadcastUpdate();
    res.json({ success: true, station: { name, code, lastSeen: stations[name].lastSeen, nodeCount: 0 } });
});

app.put('/api/stations/:name', express.json(), (req, res) => {
    const name = req.params.name;
    const st = stations[name];
    if (!st) return res.status(404).json({ success: false, message: 'Station not found' });

    const newName = req.body?.newName === undefined ? '' : String(req.body.newName).trim();
    const nextCode = req.body?.code === undefined ? undefined : String(req.body.code).trim();

    let targetName = name;
    if (newName && newName !== name) {
        if (stations[newName]) return res.status(409).json({ success: false, message: 'New station name already exists' });
        stations[newName] = { ...st, name: newName };
        if (!Array.isArray(stations[newName].nodes)) stations[newName].nodes = [];
        delete stations[name];
        targetName = newName;
    }

    if (nextCode !== undefined) stations[targetName].code = nextCode;
    stations[targetName].platform = getPlatformNumberFromName(stations[targetName].name);
    stations[targetName].lastSeen = stations[targetName].lastSeen || Date.now();
    if (!Array.isArray(stations[targetName].nodes)) stations[targetName].nodes = [];
    normalizeStationRecord(stations[targetName]);

    saveData();
    if (targetName !== name) sendStationGroupState(targetName);
    broadcastUpdate();
    res.json({ success: true, station: { name: stations[targetName].name, code: stations[targetName].code, lastSeen: stations[targetName].lastSeen, nodeCount: stations[targetName].nodes.length } });
});

app.delete('/api/stations/:name', (req, res) => {
    const selector = String(req.params.name || '').trim();
    if (stations[selector]) {
        delete stations[selector];
        log('INFO', `Deleted station: ${selector}`);
        saveData();
        broadcastUpdate();
        res.json({ success: true });
    } else {
        res.status(404).json({ success: false, message: 'Station not found' });
    }
});



app.get('/api/files/content', (req, res) => {
    const filePath = req.query.path;
    if (!filePath) return res.status(400).json({ success: false, message: 'Path required' });
    
    const resolved = resolveManagedPath(filePath);
    if (!resolved) return res.status(403).json({ success: false, message: 'Invalid path' });
    const { fullPath } = resolved;
    
    if (fs.existsSync(fullPath)) {
        try {
            const content = fs.readFileSync(fullPath, 'utf8');
            res.json({ success: true, content });
        } catch (e) {
            res.status(500).json({ success: false, message: e.message });
        }
    } else {
        res.status(404).json({ success: false, message: 'File not found' });
    }
});

app.post('/api/files/content', express.json(), (req, res) => {
    const { path: filePath, content } = req.body;
    if (!filePath || content === undefined) return res.status(400).json({ success: false, message: 'Missing parameters' });
    
    const resolved = resolveManagedPath(filePath);
    if (!resolved) return res.status(403).json({ success: false, message: 'Invalid path' });
    const { fullPath, logicalPath, kind } = resolved;

    try {
        // 名称映射文件：保存时自动转换为标准 CODE==中文名==英文名 格式
        const finalContent = kind ? normalizeNameMapContent(content) : content;
        fs.writeFileSync(fullPath, finalContent, 'utf8');
        if (kind) loadNameMaps();
        log('INFO', `Updated file: ${logicalPath}`);
        res.json({ success: true, content: finalContent });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// TTS Generation Proxy
const tls = require('tls');

const TTS_DEFAULT_API_URL = 'https://api.fish.audio/v1/tts';
// 可用 TTS_API_URL 指向自建中转（如 Cloudflare Worker），此时默认不走代理
const TTS_API_URL = process.env.TTS_API_URL || TTS_DEFAULT_API_URL;
// fish.audio API Key，必须由部署方通过环境变量 FISH_API_KEY 提供
const TTS_API_KEY = process.env.FISH_API_KEY || '';
const TTS_USE_PROXY = process.env.TTS_USE_PROXY !== undefined
    ? String(process.env.TTS_USE_PROXY) !== '0'
    : TTS_API_URL === TTS_DEFAULT_API_URL;
const TTS_REQUEST_TIMEOUT_MS = Number(process.env.TTS_REQUEST_TIMEOUT_MS || '20000');
const TTS_MAX_ATTEMPTS = Math.max(1, Number(process.env.TTS_MAX_ATTEMPTS || '2'));
const TTS_PROXY_CONNECT_TIMEOUT_MS = Number(process.env.TTS_PROXY_CONNECT_TIMEOUT_MS || '5000');

function resolveTtsProxyUrl() {
    if (!TTS_USE_PROXY) return null;
    return process.env.HTTP_PROXY || process.env.http_proxy || process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy || null;
}

function requestViaProxy(urlStr, options, proxyUrlStr) {
    return new Promise((resolve, reject) => {
        const url = new URL(urlStr);
        const proxyUrl = new URL(proxyUrlStr);

        const proxyReq = http.request({
            host: proxyUrl.hostname,
            port: proxyUrl.port,
            method: 'CONNECT',
            path: url.hostname + ':' + (url.port || 443),
        });

        proxyReq.setTimeout(Math.min(options.timeout || TTS_REQUEST_TIMEOUT_MS, TTS_PROXY_CONNECT_TIMEOUT_MS), () => proxyReq.destroy(new Error('Proxy connect timeout')));

        proxyReq.on('connect', (res, socket, head) => {
            if (res.statusCode !== 200) {
                return reject(new Error('Proxy connection failed: ' + res.statusCode));
            }
            const tlsSocket = tls.connect({
                socket: socket,
                servername: url.hostname
            }, () => {
                const req = require('https').request({
                    host: url.hostname,
                    port: url.port || 443,
                    path: url.pathname + url.search,
                    method: options.method || 'GET',
                    headers: options.headers,
                    createConnection: () => tlsSocket
                }, (res) => {
                    let body = [];
                    res.on('data', chunk => body.push(chunk));
                    res.on('end', () => resolve({
                        ok: res.statusCode >= 200 && res.statusCode < 300,
                        status: res.statusCode,
                        buffer: Buffer.concat(body),
                        text: Buffer.concat(body).toString('utf8')
                    }));
                });
                
                req.setTimeout(options.timeout, () => req.destroy(new Error('TTS upstream timeout')));
                req.on('error', reject);
                if (options.body) req.write(options.body);
                req.end();
            });
            tlsSocket.on('error', reject);
        });
        
        proxyReq.on('error', reject);
        proxyReq.end();
    });
}

function requestDirect(urlStr, options) {
    return new Promise((resolve, reject) => {
        const url = new URL(urlStr);
        const req = require('https').request({
            host: url.hostname,
            port: url.port || 443,
            path: url.pathname + url.search,
            method: options.method || 'GET',
            headers: options.headers
        }, (res) => {
            let body = [];
            res.on('data', chunk => body.push(chunk));
            res.on('end', () => resolve({
                ok: res.statusCode >= 200 && res.statusCode < 300,
                status: res.statusCode,
                buffer: Buffer.concat(body),
                text: Buffer.concat(body).toString('utf8')
            }));
        });

        req.setTimeout(options.timeout, () => req.destroy(new Error('TTS upstream timeout')));
        req.on('error', reject);
        if (options.body) req.write(options.body);
        req.end();
    });
}

// Node 的网络错误（如 ETIMEDOUT）message 常为空，这里回退到 code 便于排查
function describeTtsError(e) {
    if (!e) return 'unknown';
    if (e.message && String(e.message).trim()) return String(e.message).trim();
    if (e.code) return String(e.code);
    return String(e);
}

// 统一发 TTS 请求：代理失败自动直连；上游 5xx/429/网络超时自动重试
async function requestFishTts(options) {
    const proxyUrl = resolveTtsProxyUrl();
    const timeout = TTS_REQUEST_TIMEOUT_MS;
    const requestOptions = { ...options, timeout };

    let lastErr = null;
    for (let attempt = 1; attempt <= TTS_MAX_ATTEMPTS; attempt++) {
        try {
            let response;
            try {
                response = proxyUrl
                    ? await requestViaProxy(TTS_API_URL, requestOptions, proxyUrl)
                    : await requestDirect(TTS_API_URL, requestOptions);
            } catch (proxyErr) {
                console.warn(`[TTS] Proxy request failed (attempt ${attempt}/${TTS_MAX_ATTEMPTS}): ${describeTtsError(proxyErr)}, trying direct...`);
                response = await requestDirect(TTS_API_URL, requestOptions);
            }

            if (response.ok) return response;

            const msg = (response.text && String(response.text).trim().length > 0)
                ? response.text
                : `Upstream API error (HTTP ${response.status})`;

            if (response.status >= 500 || response.status === 429) {
                lastErr = new Error(`HTTP ${response.status}: ${msg}`);
                lastErr.status = response.status;
            } else {
                const err = new Error(msg);
                err.status = response.status || 500;
                throw err;
            }
        } catch (e) {
            if (e && e.status && e.status < 500 && e.status !== 429) throw e;
            lastErr = e;
        }

        if (attempt < TTS_MAX_ATTEMPTS) {
            const waitMs = 1500 * attempt;
            console.warn(`[TTS] Retry ${attempt}/${TTS_MAX_ATTEMPTS} after ${waitMs}ms: ${describeTtsError(lastErr)}`);
            await new Promise(r => setTimeout(r, waitMs));
        }
    }

    const upstreamHost = (() => { try { return new URL(TTS_API_URL).host; } catch { return TTS_API_URL; } })();
    const err = new Error(`TTS 上游服务超时或繁忙（${describeTtsError(lastErr)}），已重试 ${TTS_MAX_ATTEMPTS} 次仍失败，请检查服务器到 ${upstreamHost} 的连通性`);
    err.status = 500;
    throw err;
}

async function generateTtsWavToTemp(text, reference_id, model = DEFAULT_TTS_MODEL) {
    const requestBody = JSON.stringify({
        text: text,
        reference_id: reference_id,
        model: model,
        format: "wav"
    });

    const options = {
        method: 'POST',
        headers: {
            'Authorization': 'Bearer ' + TTS_API_KEY,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(requestBody)
        },
        body: requestBody
    };

    const response = await requestFishTts(options);

    const tempName = `temp_${Date.now()}_${Math.floor(Math.random() * 1000)}.wav`;
    const tempPath = path.join(uploadDir, tempName);
    fs.writeFileSync(tempPath, response.buffer);

    return { tempName, tempPath, url: `/uploads/${tempName}` };
}

app.post('/api/tts/upload_temp', upload.single('audio'), (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ success: false, message: 'No audio file uploaded' });
        
        const tempName = `temp_${Date.now()}_${Math.floor(Math.random() * 1000)}.wav`;
        const tempPath = path.join(uploadDir, tempName);
        
        fs.renameSync(req.file.path, tempPath);
        
        res.json({
            success: true,
            tempName: tempName,
            url: `/uploads/${tempName}`
        });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/tts/generate', express.json(), async (req, res) => {
    const text = String(req.body?.text || '').trim();
    const reference_id = String(req.body?.reference_id || '').trim();
    const model = String(req.body?.model || DEFAULT_TTS_MODEL).trim();
    if (!text || !reference_id) return res.status(400).json({ success: false, message: 'Missing text or reference_id' });
    if (!model) return res.status(400).json({ success: false, message: 'Missing model' });
    
    try {
        const proxyUrl = resolveTtsProxyUrl();
        
        console.log(`[TTS] Sending request for text: "${text}" with model "${model}"${proxyUrl ? ` via proxy: ${proxyUrl}` : ''}`);

        const requestBody = JSON.stringify({
            text: text,
            reference_id: reference_id,
            model: model,
            format: "wav"
        });

        const options = {
            method: 'POST',
            headers: {
                'Authorization': 'Bearer ' + TTS_API_KEY,
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(requestBody)
            },
            body: requestBody
        };
        
        const response = await requestFishTts(options);
        
        // Save to a temporary file
        const tempName = `temp_${Date.now()}_${Math.floor(Math.random() * 1000)}.wav`;
        const tempPath = path.join(uploadDir, tempName);
        fs.writeFileSync(tempPath, response.buffer);
        
        console.log(`[TTS] Success: saved to ${tempName}`);
        res.json({ success: true, url: `/uploads/${tempName}`, tempName });
    } catch (e) {
        console.error("[TTS] Generation Error:", e);
        const msg = (e && e.message && String(e.message).trim().length > 0)
            ? e.message
            : (e && e.code ? String(e.code) : 'Unknown error');
        res.status(Number(e?.status) || 500).json({ success: false, message: msg + (e && e.cause && e.cause.message ? ` (${e.cause.message})` : '') });
    }
});

// ===== Mod 自由文本 TTS：POST /api/mod/tts =====
// body: { text, language }，language 取 zh（默认）或 ja
// 生成后落到 public/uploads/mod_tts_*.wav，返回绝对地址，按 TTL 定期清理
const MOD_TTS_FILE_PREFIX = 'mod_tts_';
const MOD_TTS_TTL_MS = Number(process.env.MOD_TTS_TTL_MS || 30 * 60 * 1000);
const MOD_TTS_MAX_TEXT_LENGTH = 500;

function cleanupModTtsFiles() {
    try {
        const now = Date.now();
        for (const name of fs.readdirSync(uploadDir)) {
            if (!name.startsWith(MOD_TTS_FILE_PREFIX)) continue;
            const full = path.join(uploadDir, name);
            try {
                const stats = fs.statSync(full);
                if (stats.isFile() && now - stats.mtimeMs > MOD_TTS_TTL_MS) fs.unlinkSync(full);
            } catch {}
        }
    } catch (e) {
        log('ERROR', `[MOD][TTS] Cleanup failed: ${e.message}`);
    }
}
setInterval(cleanupModTtsFiles, Math.min(10 * 60 * 1000, MOD_TTS_TTL_MS)).unref();

app.post('/api/mod/tts', express.json(), async (req, res) => {
    if (!checkModAuth(req, res)) return;
    const text = String(req.body?.text || '').trim();
    const language = String(req.body?.language || req.body?.lang || 'zh').trim().toLowerCase();
    if (!text) return res.status(400).json({ success: false, message: 'text required' });
    if (text.length > MOD_TTS_MAX_TEXT_LENGTH) {
        return res.status(400).json({ success: false, message: `text too long (max ${MOD_TTS_MAX_TEXT_LENGTH})` });
    }

    const isJa = language === 'ja' || language === 'jp' || language === 'japanese';
    const referenceId = isJa ? DEFAULT_JA_REFERENCE_ID : DEFAULT_ZH_REFERENCE_ID;

    try {
        const tts = await generateTtsWavToTemp(text, referenceId);
        const fileName = `${MOD_TTS_FILE_PREFIX}${Date.now()}_${Math.floor(Math.random() * 1000)}.wav`;
        const dest = path.join(uploadDir, fileName);
        fs.renameSync(tts.tempPath, dest);

        const relativePath = `/uploads/${fileName}`;
        log('SUCCESS', `[MOD][TTS] Generated ${fileName} (${isJa ? 'ja' : 'zh'}, ${text.length} chars)`);
        res.json({
            success: true,
            language: isJa ? 'ja' : 'zh',
            token: fileName.replace(/\.wav$/i, ''),
            path: relativePath,
            url: buildModAudioApiUrl(relativePath),
            expiresAt: Date.now() + MOD_TTS_TTL_MS
        });
    } catch (e) {
        console.error('[MOD][TTS] Generation Error:', e);
        const msg = (e && e.message && String(e.message).trim().length > 0)
            ? e.message
            : (e && e.code ? String(e.code) : 'Unknown error');
        res.status(Number(e?.status) || 500).json({ success: false, message: msg + (e && e.cause && e.cause.message ? ` (${e.cause.message})` : '') });
    }
});

// Endpoint to receive temp files from client
app.post('/api/tts/upload_temp', upload.fields([{ name: 'zhAudio', maxCount: 1 }, { name: 'enAudio', maxCount: 1 }]), (req, res) => {
    try {
        const zhFile = req.files['zhAudio'] ? req.files['zhAudio'][0] : null;
        const enFile = req.files['enAudio'] ? req.files['enAudio'][0] : null;
        
        if (!zhFile || !enFile) {
            return res.status(400).json({ success: false, message: 'Missing audio files' });
        }
        
        // Rename to secure temp names
        const zhTempName = `temp_zh_${Date.now()}_${Math.floor(Math.random() * 1000)}.wav`;
        const jaTempName = `temp_ja_${Date.now()}_${Math.floor(Math.random() * 1000)}.wav`;
        
        const zhTempPath = path.join(uploadDir, zhTempName);
        const jaTempPath = path.join(uploadDir, jaTempName);
        
        fs.renameSync(zhFile.path, zhTempPath);
        fs.renameSync(enFile.path, jaTempPath);
        
        res.json({
            success: true,
            zhTempName,
            jaTempName,
            zhUrl: `/uploads/${zhTempName}`,
            jaUrl: `/uploads/${jaTempName}`,
            // Keep old keys temporarily so cached frontends do not break.
            enTempName: jaTempName,
            enUrl: `/uploads/${jaTempName}`
        });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

function sanitizeStationCode(code) {
    let s = String(code || '').trim();
    s = s.replace(/\\/g, '/');
    s = s.replace(/\.\./g, '');
    s = s.split('/').map(part => part.replace(/[<>:"|?*]/g, '').trim()).filter(Boolean).join('/');
    return s;
}

function ensureDirForFile(filePath) {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

// Import TTS temp files to station folder
app.post('/api/tts/import', express.json(), (req, res) => {
    const stationCode = String(req.body?.stationCode || '').trim();
    const type = String(req.body?.type || 'station').trim();
    const zhTemp = String(req.body?.zhTemp || '').trim();
    const jaTemp = String(req.body?.jaTemp || req.body?.enTemp || '').trim();
    if (!stationCode || !zhTemp || !jaTemp) return res.status(400).json({ success: false, message: 'Missing parameters' });
    
    const zhSource = path.join(uploadDir, zhTemp);
    const jaSource = path.join(uploadDir, jaTemp);
    const safeStationCode = sanitizeStationCode(stationCode);
    if (!safeStationCode) return res.status(400).json({ success: false, message: 'Invalid station code' });
    
    const targetDir = type === 'line' ? audioLineDir : audioStationDir;
    const zhDest = path.join(targetDir, `ch-${safeStationCode}.wav`);
    const jaDest = path.join(targetDir, `ja-${safeStationCode}.wav`);
    
    try {
        ensureDirForFile(zhDest);
        ensureDirForFile(jaDest);
        if (fs.existsSync(zhSource)) {
            fs.copyFileSync(zhSource, zhDest);
            fs.unlinkSync(zhSource);
        }
        if (fs.existsSync(jaSource)) {
            fs.copyFileSync(jaSource, jaDest);
            fs.unlinkSync(jaSource);
        }
        log('SUCCESS', `Imported generated audio for station ${stationCode}`);
        res.json({ success: true });
    } catch (e) {
        log('ERROR', `Failed to import audio: ${e.message}`);
        res.status(500).json({ success: false, message: e.message });
    }
});

function safeFilename(name) {
    const base = path.basename(String(name || '').trim());
    if (!base || base.includes('/') || base.includes('\\')) return null;
    return base;
}

function findWavByBaseName(baseName) {
    const safeBase = String(baseName || '').trim().replace(/\.wav$/i, '');
    if (!safeBase) return null;
    const filename = `${safeBase}.wav`;
    const searchDirs = [
        ...getBeepAudioDirs(),
        audioStationDir,
        audioLineDir,
        uploadDir
    ];
    for (const dir of searchDirs) {
        const direct = path.join(dir, filename);
        if (fs.existsSync(direct)) return direct;
        const found = findFileCaseInsensitive(dir, filename);
        if (found) return found;
    }
    return null;
}

function buildTempBroadcastFromWav(prefixWavPath, contentWavPath) {
    const broadcastId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const outBase = `temp_${broadcastId}`;
    const outWavPath = path.join(tempBroadcastDir, `${outBase}.wav`);

    const filterComplex = [
        '[0:a]aformat=sample_rates=48000:channel_layouts=mono,aresample=48000[a0]',
        '[1:a]aformat=sample_rates=48000:channel_layouts=mono,aresample=48000[a1]',
        '[a0][a1]concat=n=2:v=0:a=1[a]'
    ].join(';');

    execSync(`ffmpeg -hide_banner -loglevel error -y -i "${prefixWavPath}" -i "${contentWavPath}" -filter_complex "${filterComplex}" -map "[a]" -ac 1 -ar 48000 -c:a pcm_s16le "${outWavPath}"`);
    const wavBuf = fs.readFileSync(outWavPath);
    const durationSec = getWavDurationSec(wavBuf) || 0;

    return {
        broadcastId,
        wavPath: outWavPath,
        durationSec
    };
}

app.post('/api/temp-broadcast/build', (req, res) => {
    const contentTempName = safeFilename(req.body?.contentTempName);
    const prefixName = String(req.body?.prefixName || 'lsts').trim();
    if (!contentTempName) return res.status(400).json({ success: false, message: 'Invalid contentTempName' });

    const contentPath = path.join(uploadDir, contentTempName);
    if (!contentPath.startsWith(uploadDir)) return res.status(403).json({ success: false, message: 'Invalid path' });
    if (!fs.existsSync(contentPath)) return res.status(404).json({ success: false, message: 'Content temp wav not found' });

    const prefixWavPath = findWavByBaseName(prefixName);
    if (!prefixWavPath) return res.status(404).json({ success: false, message: `Prefix wav not found: ${prefixName}.wav` });

    try {
        const built = buildTempBroadcastFromWav(prefixWavPath, contentPath);
        res.json({
            success: true,
            broadcastId: built.broadcastId,
            wavUrl: `/media/temp/${path.basename(built.wavPath)}`,
            durationSec: built.durationSec
        });
    } catch (e) {
        res.status(500).json({ success: false, message: e?.message || String(e) });
    }
});

app.post('/api/temp-broadcast/compose', express.json(), async (req, res) => {
    const text = String(req.body?.text || '').trim();
    const reference_id = String(req.body?.reference_id || DEFAULT_ZH_REFERENCE_ID).trim();
    const model = String(req.body?.model || DEFAULT_TTS_MODEL).trim();
    const prefixName = String(req.body?.prefixName || 'lsts').trim();
    if (!text) return res.status(400).json({ success: false, message: 'text required' });
    if (!reference_id) return res.status(400).json({ success: false, message: 'reference_id required' });
    if (!model) return res.status(400).json({ success: false, message: 'model required' });

    const prefixWavPath = findWavByBaseName(prefixName);
    if (!prefixWavPath) return res.status(404).json({ success: false, message: `Prefix wav not found: ${prefixName}.wav` });

    let ttsTempPath = null;
    try {
        const tts = await generateTtsWavToTemp(text, reference_id, model);
        ttsTempPath = tts.tempPath;
        const built = buildTempBroadcastFromWav(prefixWavPath, ttsTempPath);
        try { fs.unlinkSync(ttsTempPath); } catch {}
        ttsTempPath = null;

        res.json({
            success: true,
            broadcastId: built.broadcastId,
            wavUrl: `/media/temp/${path.basename(built.wavPath)}`,
            durationSec: built.durationSec
        });
    } catch (e) {
        if (ttsTempPath) {
            try { fs.unlinkSync(ttsTempPath); } catch {}
        }
        res.status(Number(e?.status) || 500).json({ success: false, message: e?.message || String(e) });
    }
});

app.post('/api/temp-broadcast/publish', (req, res) => {
    const broadcastId = String(req.body?.broadcastId || '').trim();
    const urgency = String(req.body?.urgency || 'normal').trim().toLowerCase();
    const stationsReq = Array.isArray(req.body?.stations) ? req.body.stations : [];

    if (!broadcastId) return res.status(400).json({ success: false, message: 'broadcastId required' });
    if (!Array.isArray(stationsReq) || stationsReq.length === 0) return res.status(400).json({ success: false, message: 'stations required' });
    if (urgency !== 'normal' && urgency !== 'emergency') return res.status(400).json({ success: false, message: 'Invalid urgency' });

    const wavPath = path.join(tempBroadcastDir, `temp_${broadcastId}.wav`);
    if (!fs.existsSync(wavPath)) return res.status(404).json({ success: false, message: 'Temp broadcast not found (wav)' });

    const wavBuf = fs.readFileSync(wavPath);
    const durationSec = getWavDurationSec(wavBuf) || 0;
    const streamUrl = getManagedMediaUrl('temp', path.basename(wavPath));
    const priority = urgency === 'emergency' ? 2 : 0;
    const interruptMode = urgency === 'emergency' ? 'all' : 'none';
    const source = urgency === 'emergency' ? 'temp_emergency' : 'temp_normal';
    const requeueOnPreempt = urgency !== 'emergency';

    let sent = 0;
    let failed = 0;
    const results = [];

    for (const group of expandStationTargets(stationsReq)) {
        const onlineMembers = group.memberNames.filter(memberName => {
            const ws = getStationWs(memberName);
            return !!ws && ws.readyState === WebSocket.OPEN;
        });

        if (onlineMembers.length === 0) {
            failed++;
            results.push({ stationName: group.name, ok: false, reason: 'offline', memberCount: group.memberCount });
            continue;
        }

        for (let idx = 0; idx < onlineMembers.length; idx++) {
            const memberName = onlineMembers[idx];
            const ws = getStationWs(memberName);
            enqueueStationAudioTask(memberName, ws, {
                audioFormat: 'wav-stream-live',
                sourcePath: wavPath,
                streamUrl,
                durationSec,
                priority,
                interruptMode,
                source,
                audioId: `temp-${broadcastId}-${memberName}-${Date.now()}`,
                requeueOnPreempt
            });
        }
        sent++;
        results.push({ stationName: group.name, ok: true, memberCount: onlineMembers.length, totalMembers: group.memberCount });
    }

    res.json({ success: true, sent, failed, results });
});

app.get('/api/music/tracks', (req, res) => {
    res.json({ success: true, tracks: listMusicTracks() });
});

app.post('/api/music/start', express.json(), (req, res) => {
    const stationsReq = Array.isArray(req.body?.stations) ? req.body.stations : [];
    const track = normalizeBaseName(req.body?.track);
    const loop = Boolean(req.body?.loop);

    if (!track) return res.status(400).json({ success: false, message: 'track required' });
    if (!Array.isArray(stationsReq) || stationsReq.length === 0) return res.status(400).json({ success: false, message: 'stations required' });

    let playbackAudio;
    try {
        playbackAudio = getPlaybackAudioByBaseName(track);
    } catch (e) {
        return res.status(404).json({ success: false, message: e?.message || String(e) });
    }

    let sent = 0;
    let failed = 0;
    const results = [];

    for (const group of expandStationTargets(stationsReq)) {
        const onlineMembers = group.memberNames.filter(memberName => {
            const ws = getStationWs(memberName);
            return !!ws && ws.readyState === WebSocket.OPEN;
        });

        if (onlineMembers.length === 0) {
            failed++;
            results.push({ stationName: group.name, ok: false, reason: 'offline', memberCount: group.memberCount });
            continue;
        }

        for (let idx = 0; idx < onlineMembers.length; idx++) {
            const memberName = onlineMembers[idx];
            const ws = getStationWs(memberName);
            stopStationMusic(memberName, ws);
            stationMusicStates.set(memberName, { enabled: true, track, loop });

            const enqueueOnce = () => {
                const currentWs = getStationWs(memberName);
                if (!currentWs || currentWs.readyState !== WebSocket.OPEN) {
                    setTimeout(enqueueOnce, 5000);
                    return;
                }

                if (playbackAudio.sourcePath) {
                    enqueueStationAudioTask(memberName, currentWs, {
                        audioFormat: 'wav-stream-live',
                        sourcePath: playbackAudio.sourcePath,
                        durationSec: playbackAudio.durationSec,
                        priority: -1,
                        interruptMode: 'none',
                        source: 'music',
                        loop,
                        audioId: `music-${track}-${memberName}-${Date.now()}`,
                        requeueOnPreempt: true
                    });
                    return;
                }

                enqueueStationAudioTask(memberName, currentWs, {
                    audioFormat: playbackAudio.audioFormat,
                    buffer: playbackAudio.buffer,
                    streamUrl: playbackAudio.streamUrl,
                    durationSec: playbackAudio.durationSec,
                    priority: -1,
                    interruptMode: 'none',
                    source: 'music',
                    loop,
                    audioId: `music-${track}-${memberName}-${Date.now()}`,
                    requeueOnPreempt: true
                });
            };

            enqueueOnce();
        }
        sent++;
        results.push({ stationName: group.name, ok: true, memberCount: onlineMembers.length, totalMembers: group.memberCount });
    }

    res.json({ success: true, sent, failed, results });
});

app.post('/api/music/stop', express.json(), (req, res) => {
    const stationsReq = Array.isArray(req.body?.stations) ? req.body.stations : [];
    if (!Array.isArray(stationsReq) || stationsReq.length === 0) return res.status(400).json({ success: false, message: 'stations required' });

    let stopped = 0;
    const results = [];

    for (const group of expandStationTargets(stationsReq)) {
        for (const memberName of group.memberNames) {
            const ws = getStationWs(memberName);
            stationMusicStates.set(memberName, { enabled: false, track: null, loop: false });
            stopStationMusic(memberName, ws);
        }
        stopped++;
        results.push({ stationName: group.name, ok: true, memberCount: group.memberCount });
    }

    res.json({ success: true, stopped, results });
});

// Error handling middleware
app.use((err, req, res, next) => {
    log('ERROR', `Unhandled error: ${err.message}`);
    res.status(err.status || 500).json({
        success: false,
        message: err.message || 'Internal Server Error'
    });
});

server.listen(PORT, () => {
    loadData();
    ensureNameMapFiles();
    loadNameMaps();
    watchNameMapFiles();
    lastModOnlineSignature = computeModOnlineSignature();
    setInterval(sweepModNodePresence, Math.max(5000, Math.floor(MOD_NODE_TTL_MS / 3)));
    console.log(`Cloud Server running on port ${PORT}`);
});
