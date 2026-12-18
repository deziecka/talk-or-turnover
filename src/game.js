// Pure game logic for the soccer communication game.
// No networking here, so it can be tested directly in Node.

export const COLS = 4; // field length (left to right on screen)
export const ROWS = 3; // field width (top to bottom on screen)
export const START_MS = 6000;
export const STEP_MS = 100;
export const COUNTDOWN_MS = 3000;
export const MIN_PLAYERS = 2; // spec targets 3-6; 2 allowed so small groups can still try it
export const MAX_PLAYERS = 6;
export const MIN_OPPONENTS = 0;
export const MAX_OPPONENTS = 6;

// Opponent move interval ranges in ms.
export const SPEEDS = { slow: [2700, 3300], medium: [1800, 2200], fast: [1000, 1200] };
// Opponents decide their next move this long before making it (shown as a red arrow).
export const PLAN_MS = 1000;

const ORTHO = [[0, -1], [0, 1], [-1, 0], [1, 0]];
const ALL8 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];

export const inBounds = (x, y) => x >= 0 && x < COLS && y >= 0 && y < ROWS;
const key = (x, y) => `${x},${y}`;

// Cells inside a 90-degree cone (45 degrees either side of facing), up to 2 squares away.
export function visibleCells(x, y, fx, fy) {
  const out = [];
  const fl = Math.hypot(fx, fy);
  if (!fl) return out;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy;
      if (!inBounds(nx, ny)) continue;
      const cos = (dx * fx + dy * fy) / (Math.hypot(dx, dy) * fl);
      if (cos >= Math.SQRT1_2 - 1e-9) out.push([nx, ny]);
    }
  }
  return out;
}

