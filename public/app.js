(() => {
  'use strict';
  const COLS = 4, ROWS = 3;
  const $ = (id) => document.getElementById(id);

  // One token per browser tab, so several tabs on one computer count as separate players.
  let token = sessionStorage.getItem('tp_token');
  if (!token) {
    token = Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionStorage.setItem('tp_token', token);
  }

  let ws = null;
  let roomCode = null;
  let myId = null;
  let state = null;
  let receivedAt = 0;
  let lastEventSeq = null;
  let wantConnected = false;
  let retries = 0;
  let pingTimer = null;

  const show = (id) => {
    for (const s of ['home', 'lobby', 'game']) $(s).classList.toggle('hidden', s !== id);
  };

  // ---------- home ----------
  $('name').value = localStorage.getItem('tp_name') || '';
  const params = new URLSearchParams(location.search);
  if (params.get('room')) $('code').value = params.get('room').toUpperCase();

  $('code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4); });
  $('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('joinBtn').click(); });
  $('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') ($('code').value.length === 4 ? $('joinBtn') : $('createBtn')).click(); });

  function getName() {
    const n = $('name').value.trim();
    if (!n) { $('homeMsg').textContent = 'Type your name first.'; $('name').focus(); return null; }
    localStorage.setItem('tp_name', n);
    return n;
  }

  $('joinBtn').addEventListener('click', () => {
    const name = getName(); if (!name) return;
    const code = $('code').value;
    if (code.length !== 4) { $('homeMsg').textContent = 'Room codes are 4 letters.'; $('code').focus(); return; }
    connect(code);
  });

  $('createBtn').addEventListener('click', async () => {
    const name = getName(); if (!name) return;
    $('createBtn').disabled = true;
    $('homeMsg').textContent = '';
    try {
      const res = await fetch('/api/create', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create room');
      connect(data.code);
    } catch (err) {
      $('homeMsg').textContent = err.message || 'Could not create room.';
    } finally {
      $('createBtn').disabled = false;
    }
  });

  // ---------- connection ----------
  function connect(code) {
    roomCode = code;
    wantConnected = true;
    sessionStorage.setItem('tp_room', code);
    history.replaceState(null, '', `?room=${code}`);
    openSocket();
  }

  function openSocket() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws?room=${roomCode}`);
    const sock = ws;
    sock.onopen = () => {
      retries = 0;
      sock.send(JSON.stringify({ t: 'join', token, name: localStorage.getItem('tp_name') || 'Player' }));
      clearInterval(pingTimer);
      pingTimer = setInterval(() => send({ t: 'ping', at: Date.now() }), 20000);
    };
    sock.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.t === 'joined') { myId = msg.id; $('conn').classList.add('hidden'); }
      else if (msg.t === 'state') { state = msg.state; receivedAt = performance.now(); render(); }
      else if (msg.t === 'error') handleError(msg.error);
    };
    sock.onclose = (ev) => {
      if (sock !== ws) return;
      clearInterval(pingTimer);
      if (ev.code === 4004 || ev.code === 4001 || ev.code === 4000) { wantConnected = false; }
      if (!wantConnected) return;
      if (retries++ > 20) { leave('Lost connection to the room.'); return; }
      $('conn').classList.remove('hidden');
      setTimeout(openSocket, Math.min(4000, 500 + retries * 300));
    };
  }

  function handleError(text) {
    if (!state) { leave(text); return; }
    const target = state.phase === 'lobby' ? $('lobbyMsg') : $('status');
    target.textContent = text;
  }

  function leave(message) {
    wantConnected = false;
    try { ws && ws.close(); } catch {}
    ws = null; state = null; myId = null;
    sessionStorage.removeItem('tp_room');
    history.replaceState(null, '', location.pathname);
    $('conn').classList.add('hidden');
    $('homeMsg').textContent = message || '';
    show('home');
  }

  function send(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  // Rejoin automatically after a page refresh.
  if (params.get('room') && sessionStorage.getItem('tp_room') === params.get('room').toUpperCase() && localStorage.getItem('tp_name')) {
    connect(params.get('room').toUpperCase());
  }

  // ---------- lobby ----------
  $('oppSelect').addEventListener('change', (e) => send({ t: 'opponents', n: Number(e.target.value) }));
  $('oppSelect2').addEventListener('change', (e) => send({ t: 'opponents', n: Number(e.target.value) }));
  $('speedSelect').addEventListener('change', (e) => send({ t: 'speed', speed: e.target.value }));
  $('speedSelect2').addEventListener('change', (e) => send({ t: 'speed', speed: e.target.value }));
  $('startBtn').addEventListener('click', () => send({ t: 'start' }));
  $('againBtn').addEventListener('click', () => send({ t: 'start' }));

  function renderLobby() {
    show('lobby');
    $('lobbyCode').textContent = roomCode;
    const isHost = state.hostId === myId;
    $('playerCount').textContent = `(${state.roster.length}/6)`;
    const ul = $('roster');
    ul.textContent = '';
    for (const p of state.roster) {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = p.name;
      const tag = document.createElement('span');
      tag.className = 'tagline';
      tag.textContent = [p.id === state.hostId ? 'host' : '', p.id === myId ? 'you' : ''].filter(Boolean).join(' · ');
      li.append(name, tag);
      ul.append(li);
    }
    $('hostControls').classList.toggle('hidden', !isHost);
    $('waitHost').classList.toggle('hidden', isHost);
    $('oppSelect').value = String(state.settings.opponents);
    $('speedSelect').value = state.settings.speed;
    $('startBtn').disabled = state.roster.length < 2;
    $('startBtn').textContent = state.roster.length < 2 ? 'Waiting for players…' : 'Start round';
  }

  // ---------- game rendering ----------
  const cells = [];
  (function buildGrid() {
    const grid = $('grid');
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const d = document.createElement('div');
        d.className = 'cell';
        grid.append(d);
        cells.push(d);
      }
    }
  })();
  const cellAt = (x, y) => cells[y * COLS + x];
  const inBounds = (x, y) => x >= 0 && x < COLS && y >= 0 && y < ROWS;
  const initials = (n) => n.slice(0, 2);

  const REASONS = {
    timeout: 'Time ran out before a pass was made.',
    out: 'The pass went out of bounds.',
    intercepted: 'The pass went to a square with an opponent in it.',
    empty: 'The pass went to an empty square.',
    disconnect: 'The player with the ball disconnected.',
  };
  const SHORT = { timeout: "Time's up!", out: 'Out of bounds!', intercepted: 'Intercepted!', empty: 'No one there!', disconnect: 'Disconnected' };

  function flash(text, hold = false) {
    const f = $('flash');
    f.textContent = text;
    f.classList.remove('show', 'hold');
    void f.offsetWidth;
    f.classList.add(hold ? 'hold' : 'show');
  }

  function el(cls, text) {
    const d = document.createElement('div');
    d.className = cls;
    if (text != null) d.textContent = text;
    return d;
  }

  function colorFor(hasMate, hasOpp) {
    if (hasMate && hasOpp) return 'yellow';
    if (hasMate) return 'green';
    if (hasOpp) return 'red';
    return null;
  }

  function render() {
    if (!state) return;
    if (state.phase === 'lobby') { renderLobby(); return; }
    show('game');
    const you = state.you;

    $('gameCode').textContent = roomCode;
    $('you').textContent = you ? `You: ${you.name}` : '';
    $('passes').textContent = state.passes;
    $('unique').textContent = state.unique;
    $('score').textContent = state.score;
    $('best').textContent = state.bestScore;

    // reset cells
    for (const c of cells) { c.className = 'cell'; c.textContent = ''; }
    const overlay = $('overlay');
    overlay.textContent = '';

    // status line
    const status = $('status');
    status.textContent = '';
    if (!you || !you.onField) {
      status.textContent = 'You joined mid-round. You will be on the field next round.';
    } else if (state.phase === 'countdown' || state.phase === 'playing') {
      if (you.hasBall) {
        const s = document.createElement('span');
        s.className = 'ball-me';
        s.textContent = "You have the ball! You can't see anyone. Listen to your team.";
        status.append(s);
      } else {
        status.textContent = `${state.holderName} has the ball. Tell them where it's safe!`;
      }
    } else if (state.phase === 'over') {
      status.textContent = `Round ${state.round} over: ${SHORT[state.endReason] || ''}`;
    }

    if (state.phase === 'over' && state.reveal) {
      renderReveal();
    } else if (you && you.onField) {
      // What this player can see: their own square plus the vision cone.
      // (The ball holder gets no cells from the server, so only their own square is lit.)
      const seen = new Set(state.cells.map((c) => `${c.x},${c.y}`));
      seen.add(`${you.x},${you.y}`);
      for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) if (!seen.has(`${x},${y}`)) cellAt(x, y).classList.add('dark');
      drawVisionEdges(overlay, seen);

      let meShares = false;
      for (const c of state.cells) {
        const d = cellAt(c.x, c.y);
        d.classList.add('seen');
        const col = colorFor(!!c.mate, c.opp);
        if (col) d.classList.add(col);
        const both = c.mate && c.opp;
        if (c.self) meShares = c.opp;
        else if (c.mate) {
          const m = el('tok mate-tok ' + (both ? 'pos-a' : 'pos-c')); // no name, just a circle
          if (c.ball) m.append(el('ball'));
          d.append(m);
        }
        if (c.opp) {
          d.append(el('tok opp-tok ' + (both ? 'pos-b' : 'pos-c')));
          if (c.oppDir) drawOppArrow(overlay, c.x, c.y, c.oppDir, both);
        }
      }
      // me
      const myCell = cellAt(you.x, you.y);
      const me = el('me' + (meShares ? ' pos-a' : ''));
      const arrow = el('arrow');
      arrow.style.transform = `rotate(${Math.atan2(you.fx, -you.fy) * 180 / Math.PI}deg)`;
      me.append(arrow, el('label', initials(you.name)));
      if (you.hasBall) me.append(el('ball'));
      myCell.append(me);

      // Pass direction for the ball holder. Passes travel until they reach someone or leave
      // the field, and the ball holder can't see where that is, so the line runs to the edge.
      if (you.hasBall) {
        const cx = (x) => (x + 0.5) * 100, cy = (y) => (y + 0.5) * 100;
        const r = 30 / Math.hypot(you.fx, you.fy); // start at the edge of your circle, not over your initials
        // end just past the edge (or corner) of your own square
        const ex = Math.min(398, Math.max(2, cx(you.x) + you.fx * 60));
        const ey = Math.min(298, Math.max(2, cy(you.y) + you.fy * 60));
        const immediateOut = !inBounds(you.x + you.fx, you.y + you.fy);
        overlay.prepend(svg('line', { x1: cx(you.x) + you.fx * r, y1: cy(you.y) + you.fy * r, x2: ex, y2: ey }, immediateOut ? 'pass out' : 'pass'));
        if (immediateOut) {
          // label beside the line (not on your circle), kept inside your own square
          const l = Math.hypot(you.fx, you.fy), ux = you.fx / l, uy = you.fy / l;
          const place = (side) => [
            Math.min(you.x * 100 + 80, Math.max(you.x * 100 + 20, cx(you.x) + ux * 40 + side * uy * 30)),
            Math.min(you.y * 100 + 90, Math.max(you.y * 100 + 12, cy(you.y) + uy * 40 - side * ux * 30)),
          ];
          // try both sides of the line and use whichever is farther from your circle
          const far = (p) => Math.hypot(p[0] - cx(you.x), p[1] - cy(you.y));
          const [lxp, lyp] = [place(1), place(-1)].sort((p, q) => far(q) - far(p))[0];
          const t = svg('text', { x: lxp, y: lyp, 'text-anchor': 'middle', 'dominant-baseline': 'middle' });
          t.textContent = 'OUT';
          overlay.append(t);
        }
      }
    }

    // round-over panel
    const over = state.phase === 'over';
    $('overPanel').classList.toggle('hidden', !over);
    if (over) {
      const isHost = state.hostId === myId;
      $('overTitle').textContent = SHORT[state.endReason] || 'Round over';
      $('overReason').textContent = REASONS[state.endReason] || '';
      $('oPasses').textContent = state.passes;
      $('oPassPts').textContent = state.passPoints;
      $('oBonus').textContent = 500 * Math.max(0, state.unique - 1);
      $('oScore').textContent = state.score;
      $('overHost').classList.toggle('hidden', !isHost);
      $('overWait').classList.toggle('hidden', isHost);
      $('oppSelect2').value = String(state.settings.opponents);
      $('speedSelect2').value = state.settings.speed;
      const ol = $('historyList');
      ol.textContent = '';
      for (const h of state.history) {
        const li = document.createElement('li');
        li.textContent = `Round ${h.round}: ${h.score} pts (${h.passes} passes, ${h.unique} squares)`;
        ol.append(li);
      }
    }

    // events → flashes
    const ev = state.event;
    if (ev && ev.seq !== lastEventSeq) {
      const first = lastEventSeq === null;
      lastEventSeq = ev.seq;
      if (!first) {
        if (ev.kind === 'pass') flash(`+${ev.pts}${ev.passback ? ' (passback ½)' : ''}${ev.newSquare ? '  +500' : ''}`);
        else if (ev.kind === 'go') flash('GO!');
        else if (ev.kind === 'end') flash(SHORT[state.endReason] || 'Round over');
      }
    }
    if (state.phase === 'countdown') flash(String(Math.ceil(state.countdownLeft / 1000)), true);
    else if ($('flash').classList.contains('hold')) $('flash').classList.remove('hold');

    updateTimer();
  }

  const SVG = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, cls) {
    const n = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (cls) n.setAttribute('class', cls);
    return n;
  }

  // Bold outline around the squares this player can see.
  function drawVisionEdges(overlay, seen) {
    const sides = [[0, -1, 0, 0, 1, 0], [0, 1, 0, 1, 1, 1], [-1, 0, 0, 0, 0, 1], [1, 0, 1, 0, 1, 1]];
    for (const k of seen) {
      const [x, y] = k.split(',').map(Number);
      for (const [dx, dy, ax, ay, bx, by] of sides) {
        if (seen.has(`${x + dx},${y + dy}`)) continue;
        overlay.append(svg('line', { x1: (x + ax) * 100, y1: (y + ay) * 100, x2: (x + bx) * 100, y2: (y + by) * 100 }, 'edge'));
      }
    }
  }

  // Red arrow showing which way an opponent will move next.
  function drawOppArrow(overlay, x, y, [dx, dy], offset) {
    const cx = x * 100 + (offset ? 75 : 50), cy = y * 100 + (offset ? 75 : 50);
    const sx = cx + dx * 20, sy = cy + dy * 20;
    const ex = cx + dx * 50, ey = cy + dy * 50;
    overlay.append(svg('line', { x1: sx, y1: sy, x2: ex - dx * 8, y2: ey - dy * 8 }, 'opp-arrow'));
    const px = -dy, py = dx; // perpendicular
    const pts = [[ex, ey], [ex - dx * 14 + px * 9, ey - dy * 14 + py * 9], [ex - dx * 14 - px * 9, ey - dy * 14 - py * 9]];
    overlay.append(svg('polygon', { points: pts.map((p) => p.join(',')).join(' ') }, 'opp-head'));
  }

  function renderReveal() {
    const r = state.reveal;
    const occ = {};
    const k = (x, y) => `${x},${y}`;
    for (const p of r.players) (occ[k(p.x, p.y)] ||= {}).mate = p;
    for (const o of r.opponents) (occ[k(o.x, o.y)] ||= {}).opp = true;
    for (const [key, v] of Object.entries(occ)) {
      const [x, y] = key.split(',').map(Number);
      const d = cellAt(x, y);
      const col = colorFor(!!v.mate, !!v.opp);
      if (col) d.classList.add(col);
      if (v.mate) {
        const g = el('ghost player' + (state.you && v.mate.name === state.you.name ? ' self' : ''), initials(v.mate.name));
        if (v.mate.hasBall) g.append(el('ball'));
        d.append(g, el('tagname', v.mate.name));
      }
      if (v.opp) d.append(el('ghost opp', '✕'));
    }
    const holder = r.players.find((p) => p.hasBall);
    if (r.timeout && holder) cellAt(holder.x, holder.y).append(el('stopwatch')); // time ran out on this player
    if (r.failedPass) drawFailedPass($('overlay'), r.failedPass);
  }

  // Black arrow from where the ball was passed to where it ended up (opponent or out of bounds).
  function drawFailedPass(overlay, { from, to }) {
    const dx = Math.sign(to[0] - from[0]), dy = Math.sign(to[1] - from[1]);
    // Start at the ball itself (measured from the page, so it stays right if the layout changes).
    let sx = from[0] * 100 + 46, sy = from[1] * 100 + 48;
    const ball = cellAt(from[0], from[1]).querySelector('.ball');
    const pitch = $('pitch').getBoundingClientRect();
    if (ball && pitch.width) {
      const b = ball.getBoundingClientRect();
      sx = ((b.left + b.width / 2 - pitch.left) / pitch.width) * 400;
      sy = ((b.top + b.height / 2 - pitch.top) / pitch.height) * 300;
    }
    let ex, ey;
    if (inBounds(to[0], to[1])) { ex = to[0] * 100 + 50; ey = to[1] * 100 + 50; }
    else {
      // follow the pass direction from the ball until it reaches the edge of the field
      const l = Math.hypot(dx, dy), vx = dx / l, vy = dy / l;
      const tx = vx > 0 ? (398 - sx) / vx : vx < 0 ? (2 - sx) / vx : Infinity;
      const ty = vy > 0 ? (298 - sy) / vy : vy < 0 ? (2 - sy) / vy : Infinity;
      const tEdge = Math.min(tx, ty);
      ex = sx + vx * tEdge; ey = sy + vy * tEdge;
    }
    // Line and head share one direction: straight from the ball to where it ended up.
    const dist = Math.hypot(ex - sx, ey - sy) || 1;
    const ux = (ex - sx) / dist, uy = (ey - sy) / dist;
    if (inBounds(to[0], to[1])) { ex -= ux * 10; ey -= uy * 10; }
    overlay.append(svg('line', { x1: sx, y1: sy, x2: ex - ux * 14, y2: ey - uy * 14 }, 'fail'));
    const px = -uy, py = ux;
    const pts = [[ex, ey], [ex - ux * 22 + px * 12, ey - uy * 22 + py * 12], [ex - ux * 22 - px * 12, ey - uy * 22 - py * 12]];
    overlay.append(svg('polygon', { points: pts.map((p) => p.join(',')).join(' ') }, 'fail-head'));
  }

  // Local countdown between server updates.
  function updateTimer() {
    if (!state) return;
    let left, total = state.roundLimit || 1;
    if (state.phase === 'playing') left = Math.max(0, state.timeLeft - (performance.now() - receivedAt));
    else if (state.phase === 'countdown') left = state.roundLimit;
    else left = 0;
    const low = state.phase === 'playing' && left < 1500;
    $('timerText').textContent = (left / 1000).toFixed(1);
    $('timerText').classList.toggle('low', low);
    $('timerFill').style.width = `${Math.min(100, (left / total) * 100)}%`;
    $('timerFill').classList.toggle('low', low);
  }
  (function loop() {
    if (state && (state.phase === 'playing' || state.phase === 'countdown')) {
      updateTimer();
      if (state.phase === 'countdown') {
        const left = state.countdownLeft - (performance.now() - receivedAt);
        if (left > 0) $('flash').textContent = String(Math.ceil(left / 1000));
      }
    }
    requestAnimationFrame(loop);
  })();

  // ---------- keyboard ----------
  const held = new Set();
  let faceTimer = null;
  const ARROWS = { ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1 };
  const MOVES = { KeyW: [0, -1], KeyS: [0, 1], KeyA: [-1, 0], KeyD: [1, 0] };

  function sendFacing() {
    const fx = (held.has('ArrowRight') ? 1 : 0) - (held.has('ArrowLeft') ? 1 : 0);
    const fy = (held.has('ArrowDown') ? 1 : 0) - (held.has('ArrowUp') ? 1 : 0);
    if (!fx && !fy) return;
    if (state && state.you && (state.you.fx !== fx || state.you.fy !== fy)) {
      state.you.fx = fx; state.you.fy = fy; // show the turn right away
      render();
    }
    send({ t: 'face', fx, fy });
  }

  const inGame = () => state && state.phase !== 'lobby' && !$('game').classList.contains('hidden');
  const typing = (e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);

  window.addEventListener('keydown', (e) => {
    if (!inGame() || typing(e)) return;
    if (ARROWS[e.code]) {
      e.preventDefault();
      if (e.repeat) return;
      held.add(e.code);
      clearTimeout(faceTimer);
      sendFacing();
    } else if (MOVES[e.code]) {
      e.preventDefault();
      if (e.repeat) return;
      const [dx, dy] = MOVES[e.code];
      send({ t: 'move', dx, dy });
    } else if (e.code === 'Space') {
      e.preventDefault();
      if (e.repeat) return;
      send({ t: 'pass' });
    }
  });

  window.addEventListener('keyup', (e) => {
    if (!ARROWS[e.code]) return;
    held.delete(e.code);
    // When letting go of a diagonal, the two keys rarely lift at exactly the same moment.
    // Wait a beat so the diagonal sticks instead of snapping to one direction.
    clearTimeout(faceTimer);
    if (held.size) faceTimer = setTimeout(sendFacing, 120);
  });

  window.addEventListener('blur', () => held.clear());
})();
