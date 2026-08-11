/**
 * Plura — real-time collaborative canvas server
 *
 * One Node process: static hosting + WebSocket sync + file-based board storage
 * + password & host-approval lobby + portal (sub-graph) boards + ZIP export.
 *
 * Storage layout (per board):
 *   data/<roomId>/board.json        -> name, meta (secrets), objects (pretty JSON)
 *   data/<roomId>/uploads/<file>    -> images added to the board (real files)
 */
'use strict';

const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const MAX_OBJECTS = 8000;
const MAX_IMG_BYTES = 6 * 1024 * 1024;
const MAX_ZIP_BYTES = 80 * 1024 * 1024;
const ADMIN_KEY = process.env.ADMIN_KEY || '';      // optional: gates /api/boards listing + delete
const GRANT_TTL = 15 * 60 * 1000;                    // portal join grants live 15 min

const ROOM_ID_RE = /^[a-z0-9-]{3,32}$/;
const genId = (len) => {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789'; // no confusing chars (0/o, 1/l)
  let s = '';
  for (let i = 0; i < len; i++) s += abc[crypto.randomInt(abc.length)];
  return s;
};
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/* ----------------------------- storage helpers ---------------------------- */

function roomDir(room) { return path.join(DATA_DIR, room); }
function roomUploadsDir(room) { return path.join(roomDir(room), 'uploads'); }

/* --------------------- templates (stamped starter boards) ----------------- */

const TEMPLATE_FILES = {
  blank: null,
  'project-workflow': 'project-workflow.json',
  'sprint-retro': 'sprint-retro.json',
  swot: 'swot.json',
};
const TEMPLATES_DIR = path.join(ROOT, 'templates');

function loadTemplateObjects(key) {
  const file = TEMPLATE_FILES[key];
  if (!file) return [];
  try {
    const t = JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, file), 'utf8'));
    return Array.isArray(t.objects) ? t.objects : [];
  } catch (err) {
    console.error(`[template] ${file}:`, err.message);
    return [];
  }
}

function boardTemplate(name, objects) {
  const now = new Date().toISOString();
  return {
    version: 2,
    name: name || 'Untitled Board',
    createdAt: now,
    updatedAt: now,
    meta: { passHash: '', hostKey: genId(16), accessKey: genId(16), allowDownload: false, parent: null },
    comments: [],
    objects: objects || [],
  };
}

function normalizeBoard(b) {
  if (!Array.isArray(b.objects)) b.objects = [];
  if (!Array.isArray(b.comments)) b.comments = [];
  b.meta = Object.assign(boardTemplate().meta, b.meta || {});
  return b;
}

function loadBoardFromDisk(room) {
  try { return normalizeBoard(JSON.parse(fs.readFileSync(path.join(roomDir(room), 'board.json'), 'utf8'))); }
  catch { return null; }
}

function saveBoardToDisk(room, board) {
  const dir = roomDir(room);
  fs.mkdirSync(dir, { recursive: true });
  board.updatedAt = new Date().toISOString();
  const tmp = path.join(dir, '.board.json.tmp');
  fs.writeFileSync(tmp, JSON.stringify(board, null, 2));
  fs.renameSync(tmp, path.join(dir, 'board.json'));
  return board.updatedAt;
}

/** Read meta without creating anything (for guards). */
function peekBoard(room) {
  const r = rooms.get(room);
  if (r) return r.board;
  return loadBoardFromDisk(room);
}
function boardExists(room) { return !!peekBoard(room); }

/* ------------------------------ room registry ----------------------------- */

const COLORS = ['#e0533d', '#e8912d', '#e3b505', '#4caf50', '#1098ad', '#3b82f6', '#7048e8', '#d6336c'];

/** rooms: Map<roomId, { board, clients:Set, pending: Map<reqId,{client,at}>, grants:Map<token,exp>, saveTimer }> */
const rooms = new Map();

function getRoom(room) {
  let r = rooms.get(room);
  if (!r) {
    r = { board: loadBoardFromDisk(room) || boardTemplate(), clients: new Set(), pending: new Map(), grants: new Map(), rejoin: new Map(), saveTimer: null };
    rooms.set(room, r);
  }
  return r;
}