function shuffle(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const clampDir = (v) => (v > 0 ? 1 : v < 0 ? -1 : 0);

export class Game {
  constructor({ rand = Math.random, now = () => Date.now() } = {}) {
    this.rand = rand;
    this.now = now;
    this.players = new Map(); // id -> {id, name, x, y, fx, fy, connected, onField}
    this.order = []; // join order, first connected = host
    this.settings = { opponents: 4, speed: 'medium' };
    this.phase = 'lobby';
    this.opponents = [];
    this.holder = null;
    this.round = 0;
    this.bestScore = 0;
    this.history = [];
    this.event = null; // last notable event, for client animations
    this.eventSeq = 0;
    this.resetRoundStats();
  }

  resetRoundStats() {
    this.passes = 0;
    this.passPoints = 0;
    this.visited = new Set();
    this.lastPassAt = 0;
    this.deadline = 0;
    this.roundLimit = START_MS;
    this.countdownEnd = 0;
    this.endReason = null;
    this.lastFrom = null; // square the ball was last passed from (passbacks there score half)
    this.failedPass = null; // {from, to} for the black arrow after a failed pass
  }

  get hostId() {
    return this.order.find((id) => this.players.get(id)?.connected) ?? this.order[0] ?? null;
  }

  get score() {
    return this.passPoints + 500 * Math.max(0, this.visited.size - 1);
  }

  // ---------- players ----------
  addPlayer(id, name) {
    const existing = this.players.get(id);
    if (existing) {
      existing.connected = true;
      if (name) existing.name = name;
      return { ok: true, rejoined: true };
    }
    if (this.players.size >= MAX_PLAYERS) return { ok: false, error: 'This room is full (6 players max).' };
    const clean = String(name || 'Player').trim().slice(0, 14) || 'Player';
    this.players.set(id, { id, name: clean, x: null, y: null, fx: 1, fy: 0, connected: true, onField: false });
    this.order.push(id);
    return { ok: true };
  }

  disconnect(id) {
    const p = this.players.get(id);
    if (!p) return;
    if (this.phase === 'lobby' || this.phase === 'over') {
      this.players.delete(id);
      this.order = this.order.filter((o) => o !== id);
    } else {
      p.connected = false;
      if (id === this.holder) this.endRound('disconnect');
    }
  }

  setOpponents(id, n) {
    if (id !== this.hostId) return false;
    if (this.phase !== 'lobby' && this.phase !== 'over') return false;
    const v = Math.round(Number(n));
    if (!(v >= MIN_OPPONENTS && v <= MAX_OPPONENTS)) return false;
    this.settings.opponents = v;
    return true;
  }

  setSpeed(id, speed) {
    if (id !== this.hostId) return false;
    if (this.phase !== 'lobby' && this.phase !== 'over') return false;
    if (!SPEEDS[speed]) return false;
    this.settings.speed = speed;
    return true;
  }

  nextMoveDelay() {
    const [lo, hi] = SPEEDS[this.settings.speed] || SPEEDS.medium;
    return lo + this.rand() * (hi - lo);
  }

  // ---------- round lifecycle ----------
  startRound(id) {
    if (id !== this.hostId) return { ok: false, error: 'Only the host can start.' };
    if (this.phase !== 'lobby' && this.phase !== 'over') return { ok: false, error: 'Round already running.' };
    // drop players who left during the last round
    for (const [pid, p] of this.players) if (!p.connected) { this.players.delete(pid); this.order = this.order.filter((o) => o !== pid); }
    const active = [...this.players.values()];
    if (active.length < MIN_PLAYERS) return { ok: false, error: `Need at least ${MIN_PLAYERS} players.` };

    this.resetRoundStats();
    this.round++;
    const cells = [];
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) cells.push([x, y]);
    shuffle(cells, this.rand);
    active.forEach((p, i) => {
      [p.x, p.y] = cells[i];
      p.onField = true;
      p.fx = p.x < COLS / 2 ? 1 : -1; // face toward the middle of the field
      p.fy = 0;
    });
    const holder = active[Math.floor(this.rand() * active.length)];
    this.holder = holder.id;
    this.visited.add(key(holder.x, holder.y));
    this.placeOpponents();
    this.phase = 'countdown';
    this.countdownEnd = this.now() + COUNTDOWN_MS;
    this.emit('start');
    return { ok: true };
  }

  placeOpponents() {
    const h = this.players.get(this.holder);
    for (let attempt = 0; attempt < 500; attempt++) {
      const cells = [];
      for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) if (!(x === h.x && y === h.y)) cells.push([x, y]);
      shuffle(cells, this.rand);
      this.opponents = cells.slice(0, this.settings.opponents).map(([x, y]) => ({ x, y, nextMove: 0, plan: null, planned: false }));
      if (this.holderHasSafeSquare()) return;
    }
    this.enforceSafe();
  }

  holderNeighbors() {
    const h = this.players.get(this.holder);
    if (!h) return [];
    return ALL8.map(([dx, dy]) => [h.x + dx, h.y + dy]).filter(([x, y]) => inBounds(x, y));
  }

  oppAt(x, y) {
    return this.opponents.some((o) => o.x === x && o.y === y);
  }

  playerAt(x, y) {
    for (const p of this.players.values()) if (p.onField && p.x === x && p.y === y) return p;
    return null;
  }

  holderHasSafeSquare() {
    return this.holderNeighbors().some(([x, y]) => !this.oppAt(x, y));
  }

  // If every square around the ball holder has an opponent, push one out.
  enforceSafe() {
    if (this.holderHasSafeSquare()) return;
    const h = this.players.get(this.holder);
    const near = new Set(this.holderNeighbors().map(([x, y]) => key(x, y)));
    const blocked = (x, y) => !inBounds(x, y) || (x === h.x && y === h.y) || near.has(key(x, y)) || this.oppAt(x, y);
    const crowd = shuffle(this.opponents.filter((o) => near.has(key(o.x, o.y))), this.rand);
    for (const o of crowd) {
      const moves = shuffle(ORTHO.map(([dx, dy]) => [o.x + dx, o.y + dy]), this.rand).filter(([x, y]) => !blocked(x, y));
      if (moves.length) { [o.x, o.y] = moves[0]; o.plan = null; o.planned = false; return; }
    }
    // no single step works: relocate one opponent anywhere legal
    const free = [];
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) if (!blocked(x, y)) free.push([x, y]);
    if (free.length && crowd.length) {
      [crowd[0].x, crowd[0].y] = free[Math.floor(this.rand() * free.length)];
      crowd[0].plan = null; crowd[0].planned = false;
    }
  }

  endRound(reason) {
    if (this.phase !== 'playing' && this.phase !== 'countdown') return;
    this.phase = 'over';
    this.endReason = reason;
    const result = { round: this.round, passes: this.passes, unique: this.visited.size, passPoints: this.passPoints, score: this.score, reason };
    this.history.unshift(result);
    this.history = this.history.slice(0, 10);
    if (this.score > this.bestScore) this.bestScore = this.score;
    this.emit('end');
  }

  emit(kind, data = {}) {
    this.event = { kind, seq: ++this.eventSeq, ...data };
  }

  // Advance timers. Returns true if anything visible changed.
  tick() {
    const now = this.now();
    if (this.phase === 'countdown') {
      if (now >= this.countdownEnd) {
        this.phase = 'playing';
        this.lastPassAt = now;
        this.roundLimit = START_MS;
        this.deadline = now + START_MS;
        for (const o of this.opponents) o.nextMove = now + this.nextMoveDelay();
        this.emit('go');
        return true;
      }
      return false;
    }
    if (this.phase !== 'playing') return false;
    if (now >= this.deadline) {
      this.endRound('timeout');
      return true;
    }
    let changed = false;
    // Earliest movers first, so a square being vacated is free when the next opponent arrives.
    for (const o of [...this.opponents].sort((a, b) => a.nextMove - b.nextMove)) {
      if (now >= o.nextMove) {
        if (this.executeMove(o)) changed = true;
        o.nextMove = now + this.nextMoveDelay();
        o.plan = null;
        o.planned = false;
      }
      if (!o.planned && now >= o.nextMove - PLAN_MS) {
        this.planMove(o);
        if (o.plan) changed = true;
      }
    }
    return changed;
  }

  // Where another opponent will be at time t, assuming its planned move happens.
  projectedAt(p, t) {
    return p.plan && p.nextMove <= t ? p.plan : p;
  }

  // Pick the next square 1 s ahead. The opponents act like a hive mind: they never aim for
  // a square another opponent is heading to, and may aim for a square another opponent
  // is about to leave before they arrive.
  planMove(o) {
    o.planned = true;
    o.plan = null;
    const h = this.players.get(this.holder);
    const t = o.nextMove;
    const others = this.opponents.filter((p) => p !== o);
    const near = this.holderNeighbors();
    const options = shuffle(ORTHO.map(([dx, dy]) => [o.x + dx, o.y + dy]), this.rand).filter(([x, y]) =>
      inBounds(x, y) && !(x === h.x && y === h.y) &&
      !others.some((p) => (p.plan && p.plan.x === x && p.plan.y === y) || (p.x === x && p.y === y && !(p.plan && p.nextMove <= t)))
    );
    for (const [x, y] of options) {
      const future = others.map((p) => this.projectedAt(p, t)).concat([{ x, y }]);
      const safe = near.some(([nx, ny]) => !future.some((p) => p.x === nx && p.y === ny));
      if (safe) { o.plan = { x, y }; return; }
    }
    // no good move: this opponent stays put this turn (no arrow)
  }

  // Carry out a planned move if it is still legal right now.
  executeMove(o) {
    if (!o.plan) return false;
    const { x, y } = o.plan;
    const h = this.players.get(this.holder);
    if (!inBounds(x, y) || (x === h.x && y === h.y) || this.oppAt(x, y)) return false;
    const ox = o.x, oy = o.y;
    o.x = x; o.y = y;
    if (this.holderHasSafeSquare()) return true;
    o.x = ox; o.y = oy; // would trap the ball holder (e.g. after a pass): stay instead
    return false;
  }

  // ---------- player actions ----------
  move(id, dx, dy) {
    if (this.phase !== 'playing') return false;
    const p = this.players.get(id);
    if (!p || !p.onField || id === this.holder) return false; // ball holder can't dribble
    dx = clampDir(dx); dy = clampDir(dy);
    if (Math.abs(dx) + Math.abs(dy) !== 1) return false; // orthogonal only
    const nx = p.x + dx, ny = p.y + dy;
    if (!inBounds(nx, ny) || this.playerAt(nx, ny)) return false;
    p.x = nx; p.y = ny;
    return true;
  }

  face(id, fx, fy) {
    if (this.phase !== 'playing' && this.phase !== 'countdown') return false;
    const p = this.players.get(id);
    if (!p || !p.onField) return false;
    fx = clampDir(fx); fy = clampDir(fy);
    if (!fx && !fy) return false;
    if (p.fx === fx && p.fy === fy) return false;
    p.fx = fx; p.fy = fy;
    return true;
  }

  pass(id) {
    if (this.phase !== 'playing' || id !== this.holder) return false;
    const now = this.now();
    const h = this.players.get(id);
    // The ball travels in a straight line (instantly) until it reaches a square with
    // anyone in it, or leaves the field.
    let tx = h.x + h.fx, ty = h.y + h.fy;
    while (inBounds(tx, ty) && !this.oppAt(tx, ty) && !this.playerAt(tx, ty)) { tx += h.fx; ty += h.fy; }
    const from = [h.x, h.y];
    if (!inBounds(tx, ty)) { this.failedPass = { from, to: [tx, ty] }; this.endRound('out'); return true; }
    if (this.oppAt(tx, ty)) { this.failedPass = { from, to: [tx, ty] }; this.endRound('intercepted'); return true; }
    const mate = this.playerAt(tx, ty);

    const elapsed = now - this.lastPassAt;
    let pts = Math.max(0, Math.round(1000 - elapsed / 5));
    const passback = !!(this.lastFrom && this.lastFrom[0] === tx && this.lastFrom[1] === ty);
    if (passback) pts = Math.round(pts / 2); // straight back to where it just came from: half points
    this.passPoints += pts;
    this.passes++;
    const isNew = !this.visited.has(key(tx, ty));
    this.visited.add(key(tx, ty));
    this.holder = mate.id;
    this.lastFrom = from;
    this.lastPassAt = now;
    this.roundLimit = START_MS - STEP_MS * this.passes;
    this.deadline = now + Math.max(0, this.roundLimit);
    this.enforceSafe();
    this.emit('pass', { from: h.name, to: mate.name, pts, newSquare: isNew, passback, distance: Math.max(Math.abs(tx - h.x), Math.abs(ty - h.y)) });
    return true;
  }

  // ---------- what each player is allowed to see ----------
  viewFor(id) {
    const now = this.now();
    const me = this.players.get(id);
    const holder = this.players.get(this.holder);
    const view = {
      phase: this.phase,
      you: me ? { id: me.id, name: me.name, x: me.x, y: me.y, fx: me.fx, fy: me.fy, onField: me.onField, hasBall: id === this.holder && me.onField } : null,
      hostId: this.hostId,
      roster: this.order.map((pid) => {
        const p = this.players.get(pid);
        return { id: pid, name: p.name, connected: p.connected };
      }),
      settings: this.settings,
      round: this.round,
      holderName: holder && (this.phase === 'playing' || this.phase === 'countdown' || this.phase === 'over') ? holder.name : null,
      passes: this.passes,
      unique: this.visited.size,
      passPoints: this.passPoints,
      score: this.score,
      bestScore: this.bestScore,
      history: this.history,
      endReason: this.endReason,
      timeLeft: this.phase === 'playing' ? Math.max(0, this.deadline - now) : null,
      roundLimit: Math.max(0, this.roundLimit),
      countdownLeft: this.phase === 'countdown' ? Math.max(0, this.countdownEnd - now) : null,
      event: this.event,
      cells: [],
      reveal: null,
    };

    if (this.phase === 'over') {
      // After the round, everyone sees the whole field so the team can talk it through.
      view.reveal = {
        players: [...this.players.values()].filter((p) => p.onField).map((p) => ({ name: p.name, x: p.x, y: p.y, fx: p.fx, fy: p.fy, hasBall: p.id === this.holder })),
        opponents: this.opponents.map((o) => ({ x: o.x, y: o.y })),
        failedPass: this.failedPass, // black arrow: where the ball came from and where it went
        timeout: this.endReason === 'timeout', // stopwatch on the ball holder's square
      };
    } else if ((this.phase === 'playing' || this.phase === 'countdown') && me?.onField && id !== this.holder) {
      // Teammates without the ball see their own square plus their vision cone.
      view.cells = [[me.x, me.y], ...visibleCells(me.x, me.y, me.fx, me.fy)].map(([x, y]) => {
        const mate = this.playerAt(x, y);
        const opp = this.opponents.find((o) => o.x === x && o.y === y);
        return {
          x, y,
          self: x === me.x && y === me.y,
          mate: !!mate, // no names: colors and circles only
          opp: !!opp,
          oppDir: opp && opp.plan ? [opp.plan.x - x, opp.plan.y - y] : null, // red arrow: where it moves next
          ball: !!(mate && mate.id === this.holder),
        };
      });
    }
    // The ball holder gets no cells at all: only their own position and facing.
    return view;
  }
}
