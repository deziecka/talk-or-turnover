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
      // what this player can see
      for (const c of state.cells) {
        const d = cellAt(c.x, c.y);
        d.classList.add('seen');
        const col = colorFor(!!c.mate, c.opp);
        if (col) d.classList.add(col);
        if (c.ball) d.append(el('mini-ball'));
      }
      // me
      const myCell = cellAt(you.x, you.y);
      const me = el('me');
      const arrow = el('arrow');
      arrow.style.transform = `rotate(${Math.atan2(you.fx, -you.fy) * 180 / Math.PI}deg)`;
      me.append(arrow, el('label', initials(you.name)));
      if (you.hasBall) me.append(el('ball'));
      myCell.append(me);

      // pass target for the ball holder
      if (you.hasBall) {
        const tx = you.x + you.fx, ty = you.y + you.fy;
        const cx = (x) => (x + 0.5) * 100, cy = (y) => (y + 0.5) * 100;
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', cx(you.x)); line.setAttribute('y1', cy(you.y));
        if (inBounds(tx, ty)) {
          cellAt(tx, ty).classList.add('target');
          line.setAttribute('x2', cx(tx)); line.setAttribute('y2', cy(ty));
        } else {
          // point toward the edge of the field
          const ex = Math.min(398, Math.max(2, cx(you.x) + you.fx * 50));
          const ey = Math.min(298, Math.max(2, cy(you.y) + you.fy * 50));
          line.setAttribute('x2', ex); line.setAttribute('y2', ey);
          line.classList.add('out');
          const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
          t.setAttribute('x', Math.min(370, Math.max(6, ex + (you.fx < 0 ? 6 : you.fx > 0 ? -36 : -14))));
          t.setAttribute('y', Math.min(292, Math.max(18, ey + (you.fy < 0 ? 18 : you.fy > 0 ? -8 : 5))));
          t.textContent = 'OUT';
          overlay.append(t);
        }
        overlay.prepend(line);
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
        if (ev.kind === 'pass') flash(`+${ev.pts}${ev.newSquare ? '  +500' : ''}`);
        else if (ev.kind === 'go') flash('GO!');
        else if (ev.kind === 'end') flash(SHORT[state.endReason] || 'Round over');
      }
    }
    if (state.phase === 'countdown') flash(String(Math.ceil(state.countdownLeft / 1000)), true);
    else if ($('flash').classList.contains('hold')) $('flash').classList.remove('hold');

    updateTimer();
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