function scheduleSave(room) {
  const r = rooms.get(room);
  if (!r || r.saveTimer) return;
  r.saveTimer = setTimeout(() => {
    r.saveTimer = null;
    try {
      const at = saveBoardToDisk(room, r.board);
      broadcast(room, { t: 'saved', at });
    } catch (err) { console.error(`[save] ${room}:`, err.message); }
  }, 800);
}

function saveNow(room) {
  const r = rooms.get(room);
  if (!r) return;
  try { const at = saveBoardToDisk(room, r.board); broadcast(room, { t: 'saved', at }); }
  catch (err) { console.error(`[save] ${room}:`, err.message); }
}

/* ------------------------------ op validation ----------------------------- */

const OBJ_TYPES = new Set(['note', 'text', 'stroke', 'shape', 'image', 'node', 'connector', 'flow', 'portal']);
const FLOW_VARIANTS = new Set(['terminator', 'process', 'decision', 'data']);
const num = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
const str = (v, max = 5000) => (typeof v === 'string' ? v.slice(0, max) : '');

function sanitizeObject(o) {
  if (!o || typeof o !== 'object') return null;
  if (!OBJ_TYPES.has(o.type)) return null;
  const base = {
    id: str(o.id, 64) || genId(10),
    type: o.type,
    x: num(o.x), y: num(o.y),
    w: num(o.w), h: num(o.h),
    color: str(o.color, 40),
    by: str(o.by, 64),
  };
  switch (o.type) {
    case 'note': case 'node':
      base.text = str(o.text, 8000);
      break;
    case 'text':
      base.text = str(o.text, 8000);
      base.size = Math.min(200, Math.max(8, num(o.size, 24)));
      break;
    case 'flow':
      base.variant = FLOW_VARIANTS.has(o.variant) ? o.variant : 'process';
      base.text = str(o.text, 2000);
      break;
    case 'shape':
      base.shape = ['rect', 'ellipse', 'line', 'arrow'].includes(o.shape) ? o.shape : 'rect';
      base.size = Math.min(60, Math.max(1, num(o.size, 3)));
      break;
    case 'stroke':
      base.size = Math.min(60, Math.max(1, num(o.size, 3)));
      base.points = Array.isArray(o.points)
        ? o.points.slice(0, 5000).map(p => ({ x: num(p && p.x), y: num(p && p.y) }))
        : [];
      if (base.points.length < 2) return null;
      break;
    case 'image':
      base.src = str(o.src, 8 * 1024 * 1024);
      base.ratio = num(o.ratio, 1) || 1;
      break;
    case 'connector':
      base.from = str(o.from, 64); base.to = str(o.to, 64);
      base.style = ['curved', 'elbow', 'straight'].includes(o.style) ? o.style : 'curved';
      base.label = str(o.label, 200);
      if (!base.from || !base.to) return null;
      break;
    case 'portal':
      base.label = str(o.label, 120);
      base.ref = str(o.ref, 40);
      if (!ROOM_ID_RE.test(base.ref)) return null;
      break;
  }
  return base;
}

/** Apply an op to a board. Returns true if it changed anything. */
function applyOp(board, op) {
  if (board.objects.length >= MAX_OBJECTS && op.kind === 'add') return false;
  switch (op.kind) {
    case 'add': {
      const obj = sanitizeObject(op.obj);
      if (!obj) return false;
      if (board.objects.some(x => x.id === obj.id)) return false;
      board.objects.push(obj);
      return true;
    }
    case 'update': {
      const obj = board.objects.find(x => x.id === str(op.id, 64));
      if (!obj || !op.patch || typeof op.patch !== 'object') return false;
      const clean = sanitizeObject({ ...obj, ...op.patch, id: obj.id, type: obj.type });
      if (!clean) return false;
      Object.assign(obj, clean);
      return true;
    }
    case 'delete': {
      const id = str(op.id, 64);
      const before = board.objects.length;
      board.objects = board.objects.filter(x =>
        x.id !== id && !(x.type === 'connector' && (x.from === id || x.to === id)));
      return board.objects.length !== before;
    }
    case 'meta':
      board.name = str(op.name, 120) || 'Untitled Board';
      return true;
    default:
      return false;
  }
}

