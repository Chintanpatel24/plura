/* Plura — client
 * Gate (id + password + host approval), then a live canvas:
 * notes, mind-maps, flowcharts, images, portal sub-boards in floating windows.
 */
'use strict';

/* ------------------------------ tiny helpers ----------------------------- */
const $ = (s) => document.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const throttle = (fn, ms) => {
  let last = 0, timer = null, lastArgs = null;
  return (...args) => {
    lastArgs = args;
    const now = Date.now();
    if (now - last >= ms) { last = now; fn(...args); }
    else if (!timer) timer = setTimeout(() => { timer = null; last = Date.now(); fn(...lastArgs); }, ms - (now - last));
  };
};
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), 2400);
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ROOM_RE = /^[a-z0-9-]{3,32}$/;
const userName = () => (localStorage.getItem('cc-name') || '').trim();

/* =============================== HOME VIEW =============================== */
function initHome() {
  $('#home').classList.remove('hidden');
  const nameInput = $('#homeName');
  nameInput.value = userName();
  nameInput.addEventListener('input', () => localStorage.setItem('cc-name', nameInput.value.trim()));

  /* template picker */
  let homeTpl = 'blank';
  const tplGrid = $('#tplGrid');
  if (tplGrid) tplGrid.querySelectorAll('.tpl').forEach(b => b.addEventListener('click', () => {
    homeTpl = b.dataset.tpl;
    tplGrid.querySelectorAll('.tpl').forEach(x => x.classList.toggle('active', x === b));
    const names = { 'project-workflow': 'Project workflow', 'sprint-retro': 'Sprint retro', swot: 'SWOT analysis' };
    const nb = $('#newBoardName');
    if (names[homeTpl] && !nb.value.trim()) nb.placeholder = names[homeTpl];
  }));

  $('#createBtn').addEventListener('click', async () => {
    if (!nameInput.value.trim()) { toast('Add your name first — it shows on your cursor'); nameInput.focus(); return; }
    localStorage.setItem('cc-name', nameInput.value.trim());
    const name = $('#newBoardName').value.trim();
    const password = $('#newBoardPass').value;
    try {
      const res = await fetch('/api/boards', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, password: password || '', template: homeTpl }),
      });
      const { id, hostKey } = await res.json();
      localStorage.setItem('cc-host-' + id, hostKey);
      location.href = '/r/' + id;
    } catch { toast('Could not create board'); }
  });

  const join = () => {
    if (!nameInput.value.trim()) { toast('Add your name first — it shows on your cursor'); nameInput.focus(); return; }
    let v = $('#joinCode').value.trim();
    const m = v.match(/\/r\/([a-z0-9-]{3,32})/i);
    if (m) v = m[1];
    v = v.toLowerCase();
    if (!ROOM_RE.test(v)) return toast('Enter a valid board code');
    localStorage.setItem('cc-name', nameInput.value.trim());
    location.href = '/r/' + v;
  };
  $('#joinBtn').addEventListener('click', join);
  $('#joinCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });
  $('#newBoardName').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#createBtn').click(); });

  /* open a board folder from this device (board.json + uploads/) */
  $('#importBtn').addEventListener('click', () => {
    if (!nameInput.value.trim()) { toast('Add your name first — it shows on your cursor'); nameInput.focus(); return; }
    $('#folderPicker').click();
  });
  $('#folderPicker').addEventListener('change', (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (files.length) importBoardFolder(files);
  });

  fetch('/api/boards').then(r => r.json()).then(list => {
    if (!Array.isArray(list) || !list.length) return;
    $('#boardsTitle').classList.remove('hidden');
    const host = $('#boardList');
    for (const b of list) {
      const row = document.createElement('div');
      row.className = 'board-row';
      const nm = document.createElement('span');
      nm.className = 'b-name'; nm.textContent = b.name || 'Untitled Board';
      nm.onclick = () => (location.href = '/r/' + b.id);
      row.appendChild(nm);
      if (b.hasPass) {
        const lock = document.createElement('span');
        lock.className = 'b-lock'; lock.title = 'Password protected';
        lock.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14"><rect x="5" y="10" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 10V7a4 4 0 018 0v3" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
        row.appendChild(lock);
      }
      const code = document.createElement('span');
      code.className = 'b-code'; code.textContent = b.id;
      const del = document.createElement('button');
      del.className = 'b-del'; del.title = 'Delete board (host only, removes its folder)';
      del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2m-9 0l1 13h8l1-13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
      del.onclick = async () => {
        if (!confirm(`Delete board "${b.name}"? Its folder on the server will be removed.`)) return;
        const res = await fetch('/api/boards/' + b.id, {
          method: 'DELETE', headers: { 'x-host-key': localStorage.getItem('cc-host-' + b.id) || '' },
        });
        if (res.ok) row.remove();
        else toast((await res.json()).error || 'Not allowed');
      };
      row.append(code, del);
      host.appendChild(row);
    }
  }).catch(() => {});
}

/* Import a folder picked from the device: reads board.json, recreates the board,
 * uploads every image from uploads/, then jumps into the new board. */
async function importBoardFolder(files) {
  const jsonFile = files.find(f => f.name === 'board.json');
  if (!jsonFile) return toast('No board.json found in that folder');
  let data;
  try { data = JSON.parse(await jsonFile.text()); } catch { return toast('board.json is not valid JSON'); }
  if (!data || !Array.isArray(data.objects)) return toast('board.json has no objects');

  toast('Creating board…');
  let created;
  try {
    const res = await fetch('/api/boards', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: data.name || 'Imported Board', password: $('#newBoardPass').value || '' }),
    });
    created = await res.json();
  } catch { return toast('Could not create board'); }
  localStorage.setItem('cc-host-' + created.id, created.hostKey);

  // uploads/ files keyed by basename
  const upByName = {};
  for (const f of files) {
    if (f === jsonFile) continue;
    upByName[f.name] = f;
  }

  toast('Uploading board content…');
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}`);
  ws.onopen = () => ws.send(JSON.stringify({ t: 'join', room: created.id, name: userName() || 'Host', hostKey: created.hostKey }));
  ws.onmessage = async (ev) => {
    const m = JSON.parse(ev.data);
    if (m.t !== 'init') return;
    for (const raw of data.objects) {
      const o = { ...raw };
      if (typeof o.id === 'string') o.id = o.id.slice(0, 60) + '-i'; // fresh ids
      if (o.type === 'image') {
        const base = String(o.src || '').split('/').pop();
        const f = upByName[base];
        if (f) {
          o.src = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
        } else o.src = '';
      }
      ws.send(JSON.stringify({ t: 'op', op: { kind: 'add', obj: o } }));
    }
    toast('Imported — opening board…');
    setTimeout(() => { location.href = '/r/' + created.id; }, 700);
  };
  ws.onerror = () => toast('Import connection failed');
}

/* ================================ GATE =================================== */
function blocker(text) {
  $('#gate').classList.add('hidden');
  $('#blocker').classList.remove('hidden');
  $('#blockerText').textContent = text;
}

function initBoard(room) {
  const params = new URLSearchParams(location.search);
  const embed = params.get('embed') === '1';
  const grant = params.get('grant') || '';
  if (embed) document.body.classList.add('embed');

  const gate = $('#gate');
  const gateForm = $('#gateForm');
  const gateWaiting = $('#gateWaiting');
  const gateError = $('#gateError');
  $('#gateCode').textContent = room;
  $('#gateName').value = userName();

  let ws = null;
  let rejoinKey = '';
  let lastJoin = null;      // credentials, for reconnects
  let admitted = false;
  let reconnectT = null;

  function attemptJoin(joinMsg) {
    lastJoin = joinMsg;
    joinMsg.room = room;
    joinMsg.name = joinMsg.name || userName() || 'Guest';
    connect();
  }

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}`);
    ws.onopen = () => {
      const msg = { t: 'join', ...lastJoin, room, name: lastJoin.name };
      if (rejoinKey) msg.rejoinKey = rejoinKey;
      ws.send(JSON.stringify(msg));
    };
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }

      if (m.t === 'init') {
        admitted = true;
        rejoinKey = m.rejoinKey || rejoinKey;
        gate.classList.add('hidden');
        startApp({ ws, room, embed, payload: m, reconnect: () => connect() });
        return;
      }
      if (m.t === 'waiting') {
        gateForm.classList.add('hidden');
        gateError.classList.add('hidden');
        gateWaiting.classList.remove('hidden');
        $('#lobbyNote').textContent = m.hostsOnline
          ? 'The host is online — your request has been sent.'
          : 'No host is online right now. You will be let in as soon as a host returns.';
        return;
      }
      if (m.t === 'lobby') {
        $('#lobbyNote').textContent = m.hostsOnline
          ? 'The host is online — your request has been sent.'
          : 'No host is online right now. You will be let in as soon as a host returns.';
        return;
      }
      if (m.t === 'rejected') return blocker('The host declined your join request.');
      if (m.t === 'kicked') return blocker(m.deleted ? 'This board was deleted by its host.' : 'You were removed from this board by the host.');
      if (m.t === 'error') {
        if (m.code === 'noroom') return blocker(m.msg || 'Board not found.');
        // auth or other: back to the form
        gateWaiting.classList.add('hidden');
        gateForm.classList.remove('hidden');
        gateError.textContent = m.msg || 'Could not join.';
        gateError.classList.remove('hidden');
        if (grant) { // grant failed inside a floater -> ask for the board password instead
          lastJoin = null;
        }
        return;
      }
    };
    ws.onclose = () => {
      if (admitted) return; // app handles its own reconnects after takeover
      clearTimeout(reconnectT);
      reconnectT = setTimeout(() => { if (lastJoin && !admitted) connect(); }, 1500);
    };
    ws.onerror = () => { try { ws.close(); } catch {} };
  }

  $('#gateJoin').addEventListener('click', () => {
    gateError.classList.add('hidden');
    const nm = $('#gateName').value.trim();
    if (!nm) {
      gateError.textContent = 'Please enter your name — everyone sees it on your cursor.';
      gateError.classList.remove('hidden');
      $('#gateName').focus();
      return;
    }
    localStorage.setItem('cc-name', nm);
    attemptJoin({ pass: $('#gatePass').value, hostKey: localStorage.getItem('cc-host-' + room) || '' });
  });
  $('#gatePass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#gateJoin').click(); });
  $('#gateCancel').addEventListener('click', () => { try { ws && ws.close(); } catch {} location.href = '/'; });

  if (grant) {
    attemptJoin({ grant, hostKey: localStorage.getItem('cc-host-' + room) || '' });
  } else {
    // hosts skip the gate entirely
    const hostKey = localStorage.getItem('cc-host-' + room);
    if (hostKey) { attemptJoin({ hostKey }); return; }
    gate.classList.remove('hidden');
  }
}

