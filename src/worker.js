import { Game } from './game.js';

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O, to avoid confusion with 1 and 0

function makeCode() {
  let s = '';
  for (let i = 0; i < 4; i++) s += CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)];
  return s;
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/create' && request.method === 'POST') {
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = makeCode();
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const res = await stub.fetch(`https://room/init?code=${code}`, { method: 'POST' });
        if (res.ok) return json({ code });
      }
      return json({ error: 'Could not create a room, please try again.' }, 503);
    }

    if (url.pathname === '/ws') {
      const code = (url.searchParams.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
      if (code.length !== 4) return new Response('Bad room code', { status: 400 });
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected websocket', { status: 426 });
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      return stub.fetch(request);
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);
    // Single-file build: page files are bundled into the worker itself.
    const file = INLINE_ASSETS && INLINE_ASSETS[url.pathname === '/' ? '/index.html' : url.pathname];
    if (!file) return new Response('Not found', { status: 404 });
    return new Response(file.body, { headers: { 'content-type': file.type, 'cache-control': 'no-cache' } });
  },
};

const INLINE_ASSETS = /*__INLINE_ASSETS__*/ null;

// One Durable Object per room code. It holds the authoritative game state
// and sends each player only what that player is allowed to see.
export class Room {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.game = null;
    this.code = null;
    this.sockets = new Map(); // WebSocket -> playerId
    this.timer = null;
    this.lastActivity = Date.now();
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/init') {
      if (this.game && this.sockets.size > 0) return new Response('in use', { status: 409 });
      this.game = new Game();
      this.code = url.searchParams.get('code');
      this.lastActivity = Date.now();
      return new Response('ok');
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    if (!this.game) {
      server.send(JSON.stringify({ t: 'error', error: 'Room not found. Check the code, or create a new room.' }));
      server.close(4004, 'Room not found');
      return new Response(null, { status: 101, webSocket: client });
    }

    server.addEventListener('message', (ev) => this.onMessage(server, ev.data));
    const onClose = () => this.onClose(server);
    server.addEventListener('close', onClose);
    server.addEventListener('error', onClose);
    return new Response(null, { status: 101, webSocket: client });
  }

  onMessage(ws, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const g = this.game;
    if (!g) return;
    this.lastActivity = Date.now();

    if (msg.t === 'ping') { this.safeSend(ws, { t: 'pong', at: msg.at }); return; }

    if (msg.t === 'join') {
      const id = String(msg.token || '').slice(0, 40);
      if (!id) return;
      // If this token is already connected on another socket, take over from it.
      for (const [other, pid] of this.sockets) if (pid === id && other !== ws) { this.sockets.delete(other); try { other.close(4000, 'Replaced'); } catch {} }
      const res = g.addPlayer(id, msg.name);
      if (!res.ok) { this.safeSend(ws, { t: 'error', error: res.error }); try { ws.close(4001, 'Full'); } catch {} return; }
      this.sockets.set(ws, id);
      this.safeSend(ws, { t: 'joined', code: this.code, id });
      this.ensureTimer();
      this.broadcast();
      return;
    }

    const id = this.sockets.get(ws);
    if (!id) return;
    let changed = false;
    switch (msg.t) {
      case 'move': changed = g.move(id, msg.dx, msg.dy); break;
      case 'face': changed = g.face(id, msg.fx, msg.fy); break;
      case 'pass': changed = g.pass(id); break;
      case 'opponents': changed = g.setOpponents(id, msg.n); break;
      case 'speed': changed = g.setSpeed(id, msg.speed); break;
      case 'start': {
        const r = g.startRound(id);
        if (!r.ok) this.safeSend(ws, { t: 'error', error: r.error });
        changed = r.ok;
        break;
      }
    }
    if (changed) this.broadcast();
  }

  onClose(ws) {
    const id = this.sockets.get(ws);
    if (!id) return;
    this.sockets.delete(ws);
    // Only drop the player if they don't have another live socket.
    if (![...this.sockets.values()].includes(id)) this.game?.disconnect(id);
    this.broadcast();
    if (this.sockets.size === 0) this.stopTimer();
  }

  ensureTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (!this.game) return;
      if (this.game.tick()) this.broadcast();
    }, 50);
  }

  stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  broadcast() {
    for (const [ws, id] of this.sockets) this.safeSend(ws, { t: 'state', state: this.game.viewFor(id) });
  }

  safeSend(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch { /* socket already closed */ }
  }
}