/** Persist a data-URL image to the uploads folder and rewrite its src. */
function resolveImageUpload(room, obj) {
  if (obj.type !== 'image' || typeof obj.src !== 'string' || !obj.src.startsWith('data:')) return;
  const m = /^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/.exec(obj.src);
  if (!m) { obj.src = ''; return; }
  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch { obj.src = ''; return; }
  if (!buf.length || buf.length > MAX_IMG_BYTES) { obj.src = ''; return; }
  const ext = m[1] === 'jpg' ? 'jpeg' : m[1];
  const file = `img-${Date.now()}-${genId(6)}.${ext}`;
  fs.mkdirSync(roomUploadsDir(room), { recursive: true });
  fs.writeFileSync(path.join(roomUploadsDir(room), file), buf);
  obj.src = `/data/${room}/uploads/${file}`;
  return obj.src;
}

/* ------------------------------ tiny ZIP maker ---------------------------- */
/* Store-mode ZIP (no compression) — zero dependencies, plenty for JSON+images. */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const chunks = [], central = [];
  let offset = 0, total = 0;
  for (const { name, data, mtime } of entries) {
    total += data.length;
    if (total > MAX_ZIP_BYTES) throw new Error('zip too large');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const d = mtime || new Date();
    const dosTime = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff;
    const dosDate = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);          // version needed
    lh.writeUInt16LE(0x0800, 6);      // UTF-8 flag
    lh.writeUInt16LE(0, 8);           // method: store
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    chunks.push(lh, nameBuf, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([ch, nameBuf]));
    offset += 30 + nameBuf.length + data.length;
  }
  const cdOffset = offset;
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([...chunks, cd, eocd]);
}

/* -------------------------------- express -------------------------------- */

const app = express();
app.use(express.json({ limit: '256kb' }));
app.use(express.static(PUBLIC_DIR, { maxAge: '1h', index: 'index.html' }));