/* =============================== BOARD APP =============================== */
function startApp(env) {
  let { ws, room, payload } = env;
  $('#board').classList.remove('hidden');
  document.title = 'Plura — ' + payload.board.name;

  const FLOW_ORDER = ['terminator', 'process', 'decision', 'data'];
  const FLOW_DEFS = {
    terminator: { w: 150, h: 54, fill: '#26262e', stroke: '#26262e', text: '#ffffff' },
    process:    { w: 160, h: 70, fill: '#cfccff', stroke: '#a8a2f2', text: '#262647' },
    decision:   { w: 150, h: 110, fill: '#ffd338', stroke: '#d9ac00', text: '#3a2f00' },
    data:       { w: 170, h: 70, fill: '#bde0fe', stroke: '#8fc2f2', text: '#12344d' },
  };

  /* ------------------------------ state ------------------------------ */
  const S = {
    room,
    name: payload.you.name,
    role: payload.you.role,
    userId: payload.you.id,
    accessKey: payload.accessKey,
    board: payload.board,
    cam: { x: innerWidth / 2, y: innerHeight / 2, z: 1 },
    tool: 'select',
    shapeKind: 'rect',
    flowVariant: 'process',
    penColor: '#22232e',
    penSize: 3,
    noteColor: '#ffe58a',
    selection: new Set(),
    users: payload.users || [],
    pending: payload.pending || [],
    allowDownload: !!(payload.settings && payload.settings.allowDownload),
    cursors: new Map(),
    lasers: new Map(),
    images: new Map(),
    drag: null,
    space: false,
    theme: localStorage.getItem('plura_theme') || 'light',
    minimapOpen: false,
    undoStack: [], redoStack: [],
    pendingPatches: new Map(),
    connected: true,
    rejoinKey: payload.rejoinKey || '',
    grants: new Map(),      // ref -> token (portal children)
    grantWaiters: new Map(),
    floaters: new Map(),    // ref -> element
    color: payload.you.color,
    comments: [],
    roster: new Set(),
    unread: 0,
    sharing: false,         // host: broadcasting my viewport
    follow: { active: false }, // member: following the host's viewport
    hostSharing: null,      // {name} when a host is sharing
    lastHostView: null,
    activeGuides: [],
  };
  document.body.dataset.theme = S.theme;
  window.__S = S;
  S.board.objects = S.board.objects || [];
  S.tgt = { x: S.cam.x, y: S.cam.y, z: S.cam.z }; // camera target; cam eases toward it
  S.comments = (S.board.comments || []).filter(c => !c.resolved);
  for (const u of S.users) S.roster.add(u.name);
  S.roster.add(S.name);
  for (const o of S.board.objects) if (o.by) S.roster.add(o.by);
  for (const c of S.comments) { if (c.author) S.roster.add(c.author); if (c.mentions) for (const m of c.mentions) S.roster.add(m.to); }

  /* ------------------------------ network ---------------------------- */
  function send(msg) {
    if (ws && ws.readyState === 1) { ws.send(JSON.stringify(msg)); if (msg.t === 'op') markSaving(); }
  }
  const sendCursor = throttle((x, y) => send({ t: 'cursor', x, y }), 40);

  function appOnMessage(e) {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    switch (m.t) {
      case 'op': {
        applyOpLocal(m.op);
        // keep portal window titles in sync
        if (m.op.kind === 'update' && m.op.patch && m.op.patch.label !== undefined) {
          const o = findObj(m.op.id);
          if (o && o.type === 'portal') syncFloaterTitle(o);
        }
        break;
      }
      case 'users': S.users = m.users; for (const u of m.users) S.roster.add(u.name); renderUsers(); renderHostPanel(); break;
      case 'comment':
        S.comments.push(m.comment);
        if (m.comment.author) S.roster.add(m.comment.author);
        renderComments();
        break;
      case 'resolve': {
        const i = S.comments.findIndex(c => c.id === m.cid);
        if (i >= 0) S.comments.splice(i, 1);
        renderComments();
        break;
      }
      case 'ping': handlePing(m.mention); break;
      case 'hosttp': handleHostTp(m); break;
      case 'view': handleView(m); break;
      case 'viewoff': handleViewOff(); break;
      case 'cursor': {
        const prev = S.cursors.get(m.id);
        S.cursors.set(m.id, {
          x: prev ? prev.x : m.x, y: prev ? prev.y : m.y, // eased position
          tx: m.x, ty: m.y,                             // network target
          name: m.name, color: m.color, last: Date.now(),
        });
        break;
      }
      case 'laser': {
        S.lasers.set(m.id, {
          x: m.x, y: m.y, active: m.active, name: m.name, color: m.color, last: Date.now()
        });
        break;
      }
      case 'settings':
        S.allowDownload = !!m.allowDownload;
        syncSettingsUI();
        break;
      case 'saved': markSaved(m.at); break;
      case 'joinreq': S.pending.push(m); renderHostPanel(); break;
      case 'joinreq_done': case 'joinreq_cancel':
        S.pending = S.pending.filter(p => p.reqId !== m.reqId); renderHostPanel(); break;
      case 'portal': break; // handled by waiting promise below
      case 'grant': {
        const w = S.grantWaiters.get(m.ref);
        S.grants.set(m.ref, m.token);
        if (w) { S.grantWaiters.delete(m.ref); w(m.token); }
        break;
      }
      case 'kicked':
        blocker(m.deleted ? 'This board was deleted by its host.' : 'You were removed from this board by the host.');
        try { ws.close(); } catch {}
        break;
      case 'error': toast(m.msg || 'Error'); break;
    }
  };

  /* reconnect with the same credentials (rejoinKey skips the lobby briefly) */
  function onDropped() {
    S.connected = false; $('#status').classList.remove('on');
    setTimeout(connectRetry, 1500);
  }
  function connectRetry() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const nw = new WebSocket(`${proto}://${location.host}`);
    nw.onopen = () => nw.send(JSON.stringify({
      t: 'join', room, name: S.name,
      hostKey: localStorage.getItem('cc-host-' + room) || '',
      rejoinKey: S.rejoinKey,
    }));
    nw.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'init') {
        ws = nw;
        S.connected = true; $('#status').classList.add('on');
        S.rejoinKey = m.rejoinKey || S.rejoinKey;
        S.userId = m.you.id; S.role = m.you.role;
        S.board = m.board; S.board.objects = S.board.objects || [];
        S.comments = (S.board.comments || []).filter(c => !c.resolved);
        for (const o of S.board.objects) if (o.by) S.roster.add(o.by);
        for (const c of S.comments) if (c.author) S.roster.add(c.author);
        S.users = m.users || [];
        S.pending = m.pending || [];
        S.allowDownload = !!(m.settings && m.settings.allowDownload);
        S.selection.clear();
        S.undoStack.length = S.redoStack.length = 0;
        nw.onmessage = onMessagePatched;
        nw.onclose = onDropped;
        renderUsers(); renderHostPanel(); renderComments(); syncSettingsUI(); updateEmptyState();
        if (!$('#boardName').matches(':focus')) $('#boardName').value = S.board.name;
        markSaved(S.board.updatedAt);
        toast('Reconnected');
      } else if (m.t === 'waiting') {
        blocker('Reconnecting: waiting for the host to approve you again.');
      } else if (m.t === 'rejected' || m.t === 'kicked') {
        nw.onclose = null;
        blocker('Your session ended. Ask the host to let you back in.');
      } else if (m.t === 'error' && m.code === 'noroom') {
        nw.onclose = null;
        blocker('This board no longer exists.');
      }
    };
    nw.onclose = () => setTimeout(connectRetry, 2000);
    nw.onerror = () => { try { nw.close(); } catch {} };
  }

  /* ------------------------- objects & operations --------------------- */
  function findObj(id) { return S.board.objects.find(o => o.id === id); }

  function applyOpLocal(op) {
    switch (op.kind) {
      case 'add':
        if (!findObj(op.obj.id)) S.board.objects.push(op.obj);
        if (op.obj.type === 'image' && op.obj.src) preloadImage(op.obj.src);
        break;
      case 'update': {
        const o = findObj(op.id);
        if (o && op.patch) {
          Object.assign(o, op.patch);
          o._bb = null;
          if (o.type === 'image' && op.patch.src) preloadImage(op.patch.src);
        }
        break;
      }
      case 'delete': removeObjects([op.id]); break;
      case 'meta':
        S.board.name = op.name;
        document.title = 'Plura — ' + op.name;
        if (!$('#boardName').matches(':focus')) $('#boardName').value = op.name;
        break;
    }
    updateEmptyState();
  }

  function removeObjects(ids) {
    const idSet = new Set(ids);
    const removed = [];
    S.board.objects = S.board.objects.filter(o => {
      const cascade = o.type === 'connector' && (idSet.has(o.from) || idSet.has(o.to));
      if (idSet.has(o.id) || cascade) { removed.push(o); return false; }
      return true;
    });
    for (const r of removed) S.selection.delete(r.id);
    updateEmptyState();
    return removed;
  }

  function pushHistory(fwd, back) {
    S.undoStack.push({ fwd, back });
    if (S.undoStack.length > 80) S.undoStack.shift();
    S.redoStack.length = 0;
  }
  function runOps(ops) { for (const op of ops) { applyOpLocal(op); send({ t: 'op', op }); } }
  function undo() { const h = S.undoStack.pop(); if (!h) return; runOps(h.back); S.redoStack.push(h); }
  function redo() { const h = S.redoStack.pop(); if (!h) return; runOps(h.fwd); S.undoStack.push(h); }

  function addObject(obj, history = true) {
    const op = { kind: 'add', obj };
    applyOpLocal(op); send({ t: 'op', op });
    if (history) pushHistory([op], [{ kind: 'delete', id: obj.id }]);
    return obj;
  }
  function patchObject(id, patch, beforePatch) {
    const op = { kind: 'update', id, patch };
    applyOpLocal(op); send({ t: 'op', op });
    if (beforePatch) pushHistory([op], [{ kind: 'update', id, patch: beforePatch }]);
  }
  function deleteSelection() {
    if (!S.selection.size) return;
    const ids = [...S.selection];
    const removed = removeObjects(ids);
    if (!removed.length) return;
    for (const id of ids) send({ t: 'op', op: { kind: 'delete', id } });
    pushHistory(ids.map(id => ({ kind: 'delete', id })), removed.slice().reverse().map(o => ({ kind: 'add', obj: o })));
  }

  const flushPending = throttle(() => {
    for (const [id, patch] of S.pendingPatches) send({ t: 'op', op: { kind: 'update', id, patch } });
    S.pendingPatches.clear();
  }, 45);
  function livePatch(id, patch) {
    const o = findObj(id); if (!o) return;
    Object.assign(o, patch); o._bb = null;
    S.pendingPatches.set(id, { ...(S.pendingPatches.get(id) || {}), ...patch });
    flushPending();
  }
  function flushNow() {
    for (const [id, patch] of S.pendingPatches) send({ t: 'op', op: { kind: 'update', id, patch } });
    S.pendingPatches.clear();
  }

  /* ------------------------------ canvas ------------------------------ */
  const canvas = $('#canvas');
  const ctx = canvas.getContext('2d');
  const scratch = document.createElement('canvas').getContext('2d');

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  addEventListener('resize', resize);
  resize();

  const w2s = (p) => ({ x: p.x * S.cam.z + S.cam.x, y: p.y * S.cam.z + S.cam.y });
  const s2w = (p) => ({ x: (p.x - S.cam.x) / S.cam.z, y: (p.y - S.cam.y) / S.cam.z });

  function rr(c, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }
  function wrapText(c, text, maxW) {
    const lines = [];
    for (const para of String(text).split('\n')) {
      if (!para) { lines.push(''); continue; }
      let line = '';
      for (const word of para.split(' ')) {
        const test = line ? line + ' ' + word : word;
        if (c.measureText(test).width > maxW && line) { lines.push(line); line = word; }
        else line = test;
      }
      lines.push(line);
    }
    return lines;
  }

  function measureNode(o) {
    scratch.font = '600 15px ui-sans-serif, system-ui, sans-serif';
    const lines = wrapText(scratch, o.text || ' ', 220);
    let w = 0; for (const l of lines) w = Math.max(w, scratch.measureText(l).width);
    o.w = clamp(w + 30, 90, 260);
    o.h = clamp(lines.length * 21 + 18, 44, 800);
  }
  /** Height a sticky note needs so all of its text stays visible. */
  function noteNeededHeight(o) {
    const base = { size: 15, weight: 500, color: NOTE_TEXT };
    let lines = 0;
    for (const para of String(o.text || '').split('\n')) {
      if (!para) { lines++; continue; }
      lines += wrapRich(scratch, para, o.w - 24, base).length; // same wrap as the renderer
    }
    return lines * 20 + 26; // line pitch + vertical padding (matches drawObject)
  }
  function measureTextObj(o) {
    scratch.font = `500 ${o.size}px ui-sans-serif, system-ui, sans-serif`;
    const lines = String(o.text).split('\n');
    let w = 0; for (const l of lines) w = Math.max(w, scratch.measureText(l).width);
    o.w = Math.max(w, 10);
    o.h = lines.length * o.size * 1.3;
  }

  function bboxOf(o) {
    if (!o) return null;
    if (o._bb) return o._bb;
    let b = null;
    if (o.type === 'stroke') {
      if (!o.points.length) return { x: o.x, y: o.y, w: 0, h: 0 };
      let minX = 1e18, minY = 1e18, maxX = -1e18, maxY = -1e18;
      for (const p of o.points) {
        minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
      }
      const p = (o.size || 3) / 2;
      b = { x: minX - p, y: minY - p, w: maxX - minX + p * 2, h: maxY - minY + p * 2 };
    } else if (o.type === 'connector') {
      const a = findObj(o.from), c2 = findObj(o.to);
      if (!a || !c2) return null;
      const ba = bboxOf(a), bb = bboxOf(c2);
      if (!ba || !bb) return null;
      const x1 = Math.min(ba.x, bb.x), y1 = Math.min(ba.y, bb.y);
      b = { x: x1, y: y1, w: Math.max(ba.x + ba.w, bb.x + bb.w) - x1, h: Math.max(ba.y + ba.h, bb.y + bb.h) - y1 };
    } else {
      const x = Math.min(o.x, o.x + o.w), y = Math.min(o.y, o.y + o.h);
      b = { x, y, w: Math.abs(o.w), h: Math.abs(o.h) };
    }
    if (o.type !== 'connector') o._bb = b; // connectors depend on others; never cache
    return b;
  }
  const centerOf = (o) => { const b = bboxOf(o); return b ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : null; };

  const resolveSrc = (src) => (src && src.startsWith('/data/')) ? src + '?key=' + encodeURIComponent(S.accessKey) : src;
  function preloadImage(src) {
    if (!src || S.images.has(src)) return;
    const img = new Image();
    const rec = { img, ok: false };
    S.images.set(src, rec);
    img.onload = () => { rec.ok = true; };
    img.onerror = () => { rec.ok = false; };
    img.src = resolveSrc(src);
  }
  for (const o of S.board.objects) if (o.type === 'image' && o.src) preloadImage(o.src);

  /* --------------------------- shape drawing -------------------------- */
  const NOTE_TEXT = '#3d3a2f';

  function flowPath(o, c) {
    const { x, y, w, h } = o;
    if (o.variant === 'decision') {
      c.beginPath();
      c.moveTo(x + w / 2, y); c.lineTo(x + w, y + h / 2);
      c.lineTo(x + w / 2, y + h); c.lineTo(x, y + h / 2);
      c.closePath();
    } else if (o.variant === 'data') {
      const sk = Math.min(18, w * 0.14);
      c.beginPath();
      c.moveTo(x + sk, y); c.lineTo(x + w, y);
      c.lineTo(x + w - sk, y + h); c.lineTo(x, y + h);
      c.closePath();
    } else if (o.variant === 'terminator') {
      rr(c, x, y, w, h, h / 2);
    } else {
      rr(c, x, y, w, h, 7);
    }
  }

  function drawFlow(o, c) {
    const def = FLOW_DEFS[o.variant] || FLOW_DEFS.process;
    const fill = o.color || def.fill;
    c.save();
    c.shadowColor = 'rgba(30,30,70,0.10)'; c.shadowBlur = 7; c.shadowOffsetY = 2;
    flowPath(o, c);
    c.fillStyle = fill; c.fill();
    c.restore();
    flowPath(o, c);
    c.strokeStyle = def.stroke; c.lineWidth = 1.6; c.stroke();
    // text inside (inset for diamond/parallelogram)
    c.save();
    flowPath(o, c); c.clip();
    c.fillStyle = def.text;
    c.font = '600 14px ui-sans-serif, system-ui, sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    const maxW = o.variant === 'decision' ? o.w * 0.52 : o.w - 26;
    const lines = wrapText(c, o.text || '', maxW).slice(0, 6);
    const lh = 19, total = lines.length * lh;
    let ty = o.y + o.h / 2 - total / 2 + lh / 2;
    for (const l of lines) { c.fillText(l, o.x + o.w / 2, ty); ty += lh; }
    c.restore();
    c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  }

  function portalGlyph(c, x, y, s, color) {
    c.strokeStyle = color; c.fillStyle = color;
    c.lineWidth = s * 0.11; c.lineJoin = 'round';
    c.strokeRect(x, y, s * 0.62, s * 0.62);
    c.save(); c.globalAlpha = 0.9;
    c.fillRect(x + s * 0.38, y + s * 0.38, s * 0.62, s * 0.62);
    c.restore();
    c.fillStyle = '#fff';
    c.fillRect(x + s * 0.52, y + s * 0.52, s * 0.3, s * 0.3);
  }

  function drawPortal(o, c) {
    c.save();
    c.shadowColor = 'rgba(30,30,70,0.14)'; c.shadowBlur = 10; c.shadowOffsetY = 3;
    rr(c, o.x, o.y, o.w, o.h, 10);
    c.fillStyle = '#ffffff'; c.fill();
    c.restore();
    rr(c, o.x, o.y, o.w, o.h, 10);
    c.strokeStyle = '#7f7de0'; c.lineWidth = 1.6; c.stroke();
    // header
    const hh = 30;
    c.save();
    rr(c, o.x, o.y, o.w, o.h, 10); c.clip();
    c.fillStyle = '#f1f0ff';
    c.fillRect(o.x, o.y, o.w, hh);
    c.strokeStyle = '#d9d7f5'; c.lineWidth = 1;
    c.beginPath(); c.moveTo(o.x, o.y + hh); c.lineTo(o.x + o.w, o.y + hh); c.stroke();
    c.fillStyle = '#fafaff';
    c.fillRect(o.x, o.y + hh + 1, o.w, o.h - hh);
    c.restore();
    portalGlyph(c, o.x + 9, o.y + 7, 16, '#5b5bd6');
    c.fillStyle = '#3b3b63';
    c.font = '700 12.5px ui-sans-serif, system-ui, sans-serif';
    c.textBaseline = 'middle';
    c.save();
    c.beginPath(); c.rect(o.x + 32, o.y, o.w - 40, hh); c.clip();
    c.fillText(o.label || 'Sub-board', o.x + 32, o.y + hh / 2 + 0.5);
    c.restore();
    c.fillStyle = '#a0a3c0';
    c.font = '500 10.5px ui-sans-serif, system-ui, sans-serif';
    c.textAlign = 'center';
    c.fillText('double-click to open', o.x + o.w / 2, o.y + hh + (o.h - hh) / 2);
    c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  }

  /* connectors: geometry shared by draw / hit-test / label position */
  function connectorEnds(o) {
    const a = findObj(o.from), b = findObj(o.to);
    if (!a || !b) return null;
    const ba = bboxOf(a), bb = bboxOf(b);
    if (!ba || !bb) return null;
    const ca = { x: ba.x + ba.w / 2, y: ba.y + ba.h / 2 };
    const cb = { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 };
    return { ca, cb, ba, bb };
  }
  function bezierCtl(e) {
    const dx = Math.max(50, Math.abs(e.cb.x - e.ca.x) * 0.5) * Math.sign(e.cb.x - e.ca.x || 1);
    return [{ x: e.ca.x + dx, y: e.ca.y }, { x: e.cb.x - dx, y: e.cb.y }];
  }
  function connectorPolyline(o) {
    const e = connectorEnds(o);
    if (!e) return null;
    const style = o.style || 'curved';
    if (style === 'straight') {
      return { pts: [e.ca, e.cb], ang: Math.atan2(e.cb.y - e.ca.y, e.cb.x - e.ca.x), end: e.cb };
    }
    if (style === 'elbow') {
      const dx = e.cb.x - e.ca.x, dy = e.cb.y - e.ca.y;
      let p0, p3, midA, midB;
      if (Math.abs(dx) >= Math.abs(dy)) {
        if (dx >= 0) { p0 = { x: e.ba.x + e.ba.w, y: e.ca.y }; p3 = { x: e.bb.x, y: e.cb.y }; }
        else { p0 = { x: e.ba.x, y: e.ca.y }; p3 = { x: e.bb.x + e.bb.w, y: e.cb.y }; }
        const midX = (p0.x + p3.x) / 2;
        midA = { x: midX, y: p0.y }; midB = { x: midX, y: p3.y };
      } else {
        if (dy >= 0) { p0 = { x: e.ca.x, y: e.ba.y + e.ba.h }; p3 = { x: e.cb.x, y: e.bb.y }; }
        else { p0 = { x: e.ca.x, y: e.ba.y }; p3 = { x: e.cb.x, y: e.bb.y + e.bb.h }; }
        const midY = (p0.y + p3.y) / 2;
        midA = { x: p0.x, y: midY }; midB = { x: p3.x, y: midY };
      }
      return { pts: [p0, midA, midB, p3], ang: Math.atan2(p3.y - midB.y, p3.x - midB.x), end: p3 };
    }
    // curved: sample the bezier
    const [c1, c2] = bezierCtl(e);
    const pts = [];
    for (let i = 0; i <= 14; i++) {
      const t = i / 14, mt = 1 - t;
      pts.push({
        x: mt ** 3 * e.ca.x + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t ** 3 * e.cb.x,
        y: mt ** 3 * e.ca.y + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t ** 3 * e.cb.y,
      });
    }
    return { pts, ang: Math.atan2(e.cb.y - c2.y, e.cb.x - c2.x), end: e.cb, c1, c2 };
  }
  function connectorLabelPos(o) {
    const pl = connectorPolyline(o);
    if (!pl) return null;
    if (o.style === 'curved' || !o.style) return pl.pts[Math.floor(pl.pts.length / 2)];
    if (o.style === 'straight') { const [a, b] = pl.pts; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
    const [, m1, m2] = pl.pts;
    return { x: (m1.x + m2.x) / 2, y: (m1.y + m2.y) / 2 };
  }

  function drawConnector(o, c) {
    const pl = connectorPolyline(o);
    if (!pl) return;
    const color = o.color || '#9aa3b8';
    c.strokeStyle = color;
    c.lineWidth = 2.2;
    c.lineJoin = 'round'; c.lineCap = 'round';
    c.beginPath();
    if ((o.style || 'curved') === 'curved') {
      c.moveTo(pl.pts[0].x, pl.pts[0].y);
      const e = connectorEnds(o);
      c.bezierCurveTo(pl.c1.x, pl.c1.y, pl.c2.x, pl.c2.y, e.cb.x, e.cb.y);
    } else {
      c.moveTo(pl.pts[0].x, pl.pts[0].y);
      for (let i = 1; i < pl.pts.length; i++) c.lineTo(pl.pts[i].x, pl.pts[i].y);
    }
    c.stroke();
    // arrowhead
    const L = 11, ang = pl.ang;
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(pl.end.x, pl.end.y);
    c.lineTo(pl.end.x - L * Math.cos(ang - 0.42), pl.end.y - L * Math.sin(ang - 0.42));
    c.lineTo(pl.end.x - L * Math.cos(ang + 0.42), pl.end.y - L * Math.sin(ang + 0.42));
    c.closePath(); c.fill();
    // label pill
    if (o.label) {
      const mp = connectorLabelPos(o);
      c.font = '600 12px ui-sans-serif, system-ui, sans-serif';
      const tw = c.measureText(o.label).width;
      const pw = tw + 16, ph = 20;
      c.fillStyle = '#ffffff';
      rr(c, mp.x - pw / 2, mp.y - ph / 2, pw, ph, ph / 2); c.fill();
      c.strokeStyle = '#d8d8e4'; c.lineWidth = 1; c.stroke();
      c.fillStyle = '#55586e';
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(o.label, mp.x, mp.y + 0.5);
      c.textAlign = 'left'; c.textBaseline = 'alphabetic';
    }
  }

  function drawShape(o, c) {
    c.strokeStyle = o.color || '#22232e';
    c.lineWidth = o.size || 3;
    c.lineCap = 'round'; c.lineJoin = 'round';
    if (o.shape === 'rect') { rr(c, o.x, o.y, o.w, o.h, 6); c.stroke(); }
    else if (o.shape === 'ellipse') {
      c.beginPath();
      c.ellipse(o.x + o.w / 2, o.y + o.h / 2, Math.abs(o.w / 2), Math.abs(o.h / 2), 0, 0, Math.PI * 2);
      c.stroke();
    } else if (o.shape === 'line' || o.shape === 'arrow') {
      const x2 = o.x + o.w, y2 = o.y + o.h;
      c.beginPath(); c.moveTo(o.x, o.y); c.lineTo(x2, y2); c.stroke();
      if (o.shape === 'arrow') {
        const a = Math.atan2(o.h, o.w), L = 13 + (o.size || 3) * 1.6;
        c.beginPath();
        c.moveTo(x2, y2);
        c.lineTo(x2 - L * Math.cos(a - 0.42), y2 - L * Math.sin(a - 0.42));
        c.moveTo(x2, y2);
        c.lineTo(x2 - L * Math.cos(a + 0.42), y2 - L * Math.sin(a + 0.42));
        c.stroke();
      }
    }
  }

  function drawObject(o, c) {
    switch (o.type) {
      case 'note': {
        c.save();
        c.shadowColor = 'rgba(40,35,10,0.18)'; c.shadowBlur = 10; c.shadowOffsetY = 3;
        rr(c, o.x, o.y, o.w, o.h, 8);
        c.fillStyle = o.color || '#ffe58a'; c.fill();
        c.restore();
        c.save();
        rr(c, o.x, o.y, o.w, o.h, 8); c.clip();
        c.textBaseline = 'top';
        const base = { size: 15, weight: 500, color: NOTE_TEXT };
        c.font = mdFont(base.size, base.weight, false, false);
        const lines = [];
        for (const para of String(o.text || '').split('\n'))
          lines.push(...(para ? wrapRich(c, para, o.w - 24, base) : [[]]));
        let ty = o.y + 11;
        for (const runs of lines) {
          if (ty + 20 > o.y + o.h - 4) { c.fillStyle = NOTE_TEXT; c.fillText('…', o.x + 12, ty); break; }
          fillRunsLine(c, runs, o.x + 12, ty, base);
          ty += 20;
        }
        c.restore();
        break;
      }
      case 'node': {
        c.save();
        c.shadowColor = 'rgba(30,30,70,0.12)'; c.shadowBlur = 8; c.shadowOffsetY = 2;
        rr(c, o.x, o.y, o.w, o.h, o.h / 2);
        c.fillStyle = o.color || '#eceaff'; c.fill();
        c.restore();
        rr(c, o.x, o.y, o.w, o.h, o.h / 2);
        c.strokeStyle = '#8a89e8'; c.lineWidth = 1.6; c.stroke();
        c.fillStyle = '#2a2a44';
        c.font = '600 15px ui-sans-serif, system-ui, sans-serif';
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.save(); rr(c, o.x, o.y, o.w, o.h, o.h / 2); c.clip();
        const lines = wrapText(c, o.text || '', o.w - 26);
        const lh = 20, total = lines.length * lh;
        let ty = o.y + o.h / 2 - total / 2 + lh / 2;
        for (const l of lines) { c.fillText(l, o.x + o.w / 2, ty); ty += lh; }
        c.restore();
        c.textAlign = 'left'; c.textBaseline = 'alphabetic';
        break;
      }
      case 'text': {
        c.textBaseline = 'top';
        let ty = o.y;
        for (const l of String(o.text).split('\n')) {
          fillMdLine(c, l, o.x, ty, { size: o.size || 24, weight: 500, color: o.color || '#22232e' });
          ty += (o.size || 24) * 1.3;
        }
        break;
      }
      case 'stroke': {
        if (o.points.length < 2) break;
        c.strokeStyle = o.color || '#22232e';
        c.lineWidth = o.size || 3;
        c.lineCap = 'round'; c.lineJoin = 'round';
        c.beginPath();
        c.moveTo(o.points[0].x, o.points[0].y);
        for (let i = 1; i < o.points.length; i++) c.lineTo(o.points[i].x, o.points[i].y);
        c.stroke();
        break;
      }
      case 'shape': drawShape(o, c); break;
      case 'flow': drawFlow(o, c); break;
      case 'portal': drawPortal(o, c); break;
      case 'image': {
        const rec = S.images.get(o.src);
        if (rec && rec.ok) c.drawImage(rec.img, o.x, o.y, o.w, o.h);
        else {
          c.fillStyle = '#e9eaf2';
          c.fillRect(o.x, o.y, o.w, o.h);
          c.fillStyle = '#9aa0b4';
          c.font = '13px ui-sans-serif, system-ui, sans-serif';
          c.textAlign = 'center';
          c.fillText(rec ? 'image unavailable' : 'loading…', o.x + o.w / 2, o.y + o.h / 2);
          c.textAlign = 'left';
        }
        break;
      }
      case 'connector': drawConnector(o, c); break;
    }
  }

  function drawGrid(w, h) {
    const z = S.cam.z, step = 48;
    const x0 = Math.floor((-S.cam.x / z) / step) * step;
    const y0 = Math.floor((-S.cam.y / z) / step) * step;
    const x1 = (w - S.cam.x) / z, y1 = (h - S.cam.y) / z;
    ctx.fillStyle = S.theme === 'dark' ? 'rgba(148, 163, 184, 0.22)' : 'rgba(90, 95, 130, 0.16)';
    const r = clamp(z * 1.1, 0.7, 1.6);
    for (let x = x0; x < x1; x += step)
      for (let y = y0; y < y1; y += step) {
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }
  }

  /* camera physics: the visible camera eases toward S.tgt every frame,
   * so wheel zooms, fits and pan flings feel like motion, not teleports. */
  function stepCam() {
    const c = S.cam, t = S.tgt, k = 0.16;
    c.x += (t.x - c.x) * k;
    c.y += (t.y - c.y) * k;
    c.z += (t.z - c.z) * k;
    if (Math.abs(t.x - c.x) < 0.05 && Math.abs(t.y - c.y) < 0.05) { c.x = t.x; c.y = t.y; }
    if (Math.abs(t.z - c.z) / t.z < 0.0006) c.z = t.z;
  }

  function render() {
    stepCam();
    camStream();
    const w = innerWidth, h = innerHeight;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(S.cam.x, S.cam.y);
    ctx.scale(S.cam.z, S.cam.z);

    drawGrid(w, h);

    // viewport culling
    const vx0 = -S.cam.x / S.cam.z - 60, vy0 = -S.cam.y / S.cam.z - 60;
    const vx1 = (w - S.cam.x) / S.cam.z + 60, vy1 = (h - S.cam.y) / S.cam.z + 60;
    const visible = (o) => {
      const b = bboxOf(o);
      return b && b.x < vx1 && b.x + b.w > vx0 && b.y < vy1 && b.y + b.h > vy0;
    };

    for (const o of S.board.objects) if (o.type === 'connector' && visible(o)) drawObject(o, ctx);
    for (const o of S.board.objects) if (o.type !== 'connector' && visible(o)) drawObject(o, ctx);
    drawCommentPins(ctx);

    if (S.selection.size) {
      ctx.strokeStyle = '#4f46e5';
      ctx.lineWidth = 1.6 / S.cam.z;
      ctx.setLineDash([]);
      for (const id of S.selection) {
        const b = bboxOf(findObj(id));
        if (b) ctx.strokeRect(b.x - 5, b.y - 5, b.w + 10, b.h + 10);
      }
      if (S.selection.size === 1) {
        const o = findObj([...S.selection][0]);
        if (o && RESIZABLE.includes(o.type) && !['line', 'arrow'].includes(o.shape)) {
          const b = bboxOf(o);
          const s = 9 / S.cam.z;
          ctx.fillStyle = '#fff';
          ctx.strokeStyle = '#4f46e5';
          ctx.lineWidth = 1.5 / S.cam.z;
          for (const [hx, hy] of [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]) {
            ctx.fillRect(hx - s / 2, hy - s / 2, s, s);
            ctx.strokeRect(hx - s / 2, hy - s / 2, s, s);
          }
        }
      }
    }

    const d = S.drag;
    if (d) {
      if (d.type === 'draw' && d.points.length > 1) {
        ctx.strokeStyle = d.color; ctx.lineWidth = d.size;
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.beginPath(); ctx.moveTo(d.points[0].x, d.points[0].y);
        for (const p of d.points) ctx.lineTo(p.x, p.y);
        ctx.stroke();
      } else if (d.type === 'shape') {
        drawShape({
          type: 'shape', shape: S.shapeKind, color: S.penColor, size: S.penSize,
          x: d.start.x, y: d.start.y, w: d.cur.x - d.start.x, h: d.cur.y - d.start.y,
        }, ctx);
      } else if (d.type === 'connector' && d.from) {
        const c0 = centerOf(d.from);
        if (c0) {
          const elbowish = d.from.type === 'flow';
          ctx.strokeStyle = '#6366f1'; ctx.lineWidth = 2 / S.cam.z + 1.2;
          ctx.setLineDash([]);
          ctx.beginPath(); ctx.moveTo(c0.x, c0.y);
          if (elbowish) { ctx.lineTo(d.cur.x, c0.y); }
          ctx.lineTo(d.cur.x, d.cur.y); ctx.stroke();
        }
      } else if (d.type === 'marquee') {
        ctx.strokeStyle = '#4f46e5'; ctx.lineWidth = 1 / S.cam.z;
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(79, 70, 229, 0.08)';
        const x = Math.min(d.start.x, d.cur.x), y = Math.min(d.start.y, d.cur.y);
        const ww = Math.abs(d.cur.x - d.start.x), hh = Math.abs(d.cur.y - d.start.y);
        ctx.fillRect(x, y, ww, hh); ctx.strokeRect(x, y, ww, hh);
      }
    }
    ctx.restore();

    // remote cursors
    const now = Date.now();
    for (const [id, cu] of S.cursors) {
      if (now - cu.last > 5000) { S.cursors.delete(id); continue; }
      cu.x += (cu.tx - cu.x) * 0.28; // glide toward the network position
      cu.y += (cu.ty - cu.y) * 0.28;
      const p = w2s(cu);
      ctx.fillStyle = cu.color;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + 13, p.y + 13);
      ctx.lineTo(p.x + 7, p.y + 14);
      ctx.lineTo(p.x + 5, p.y + 21);
      ctx.lineTo(p.x + 2.5, p.y + 20);
      ctx.lineTo(p.x + 4.5, p.y + 13);
      ctx.lineTo(p.x, p.y);
      ctx.fill();
      ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
      const tw = ctx.measureText(cu.name).width;
      ctx.fillStyle = cu.color;
      rr(ctx, p.x + 14, p.y + 16, tw + 12, 18, 9); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'middle';
      ctx.fillText(cu.name, p.x + 20, p.y + 25.5);
      ctx.textBaseline = 'alphabetic';
    }

    // remote & local laser pointers
    for (const [lid, l] of S.lasers) {
      if (now - l.last > 3000 || !l.active) { S.lasers.delete(lid); continue; }
      const lp = w2s(l);
      ctx.shadowColor = '#ef4444';
      ctx.shadowBlur = 12;
      ctx.fillStyle = '#ef4444';
      ctx.beginPath(); ctx.arc(lp.x, lp.y, 6, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.font = '600 10px sans-serif';
      ctx.fillStyle = l.color || '#ef4444';
      ctx.fillText(l.name || 'Laser', lp.x + 10, lp.y + 3);
    }
    if (S.tool === 'laser' && S.drag && S.drag.type === 'laser' && S.drag.cur) {
      const lp = w2s(S.drag.cur);
      ctx.shadowColor = '#ef4444';
      ctx.shadowBlur = 14;
      ctx.fillStyle = '#ef4444';
      ctx.beginPath(); ctx.arc(lp.x, lp.y, 7, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
    }

    renderMinimap();

    requestAnimationFrame(render);
  }
  requestAnimationFrame(render);

  /* ------------------------------ hit tests --------------------------- */
  function distToSeg(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const L2 = dx * dx + dy * dy;
    let t = L2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2 : 0;
    t = clamp(t, 0, 1);
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  }
  function pointInObj(p, o) {
    const tol = 8 / S.cam.z;
    if (o.type === 'stroke') {
      for (let i = 1; i < o.points.length; i++)
        if (distToSeg(p, o.points[i - 1], o.points[i]) < (o.size || 3) / 2 + 6 / S.cam.z) return true;
      return false;
    }
    if (o.type === 'connector') {
      const pl = connectorPolyline(o);
      if (!pl) return false;
      for (let i = 1; i < pl.pts.length; i++)
        if (distToSeg(p, pl.pts[i - 1], pl.pts[i]) < tol + 1) return true;
      return false;
    }
    if (o.type === 'flow' && o.variant === 'decision') {
      // diamond hit area
      const cx = o.x + o.w / 2, cy = o.y + o.h / 2;
      return Math.abs(p.x - cx) / (o.w / 2 + tol) + Math.abs(p.y - cy) / (o.h / 2 + tol) <= 1;
    }
    if (o.shape === 'line' || o.shape === 'arrow')
      return distToSeg(p, { x: o.x, y: o.y }, { x: o.x + o.w, y: o.y + o.h }) < tol + (o.size || 3);
    const b = bboxOf(o);
    return b && p.x >= b.x - tol && p.x <= b.x + b.w + tol && p.y >= b.y - tol && p.y <= b.y + b.h + tol;
  }
  function hitTest(p) {
    const objs = S.board.objects;
    for (let i = objs.length - 1; i >= 0; i--)
      if (objs[i].type !== 'connector' && pointInObj(p, objs[i])) return objs[i];
    for (let i = objs.length - 1; i >= 0; i--)
      if (objs[i].type === 'connector' && pointInObj(p, objs[i])) return objs[i];
    return null;
  }
  const RESIZABLE = ['note', 'image', 'shape', 'flow', 'portal'];
  const OPPOSITE = {
    se: (b) => ({ x: b.x, y: b.y }),          // drag se → nw stays fixed
    sw: (b) => ({ x: b.x + b.w, y: b.y }),
    ne: (b) => ({ x: b.x, y: b.y + b.h }),
    nw: (b) => ({ x: b.x + b.w, y: b.y + b.h }),
  };
  /** Which resize corner (if any) is under `p`? -> { id, handle } | null */
  function resizeHandleAt(p) {
    if (S.selection.size !== 1) return null;
    const o = findObj([...S.selection][0]);
    if (!o || !RESIZABLE.includes(o.type) || ['line', 'arrow'].includes(o.shape)) return null;
    const b = bboxOf(o), tol = 9 / S.cam.z;
    const corners = {
      se: { x: b.x + b.w, y: b.y + b.h },
      sw: { x: b.x, y: b.y + b.h },
      ne: { x: b.x + b.w, y: b.y },
      nw: { x: b.x, y: b.y },
    };
    for (const [k, c] of Object.entries(corners))
      if (Math.abs(p.x - c.x) < tol && Math.abs(p.y - c.y) < tol) return { id: o.id, handle: k };
    return null;
  }

  /* ------------------------------ tools ------------------------------- */
  const TOOL_CURSORS = {
    select: 'default', pan: 'grab', pen: 'crosshair', eraser: 'crosshair',
    note: 'copy', text: 'text', connector: 'crosshair', image: 'copy',
    shape: 'crosshair', flow: 'crosshair', portal: 'copy', comment: 'crosshair',
    laser: 'crosshair',
  };
  const PLACE_HINTS = {
    note: 'Note tool — click anywhere on the canvas to drop it',
    text: 'Text tool — click anywhere to place it (double-clicking empty canvas also makes text)',
    flow: 'Flow tool — click to place · press F to switch the shape',
    portal: 'Sub-board tool — click to place a portal window',
    comment: 'Comment tool — click a shape or empty canvas',
    connector: 'Connector — drag from one shape onto another',
    image: 'Image tool — click the canvas to choose where it goes',
    laser: 'Laser Pointer — click and drag to present live',
  };
  function setTool(t) {
    const changed = S.tool !== t;
    S.tool = t;
    if (changed && PLACE_HINTS[t]) toast(PLACE_HINTS[t]);
    // the quick-start overlay must never eat a click meant for an armed tool
    const es = $('#emptyState');
    if (es) es.classList.toggle('hidden', S.board.objects.length > 0 || !['select', 'pan'].includes(t));
    document.querySelectorAll('#toolbar .tool').forEach(b => {
      const dt = b.dataset.tool;
      const active = dt === t
        || (t === 'shape' && dt === S.shapeKind)
        || (t === 'flow' && dt === S.flowVariant);
      b.classList.toggle('active', active);
    });
    canvas.style.cursor = TOOL_CURSORS[t] || 'default';
  }

  const activePointers = new Map();
  let pendingImagePos = null;
  let pendingPortalResolve = null;
  const lastTap = { t: 0, x: 0, y: 0 }; // double-click detection (pointerdown's detail is unreliable)

  /* Focus guard: when a canvas click *opens* an inline editor, the mousedown
   * that immediately follows would normally blur it again (default focus
   * action) — which commits an empty editor and deletes the brand-new
   * object. Swallow exactly one mousedown default after an editor opens. */
  let editorGuard = false;
  function markEditorOpened() {
    editorGuard = true;
    setTimeout(() => { editorGuard = false; }, 0);
  }
  canvas.addEventListener('mousedown', (e) => {
    // Keep the browser's native focus-theft (mousedown on the unfocusable
    // canvas blurs the focused editor) from firing when this press either
    // (a) just opened an editor, or (b) is the second press of a double-click —
    // that press is part of "double-click to add", not a click-away.
    const isDblTap = performance.now() - lastTap.t < 350
      && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 8;
    if (editorGuard || isDblTap) e.preventDefault();
  });

  const ctxMenu = $('#ctxMenu');
  const dimModal = $('#dimModal');

  function closeCtxMenu() {
    if (ctxMenu) ctxMenu.classList.add('hidden');
  }

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const p = s2w({ x: e.clientX, y: e.clientY });
    const hit = hitTest(p);
    if (hit) {
      if (!S.selection.has(hit.id)) S.selection = new Set([hit.id]);
      if (ctxMenu) {
        ctxMenu.style.left = Math.min(innerWidth - 240, e.clientX) + 'px';
        ctxMenu.style.top = Math.min(innerHeight - 260, e.clientY) + 'px';
        ctxMenu.classList.remove('hidden');
        const cp = $('#ctxColorPicker');
        if (cp) cp.value = hit.color && hit.color.startsWith('#') ? hit.color : '#4f46e5';
      }
    } else {
      closeCtxMenu();
    }
  });
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointers.size === 2) { S.drag = { type: 'pinch', start: pinchInfo() }; return; }
    const p = s2w({ x: e.clientX, y: e.clientY });
    // A press anywhere on the canvas commits a floating editor (the canvas
    // isn't focusable, so browsers never blur the editor by themselves) —
    // EXCEPT the second press of a double-click: that press belongs to
    // "double-click to add", and treating it as a click-away would
    // commit-and-delete the object the first press may have just created
    // (the "things vanish when I double-click" glitch).
    const isDblTap = performance.now() - lastTap.t < 350
      && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 8;
    if (!isDblTap) { closeEditor(); closeCommentEditor(true); }
    if (S.space || S.tool === 'pan' || e.button === 1) {
      S.drag = {
        type: 'pan', sx: e.clientX, sy: e.clientY, cx: S.tgt.x, cy: S.tgt.y,
        vx: 0, vy: 0, px: e.clientX, py: e.clientY, pt: performance.now(),
      };
      return;
    }
    if (e.button !== 0) return;

    switch (S.tool) {
      case 'select': {
        const rs = resizeHandleAt(p);
        if (rs) {
          const o = findObj(rs.id);
          S.drag = {
            type: 'resize', id: o.id, handle: rs.handle, start: p,
            anchor: OPPOSITE[rs.handle](bboxOf(o)), ratio: o.ratio || 0,
            orig: { x: o.x, y: o.y, w: o.w, h: o.h },
          };
          return;
        }
        const hit = hitTest(p);
        if (hit) {
          if (e.shiftKey) { S.selection.has(hit.id) ? S.selection.delete(hit.id) : S.selection.add(hit.id); }
          else if (!S.selection.has(hit.id)) S.selection = new Set([hit.id]);
          if (S.selection.has(hit.id)) {
            const items = [...S.selection].map(id => {
              const o = findObj(id);
              return o && o.type !== 'connector' ? { id, x: o.x, y: o.y } : null;
            }).filter(Boolean);
            S.drag = { type: 'move', start: p, items, moved: false };
          } else S.drag = { type: 'idle' };
        } else {
          if (!e.shiftKey) S.selection.clear();
          S.drag = { type: 'marquee', start: p, cur: p };
        }
        break;
      }
      case 'pen': S.drag = { type: 'draw', points: [p], color: S.penColor, size: S.penSize }; break;
      case 'eraser': {
        S.drag = { type: 'erase' };
        const hit = hitTest(p);
        if (hit) eraseObj(hit);
        break;
      }
      case 'note': {
        const o = { id: uid(), type: 'note', x: p.x - 110, y: p.y - 90, w: 220, h: 180, text: '', color: S.noteColor, by: S.name };
        addObject(o);
        openEditor(o, { isNew: true });
        setTool('select');
        break;
      }
      case 'text': {
        const o = { id: uid(), type: 'text', x: p.x, y: p.y, w: 10, h: 30, text: '', size: 26, color: S.penColor, by: S.name };
        measureTextObj(o);
        addObject(o);
        openEditor(o, { isNew: true });
        setTool('select');
        break;
      }
      case 'flow': {
        const def = FLOW_DEFS[S.flowVariant];
        const o = {
          id: uid(), type: 'flow', variant: S.flowVariant,
          x: p.x - def.w / 2, y: p.y - def.h / 2, w: def.w, h: def.h,
          text: '', by: S.name,
        };
        addObject(o);
        openEditor(o, { isNew: true });
        setTool('select');
        break;
      }
      case 'portal': {
        send({ t: 'portal', label: 'Sub-board' });
        portalCreatePoint = p;
        setTool('select');
        break;
      }
      case 'laser': {
        S.drag = { type: 'laser', cur: p };
        send({ t: 'laser', x: p.x, y: p.y, active: true });
        break;
      }
      case 'comment': {
        const hit = hitTest(p);
        if (hit && hit.type !== 'connector') {
          const b = bboxOf(hit);
          openCommentEditor({ kind: 'object', objId: hit.id, x: b.x + b.w / 2, y: b.y, name: COMMENT_KIND_NAMES[hit.type] || 'Object' });
        } else {
          openCommentEditor({ kind: 'point', x: p.x, y: p.y, name: 'Canvas' });
        }
        setTool('select');
        break;
      }
      case 'shape': S.drag = { type: 'shape', start: p, cur: p }; break;
      case 'connector': {
        const hit = hitTest(p);
        if (hit && hit.type !== 'connector') S.drag = { type: 'connector', from: hit, cur: p };
        break;
      }
      case 'image':
        pendingImagePos = p;
        $('#filePicker').click();
        break;
    }
  });

  /* hover feedback for the select tool: corner handles + "move" over objects */
  const hoverCursor = throttle((p) => {
    if (S.tool !== 'select' || S.drag) return;
    const rs = resizeHandleAt(p);
    canvas.style.cursor = rs
      ? ((rs.handle === 'se' || rs.handle === 'nw') ? 'nwse-resize' : 'nesw-resize')
      : (hitTest(p) ? 'move' : 'default');
  }, 60);

  canvas.addEventListener('pointermove', (e) => {
    if (activePointers.has(e.pointerId)) activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = s2w({ x: e.clientX, y: e.clientY });
    sendCursor(p.x, p.y);
    const d = S.drag;
    if (!d) { hoverCursor(p); return; }
    if (d.type === 'pinch' && activePointers.size === 2) {
      const cur = pinchInfo();
      const st = d.start;
      const k = cur.dist / (st.dist || 1);
      S.cam.z = clamp(st.z * k, 0.08, 6);
      S.cam.x = cur.mid.x - st.midWorld.x * S.cam.z;
      S.cam.y = cur.mid.y - st.midWorld.y * S.cam.z;
      S.tgt.x = S.cam.x; S.tgt.y = S.cam.y; S.tgt.z = S.cam.z;
      updateZoomLabel();
      return;
    }
    switch (d.type) {
      case 'pan': {
        const px = d.cx + (e.clientX - d.sx);
        const py = d.cy + (e.clientY - d.sy);
        const now = performance.now();
        const dt = Math.max(1, now - d.pt);
        d.vx = (e.clientX - d.px) / dt; d.vy = (e.clientY - d.py) / dt;
        d.px = e.clientX; d.py = e.clientY; d.pt = now;
        S.cam.x = S.tgt.x = px;
        S.cam.y = S.tgt.y = py;
        break;
      }
      case 'draw': {
        const last = d.points[d.points.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) > 1.5 / S.cam.z) d.points.push(p);
        break;
      }
      case 'shape': case 'connector': case 'marquee': d.cur = p; break;
      case 'laser': {
        d.cur = p;
        send({ t: 'laser', x: p.x, y: p.y, active: true });
        break;
      }
      case 'move': {
        let dx = p.x - d.start.x, dy = p.y - d.start.y;
        if (!d.moved && Math.hypot(dx, dy) > 2 / S.cam.z) d.moved = true;
        for (const it of d.items) livePatch(it.id, { x: it.x + dx, y: it.y + dy });
        break;
      }
      case 'resize': {
        const o = findObj(d.id); if (!o) break;
        // the grabbed corner follows the pointer, the opposite corner stays put
        let w = Math.abs(p.x - d.anchor.x), h = Math.abs(p.y - d.anchor.y);
        if (o.type === 'image' && d.ratio) {
          // ratio lock: same scale on both axes, driven by the bigger movement
          const k = Math.max(w / Math.max(d.orig.w, 1), h / Math.max(d.orig.h, 1));
          w = d.orig.w * k; h = d.orig.h * k;
        }
        w = Math.max(30, w); h = Math.max(24, h);
        const x = d.handle.includes('w') ? d.anchor.x - w : d.anchor.x;
        const y = d.handle.includes('n') ? d.anchor.y - h : d.anchor.y;
        livePatch(d.id, { x, y, w, h });
        break;
      }
      case 'erase': {
        const hit = hitTest(p);
        if (hit) eraseObj(hit);
        break;
      }
    }
  });

  function pinchInfo() {
    const pts = [...activePointers.values()];
    const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    return { mid, midWorld: s2w(mid), dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y), z: S.cam.z };
  }

  let portalCreatePoint = null;
  function endDrag(e) {
    activePointers.delete(e.pointerId);
    lastTap.t = performance.now(); lastTap.x = e.clientX; lastTap.y = e.clientY;
    const d = S.drag;
    if (!d) return;
    if (d.type === 'pinch') { S.drag = null; return; }
    S.drag = null;
    const p = s2w({ x: e.clientX, y: e.clientY });

    switch (d.type) {
      case 'pan': {
        // fling: keep the velocity, let the easing brake it smoothly
        const mag = Math.hypot(d.vx, d.vy);
        if (mag > 0.12) {
          const k = Math.min(1, 1.7 / mag); // cap fling speed
          S.tgt.x = S.cam.x + d.vx * k * 160;
          S.tgt.y = S.cam.y + d.vy * k * 160;
        }
        break;
      }
      case 'draw':
        if (d.points.length > 1) addObject({ id: uid(), type: 'stroke', points: d.points, x: 0, y: 0, w: 0, h: 0, color: d.color, size: d.size, by: S.name });
        break;
      case 'shape': {
        const w = p.x - d.start.x, h = p.y - d.start.y;
        if (Math.hypot(w, h) > 4 / S.cam.z) {
          let x = d.start.x, y = d.start.y, ww = w, hh = h;
          if (S.shapeKind === 'rect' || S.shapeKind === 'ellipse') {
            if (ww < 0) { x += ww; ww = -ww; }
            if (hh < 0) { y += hh; hh = -hh; }
          }
          addObject({ id: uid(), type: 'shape', shape: S.shapeKind, x, y, w: ww, h: hh, color: S.penColor, size: S.penSize, by: S.name });
        }
        break;
      }
      case 'connector': {
        const target = hitTest(p);
        const style = (d.from.type === 'flow' || (target && target.type === 'flow')) ? 'elbow' : 'curved';
        if (target && target.type !== 'connector' && target.id !== d.from.id) {
          addObject({
            id: uid(), type: 'connector', from: d.from.id, to: target.id, style,
            label: '', x: 0, y: 0, w: 0, h: 0, color: style === 'elbow' ? '#7a7f96' : '#9aa3b8', by: S.name,
          });
        } else if (!target) {
          const node = { id: uid(), type: 'node', x: p.x - 45, y: p.y - 22, w: 90, h: 44, text: '', color: '#eceaff', by: S.name };
          const conn = {
            id: uid(), type: 'connector', from: d.from.id, to: node.id, style: 'curved', label: '',
            x: 0, y: 0, w: 0, h: 0, color: '#9aa3b8', by: S.name,
          };
          applyOpLocal({ kind: 'add', obj: node }); applyOpLocal({ kind: 'add', obj: conn });
          send({ t: 'op', op: { kind: 'add', obj: node } });
          send({ t: 'op', op: { kind: 'add', obj: conn } });
          pushHistory(
            [{ kind: 'add', obj: node }, { kind: 'add', obj: conn }],
            [{ kind: 'delete', id: conn.id }, { kind: 'delete', id: node.id }],
          );
          openEditor(node, { isNew: true });
        }
        break;
      }
      case 'marquee': {
        const x = Math.min(d.start.x, d.cur.x), y = Math.min(d.start.y, d.cur.y);
        const w = Math.abs(d.cur.x - d.start.x), h = Math.abs(d.cur.y - d.start.y);
        if (w * S.cam.z > 3 || h * S.cam.z > 3) {
          for (const o of S.board.objects) {
            const b = bboxOf(o);
            if (b && b.x < x + w && b.x + b.w > x && b.y < y + h && b.y + b.h > y) S.selection.add(o.id);
          }
        }
        break;
      }
      case 'move':
        flushNow();
        if (d.moved) {
          const dx = p.x - d.start.x, dy = p.y - d.start.y;
          const fwd = [], back = [];
          for (const it of d.items) {
            fwd.push({ kind: 'update', id: it.id, patch: { x: it.x + dx, y: it.y + dy } });
            back.push({ kind: 'update', id: it.id, patch: { x: it.x, y: it.y } });
          }
          pushHistory(fwd, back);
        }
        break;
      case 'laser': {
        const p = s2w({ x: e.clientX, y: e.clientY });
        send({ t: 'laser', x: p.x, y: p.y, active: false });
        break;
      }
      case 'resize': {
        flushNow();
        const o = findObj(d.id);
        if (o && (o.w !== d.orig.w || o.h !== d.orig.h || o.x !== d.orig.x || o.y !== d.orig.y)) {
          pushHistory(
            [{ kind: 'update', id: d.id, patch: { x: o.x, y: o.y, w: o.w, h: o.h } }],
            [{ kind: 'update', id: d.id, patch: { ...d.orig } }],
          );
        }
        break;
      }
    }
  }
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  function eraseObj(hit) {
    const removed = removeObjects([hit.id]);
    if (!removed.length) return;
    send({ t: 'op', op: { kind: 'delete', id: hit.id } });
    pushHistory([{ kind: 'delete', id: hit.id }], removed.slice().reverse().map(o => ({ kind: 'add', obj: o })));
  }

  canvas.addEventListener('dblclick', (e) => {
    // the first press of this double-click may already have opened an editor
    // (armed note/text/flow tool) — don't stack another object on top of it
    if (editing || commentEditorEl) return;
    const p = s2w({ x: e.clientX, y: e.clientY });
    const hit = hitTest(p);
    if (!hit) {
      // double-click empty canvas in select mode drops a text field right there
      if (S.tool === 'select') {
        const o = { id: uid(), type: 'text', x: p.x, y: p.y - 13, w: 10, h: 30, text: '', size: 26, color: S.penColor, by: S.name };
        measureTextObj(o);
        addObject(o);
        openEditor(o, { isNew: true });
      }
      return;
    }
    if (['note', 'node', 'text', 'flow'].includes(hit.type)) openEditor(hit, {});
    else if (hit.type === 'connector') openEditor(hit, { prop: 'label' });
    else if (hit.type === 'portal') openPortal(hit);
  });

  /* wheel zoom */
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    closeEditor(); // zooming means you're done writing — commit any open editor
    closeCommentEditor(true);
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016));
    zoomAt({ x: e.clientX, y: e.clientY }, S.cam.z * factor);
  }, { passive: false });
  function zoomAt(screenPt, zNew) {
    zNew = clamp(zNew, 0.08, 6);
    const t = S.tgt;
    const wx = (screenPt.x - t.x) / t.z, wy = (screenPt.y - t.y) / t.z;
    t.z = zNew;
    t.x = screenPt.x - wx * zNew;
    t.y = screenPt.y - wy * zNew;
    updateZoomLabel();
  }
  function updateZoomLabel() { $('#zoomLabel').textContent = Math.round(S.tgt.z * 100) + '%'; }
  function fitView(instant) {
    let minX = 1e18, minY = 1e18, maxX = -1e18, maxY = -1e18, any = false;
    for (const o of S.board.objects) {
      const b = bboxOf(o); if (!b) continue;
      any = true;
      minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h);
    }
    if (!any) return;
    const pad = 90;
    const z = clamp(Math.min((innerWidth - pad * 2) / (maxX - minX || 1), (innerHeight - pad * 2) / (maxY - minY || 1)), 0.08, 2);
    S.tgt.z = z;
    S.tgt.x = innerWidth / 2 - ((minX + maxX) / 2) * z;
    S.tgt.y = innerHeight / 2 - ((minY + maxY) / 2) * z;
    if (instant) { S.cam.x = S.tgt.x; S.cam.y = S.tgt.y; S.cam.z = S.tgt.z; }
    updateZoomLabel();
  }

  /* --------------------------- text editor ---------------------------- */
  const editorHost = $('#editorHost');
  let editing = null;

  function openEditor(o, { isNew = false, prop = 'text' } = {}) {
    closeEditor();
    // committing the previous editor may have deleted the very object we were
    // asked to edit (empty brand-new object) — never open an editor for a ghost
    if (o && o.id && !findObj(o.id)) return;
    editing = { obj: o, isNew, prop, before: o[prop] || '' };
    const ta = document.createElement('textarea');
    ta.value = o[prop] || '';
    ta.spellcheck = false;

    let sp, wpx, fontPx = 15 * S.cam.z, bg = 'rgba(255,255,255,.96)', align = 'left', single = false;
    if (prop === 'label' && o.type === 'connector') {
      const mp = connectorLabelPos(o) || centerOf(o) || { x: 0, y: 0 };
      sp = w2s({ x: mp.x - 70, y: mp.y - 18 });
      wpx = 140 * S.cam.z;
      fontPx = 12 * S.cam.z;
      align = 'center'; single = true;
      ta.placeholder = 'Label (e.g. Yes / No)';
    } else if (o.type === 'portal') {
      sp = w2s({ x: o.x, y: o.y });
      wpx = o.w * S.cam.z;
      fontPx = 13 * S.cam.z;
      ta.placeholder = 'Sub-board name';
      single = true;
    } else {
      const b = bboxOf(o);
      sp = w2s({ x: b.x, y: b.y });
      wpx = Math.max(b.w, o.type === 'note' ? 180 : 120) * S.cam.z;
      fontPx = (o.type === 'text' ? o.size : o.type === 'flow' ? 14 : 15) * S.cam.z;
      if (o.type === 'note') bg = o.color;
      if (o.type === 'node') bg = o.color || '#eceaff';
      if (o.type === 'flow') { bg = o.color || (FLOW_DEFS[o.variant] || {}).fill || '#fff'; align = 'center'; const def = FLOW_DEFS[o.variant] || {}; ta.style.color = def.text || '#20222b'; }
      if (o.type === 'node') align = 'center';
      ta.placeholder = 'Type… (**bold** *italic* `code` @name)';
    }
    let mentionCtl = null;
    ta.style.left = sp.x + 'px';
    ta.style.top = sp.y + 'px';
    ta.style.width = wpx + 'px';
    ta.style.minHeight = (single ? fontPx * 2.2 : fontPx * 2.6) + 'px';
    ta.style.fontSize = fontPx + 'px';
    ta.style.fontWeight = (o.type === 'node' || o.type === 'flow' || o.type === 'portal') ? '600' : '500';
    ta.style.background = bg;
    ta.style.textAlign = align;
    editorHost.appendChild(ta);
    ta.focus();
    markEditorOpened();
    if (isNew) ta.select();
    if (prop === 'text') mentionCtl = attachMentionPop(ta, () => ta.getBoundingClientRect());

    // the box grows with its content, and stays inside the viewport
    const grow = () => {
      ta.style.height = 'auto';
      ta.style.height = Math.min(ta.scrollHeight + 2, Math.max(140, innerHeight * 0.72)) + 'px';
    };
    ta.addEventListener('input', grow);
    requestAnimationFrame(() => {
      grow();
      const r = ta.getBoundingClientRect();
      if (r.right > innerWidth - 8) ta.style.left = Math.max(8, innerWidth - r.width - 10) + 'px';
      if (r.bottom > innerHeight - 8) ta.style.top = Math.max(8, innerHeight - r.height - 10) + 'px';
    });

    const commit = () => {
      const ctxE = editing;
      if (!ctxE) return;
      editing = null;
      ta.remove();
      const val = ta.value;
      const obj = ctxE.obj, before = ctxE.before;
      if (ctxE.isNew && !val.trim() && ['note', 'node', 'text', 'flow'].includes(obj.type)) {
        const removed = removeObjects([obj.id]);
        send({ t: 'op', op: { kind: 'delete', id: obj.id } });
        // replace the "add" entry with a no-op pair (object never really existed for others)
        const h = S.undoStack[S.undoStack.length - 1];
        if (h && h.fwd.length === 1 && h.fwd[0].kind === 'add' && h.fwd[0].obj.id === obj.id) S.undoStack.pop();
        return;
      }
      if (val === before) return;
      const patch = { [ctxE.prop]: val };
      const beforePatch = { [ctxE.prop]: before };
      if (ctxE.prop === 'text') {
        if (obj.type === 'node') { const t = { ...obj, text: val }; measureNode(t); patch.w = t.w; patch.h = t.h; beforePatch.w = obj.w; beforePatch.h = obj.h; }
        if (obj.type === 'text') { const t = { ...obj, text: val }; measureTextObj(t); patch.w = t.w; patch.h = t.h; beforePatch.w = obj.w; beforePatch.h = obj.h; }
        if (obj.type === 'note') {
          const need = noteNeededHeight({ ...obj, text: val });
          if (need > obj.h) { patch.h = need; beforePatch.h = obj.h; } // grow so nothing is hidden
        }
      }
      patchObject(obj.id, patch, beforePatch);
      if (obj.type === 'portal') syncFloaterTitle(findObj(obj.id));
    };
    ta.addEventListener('blur', commit);
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { ta.value = editing ? editing.before : ''; ta.blur(); }
      if (e.key === 'Enter' && (single || e.ctrlKey || e.metaKey)) ta.blur();
    });
  }
  /** Close the inline editor; by default the current text is committed (blur). */
  function closeEditor(commit = true) {
    if (!editing) return;
    const ta = editorHost.querySelector('textarea');
    if (commit && ta && document.activeElement === ta) { ta.blur(); return; } // blur handler commits
    editing = null;
    if (ta) ta.remove();
  }
  function updateEmptyState() {
    const es = $('#emptyState');
    if (es) es.classList.toggle('hidden', S.board.objects.length > 0 || !['select', 'pan'].includes(S.tool));
  }

  /* ------------------- markdown rendering (notes/text) ----------------- */
  function mdRuns(line) {
    const runs = [];
    const re = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|@[A-Za-z][\w.-]*)/g;
    let last = 0, m;
    while ((m = re.exec(line))) {
      if (m.index > last) runs.push({ s: line.slice(last, m.index), k: '' });
      const t = m[0];
      if (t.startsWith('**')) runs.push({ s: t.slice(2, -2), k: 'bold' });
      else if (t.startsWith('*')) runs.push({ s: t.slice(1, -1), k: 'italic' });
      else if (t.startsWith('`')) runs.push({ s: t.slice(1, -1), k: 'code' });
      else runs.push({ s: t, k: 'mention' });
      last = m.index + t.length;
    }
    if (last < line.length) runs.push({ s: line.slice(last), k: '' });
    return runs;
  }
  function mdFont(size, weight, italic, mono) {
    return `${italic ? 'italic ' : ''}${weight} ${size}px ${mono ? 'ui-monospace, Menlo, monospace' : 'ui-sans-serif, system-ui, sans-serif'}`;
  }
  /** Draw one line with inline **bold** *italic* `code` @mention styling. */
  function fillMdLine(c, line, x, y, o) {
    const prevFill = c.fillStyle;
    let cx = x;
    for (const r of mdRuns(line)) {
      c.font = mdFont(o.size, r.k === 'bold' ? 700 : (r.k === 'code' ? 500 : o.weight), r.k === 'italic', r.k === 'code');
      c.fillStyle = r.k === 'mention' ? '#5b5bd6' : r.k === 'code' ? '#0b7285' : o.color;
      c.fillText(r.s, cx, y);
      cx += c.measureText(r.s).width;
    }
    c.fillStyle = prevFill;
    c.font = mdFont(o.size, o.weight, false, false);
    return cx - x;
  }
  /* Rich wrapping: parse inline formatting FIRST, then wrap the styled tokens,
   * so **a bold phrase** stays bold even when it wraps across lines. */
  function wrapRich(c, para, maxW, o) {
    const tokens = [];
    for (const r of mdRuns(para)) {
      for (const part of r.s.split(/(\s+)/)) {
        if (!part) continue;
        tokens.push({ t: part, k: r.k, space: /^\s+$/.test(part) });
      }
    }
    const runFont = (k) => mdFont(o.size, k === 'bold' ? 700 : (k === 'code' ? 500 : o.weight), k === 'italic', k === 'code');
    const widthOf = (t, k) => { c.font = runFont(k); return c.measureText(t).width; };
    const lines = [];
    let runs = [], w = 0;
    for (const tok of tokens) {
      if (tok.space) {
        if (runs.length) { const sp = { s: ' ', k: tok.k }; runs.push(sp); w += widthOf(' ', tok.k); }
        continue;
      }
      const tw = widthOf(tok.t, tok.k);
      if (w + tw > maxW && runs.length) { lines.push(runs); runs = []; w = 0; }
      runs.push({ s: tok.t, k: tok.k }); w += tw;
    }
    if (runs.length) lines.push(runs);
    return lines.length ? lines : [[]];
  }
  /** Draw one line of pre-styled runs. */
  function fillRunsLine(c, runs, x, y, o) {
    let cx = x;
    for (const r of runs) {
      c.font = mdFont(o.size, r.k === 'bold' ? 700 : (r.k === 'code' ? 500 : o.weight), r.k === 'italic', r.k === 'code');
      c.fillStyle = r.k === 'mention' ? '#5b5bd6' : r.k === 'code' ? '#0b7285' : o.color;
      c.fillText(r.s, cx, y);
      cx += c.measureText(r.s).width;
    }
    return cx - x;
  }

  /** Safe HTML with inline markdown (for the comments panel). */
  function mdHtml(text) {
    let h = esc(text);
    h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    h = h.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    h = h.replace(/@([A-Za-z][\w.-]*)/g, (m0, n) => {
      const real = [...S.roster].find(r => r.toLowerCase() === n.toLowerCase());
      return real ? `<span class="mention">@${esc(real)}</span>` : '@' + esc(n);
    });
    return h;
  }
  function extractMentions(text) {
    const out = [], seen = new Set();
    for (const mm of text.matchAll(/@([A-Za-z][\w.-]*)/g)) {
      const q = mm[1].toLowerCase();
      const real = [...S.roster].find(r => r.toLowerCase() === q);
      if (!seen.has(q)) { seen.add(q); out.push({ to: real || mm[1], norm: q }); }
    }
    return out;
  }

  /* --------------------------- @mention popover ------------------------ */
  function attachMentionPop(ta, anchorRect) {
    const pop = $('#mentionPop');
    let list = [], selIdx = 0, atStart = -1, open = false;
    const close = () => { open = false; pop.classList.add('hidden'); };
    const renderPop = () => {
      pop.innerHTML = '';
      list.forEach((n, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'mention-item' + (i === selIdx ? ' active' : '');
        b.innerHTML = `<span class="dot"></span>${esc(n)}`;
        b.addEventListener('mousedown', (e) => { e.preventDefault(); pick(i); });
        pop.appendChild(b);
      });
    };
    const update = () => {
      const upto = ta.value.slice(0, ta.selectionStart);
      const m = /(?:^|\s)@([\w.-]*)$/.exec(upto);
      if (!m) return close();
      atStart = ta.selectionStart - m[1].length;
      const q = m[1].toLowerCase();
      list = [...S.roster]
        .filter(n => n.toLowerCase().includes(q) && n.toLowerCase() !== S.name.toLowerCase())
        .sort((a, b) => a.toLowerCase().indexOf(q) - b.toLowerCase().indexOf(q))
        .slice(0, 6);
      if (!list.length) return close();
      open = true; selIdx = 0; renderPop();
      const r = anchorRect();
      pop.style.left = r.left + 'px';
      pop.style.top = (r.bottom + 6) + 'px';
      pop.classList.remove('hidden');
    };
    const pick = (i) => {
      const n = list[i];
      ta.value = ta.value.slice(0, atStart) + '@' + n + ' ' + ta.value.slice(ta.selectionStart);
      const pos = atStart + n.length + 2;
      close();
      ta.focus();
      ta.setSelectionRange(pos, pos);
      ta.dispatchEvent(new Event('input', { bubbles: false }));
    };
    ta.addEventListener('input', update);
    ta.addEventListener('keydown', (e) => {
      if (!open) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); e.stopImmediatePropagation(); selIdx = (selIdx + 1) % list.length; renderPop(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); selIdx = (selIdx - 1 + list.length) % list.length; renderPop(); }
      else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); pick(selIdx); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    }, true);
    ta.addEventListener('blur', () => setTimeout(close, 150));
    return { close };
  }

  /* ------------------------------ comments ----------------------------- */
  const COMMENT_KIND_NAMES = {
    note: 'Sticky note', node: 'Mind-map node', text: 'Text', flow: 'Flow shape',
    shape: 'Shape', image: 'Image', portal: 'Sub-board', stroke: 'Sketch',
  };
  function commentAnchor(cm) {
    if (!cm.target) return null;
    if (cm.target.kind === 'object') {
      const o = findObj(cm.target.objId);
      if (!o) return null;
      const b = bboxOf(o);
      return b ? { x: b.x + b.w / 2, y: b.y, cx: b.x + b.w / 2, cy: b.y + b.h / 2 } : null;
    }
    return { x: cm.target.x, y: cm.target.y, cx: cm.target.x, cy: cm.target.y };
  }
  function drawCommentPins(c) {
    if (!S.comments.length) return;
    const perKey = new Map(), counts = new Map();
    for (const cm of S.comments) {
      if (!cm.target) continue;
      const key = cm.target.kind === 'object' ? 'o:' + cm.target.objId : 'p:' + Math.round(cm.target.x) + ':' + Math.round(cm.target.y);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    for (const cm of S.comments) {
      const a = commentAnchor(cm);
      if (!a) continue;
      const key = cm.target.kind === 'object' ? 'o:' + cm.target.objId : 'p:' + Math.round(cm.target.x) + ':' + Math.round(cm.target.y);
      const n = (perKey.get(key) || 0) + 1;
      perKey.set(key, n);
      const r = 10, py = a.y - r - 6;
      c.beginPath(); c.arc(a.x, py, r, 0, Math.PI * 2);
      c.fillStyle = cm.color || '#e0533d'; c.fill();
      c.strokeStyle = '#fff'; c.lineWidth = 1.8; c.stroke();
      c.beginPath(); c.moveTo(a.x - 3.5, a.y - 7); c.lineTo(a.x, a.y); c.lineTo(a.x + 3.5, a.y - 7); c.closePath();
      c.fillStyle = cm.color || '#e0533d'; c.fill();
      c.fillStyle = '#fff';
      c.font = '800 9px ui-sans-serif, system-ui, sans-serif';
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(counts.get(key) > 1 ? String(n) : String((cm.author || '?').trim().slice(0, 1).toUpperCase()), a.x, py + 0.5);
      c.textAlign = 'left'; c.textBaseline = 'alphabetic';
    }
  }
  function timeAgo(ts) {
    const s = Math.max(1, ((Date.now() - ts) / 1000) | 0);
    if (s < 60) return s + 's';
    if (s < 3600) return ((s / 60) | 0) + 'm';
    if (s < 86400) return ((s / 3600) | 0) + 'h';
    return ((s / 86400) | 0) + 'd';
  }
  function jumpToComment(cm) {
    const a = commentAnchor(cm);
    if (!a) return toast('That shape was deleted');
    const z = Math.max(S.tgt.z, 0.9);
    S.tgt.z = z;
    S.tgt.x = innerWidth / 2 - a.cx * z;
    S.tgt.y = innerHeight / 2 - a.cy * z;
    updateZoomLabel();
  }
  function renderComments() {
    const badge = $('#commentsBadge');
    badge.classList.toggle('hidden', !S.unread);
    badge.textContent = S.unread;

    const mine = S.comments.filter(cm => cm.mentions && cm.mentions.some(x => x.norm === S.name.toLowerCase()));
    const mBox = $('#cpMentions'), mList = $('#cpMentionList');
    mBox.classList.toggle('hidden', !mine.length);
    mList.innerHTML = '';
    for (const cm of mine.slice(-8).reverse()) {
      const row = document.createElement('div');
      row.className = 'cp-mention-row';
      row.innerHTML = `<div class="cp-head"><span class="dot" style="background:${cm.color || '#999'}"></span><span class="nm">${esc(cm.author)} mentioned you</span><span class="tm">${timeAgo(cm.at)}</span></div><div class="cp-text">${mdHtml(cm.text)}</div>`;
      row.onclick = () => jumpToComment(cm);
      mList.appendChild(row);
    }

    const listEl = $('#cpList');
    listEl.innerHTML = '';
    if (!S.comments.length) {
      listEl.innerHTML = '<p class="hp-empty">No comments yet. Select a shape and press M — or press M and click the canvas.</p>';
    }
    for (const cm of [...S.comments].reverse()) {
      const row = document.createElement('div');
      row.className = 'cp-row';
      row.innerHTML = `<div class="cp-head"><span class="dot" style="background:${cm.color || '#999'}"></span><span class="nm">${esc(cm.author)}</span><span class="tm">${timeAgo(cm.at)}</span></div>
        ${cm.targetName ? `<div class="cp-target">on ${esc(cm.targetName)}</div>` : ''}
        <div class="cp-text">${mdHtml(cm.text)}</div>`;
      const acts = document.createElement('div');
      acts.className = 'cp-actions';
      const go = document.createElement('button');
      go.textContent = 'Go to';
      go.onclick = () => jumpToComment(cm);
      const res = document.createElement('button');
      res.textContent = 'Resolve';
      res.onclick = () => {
        const i = S.comments.findIndex(x => x.id === cm.id);
        if (i >= 0) S.comments.splice(i, 1);
        send({ t: 'resolve', cid: cm.id });
        renderComments();
      };
      acts.append(go, res);
      row.appendChild(acts);
      listEl.appendChild(row);
    }
  }
  function handlePing(mn) {
    S.unread++;
    renderComments();
    toast(`@${mn.by} mentioned you${mn.targetName ? ' on ' + mn.targetName : ''}`);
  }

  let commentEditorEl = null;
  function openCommentEditor(target) {
    closeCommentEditor(false);
    closeEditor();
    const wrap = document.createElement('div');
    wrap.className = 'comment-editor';
    const ta = document.createElement('textarea');
    ta.rows = 3;
    ta.placeholder = 'Comment… (@name to mention)';
    const hint = document.createElement('div');
    hint.className = 'ce-hint';
    hint.textContent = '**bold** *italic* `code` @name · Ctrl+Enter or click away to post · Esc to cancel';
    const ax = document.createElement('button');
    ax.className = 'ce-x'; ax.title = 'Cancel'; ax.textContent = '×';
    ax.onclick = () => closeCommentEditor(false);
    wrap.append(ta, hint, ax);
    editorHost.appendChild(wrap);
    commentEditorEl = wrap;
    const p = w2s(target);
    wrap.style.left = clamp(p.x - 130, 8, innerWidth - 280) + 'px';
    wrap.style.top = clamp(p.y - 150, 8, innerHeight - 200) + 'px';
    attachMentionPop(ta, () => wrap.getBoundingClientRect());
    ta.focus();
    markEditorOpened();

    const commit = () => {
      const text = ta.value.trim();
      if (!text) return;
      const mentions = extractMentions(text);
      const t = target.kind === 'object' ? { kind: 'object', objId: target.objId } : { kind: 'point', x: target.x, y: target.y };
      const c = { id: uid(), target: t, targetName: target.name || '', text, mentions, author: S.name, color: S.color, at: Date.now(), resolved: false };
      S.comments.push(c);
      send({ t: 'comment', id: c.id, target: t, targetName: c.targetName, text, mentions });
      renderComments();
    };
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) closeCommentEditor(true);
      else if (e.key === 'Escape') closeCommentEditor(false);
    });
    ta.addEventListener('blur', () => setTimeout(() => { if (commentEditorEl === wrap) closeCommentEditor(true); }, 180));
    wrap._commit = commit;
  }
  function closeCommentEditor(commit) {
    if (!commentEditorEl) return;
    const el = commentEditorEl;
    commentEditorEl = null;          // detach first — commit() must not re-enter
    if (commit && el._commit) el._commit();
    el.remove();
  }

  /* ------------------- viewport sharing (follow view) ------------------ */
  let lastViewSig = '';
  function camStream() {
    if (!S.sharing) return;
    const now = Date.now();
    if (now - (S._vs || 0) < 120) return;
    const t = S.tgt;
    const sig = [t.x, t.y, t.z, innerWidth, innerHeight].map(v => Math.round(v)).join(',');
    if (sig === lastViewSig) return;
    lastViewSig = sig; S._vs = now;
    send({ t: 'view', tx: t.x, ty: t.y, tz: t.z, vw: innerWidth, vh: innerHeight });
  }
  function setSharing(on) {
    if (S.role !== 'host') return;
    S.sharing = on;
    send({ t: 'tp', mode: on ? 'all' : 'off' });
    updateFollowUI();
    toast(on ? 'Sharing your view — everyone follows along' : 'Stopped sharing your view');
  }
  function setFollowing(on) {
    S.follow.active = on;
    if (on) send({ t: 'tp', mode: 'sub' });
    updateFollowUI();
    toast(on ? 'Following ' + ((S.hostSharing && S.hostSharing.name) || 'the host') : 'Stopped following');
  }
  function updateFollowUI() {
    const btn = $('#followBtn');
    const vs = $('#viewState');
    if (S.sharing) { vs.textContent = 'Sharing your view'; vs.classList.remove('hidden'); }
    else if (S.follow.active) { vs.textContent = 'Following ' + ((S.hostSharing && S.hostSharing.name) || 'host'); vs.classList.remove('hidden'); }
    else vs.classList.add('hidden');
    btn.classList.toggle('active', !!S.sharing);
    btn.classList.toggle('following', !S.sharing && S.follow.active);
  }
  function handleHostTp(m) {
    S.hostSharing = m.sharing ? { name: m.name } : null;
    if (m.view) S.lastHostView = m.view;
    if (!m.sharing && S.follow.active) { S.follow.active = false; toast((m.name ? m.name : 'The host') + ' stopped sharing'); }
    updateFollowUI();
  }
  function handleView(m) {
    if (m.role !== 'host') return;
    S.lastHostView = m;
    if (S.follow.active) applyView(m);
  }
  function applyView(m) {
    const z = clamp(Math.min(innerWidth * m.tz / m.vw, innerHeight * m.tz / m.vh), 0.08, 6);
    const cx = (m.vw / 2 - m.tx) / m.tz, cy = (m.vh / 2 - m.ty) / m.tz;
    S.tgt.z = z;
    S.tgt.x = innerWidth / 2 - cx * z;
    S.tgt.y = innerHeight / 2 - cy * z;
    updateZoomLabel();
  }
  function handleViewOff() {
    if (S.follow.active) { S.follow.active = false; updateFollowUI(); }
  }

  /* --------------------------- portals / floaters --------------------- */
  const floatersHost = $('#floaters');
  let floatZ = 50;

  function requestGrant(ref) {
    if (S.grants.has(ref)) return Promise.resolve(S.grants.get(ref));
    if (S.grantWaiters.has(ref)) {
      return new Promise((res) => { const prev = S.grantWaiters.get(ref); S.grantWaiters.set(ref, (t) => { prev(t); res(t); }); });
    }
    return new Promise((res, rej) => {
      S.grantWaiters.set(ref, res);
      send({ t: 'grant', ref });
      setTimeout(() => { if (S.grantWaiters.has(ref)) { S.grantWaiters.delete(ref); rej(new Error('grant timeout')); } }, 4000);
    });
  }

  function openPortal(o) {
    const ref = o.ref;
    if (S.floaters.has(ref)) {
      const el = S.floaters.get(ref);
      el.style.zIndex = ++floatZ;
      return;
    }
    toast('Opening sub-board…');
    requestGrant(ref).then(token => {
      const el = document.createElement('div');
      el.className = 'floater';
      const vw = Math.min(innerWidth * 0.62, 900), vh = Math.min(innerHeight * 0.66, 640);
      el.style.left = ((innerWidth - vw) / 2 + (S.floaters.size * 30)) + 'px';
      el.style.top = ((innerHeight - vh) / 2 + (S.floaters.size * 24)) + 'px';
      el.style.width = vw + 'px';
      el.style.height = vh + 'px';
      el.style.zIndex = ++floatZ;

      const head = document.createElement('div');
      head.className = 'floater-head';
      head.innerHTML = `
        <svg class="floater-glyph" viewBox="0 0 24 24"><rect x="3" y="3" width="13" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="10" y="10" width="11" height="11" rx="2" fill="currentColor" opacity="0.85"/><rect x="13.5" y="13.5" width="4" height="4" rx="0.8" fill="#fff"/></svg>
        <span class="floater-title" title="Double-click to rename"></span>
        <button class="floater-btn f-pop" title="Open in new tab"><svg viewBox="0 0 24 24" width="15" height="15"><path d="M14 4h6v6M20 4l-9 9M9 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
        <button class="floater-btn f-close" title="Close"><svg viewBox="0 0 24 24" width="15" height="15"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>`;
      const titleEl = head.querySelector('.floater-title');
      titleEl.textContent = o.label || 'Sub-board';
      const url = `/r/${ref}?embed=1&grant=${encodeURIComponent(token)}`;
      head.querySelector('.f-pop').onclick = () => window.open(`/r/${ref}?grant=${encodeURIComponent(token)}`, '_blank');
      head.querySelector('.f-close').onclick = () => { el.remove(); S.floaters.delete(ref); };
      titleEl.addEventListener('dblclick', () => {
        const input = document.createElement('input');
        input.value = o.label || 'Sub-board';
        titleEl.textContent = '';
        titleEl.appendChild(input);
        input.focus(); input.select();
        const done = () => {
          const v = input.value.trim() || 'Sub-board';
          titleEl.textContent = v;
          if (v !== o.label) patchObject(o.id, { label: v }, { label: o.label });
        };
        input.addEventListener('blur', done);
        input.addEventListener('keydown', (ev) => { ev.stopPropagation(); if (ev.key === 'Enter') input.blur(); if (ev.key === 'Escape') { input.value = o.label; input.blur(); } });
      });

      const body = document.createElement('div');
      body.className = 'floater-body';
      const frame = document.createElement('iframe');
      frame.src = url;
      frame.setAttribute('allow', 'clipboard-read; clipboard-write');
      body.appendChild(frame);

      const rz = document.createElement('div');
      rz.className = 'floater-resize';

      el.append(head, body, rz);
      floatersHost.appendChild(el);
      S.floaters.set(ref, el);

      // drag + resize
      head.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.floater-btn') || e.target.tagName === 'INPUT') return;
        el.style.zIndex = ++floatZ;
        const sx = e.clientX, sy = e.clientY, ox = el.offsetLeft, oy = el.offsetTop;
        head.setPointerCapture(e.pointerId);
        const mv = (ev) => {
          el.style.left = clamp(ox + ev.clientX - sx, -el.offsetWidth + 80, innerWidth - 80) + 'px';
          el.style.top = clamp(oy + ev.clientY - sy, 0, innerHeight - 40) + 'px';
        };
        const up = () => { head.removeEventListener('pointermove', mv); head.removeEventListener('pointerup', up); };
        head.addEventListener('pointermove', mv);
        head.addEventListener('pointerup', up);
      });
      el.addEventListener('pointerdown', () => { el.style.zIndex = ++floatZ; });
      rz.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        rz.setPointerCapture(e.pointerId);
        const sx = e.clientX, sy = e.clientY, ow = el.offsetWidth, oh = el.offsetHeight;
        const mv = (ev) => {
          el.style.width = Math.max(320, ow + ev.clientX - sx) + 'px';
          el.style.height = Math.max(220, oh + ev.clientY - sy) + 'px';
        };
        const up = () => { rz.removeEventListener('pointermove', mv); rz.removeEventListener('pointerup', up); };
        rz.addEventListener('pointermove', mv);
        rz.addEventListener('pointerup', up);
      });
    }).catch(() => toast('Could not open sub-board'));
  }

  function syncFloaterTitle(o) {
    if (!o || !S.floaters.has(o.ref)) return;
    const el = S.floaters.get(o.ref);
    const t = el.querySelector('.floater-title');
    if (t && !t.querySelector('input')) t.textContent = o.label || 'Sub-board';
  }

  /* ------------------------------ images ------------------------------ */
  $('#filePicker').addEventListener('change', (e) => {
    const at = pendingImagePos;
    pendingImagePos = null;
    for (const f of e.target.files) insertImageFile(f, at);
    e.target.value = '';
  });
  // picker dismissed with no file — drop the remembered drop point
  $('#filePicker').addEventListener('cancel', () => { pendingImagePos = null; });
  addEventListener('paste', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    const items = e.clipboardData && e.clipboardData.files;
    if (items && items.length) { for (const f of items) insertImageFile(f, null); e.preventDefault(); }
  });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => {
    e.preventDefault();
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    const at = s2w({ x: e.clientX, y: e.clientY });
    for (const f of e.dataTransfer.files) insertImageFile(f, at);
  });

  function insertImageFile(file, at) {
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast('That file is not an image'); return; }
    const reader = new FileReader();
    reader.onerror = () => toast('Could not read that file');
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => toast('That image format is not supported by your browser');
      img.onload = () => {
        const MAX = 1600;
        const k = Math.min(1, MAX / Math.max(img.width, img.height));
        const cw = document.createElement('canvas');
        cw.width = Math.max(1, Math.round(img.width * k)); cw.height = Math.max(1, Math.round(img.height * k));
        cw.getContext('2d').drawImage(img, 0, 0, cw.width, cw.height);
        const mime = file.type === 'image/png' || file.type === 'image/gif' ? 'image/png' : 'image/jpeg';
        const dataUrl = cw.toDataURL(mime, 0.85);
        const w = Math.min(cw.width, 420), h = w * (cw.height / cw.width);
        const pos = at || s2w({ x: innerWidth / 2, y: innerHeight / 2 });
        addObject({
          id: uid(), type: 'image',
          x: pos.x - w / 2, y: pos.y - h / 2, w, h,
          ratio: cw.height / cw.width, src: dataUrl, by: S.name,
        });
        if (S.tool === 'image') setTool('select'); // placed — back to moving things around
        toast('Image added');
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  /* ------------------------------ keyboard ---------------------------- */
  addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea') return;
    const k = e.key.toLowerCase();

    if (e.key === ' ') { S.space = true; canvas.style.cursor = 'grab'; e.preventDefault(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && k === 'z') { e.preventDefault(); undo(); return; }
    if ((e.ctrlKey || e.metaKey) && (k === 'y' || (e.shiftKey && k === 'z'))) { e.preventDefault(); redo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'a') { e.preventDefault(); S.selection = new Set(S.board.objects.map(o => o.id)); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { deleteSelection(); return; }
    if (e.key === 'Escape') {
      if (commentEditorEl) { closeCommentEditor(false); return; }
      if (S.follow.active) { setFollowing(false); return; }
      // close topmost floater first
      let top = null, topZ = -1;
      for (const el of S.floaters.values()) { const z = +el.style.zIndex || 0; if (z > topZ) { topZ = z; top = el; } }
      if (top) { top.querySelector('.f-close').click(); return; }
      S.selection.clear(); return;
    }
    if (e.key.startsWith('Arrow')) {
      if (!S.selection.size) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      if (!nudgeState.snapshot) {
        nudgeState.snapshot = [...S.selection].map(id => { const o = findObj(id); return o ? { id, x: o.x, y: o.y } : null; }).filter(Boolean);
      }
      for (const id of S.selection) {
        const o = findObj(id);
        if (o && o.type !== 'connector') livePatch(id, { x: o.x + dx, y: o.y + dy });
      }
      clearTimeout(nudgeState.t);
      nudgeState.t = setTimeout(() => {
        flushNow();
        if (nudgeState.snapshot) {
          const fwd = [], back = [];
          for (const it of nudgeState.snapshot) {
            const o = findObj(it.id); if (!o) continue;
            fwd.push({ kind: 'update', id: it.id, patch: { x: o.x, y: o.y } });
            back.push({ kind: 'update', id: it.id, patch: { x: it.x, y: it.y } });
          }
          if (fwd.length) pushHistory(fwd, back);
        }
        nudgeState.snapshot = null;
      }, 500);
      return;
    }
    const map = { v: 'select', h: 'pan', p: 'pen', e: 'eraser', n: 'note', t: 'text', c: 'connector', i: 'image', b: 'portal', l: 'laser' };
    if (map[k]) return setTool(map[k]);
    if (k === 'm') {
      if (S.selection.size) {
        const o = findObj([...S.selection][0]);
        if (o) {
          const b = bboxOf(o);
          openCommentEditor({ kind: 'object', objId: o.id, x: b.x + b.w / 2, y: b.y, name: COMMENT_KIND_NAMES[o.type] || 'Object' });
        }
      } else {
        setTool('comment');
        toast('Comment tool: click a shape or anywhere on the canvas');
      }
      return;
    }
    if (k === 'r') { S.shapeKind = 'rect'; setTool('shape'); }
    if (k === 'o') { S.shapeKind = 'ellipse'; setTool('shape'); }
    if (k === 'a') { S.shapeKind = 'arrow'; setTool('shape'); }
    if (k === 'f') {
      // cycle through flow variants while the flow tool is active
      if (S.tool === 'flow') {
        const i = FLOW_ORDER.indexOf(S.flowVariant);
        S.flowVariant = FLOW_ORDER[(i + 1) % FLOW_ORDER.length];
      }
      setTool('flow');
    }
  });
  const nudgeState = { t: null, snapshot: null };
  addEventListener('keyup', (e) => { if (e.key === ' ') { S.space = false; setTool(S.tool); } });
  addEventListener('blur', () => { S.space = false; });

  /* ------------------------------ toolbar ----------------------------- */
  document.querySelectorAll('#toolbar .tool').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.tool;
      if (['rect', 'ellipse', 'arrow'].includes(t)) { S.shapeKind = t; setTool('shape'); }
      else if (FLOW_ORDER.includes(t)) { S.flowVariant = t; setTool('flow'); }
      else setTool(t);
      if (t === 'image') { pendingImagePos = null; $('#filePicker').click(); }
    });
  });

  const PEN_COLORS = ['#22232e', '#e0533d', '#e8912d', '#4caf50', '#1098ad', '#3b82f6', '#7048e8', '#d6336c', '#ff69b4'];
  const NOTE_COLORS = ['#ffe58a', '#ffc9d4', '#c5f0c9', '#cde4ff', '#e7dcff', '#ffd9b3', '#f472b6'];

  function applyColorToSelection(col) {
    if (!col) return;
    S.penColor = col; S.noteColor = col;
    if (S.selection.size) {
      for (const id of S.selection) {
        const o = findObj(id);
        if (o) patchObject(id, { color: col }, { color: o.color });
      }
    }
  }

  const swHost = $('#swatches');
  for (const col of PEN_COLORS) {
    const b = document.createElement('button');
    b.className = 'sw'; b.style.background = col; b.title = 'Colour palette';
    b.onclick = () => {
      swHost.querySelectorAll('.sw').forEach(x => x.classList.toggle('active', x === b));
      applyColorToSelection(col);
    };
    if (col === S.penColor) b.classList.add('active');
    swHost.appendChild(b);
  }
  const noteHost = $('#noteSwatches');
  for (const col of NOTE_COLORS) {
    const b = document.createElement('button');
    b.className = 'sw sq'; b.style.background = col; b.title = 'Colour palette';
    b.onclick = () => {
      noteHost.querySelectorAll('.sw').forEach(x => x.classList.toggle('active', x === b));
      applyColorToSelection(col);
    };
    if (col === S.noteColor) b.classList.add('active');
    noteHost.appendChild(b);
  }

  /* custom color pickers (toolbar & context menu) */
  function applyCustomColor(col) {
    applyColorToSelection(col);
  }

  const customColorPicker = $('#customColorPicker');
  if (customColorPicker) {
    customColorPicker.addEventListener('input', (e) => applyCustomColor(e.target.value));
    customColorPicker.addEventListener('change', (e) => applyCustomColor(e.target.value));
  }

  const ctxColorPicker = $('#ctxColorPicker');
  if (ctxColorPicker) {
    ctxColorPicker.addEventListener('input', (e) => applyCustomColor(e.target.value));
    ctxColorPicker.addEventListener('change', (e) => applyCustomColor(e.target.value));
  }

  /* context menu actions & custom dimensions modal */
  $('#ctxDuplicate').onclick = () => {
    closeCtxMenu();
    if (!S.selection.size) return;
    const newIds = [];
    const fwd = [], back = [];
    const offset = 35;
    for (const id of S.selection) {
      const o = findObj(id); if (!o) continue;
      const copy = JSON.parse(JSON.stringify(o));
      copy.id = uid();
      copy.x += offset; copy.y += offset;
      addObject(copy);
      newIds.push(copy.id);
      fwd.push({ kind: 'add', obj: copy });
      back.push({ kind: 'delete', id: copy.id });
    }
    pushHistory(fwd, back);
    S.selection = new Set(newIds);
    toast('Duplicated item (same size & style)');
  };

  $('#ctxSetDimensions').onclick = () => {
    closeCtxMenu();
    if (!S.selection.size) return;
    const firstObj = findObj([...S.selection][0]);
    if (!firstObj) return;
    const b = bboxOf(firstObj);
    if (b) {
      $('#dimWidth').value = Math.round(b.w);
      $('#dimHeight').value = Math.round(b.h);
      dimModal.classList.remove('hidden');
    }
  };

  $('#dimApplyBtn').onclick = () => {
    const w = Math.max(10, Math.min(4000, Number($('#dimWidth').value) || 100));
    const h = Math.max(10, Math.min(4000, Number($('#dimHeight').value) || 100));
    const fwd = [], back = [];
    for (const id of S.selection) {
      const o = findObj(id); if (!o) continue;
      fwd.push({ kind: 'update', id, patch: { w, h } });
      back.push({ kind: 'update', id, patch: { w: o.w, h: o.h } });
      patchObject(id, { w, h }, { w: o.w, h: o.h });
    }
    pushHistory(fwd, back);
    dimModal.classList.add('hidden');
    toast(`Dimensions set to ${w} × ${h} px`);
  };

  $('#dimCancelBtn').onclick = () => { dimModal.classList.add('hidden'); };

  $('#ctxBringFront').onclick = () => {
    closeCtxMenu();
    for (const id of S.selection) {
      const idx = S.board.objects.findIndex(x => x.id === id);
      if (idx >= 0) { const [o] = S.board.objects.splice(idx, 1); S.board.objects.push(o); }
    }
    toast('Brought to front');
  };

  $('#ctxSendBack').onclick = () => {
    closeCtxMenu();
    for (const id of S.selection) {
      const idx = S.board.objects.findIndex(x => x.id === id);
      if (idx >= 0) { const [o] = S.board.objects.splice(idx, 1); S.board.objects.unshift(o); }
    }
    toast('Sent to back');
  };

  $('#ctxDelete').onclick = () => {
    closeCtxMenu();
    deleteSelection();
  };

  /* bottom bar */
  $('#zoomIn').onclick = () => zoomAt({ x: innerWidth / 2, y: innerHeight / 2 }, S.cam.z * 1.25);
  $('#zoomOut').onclick = () => zoomAt({ x: innerWidth / 2, y: innerHeight / 2 }, S.cam.z / 1.25);
  $('#zoomFit').onclick = () => fitView(false);
  $('#undoBtn').onclick = undo;
  $('#redoBtn').onclick = redo;

  function markSaving() {
    const el = $('#saveState');
    el.textContent = 'Saving…';
    el.classList.add('dirty');
  }
  function markSaved(at) {
    const el = $('#saveState');
    el.classList.remove('dirty');
    try { el.textContent = 'Autosaved ' + new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
    catch { el.textContent = 'Autosaved'; }
  }

  /* exports */
  $('#mPng').onclick = () => { toggleMenu(false); exportPng(); };
  const mSvg = $('#mSvg');
  if (mSvg) mSvg.onclick = () => { toggleMenu(false); exportSvg(); };
  const mPdf = $('#mPdf');
  if (mPdf) mPdf.onclick = () => { toggleMenu(false); exportPdf(); };
  $('#mJson').onclick = () => {
    toggleMenu(false);
    const blob = new Blob([JSON.stringify(S.board, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.download = 'board.json';
    a.href = URL.createObjectURL(blob);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  function exportPng() {
    const pendingImages = [...S.images.values()].some(rc => !rc.ok && !rc.img.complete);
    if (pendingImages) { setTimeout(exportPng, 600); return toast('Loading images, exporting in a moment…'); }
    let minX = 1e18, minY = 1e18, maxX = -1e18, maxY = -1e18, any = false;
    for (const o of S.board.objects) {
      const b = bboxOf(o); if (!b) continue;
      any = true;
      minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h);
    }
    if (!any) return toast('Board is empty');
    const pad = 60;
    const ww = maxX - minX + pad * 2, hh = maxY - minY + pad * 2;
    const scale = Math.min(2, 4096 / ww, 4096 / hh);
    const off = document.createElement('canvas');
    off.width = Math.round(ww * scale); off.height = Math.round(hh * scale);
    const oc = off.getContext('2d');
    oc.fillStyle = '#ffffff'; oc.fillRect(0, 0, off.width, off.height);
    oc.translate((pad - minX) * scale, (pad - minY) * scale);
    oc.scale(scale, scale);
    for (const o of S.board.objects) if (o.type === 'connector') drawObject(o, oc);
    for (const o of S.board.objects) if (o.type !== 'connector') drawObject(o, oc);
    const a = document.createElement('a');
    a.download = `${S.board.name || 'board'}.png`;
    a.href = off.toDataURL('image/png');
    a.click();
  }

  function exportSvg() {
    const objs = S.board.objects;
    if (!objs.length) return toast('Board is empty');
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const o of objs) {
      const b = bboxOf(o); if (!b) continue;
      minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h);
    }
    const pad = 50;
    minX -= pad; minY -= pad; maxX += pad; maxY += pad;
    const width = Math.max(100, Math.round(maxX - minX));
    const height = Math.max(100, Math.round(maxY - minY));

    let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${Math.round(minX)} ${Math.round(minY)} ${width} ${height}" width="${width}" height="${height}">\n`;
    svg += `<rect x="${Math.round(minX)}" y="${Math.round(minY)}" width="${width}" height="${height}" fill="${S.theme === 'dark' ? '#0f172a' : '#ffffff'}"/>\n`;

    for (const o of objs) {
      const c = o.color || '#4f46e5';
      if (o.type === 'note') {
        svg += `<g><rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="8" fill="${o.color || '#ffe58a'}"/>`;
        svg += `<text x="${o.x + 12}" y="${o.y + 26}" font-family="sans-serif" font-size="14" fill="#1e293b">${esc(o.text || '')}</text></g>\n`;
      } else if (o.type === 'text') {
        svg += `<text x="${o.x}" y="${o.y + (o.size||26)}" font-family="sans-serif" font-size="${o.size||26}" fill="${o.color||'#0f172a'}">${esc(o.text||'')}</text>\n`;
      } else if (o.type === 'shape') {
        if (o.shape === 'rect') svg += `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="4" fill="none" stroke="${c}" stroke-width="${o.size||2}"/>\n`;
        else if (o.shape === 'ellipse') svg += `<ellipse cx="${o.x+o.w/2}" cy="${o.y+o.h/2}" rx="${o.w/2}" ry="${o.h/2}" fill="none" stroke="${c}" stroke-width="${o.size||2}"/>\n`;
      } else if (o.type === 'flow') {
        svg += `<g><rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="8" fill="${o.color||'#cfccff'}" stroke="#a8a2f2" stroke-width="2"/>`;
        svg += `<text x="${o.x + o.w/2}" y="${o.y + o.h/2 + 5}" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#0f172a">${esc(o.text||'')}</text></g>\n`;
      } else if (o.type === 'stroke' && o.points && o.points.length) {
        const pathD = o.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
        svg += `<path d="${pathD}" fill="none" stroke="${c}" stroke-width="${o.size||3}" stroke-linecap="round" stroke-linejoin="round"/>\n`;
      }
    }
    svg += `</svg>`;

    const blob = new Blob([svg], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(S.board.name || 'board').replace(/[^\w-]+/g, '-')}.svg`;
    a.click();
    toast('Exported as SVG');
  }

  function exportPdf() {
    const pendingImages = [...S.images.values()].some(rc => !rc.ok && !rc.img.complete);
    if (pendingImages) { setTimeout(exportPdf, 600); return toast('Loading images before export…'); }
    let minX = 1e18, minY = 1e18, maxX = -1e18, maxY = -1e18, any = false;
    for (const o of S.board.objects) {
      const b = bboxOf(o); if (!b) continue;
      any = true;
      minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h);
    }
    if (!any) return toast('Board is empty');
    const pad = 60;
    const ww = maxX - minX + pad * 2, hh = maxY - minY + pad * 2;
    const scale = Math.min(2, 3000 / ww, 3000 / hh);
    const off = document.createElement('canvas');
    off.width = Math.round(ww * scale); off.height = Math.round(hh * scale);
    const oc = off.getContext('2d');
    oc.fillStyle = '#ffffff'; oc.fillRect(0, 0, off.width, off.height);
    oc.translate((pad - minX) * scale, (pad - minY) * scale);
    oc.scale(scale, scale);
    for (const o of S.board.objects) if (o.type === 'connector') drawObject(o, oc);
    for (const o of S.board.objects) if (o.type !== 'connector') drawObject(o, oc);

    const imgData = off.toDataURL('image/png');
    const printWin = window.open('', '_blank');
    if (!printWin) return toast('Allow popups to export as PDF');
    printWin.document.write(`
      <html>
        <head>
          <title>${esc(S.board.name || 'Plura Board')}</title>
          <style>
            @page { size: auto; margin: 0; }
            body { margin: 0; display: flex; align-items: center; justify-content: center; height: 100vh; background: #fff; }
            img { max-width: 95vw; max-height: 95vh; object-fit: contain; }
          </style>
        </head>
        <body>
          <img src="${imgData}" onload="window.print(); window.close();" />
        </body>
      </html>
    `);
    printWin.document.close();
    toast('Opening PDF print dialog…');
  }

  const themeToggleBtn = $('#themeToggleBtn');
  if (themeToggleBtn) {
    themeToggleBtn.onclick = () => {
      S.theme = S.theme === 'dark' ? 'light' : 'dark';
      document.body.dataset.theme = S.theme;
      localStorage.setItem('plura_theme', S.theme);
      toast('Theme: ' + (S.theme === 'dark' ? 'Dark mode' : 'Light mode'));
    };
  }

  const minimapBox = $('#minimapBox');
  const minimapToggleBtn = $('#minimapToggleBtn');
  const minimapClose = $('#minimapClose');
  if (minimapToggleBtn) {
    minimapToggleBtn.onclick = () => {
      S.minimapOpen = !S.minimapOpen;
      if (minimapBox) minimapBox.classList.toggle('hidden', !S.minimapOpen);
      minimapToggleBtn.classList.toggle('active', S.minimapOpen);
    };
  }
  if (minimapClose) {
    minimapClose.onclick = () => {
      S.minimapOpen = false;
      if (minimapBox) minimapBox.classList.add('hidden');
      if (minimapToggleBtn) minimapToggleBtn.classList.remove('active');
    };
  }

  const mmCanvas = $('#minimapCanvas');
  const mmCtx = mmCanvas ? mmCanvas.getContext('2d') : null;
  let mmDragging = false;

  function updateMinimapPan(e) {
    if (!mmCanvas) return;
    const rect = mmCanvas.getBoundingClientRect();
    const mx = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    const my = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    let minX = -1000, minY = -1000, maxX = 1000, maxY = 1000;
    if (S.board.objects.length) {
      let bx1 = Infinity, by1 = Infinity, bx2 = -Infinity, by2 = -Infinity;
      for (const o of S.board.objects) {
        const b = bboxOf(o);
        if (b) { bx1 = Math.min(bx1, b.x); by1 = Math.min(by1, b.y); bx2 = Math.max(bx2, b.x + b.w); by2 = Math.max(by2, b.y + b.h); }
      }
      if (bx1 !== Infinity) {
        const pad = 400;
        minX = bx1 - pad; minY = by1 - pad; maxX = bx2 + pad; maxY = by2 + pad;
      }
    }
    const wx = minX + mx * (maxX - minX);
    const wy = minY + my * (maxY - minY);
    S.tgt.x = innerWidth / 2 - wx * S.cam.z;
    S.tgt.y = innerHeight / 2 - wy * S.cam.z;
  }

  if (mmCanvas) {
    mmCanvas.addEventListener('pointerdown', (e) => {
      mmDragging = true;
      mmCanvas.setPointerCapture(e.pointerId);
      updateMinimapPan(e);
    });
    mmCanvas.addEventListener('pointermove', (e) => { if (mmDragging) updateMinimapPan(e); });
    mmCanvas.addEventListener('pointerup', () => { mmDragging = false; });
    mmCanvas.addEventListener('pointercancel', () => { mmDragging = false; });
  }

  function renderMinimap() {
    if (!mmCtx || !S.minimapOpen) return;
    const mw = mmCanvas.width, mh = mmCanvas.height;
    mmCtx.clearRect(0, 0, mw, mh);
    mmCtx.fillStyle = S.theme === 'dark' ? '#0f172a' : '#f8fafc';
    mmCtx.fillRect(0, 0, mw, mh);

    let minX = -1000, minY = -1000, maxX = 1000, maxY = 1000;
    if (S.board.objects.length) {
      let bx1 = Infinity, by1 = Infinity, bx2 = -Infinity, by2 = -Infinity;
      for (const o of S.board.objects) {
        const b = bboxOf(o);
        if (b) { bx1 = Math.min(bx1, b.x); by1 = Math.min(by1, b.y); bx2 = Math.max(bx2, b.x + b.w); by2 = Math.max(by2, b.y + b.h); }
      }
      if (bx1 !== Infinity) {
        const pad = 400;
        minX = bx1 - pad; minY = by1 - pad; maxX = bx2 + pad; maxY = by2 + pad;
      }
    }
    const ww = maxX - minX, wh = maxY - minY;
    const toMx = (wx) => ((wx - minX) / ww) * mw;
    const toMy = (wy) => ((wy - minY) / wh) * mh;

    for (const o of S.board.objects) {
      const b = bboxOf(o); if (!b) continue;
      const x = toMx(b.x), y = toMy(b.y);
      const w = Math.max(2, (b.w / ww) * mw), h = Math.max(2, (b.h / wh) * mh);
      mmCtx.fillStyle = o.color || (o.type === 'note' ? '#ffe58a' : (S.theme === 'dark' ? '#64748b' : '#94a3b8'));
      mmCtx.fillRect(x, y, w, h);
    }

    const topLx = (0 - S.cam.x) / S.cam.z;
    const topLy = (0 - S.cam.y) / S.cam.z;
    const botRx = (innerWidth - S.cam.x) / S.cam.z;
    const botRy = (innerHeight - S.cam.y) / S.cam.z;

    const vx = toMx(topLx), vy = toMy(topLy);
    const vw = Math.max(8, toMx(botRx) - vx), vh = Math.max(8, toMy(botRy) - vy);

    mmCtx.strokeStyle = '#6366f1';
    mmCtx.lineWidth = 1.5;
    mmCtx.fillStyle = 'rgba(99, 102, 241, 0.15)';
    mmCtx.fillRect(vx, vy, vw, vh);
    mmCtx.strokeRect(vx, vy, vw, vh);
  }

  /* board name */
  const nameInput = $('#boardName');
  const sendName = debounce(() => {
    const v = nameInput.value.trim() || 'Untitled Board';
    if (v !== S.board.name) { S.board.name = v; send({ t: 'op', op: { kind: 'meta', name: v } }); }
  }, 400);
  nameInput.addEventListener('input', sendName);

  /* top bar: share / menu / host panel */
  $('#shareBtn').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); }
    catch {
      const t = document.createElement('textarea');
      t.value = location.href; document.body.appendChild(t); t.select();
      document.execCommand('copy'); t.remove();
    }
    toast(`Link copied. Board code: ${S.room}`);
  };
  $('#homeBtn').onclick = () => (location.href = '/');

  const menu = $('#boardMenu');
  const hostPanel = $('#hostPanel');
  function toggleMenu(open) { menu.classList.toggle('hidden', !open); if (open) hostPanel.classList.add('hidden'); }
  function toggleHost(open) { hostPanel.classList.toggle('hidden', !open); if (open) menu.classList.add('hidden'); }
  $('#menuBtn').onclick = (e) => { e.stopPropagation(); toggleMenu(menu.classList.contains('hidden')); };
  $('#hostBtn').onclick = (e) => { e.stopPropagation(); toggleHost(hostPanel.classList.contains('hidden')); renderHostPanel(); };
  const commentsPanel = $('#commentsPanel');
  addEventListener('click', (e) => {
    if (!menu.classList.contains('hidden') && !menu.contains(e.target) && e.target !== $('#menuBtn')) toggleMenu(false);
    if (!hostPanel.classList.contains('hidden') && !hostPanel.contains(e.target) && e.target !== $('#hostBtn')) toggleHost(false);
    if (!commentsPanel.classList.contains('hidden') && !commentsPanel.contains(e.target) && e.target !== $('#commentsBtn')) commentsPanel.classList.add('hidden');
  });
  function toggleComments(open) {
    commentsPanel.classList.toggle('hidden', !open);
    if (open) {
      S.unread = 0;
      renderComments();
      menu.classList.add('hidden');
      hostPanel.classList.add('hidden');
    }
  }
  $('#commentsBtn').onclick = (e) => { e.stopPropagation(); toggleComments(commentsPanel.classList.contains('hidden')); };

  /* nav rail: follow / share view */
  $('#followBtn').addEventListener('click', () => {
    if (S.role === 'host') { setSharing(!S.sharing); return; }
    if (S.follow.active) setFollowing(false);
    else if (S.hostSharing) { setFollowing(true); if (S.lastHostView) applyView(S.lastHostView); }
    else toast('The host is not sharing their view right now');
  });

  /* empty-state quick actions (the hint toast comes from setTool) */
  document.querySelectorAll('.empty-pill').forEach(b => b.addEventListener('click', () => {
    const t = b.dataset.t;
    if (['note', 'flow', 'connector', 'portal'].includes(t)) {
      if (t === 'flow') S.flowVariant = 'decision';
      setTool(t);
    }
  }));

  $('#mCopyLink').onclick = () => { $('#shareBtn').click(); toggleMenu(false); };
  $('#mCopyCode').onclick = async () => {
    try { await navigator.clipboard.writeText(S.room); } catch {}
    toast('Board code copied'); toggleMenu(false);
  };
  $('#mZip').onclick = () => {
    toggleMenu(false);
    const a = document.createElement('a');
    a.href = `/api/boards/${S.room}/zip?key=${encodeURIComponent(S.accessKey)}`;
    a.download = '';
    document.body.appendChild(a); a.click(); a.remove();
    toast('Preparing ZIP download…');
  };
  $('#mFit').onclick = () => { toggleMenu(false); fitView(false); };
  $('#mLeave').onclick = () => { location.href = '/'; };

  function syncSettingsUI() {
    $('#mZip').classList.toggle('hidden', !S.allowDownload);
    const cb = $('#hpAllowZip');
    if (cb) cb.checked = S.allowDownload;
  }
  $('#hpAllowZip').addEventListener('change', (e) => {
    send({ t: 'settings', allowDownload: e.target.checked });
  });

  /* host panel */
  function renderHostPanel() {
    const isHost = S.role === 'host';
    $('#hostBtn').classList.toggle('hidden', !isHost);
    if (!isHost) return;
    $('#hpCode').textContent = S.room;
    const badge = $('#hostBadge');
    badge.classList.toggle('hidden', !S.pending.length);
    badge.textContent = S.pending.length;
    $('#hpCount').textContent = S.pending.length ? `(${S.pending.length})` : '';

    const req = $('#hpRequests');
    req.innerHTML = '';
    if (!S.pending.length) req.innerHTML = '<p class="hp-empty">No one is waiting.</p>';
    for (const p of S.pending) {
      const row = document.createElement('div');
      row.className = 'hp-req';
      row.innerHTML = `<span class="dot" style="background:${p.color}"></span><span class="nm">${esc(p.name)}</span>`;
      const ok = document.createElement('button');
      ok.className = 'ok'; ok.textContent = 'Accept';
      ok.onclick = () => { send({ t: 'approve', reqId: p.reqId }); S.pending = S.pending.filter(x => x.reqId !== p.reqId); renderHostPanel(); };
      const no = document.createElement('button');
      no.className = 'no'; no.textContent = 'Reject';
      no.onclick = () => { send({ t: 'reject', reqId: p.reqId }); S.pending = S.pending.filter(x => x.reqId !== p.reqId); renderHostPanel(); };
      row.append(ok, no);
      req.appendChild(row);
    }

    const us = $('#hpUsers');
    us.innerHTML = '';
    for (const u of S.users) {
      const row = document.createElement('div');
      row.className = 'hp-user';
      row.innerHTML = `<span class="dot" style="background:${u.color};width:12px;height:12px;border-radius:50%"></span><span class="nm">${esc(u.name)}${u.id === S.userId ? ' (you)' : ''}</span><span class="role">${u.role}</span>`;
      if (u.role !== 'host' && u.id !== S.userId) {
        const kick = document.createElement('button');
        kick.className = 'kick'; kick.textContent = 'Kick';
        kick.onclick = () => send({ t: 'kick', userId: u.id });
        row.appendChild(kick);
      }
      us.appendChild(row);
    }
  }

  /* users avatars */
  function renderUsers() {
    const host = $('#users');
    host.innerHTML = '';
    const max = 6;
    S.users.slice(0, max).forEach(u => {
      const a = document.createElement('div');
      a.className = 'avatar';
      a.style.background = u.color;
      a.title = u.name + (u.role === 'host' ? ' — host' : '') + (u.id === S.userId ? ' (you)' : '');
      a.textContent = u.name.trim().slice(0, 1).toUpperCase() || '?';
      if (u.role === 'host') {
        const dot = document.createElement('span');
        dot.className = 'host-dot'; dot.title = 'Host';
        a.appendChild(dot);
      }
      host.appendChild(a);
    });
    if (S.users.length > max) {
      const a = document.createElement('div');
      a.className = 'avatar'; a.style.background = '#9aa0b4';
      a.textContent = '+' + (S.users.length - max);
      host.appendChild(a);
    }
  }

  /* portal creation responses arrive on the main message stream */
  function onMessagePatched(e) {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.t === 'portal' && portalCreatePoint) {
      const p = portalCreatePoint;
      portalCreatePoint = null;
      const o = {
        id: uid(), type: 'portal', ref: m.ref,
        x: p.x - 85, y: p.y - 60, w: 170, h: 120,
        label: 'Sub-board', color: '', by: S.name,
      };
      addObject(o);
      openEditor(o, { prop: 'label', isNew: true }); // pre-select so typing replaces "Sub-board"
      return;
    }
    appOnMessage(e);
  }
  ws.onmessage = onMessagePatched;
  ws.onclose = onDropped;

  /* ------------------------------- go --------------------------------- */
  setTool('select');
  updateZoomLabel();
  renderUsers();
  renderHostPanel();
  renderComments();
  updateEmptyState();
  syncSettingsUI();
  $('#boardName').value = S.board.name;
  $('#status').classList.add('on');
  markSaved(S.board.updatedAt);
  if (S.board.objects.length) fitView(true);
}

/* ================================ ROUTER ================================ */
(function main() {
  const m = location.pathname.match(/^\/r\/([a-z0-9-]{3,32})$/);
  if (m) initBoard(m[1]);
  else initHome();
})();