app.get('/r/:room', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

/* Protected raw folder access (images). board.json is NOT served here. */
app.get('/data/:room/*', (req, res) => {
  const room = req.params.room;
  if (!ROOM_ID_RE.test(room)) return res.status(404).end();
  const board = peekBoard(room);
  if (!board) return res.status(404).end();
  if ((req.query.key || '') !== board.meta.accessKey) return res.status(403).end('Forbidden');
  const rel = String(req.params[0] || '');
  if (rel === 'board.json' || rel.split('/').some(s => !s || s.startsWith('.') || s === '..')) return res.status(404).end();
  const abs = path.resolve(roomDir(room), rel);
  if (!abs.startsWith(path.resolve(roomDir(room)) + path.sep)) return res.status(400).end();
  res.sendFile(abs, (err) => { if (err && !res.headersSent) res.status(404).end(); });
});

app.get('/api/boards', (req, res) => {
  if (ADMIN_KEY && req.query.admin !== ADMIN_KEY) return res.status(403).json({ error: 'Forbidden' });
  let list = [];
  try {
    list = fs.readdirSync(DATA_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory() && ROOM_ID_RE.test(d.name))
      .map(d => {
        const b = loadBoardFromDisk(d.name) || {};
        return { id: d.name, name: b.name || 'Untitled Board', updatedAt: b.updatedAt || '', hasPass: !!(b.meta && b.meta.passHash) };
      })
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  } catch { /* no data dir yet */ }
  res.json(list);
});

app.post('/api/boards', (req, res) => {
  let id;
  do { id = genId(6); } while (rooms.has(id) || boardExists(id));
  const body = req.body || {};
  const r = getRoom(id);
  if (typeof body.name === 'string' && body.name.trim()) r.board.name = body.name.trim().slice(0, 120);
  if (typeof body.password === 'string' && body.password) r.board.meta.passHash = sha256(body.password);
  if (typeof body.template === 'string' && TEMPLATE_FILES[body.template]) {
    r.board.objects = loadTemplateObjects(body.template).map(o => sanitizeObject(o)).filter(Boolean);
    if (!body.name || !String(body.name).trim()) {
      const names = { 'project-workflow': 'Project Workflow', 'sprint-retro': 'Sprint Retro', swot: 'SWOT Analysis' };
      r.board.name = names[body.template] || r.board.name;
    }
  }
  saveBoardToDisk(id, r.board);
  res.json({ id, hostKey: r.board.meta.hostKey });
});

app.delete('/api/boards/:room', (req, res) => {
  const room = req.params.room;
  if (!ROOM_ID_RE.test(room)) return res.status(400).json({ error: 'bad id' });
  const board = peekBoard(room);
  if (!board) return res.status(404).json({ error: 'not found' });
  const hostKey = req.get('x-host-key') || '';
  const isAdmin = ADMIN_KEY && req.query.admin === ADMIN_KEY;
  if (!isAdmin && hostKey !== board.meta.hostKey) return res.status(403).json({ error: 'Only the board host can delete it' });
  const r = rooms.get(room);
  if (r) for (const c of r.clients) { try { send(c.ws, { t: 'kicked', deleted: true }); c.ws.close(4000, 'board deleted'); } catch {} }
  rooms.delete(room);
  fs.rmSync(roomDir(room), { recursive: true, force: true });
  res.json({ ok: true });
});

/* ---- init-time snapshot for mentions (who has been around recently) ------ */
app.get('/api/boards/:room/roster', (req, res) => {
  const room = req.params.room;
  if (!ROOM_ID_RE.test(room)) return res.status(400).json([]);
  const board = peekBoard(room);
  if (!board) return res.status(404).json([]);
  if ((req.query.key || '') !== board.meta.accessKey) return res.status(403).json([]);
  const names = new Set();
  for (const o of board.objects) if (o.by) names.add(o.by);
  for (const c of board.comments) if (c.author) names.add(c.author);
  for (const c of (board.mentions || [])) if (c.to) names.add(c.to);
  const r = rooms.get(room);
  if (r) for (const cl of r.clients) names.add(cl.name);
  res.json([...names].filter(Boolean));
});

/* ZIP download of the whole board folder (host must have enabled it). */
app.get('/api/boards/:room/zip', (req, res) => {
  const room = req.params.room;
  if (!ROOM_ID_RE.test(room)) return res.status(400).end();
  const board = peekBoard(room);
  if (!board) return res.status(404).end();
  if (!board.meta.allowDownload) return res.status(403).end('The host has not enabled downloads for this board');
  if ((req.query.key || '') !== board.meta.accessKey) return res.status(403).end('Forbidden');

  const entries = [];
  entries.push({ name: 'board.json', data: Buffer.from(JSON.stringify(board, null, 2)), mtime: new Date(board.updatedAt || Date.now()) });
  const up = roomUploadsDir(room);
  try {
    for (const f of fs.readdirSync(up)) {
      if (f.startsWith('.')) continue;
      const p = path.join(up, f);
      const st = fs.statSync(p);
      if (st.isFile()) entries.push({ name: 'uploads/' + f, data: fs.readFileSync(p), mtime: st.mtime });
    }
  } catch { /* no uploads */ }
  let zip;
  try { zip = buildZip(entries); }
  catch { return res.status(413).end('Board folder is too large to download'); }
  const safe = (board.name || 'board').replace(/[^\w .-]+/g, '').trim().slice(0, 48) || 'board';
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${safe}-${room}.zip"`);
  res.send(zip);
});

const server = http.createServer(app);

/* ------------------------------- websocket -------------------------------- */

const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 * 1024 });

function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(room, msg, except) {
  const r = rooms.get(room);
  if (!r) return;
  const s = JSON.stringify(msg);
  for (const c of r.clients) if (c !== except && c.ws.readyState === 1) c.ws.send(s);
}
function forEachHost(room, fn) {
  const r = rooms.get(room);
  if (!r) return;
  for (const c of r.clients) if (c.role === 'host') fn(c);
}
function hostCount(room) {
  const r = rooms.get(room);
  let n = 0;
  if (r) for (const c of r.clients) if (c.role === 'host') n++;
  return n;
}
function usersList(room) {
  const r = rooms.get(room);
  return r ? [...r.clients].map(c => ({ id: c.id, name: c.name, color: c.color, role: c.role })) : [];
}
function pendingList(room) {
  const r = rooms.get(room);
  return r ? [...r.pending.entries()].map(([reqId, p]) => ({ reqId, name: p.client.name, color: p.client.color, at: p.at })) : [];
}
function publicBoard(board) {
  return {
    version: board.version, name: board.name,
    createdAt: board.createdAt, updatedAt: board.updatedAt,
    comments: board.comments || [],
    objects: board.objects,
  };
}
function notifyLobby(room) {
  const r = rooms.get(room);
  if (!r) return;
  const online = hostCount(room);
  for (const p of r.pending.values()) send(p.client.ws, { t: 'lobby', hostsOnline: online });
}
/** Tell every member whether a host is currently sharing their viewport. */
function pingHostTp(room) {
  const r = rooms.get(room);
  if (!r) return;
  let sharingHost = null;
  for (const c of r.clients) if (c.role === 'host' && c.sharingView) { sharingHost = c; break; }
  const sharing = !!sharingHost;
  const s = JSON.stringify({ t: 'hosttp', sharing, name: sharing ? sharingHost.name : undefined, view: sharing ? sharingHost.view : undefined });
  for (const c of r.clients) if (c.role !== 'host' && c.ws.readyState === 1) c.ws.send(s);
}

function admit(room, client, role) {
  const r = getRoom(room);
  client.role = role;
  client.admitted = true;
  r.clients.add(client);
  let rejoinKey;
  if (role !== 'host') {
    rejoinKey = genId(12);
    client.rejoinKey = rejoinKey;
    r.rejoin.set(rejoinKey, Date.now() + GRANT_TTL);
  }
  send(client.ws, {
    t: 'init',
    room,
    you: { id: client.id, name: client.name, color: client.color, role },
    board: publicBoard(r.board),
    users: usersList(room),
    settings: { allowDownload: r.board.meta.allowDownload },
    accessKey: r.board.meta.accessKey,
    rejoinKey,
    pending: role === 'host' ? pendingList(room) : undefined,
  });
      broadcast(room, { t: 'users', users: usersList(room) }, client);
  if (role === 'host') { notifyLobby(room); pingHostTp(room); }
  else pingHostTp(room);
}

wss.on('connection', (ws) => {
  const client = {
    ws, id: genId(8), room: null,
    name: 'Guest', color: COLORS[crypto.randomInt(COLORS.length)],
    role: null, admitted: false, reqId: null,
  };
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;

    /* ----- joining (gate) ----- */
    if (msg.t === 'join') {
      if (client.room) return;
      const room = str(msg.room, 40);
      if (!ROOM_ID_RE.test(room) || !boardExists(room)) {
        return send(ws, { t: 'error', code: 'noroom', msg: 'Board not found. Check the code.' });
      }
      const r = getRoom(room);
      client.room = room;
      client.name = str(msg.name, 40) || 'Guest';

      const meta = r.board.meta;
      const isHost = typeof msg.hostKey === 'string' && msg.hostKey && msg.hostKey === meta.hostKey;
      const grantToken = str(msg.grant, 24);
      const grantExp = grantToken ? r.grants.get(grantToken) : 0;
      const hasGrant = grantExp && grantExp > Date.now();
      if (hasGrant) r.grants.set(grantToken, Date.now() + GRANT_TTL); // sliding window

      // mid-session reconnects (network blip) never re-enter the lobby
      const rjKey = str(msg.rejoinKey, 24);
      const rj = rjKey && r.rejoin.get(rjKey);
      const hasRejoin = rj && rj > Date.now();
      if (hasRejoin) r.rejoin.set(rjKey, Date.now() + GRANT_TTL);

      if (!isHost && !hasGrant && !hasRejoin) {
        // password required if the board has one
        const passOk = !meta.passHash || sha256(str(msg.pass, 200)) === meta.passHash;
        if (!passOk) {
          client.room = null;
          return send(ws, { t: 'error', code: 'auth', msg: 'Wrong password.' });
        }
        // strict lobby: always wait for host approval
        client.reqId = genId(6);
        r.pending.set(client.reqId, { client, at: Date.now() });
        send(ws, { t: 'waiting', hostsOnline: hostCount(room) });
        forEachHost(room, (h) => send(h.ws, { t: 'joinreq', reqId: client.reqId, name: client.name, color: client.color, at: Date.now() }));
        return;
      }
      return admit(room, client, isHost ? 'host' : 'member');
    }

    /* ----- everything below requires a room ----- */
    if (!client.room) return;
    const room = client.room;
    const r = rooms.get(room);
    if (!r) return;

    /* waiting-room clients can only sit there (or leave) */
    if (!client.admitted) return;

    if (msg.t === 'op' && msg.op && typeof msg.op === 'object') {
      if (msg.op.kind === 'add' && msg.op.obj && msg.op.obj.type === 'image') {
        const resolved = sanitizeObject(msg.op.obj);
        if (resolved) {
          const newSrc = resolveImageUpload(room, resolved);
          if (newSrc) send(client.ws, { t: 'op', op: { kind: 'update', id: resolved.id, patch: { src: newSrc } }, sys: true });
          msg.op.obj = resolved;
        }
      }
      const changed = applyOp(r.board, msg.op);
      if (changed) { broadcast(room, { t: 'op', op: msg.op, from: client.id }, client); scheduleSave(room); }
      return;
    }

    if (msg.t === 'cursor') {
      broadcast(room, { t: 'cursor', id: client.id, name: client.name, color: client.color, x: num(msg.x), y: num(msg.y) }, client);
      return;
    }

    if (msg.t === 'laser') {
      broadcast(room, { t: 'laser', id: client.id, name: client.name, color: client.color, x: num(msg.x), y: num(msg.y), active: !!msg.active }, client);
      return;
    }

    if (msg.t === 'name') {
      client.name = str(msg.name, 40) || 'Guest';
      broadcast(room, { t: 'users', users: usersList(room) });
      return;
    }

    /* ----- host-only actions ----- */
    if (msg.t === 'approve' || msg.t === 'reject') {
      if (client.role !== 'host') return;
      const reqId = str(msg.reqId, 12);
      const p = r.pending.get(reqId);
      if (!p) return;
      r.pending.delete(reqId);
      if (msg.t === 'approve') admit(room, p.client, 'member');
      else { send(p.client.ws, { t: 'rejected' }); try { p.client.ws.close(4001, 'rejected'); } catch {} }
      forEachHost(room, (h) => { if (h !== client) send(h.ws, { t: 'joinreq_done', reqId }); });
      return;
    }

    if (msg.t === 'settings') {
      if (client.role !== 'host') return;
      if (typeof msg.allowDownload === 'boolean') r.board.meta.allowDownload = msg.allowDownload;
      saveNow(room);
      broadcast(room, { t: 'settings', allowDownload: r.board.meta.allowDownload });
      send(client.ws, { t: 'settings', allowDownload: r.board.meta.allowDownload });
      return;
    }

    if (msg.t === 'kick') {
      if (client.role !== 'host') return;
      const targetId = str(msg.userId, 16);
      for (const c of r.clients) {
        if (c.id === targetId && c.role !== 'host') {
          if (c.rejoinKey) r.rejoin.delete(c.rejoinKey); // they must be re-approved
          send(c.ws, { t: 'kicked' });
          try { c.ws.close(4002, 'kicked'); } catch {}
        }
      }
      return;
    }

    /* ----- comments + mentions ----- */
    if (msg.t === 'comment') {
      const cid = str(msg.id, 16) || genId(10);
      if (r.board.comments.some(x => x.id === cid)) return;
      const targetName = str(msg.targetName, 80);
      const c = {
        id: cid,
        target: targetName ? { kind: str(msg.target && msg.target.kind, 10) === 'object' ? 'object' : 'point', objId: str(msg.target && msg.target.objId, 64), x: num(msg.target && msg.target.x), y: num(msg.target && msg.target.y) } : null,
        targetName,
        text: str(msg.text, 2000),
        mentions: Array.isArray(msg.mentions) ? msg.mentions.slice(0, 8).map(m => ({ to: str(m.to, 40), norm: str(m.norm || m.to, 40).toLowerCase() })) : [],
        author: client.name, color: client.color, at: Date.now(), resolved: false,
      };
      r.board.comments.push(c);
      if (!Array.isArray(r.board.mentions)) r.board.mentions = [];
      for (const m of c.mentions) r.board.mentions.push({ id: genId(8), to: m.to, norm: m.norm, by: client.name, cid, board: room, at: Date.now(), read: false });
      if (r.board.mentions.length > 300) r.board.mentions = r.board.mentions.slice(-300);
      scheduleSave(room);
      broadcast(room, { t: 'comment', comment: c }, client);
      // notify mentioned users who are online (by name, case-insensitive)
      for (const m of c.mentions) {
        for (const oc of r.clients) {
          if (oc !== client && oc.name.toLowerCase() === m.norm) {
            send(oc.ws, { t: 'ping', mention: { cid, by: client.name, board: room, targetName, color: client.color } });
          }
        }
      }
      return;
    }

    if (msg.t === 'resolve') {
      const cid = str(msg.cid, 16);
      const c = r.board.comments.find(x => x.id === cid);
      if (c && !c.resolved) {
        c.resolved = true;
        c.resolvedBy = client.name;
        scheduleSave(room);
        broadcast(room, { t: 'resolve', cid }, client);
      }
      return;
    }

    /* ----- viewport sharing (follow the host) ----- */
    if (msg.t === 'view') {
      client.view = {
        tx: num(msg.tx), ty: num(msg.ty), tz: Math.min(8, Math.max(0.05, num(msg.tz, 1))),
        vw: Math.max(100, num(msg.vw, 1280)), vh: Math.max(100, num(msg.vh, 800)),
      };
      for (const oc of r.clients) {
        if (oc !== client && (!client.viewTargets || client.viewTargets.has(oc.id)) && oc.ws.readyState === 1) {
          send(oc.ws, { t: 'view', from: client.id, name: client.name, role: client.role, ...client.view });
        }
      }
      return;
    }

    if (msg.t === 'tp') {
      const mode = str(msg.mode, 12);
      if (mode === 'off') {
        client.viewTargets = null;
        client.view = null;
        client.sharingView = false;
        if (client.role === 'host') pingHostTp(room);
        // let followers release immediately
        broadcast(room, { t: 'viewoff' });
      } else if (mode === 'all') {
        // host only: everyone follows
        if (client.role !== 'host') return;
        client.viewTargets = null;
        client.sharingView = true;
        pingHostTp(room);
      } else if (mode === 'users') {
        if (client.role !== 'host') return;
        const ids = Array.isArray(msg.users) ? new Set(msg.users.slice(0, 64).map(u => str(u, 16))) : new Set();
        client.viewTargets = ids;
        client.sharingView = true;
        pingHostTp(room);
      } else if (mode === 'sub') {
        // a member pressed "Follow": add them to the host's target set
        for (const h of r.clients) {
          if (h.role === 'host') (h.viewTargets = h.viewTargets || new Set()).add(client.id);
        }
      }
      return;
    }

    /* ----- portals (sub-graphs) ----- */
    if (msg.t === 'portal') {
      // create a child board that inherits this board's password and host
      let id;
      do { id = genId(6); } while (rooms.has(id) || boardExists(id));
      const child = getRoom(id);
      child.board.name = str(msg.label, 120) || 'Sub-board';
      child.board.meta.passHash = r.board.meta.passHash;   // same password as parent
      child.board.meta.hostKey = r.board.meta.hostKey;     // same host controls it
      child.board.meta.parent = room;
      saveBoardToDisk(id, child.board);
      send(client.ws, { t: 'portal', ref: id });
      return;
    }

    if (msg.t === 'grant') {
      // authorize this (admitted) client to open child board `ref` in a window
      const ref = str(msg.ref, 40);
      if (!ROOM_ID_RE.test(ref)) return;
      const child = getRoom(ref);
      if (child.board.meta.parent !== room) return;
      const token = genId(10);
      child.grants.set(token, Date.now() + GRANT_TTL);
      send(client.ws, { t: 'grant', ref, token });
      return;
    }
  });

  ws.on('close', () => {
    if (!client.room) return;
    const room = client.room;
    const r = rooms.get(room);
    if (!r) return;
    if (client.admitted) {
      r.clients.delete(client);
      broadcast(room, { t: 'users', users: usersList(room) });
      if (client.role === 'host') { notifyLobby(room); pingHostTp(room); }
      if (r.clients.size === 0 && r.saveTimer === null) {
        try { saveBoardToDisk(room, r.board); } catch {}
      }
    } else if (client.reqId && r.pending.has(client.reqId)) {
      r.pending.delete(client.reqId);
      forEachHost(room, (h) => send(h.ws, { t: 'joinreq_cancel', reqId: client.reqId }));
    }
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  }
}, 30000);

setInterval(() => { // expire old portal grants / rejoin keys
  const now = Date.now();
  for (const r of rooms.values()) {
    for (const [tok, exp] of r.grants) if (exp < now) r.grants.delete(tok);
    for (const [tok, exp] of r.rejoin) if (exp < now) r.rejoin.delete(tok);
  }
}, 60000).unref();

process.on('SIGINT', () => {
  for (const [room] of rooms) { try { saveBoardToDisk(room, rooms.get(room).board); } catch {} }
  process.exit(0);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  Plura is running  ->  http://localhost:${PORT}`);
  console.log(`  Board folders    ->  ${DATA_DIR}`);
  console.log(`  Share publicly   ->  run a tunnel, e.g. cloudflared tunnel --url http://localhost:${PORT}\n`);
});
