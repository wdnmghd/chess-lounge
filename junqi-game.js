/* ===== Chess Lounge — 军棋 (Junqi / Land Battle Chess) =====
 * 正统暗棋：各自布阵、系统当裁判。
 * 棋盘 12 行 x 5 列，双方各 6 行（蓝方在上 rows 0-5，红方在下 rows 6-11）。
 * 每方 25 子，行营留空。对方棋子背面显示，参战后才揭示身份。
 */
'use strict';

/* ---------- 棋子定义 ---------- */
const PIECE_DEFS = {
  commander: { name: '司令', rank: 9, count: 1, value: 100 },
  general:   { name: '军长', rank: 8, count: 1, value: 88 },
  division:  { name: '师长', rank: 7, count: 2, value: 72 },
  brigade:   { name: '旅长', rank: 6, count: 2, value: 60 },
  regiment:  { name: '团长', rank: 5, count: 2, value: 50 },
  battalion: { name: '营长', rank: 4, count: 2, value: 42 },
  company:   { name: '连长', rank: 3, count: 3, value: 34 },
  platoon:   { name: '排长', rank: 2, count: 3, value: 26 },
  engineer:  { name: '工兵', rank: 1, count: 3, value: 30 },
  bomb:      { name: '炸弹', rank: 0, count: 2, value: 78 },
  mine:      { name: '地雷', rank: 0, count: 3, value: 55 },
  flag:      { name: '军旗', rank: 0, count: 1, value: 1000 },
};
const SIDE_NAME = { red: '红方', blue: '蓝方' };
const otherSide = s => (s === 'red' ? 'blue' : 'red');
const inBoard = (r, c) => r >= 0 && r < 12 && c >= 0 && c < 5;
/* 本方行号：0=最后排(大本营行)，5=前线行 */
const localRow = (side, r) => (side === 'blue' ? r : 11 - r);
const sideOfRow = r => (r < 6 ? 'blue' : 'red');

function isCamp(r, c) {
  const lr = localRow(sideOfRow(r), r);
  return (lr === 2 && (c === 1 || c === 3)) ||
         (lr === 3 && c === 2) ||
         (lr === 4 && (c === 1 || c === 3));
}
function isHQ(r, c) {
  return localRow(sideOfRow(r), r) === 0 && (c === 1 || c === 3);
}
const RAIL_ROWS = [1, 5, 6, 10]; // 每方倒数第二排 + 前线排
function isRail(r, c) {
  if (RAIL_ROWS.includes(r)) return true;
  if ((c === 0 || c === 4) && r >= 1 && r <= 10) return true;
  if (c === 2 && (r === 5 || r === 6)) return true; // 中线前线铁路
  return false;
}
/* 两相邻点之间是否有铁路线 */
function railEdge(r1, c1, r2, c2) {
  if (Math.abs(r1 - r2) + Math.abs(c1 - c2) !== 1) return false;
  if (r1 === r2) return RAIL_ROWS.includes(r1);
  // 纵向
  if (c1 === 0 || c1 === 4) return r1 >= 1 && r1 <= 10 && r2 >= 1 && r2 <= 10;
  if (c1 === 2) return (r1 === 5 && r2 === 6) || (r1 === 6 && r2 === 5);
  return false;
}
/* 公路相邻（含行营斜线，山界第 2、4 列不通） */
function roadNeighbors(r, c) {
  const out = [];
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  for (const [dr, dc] of dirs) {
    const nr = r + dr, nc = c + dc;
    if (!inBoard(nr, nc)) continue;
    // 山界：rows 5<->6 之间只有第 1、3、5 列 (c=0,2,4) 可过
    if ((r === 5 && nr === 6) || (r === 6 && nr === 5)) {
      if (c === 1 || c === 3) continue;
    }
    out.push([nr, nc]);
  }
  // 行营与周围八方相通
  if (isCamp(r, c)) {
    for (const [dr, dc] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
      const nr = r + dr, nc = c + dc;
      if (inBoard(nr, nc)) out.push([nr, nc]);
    }
  } else {
    for (const [dr, dc] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
      const nr = r + dr, nc = c + dc;
      if (inBoard(nr, nc) && isCamp(nr, nc)) out.push([nr, nc]);
    }
  }
  return out;
}

let pieceSeq = 0;
function makePiece(side, type) {
  return {
    id: ++pieceSeq, side, type,
    rank: PIECE_DEFS[type].rank,
    knownTo: { red: side === 'red', blue: side === 'blue' },
    frozen: false, // 进入大本营后不能再移动
  };
}
const isMovable = p => p && p.type !== 'mine' && p.type !== 'flag' && !p.frozen;

/* ---------- 布阵 ---------- */
/* 校验某方布阵是否合法，返回错误信息或 null */
function validateSetup(board, side) {
  let flagCount = 0;
  for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
    const p = board[r][c];
    if (!p || p.side !== side) continue;
    const lr = localRow(side, r);
    if (isCamp(r, c)) return '行营必须留空';
    if (p.type === 'flag') {
      flagCount++;
      if (!isHQ(r, c)) return '军旗必须放在大本营';
    }
    if (p.type === 'mine' && lr > 1) return '地雷只能放在最后两行';
    if (p.type === 'bomb' && lr === 5) return '炸弹不能放在第一行（前线）';
  }
  if (flagCount !== 1) return '军旗必须放在大本营';
  return null;
}

/* 生成一套合法布阵（带策略的随机模板） */
function generateSetup(side) {
  const rows = side === 'blue' ? [0, 1, 2, 3, 4, 5] : [11, 10, 9, 8, 7, 6]; // localRow 0..5
  const cellsByLocal = [[], [], [], [], [], []];
  rows.forEach((r, lr) => {
    for (let c = 0; c < 5; c++) if (!isCamp(r, c)) cellsByLocal[lr].push([r, c]);
  });
  const placement = new Map(); // "r,c" -> type
  const free = lr => cellsByLocal[lr].filter(([r, c]) => !placement.has(r + ',' + c));
  const put = (type, lr, preferCols) => {
    let opts = free(lr);
    if (!opts.length) { // 该行已满，退到相邻行（仍遵守地雷/炸弹限制）
      const allowed = type === 'mine' ? [0, 1] : type === 'bomb' ? [0, 1, 2, 3, 4] : [0, 1, 2, 3, 4, 5];
      for (const alt of allowed.slice().sort((a, b) => Math.abs(a - lr) - Math.abs(b - lr))) {
        opts = free(alt);
        if (opts.length) break;
      }
    }
    if (preferCols) {
      const pref = opts.filter(([, c]) => preferCols.includes(c));
      if (pref.length) opts = pref;
    }
    const [r, c] = opts[Math.floor(Math.random() * opts.length)];
    placement.set(r + ',' + c, type);
    return [r, c];
  };
  const shuffle = a => a.sort(() => Math.random() - 0.5);

  // 军旗进一侧大本营，地雷护旗 + 另一大本营/后排
  const flagCol = Math.random() < 0.5 ? 1 : 3;
  placement.set(rows[0] + ',' + flagCol, 'flag');
  const otherHQ = flagCol === 1 ? 3 : 1;
  put('mine', 0, [otherHQ]);                    // 另一大本营放雷
  put('mine', 1, [flagCol]);                    // 军旗正前方护雷
  put('mine', Math.random() < 0.6 ? 1 : 0, [0, 2, 4]);
  // 炸弹埋伏在中后排（不在前线）
  put('bomb', shuffle([2, 3, 4])[0]);
  put('bomb', shuffle([2, 3, 4, 1])[0]);
  // 大子靠前压阵，司令/军长分开
  put('commander', shuffle([4, 5, 3])[0], [0, 2, 4]);
  put('general', shuffle([4, 5, 3])[0], [0, 2, 4]);
  put('division', 5); put('division', shuffle([4, 5])[0]);
  put('brigade', 5); put('brigade', shuffle([3, 4])[0]);
  put('regiment', 5); put('regiment', shuffle([2, 3, 4])[0]);
  // 工兵分散（一个靠前探路）
  put('engineer', 5, [0, 4]); put('engineer', shuffle([2, 3])[0]); put('engineer', shuffle([1, 2, 3])[0]);
  // 其余填满
  const rest = ['battalion', 'battalion', 'company', 'company', 'company', 'platoon', 'platoon', 'platoon'];
  shuffle(rest);
  const allFree = [];
  for (let lr = 0; lr <= 5; lr++) allFree.push(...free(lr));
  shuffle(allFree);
  rest.forEach((t, i) => placement.set(allFree[i][0] + ',' + allFree[i][1], t));

  const pieces = [];
  placement.forEach((type, key) => {
    const [r, c] = key.split(',').map(Number);
    pieces.push({ piece: makePiece(side, type), r, c });
  });
  return pieces;
}

function emptyBoard() {
  return Array.from({ length: 12 }, () => Array(5).fill(null));
}
function placeSetup(board, side) {
  for (const { piece, r, c } of generateSetup(side)) board[r][c] = piece;
}

/* ---------- 走法生成 ---------- */
/* 某棋子的所有可达点（含吃子点），board 为当前局面 */
function pieceMoves(board, r, c) {
  const p = board[r][c];
  if (!isMovable(p)) return [];
  const dests = new Map();
  const addDest = (nr, nc) => {
    const t = board[nr][nc];
    if (t && t.side === p.side) return;
    if (t && isCamp(nr, nc)) return; // 行营中的棋子不可被攻击
    dests.set(nr + ',' + nc, [nr, nc]);
  };
  // 公路一步
  for (const [nr, nc] of roadNeighbors(r, c)) addDest(nr, nc);
  // 铁路
  if (isRail(r, c)) {
    if (p.type === 'engineer') {
      // 工兵：沿铁路任意拐弯，路径须全空
      const visited = new Set([r + ',' + c]);
      const queue = [[r, c]];
      while (queue.length) {
        const [cr, cc] = queue.shift();
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const nr = cr + dr, nc = cc + dc;
          if (!inBoard(nr, nc) || visited.has(nr + ',' + nc)) continue;
          if (!railEdge(cr, cc, nr, nc)) continue;
          visited.add(nr + ',' + nc);
          const t = board[nr][nc];
          if (!t) { addDest(nr, nc); queue.push([nr, nc]); }
          else if (t.side !== p.side) addDest(nr, nc); // 可吃，不可穿过
        }
      }
    } else {
      // 其他棋子：沿铁路直行任意格，不可拐弯、不可穿子
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        let cr = r, cc = c;
        while (true) {
          const nr = cr + dr, nc = cc + dc;
          if (!inBoard(nr, nc) || !railEdge(cr, cc, nr, nc)) break;
          const t = board[nr][nc];
          if (!t) { addDest(nr, nc); cr = nr; cc = nc; }
          else { if (t.side !== p.side) addDest(nr, nc); break; }
        }
      }
    }
  }
  return [...dests.values()];
}

function allMoves(board, side) {
  const moves = [];
  for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
    const p = board[r][c];
    if (!p || p.side !== side || !isMovable(p)) continue;
    for (const [nr, nc] of pieceMoves(board, r, c)) {
      moves.push({ from: [r, c], to: [nr, nc], piece: p, target: board[nr][nc] });
    }
  }
  return moves;
}

/* ---------- 战斗判定 ----------
 * 返回 { attackerDies, defenderDies, flagCaptured }
 */
function battle(attacker, defender) {
  if (defender.type === 'flag') {
    return { attackerDies: attacker.type === 'bomb', defenderDies: true, flagCaptured: true };
  }
  if (attacker.type === 'bomb' || defender.type === 'bomb') {
    return { attackerDies: true, defenderDies: true, flagCaptured: false };
  }
  if (defender.type === 'mine') {
    if (attacker.type === 'engineer') return { attackerDies: false, defenderDies: true, flagCaptured: false };
    return { attackerDies: true, defenderDies: false, flagCaptured: false };
  }
  if (attacker.rank > defender.rank) return { attackerDies: false, defenderDies: true, flagCaptured: false };
  if (attacker.rank < defender.rank) return { attackerDies: true, defenderDies: false, flagCaptured: false };
  return { attackerDies: true, defenderDies: true, flagCaptured: false }; // 同级同归于尽
}

/* ---------- AI ----------
 * AI 只使用它能看到的信息：自己的棋子、已参战暴露的对方棋子、
 * 司令阵亡后亮出的军旗；未知棋子按剩余编制估算期望。
 */
function unknownEnemyPool(board, aiSide) {
  const pool = [];
  for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
    const p = board[r][c];
    if (p && p.side !== aiSide && !p.knownTo[aiSide]) pool.push(p.type);
  }
  return pool;
}

/* 估算用 attacker 吃一个未知棋子的期望收益（站在对方半场后排更可能是雷/旗） */
function expectedCaptureValue(board, aiSide, attacker, tr, tc) {
  const pool = unknownEnemyPool(board, aiSide);
  if (!pool.length) return 0;
  const enemySide = otherSide(aiSide);
  const lr = localRow(enemySide, tr);
  let total = 0, weightSum = 0;
  for (const type of pool) {
    let w = 1;
    // 位置先验：地雷只在后两行、军旗在大本营、炸弹不在前线
    if (type === 'mine') w = lr <= 1 ? 3 : 0.02;
    if (type === 'flag') w = isHQ(tr, tc) ? 4 : 0.02;
    if (type === 'bomb' && lr === 5) w = 0.02;
    const fakeDef = { type, rank: PIECE_DEFS[type].rank };
    const res = battle(attacker, fakeDef);
    let v = 0;
    if (res.flagCaptured) v += 500;
    if (res.defenderDies && !res.flagCaptured) v += PIECE_DEFS[type].value;
    if (res.attackerDies) v -= PIECE_DEFS[attacker.type].value;
    total += v * w;
    weightSum += w;
  }
  return weightSum ? total / weightSum : 0;
}

function aiChooseMove(board, aiSide, difficulty, flagRevealed) {
  const moves = allMoves(board, aiSide);
  if (!moves.length) return null;
  const enemySide = otherSide(aiSide);
  // 对方已暴露/推测的军旗位置（司令阵亡亮旗后 AI 知道）
  let enemyFlagPos = null, ownFlagPos = null;
  for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
    const p = board[r][c];
    if (!p || p.type !== 'flag') continue;
    if (p.side === aiSide) ownFlagPos = [r, c];
    else if (p.knownTo[aiSide] || flagRevealed[enemySide]) enemyFlagPos = [r, c];
  }
  const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);

  const scored = moves.map(m => {
    const [fr, fc] = m.from, [tr, tc] = m.to;
    const myVal = PIECE_DEFS[m.piece.type].value;
    let score = 0;
    // 推进：越过中线、深入对方半场加分
    const progress = r => (aiSide === 'red' ? 11 - r : r); // 0=己方底线 11=对方底线
    const advance = progress(tr) - progress(fr);
    const depth = Math.max(0, progress(tr) - 5);
    score += depth * 2.2 + advance * 2.0;
    if (isCamp(tr, tc)) score += 5; // 行营安全
    // 朝对方大本营方向推进（军旗必在其中之一）
    const hqRow = enemySide === 'blue' ? 0 : 11;
    const hqDist = pos => Math.min(dist(pos, [hqRow, 1]), dist(pos, [hqRow, 3]));
    score += (hqDist(m.from) - hqDist(m.to)) * 2.5;
    if (enemyFlagPos) score += (dist(m.from, enemyFlagPos) - dist(m.to, enemyFlagPos)) * 5;
    // 护旗：对方棋子逼近我方大本营时，拦截/回防加分
    if (ownFlagPos) {
      let threat = false;
      for (let r = 0; r < 12 && !threat; r++) for (let c = 0; c < 5; c++) {
        const p = board[r][c];
        if (p && p.side === enemySide && isMovable(p) && dist([r, c], ownFlagPos) <= 3) threat = true;
      }
      if (threat) score += (dist(m.from, ownFlagPos) - dist(m.to, ownFlagPos)) * 3;
    }
    // 吃子
    if (m.target) {
      if (m.target.knownTo[aiSide] || (m.target.type === 'flag' && flagRevealed[enemySide])) {
        const res = battle(m.piece, m.target);
        if (res.flagCaptured) score += 1000;
        if (res.defenderDies && !res.flagCaptured) score += PIECE_DEFS[m.target.type].value * 1.15;
        if (res.attackerDies) score -= myVal * 1.15;
        // 工兵挖雷、炸弹换大子额外鼓励
        if (m.piece.type === 'engineer' && m.target.type === 'mine') score += 25;
      } else {
        score += expectedCaptureValue(board, aiSide, m.piece, tr, tc) * 1.1;
        // 大子/炸弹别轻易撞未知子；工兵探雷（对方后排）鼓励
        if (m.piece.type === 'bomb') score -= 18;
        if (m.piece.rank >= 8) score -= 12;
        if (m.piece.type === 'engineer' && localRow(enemySide, tr) <= 1) score += 16;
      }
    }
    // 落点威胁（困难档更谨慎）：落到对方未知/更强棋子旁边扣分，行营除外
    if (difficulty !== 'easy' && !isCamp(tr, tc)) {
      for (const [nr, nc] of roadNeighbors(tr, tc)) {
        const p = board[nr][nc];
        if (!p || p.side !== enemySide || !isMovable(p)) continue;
        if (p.knownTo[aiSide]) {
          if (p.type === 'bomb' || p.rank > m.piece.rank) score -= myVal * 0.45;
        } else {
          score -= myVal * (difficulty === 'hard' ? 0.22 : 0.12);
        }
      }
    }
    // 别把大子送进大本营冻结（除非夺旗）
    if (isHQ(tr, tc) && !(m.target && m.target.type === 'flag')) score -= 30;
    // 难度 = 随机扰动大小
    const noise = difficulty === 'easy' ? 55 : difficulty === 'medium' ? 16 : 4;
    score += (Math.random() * 2 - 1) * noise;
    return { move: m, score };
  });
  scored.sort((a, b) => b.score - a.score);
  if (difficulty === 'easy' && Math.random() < 0.35) {
    return moves[Math.floor(Math.random() * moves.length)];
  }
  return scored[0].move;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    PIECE_DEFS, isCamp, isHQ, isRail, railEdge, roadNeighbors, localRow,
    makePiece, isMovable, validateSetup, generateSetup, emptyBoard, placeSetup,
    pieceMoves, allMoves, battle, aiChooseMove,
  };
}

/* ---------- 界面与对局流程 ---------- */
if (typeof document !== 'undefined') {
  const params = new URLSearchParams(location.search);
  const mode = params.get('mode') === 'local' ? 'local' : 'ai';
  const difficulty = ['easy', 'medium', 'hard'].includes(params.get('difficulty'))
    ? params.get('difficulty') : 'medium';

  const boardEl = document.getElementById('junqiBoard');
  const statusText = document.getElementById('statusText');
  const turnDot = document.getElementById('turnDot');
  const moveListEl = document.getElementById('moveList');
  const setupPanel = document.getElementById('setupPanel');
  const setupHint = document.getElementById('setupHint');
  const aiThinking = document.getElementById('aiThinking');
  const toastEl = document.getElementById('toast');
  const coverEl = document.getElementById('coverScreen');

  let board = emptyBoard();
  let phase = 'setup';           // setup | play | over
  let setupSide = 'red';         // 当前布阵方
  let turn = 'red';              // 红方先行
  let viewer = 'red';            // 当前视角（决定哪方棋子明示、棋盘朝向）
  let selected = null;           // [r,c]
  let hints = [];                // 当前选中棋子的可走点
  let lastMove = null;           // {from,to}
  let flagRevealed = { red: false, blue: false };
  let halfMovesSinceCapture = 0;
  let moveNo = 0;
  let busy = false;              // AI 行棋/交接遮挡期间锁定

  placeSetup(board, 'red');
  placeSetup(board, 'blue'); // AI 模式下蓝方即 AI 布阵；本地模式蓝方稍后重摆
  if (mode === 'local') {
    // 本地双人：蓝方布阵前会重新生成，当前先清空避免红方偷看
    for (let r = 0; r < 6; r++) for (let c = 0; c < 5; c++) board[r][c] = null;
  }

  const coordName = (r, c) => 'ABCDE'[c] + (12 - r);
  let toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }
  function logMove(text) {
    moveNo++;
    const row = document.createElement('div');
    row.className = 'move-row';
    row.innerHTML = '<span class="move-num">' + moveNo + '.</span><span style="color:var(--text-secondary)"></span>';
    row.children[1].textContent = text;
    moveListEl.appendChild(row);
    moveListEl.scrollTop = moveListEl.scrollHeight;
  }
  function setStatus(text, side) {
    statusText.textContent = text;
    turnDot.style.background = side === 'blue' ? '#4f6fc9' : '#c94f4f';
  }

  function pieceVisible(p) {
    if (phase === 'over') return true;
    if (p.side === viewer) return true;
    if (p.knownTo[viewer]) return true;
    if (p.type === 'flag' && flagRevealed[p.side]) return true;
    return false;
  }

  function render() {
    boardEl.innerHTML = '';
    // 视角方在下方：红方视角 rows 0..11，蓝方视角翻转
    const rowsOrder = viewer === 'red'
      ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
      : [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0];
    const colsOrder = viewer === 'red' ? [0, 1, 2, 3, 4] : [4, 3, 2, 1, 0];
    const hintSet = new Set(hints.map(([r, c]) => r + ',' + c));
    for (const r of rowsOrder) for (const c of colsOrder) {
      const cell = document.createElement('div');
      cell.className = 'junqi-cell';
      if (RAIL_ROWS.includes(r)) cell.classList.add('rail-h'); else cell.classList.add('road-h');
      const railV = (c === 0 || c === 4) ? (r >= 1 && r <= 10) : (c === 2 && (r === 5 || r === 6));
      cell.classList.add(railV ? 'rail-v' : 'road-v');
      if (isCamp(r, c)) cell.classList.add('camp');
      if (isHQ(r, c)) cell.classList.add('hq');
      if (selected && selected[0] === r && selected[1] === c) cell.classList.add('selected');
      if (lastMove && ((lastMove.from[0] === r && lastMove.from[1] === c) ||
                       (lastMove.to[0] === r && lastMove.to[1] === c))) cell.classList.add('last-move');
      if (hintSet.has(r + ',' + c)) {
        cell.classList.add(board[r][c] ? 'hint-capture' : 'hint');
      }
      if (isCamp(r, c) || isHQ(r, c)) {
        const label = document.createElement('span');
        label.className = 'cell-label';
        label.textContent = isCamp(r, c) ? '行营' : '大本营';
        cell.appendChild(label);
      }
      const p = board[r][c];
      if (p) {
        const el = document.createElement('div');
        const visible = pieceVisible(p);
        el.className = 'junqi-piece ' + p.side + (visible ? '' : ' back');
        el.textContent = visible ? PIECE_DEFS[p.type].name : '★';
        if (visible && p.side !== viewer) {
          const dot = document.createElement('span');
          dot.className = 'known-dot';
          dot.textContent = '●';
          dot.title = '已暴露';
          el.appendChild(dot);
        }
        cell.appendChild(el);
      }
      cell.addEventListener('click', () => onCellClick(r, c));
      boardEl.appendChild(cell);
    }
  }

  function refreshSetupStatus() {
    viewer = setupSide;
    setStatus(SIDE_NAME[setupSide] + '布阵' + (mode === 'ai' ? '（你执红）' : ''), setupSide);
    setupHint.textContent = '点两枚自己的棋子互换位置。军旗须在大本营，地雷只能在后两行，炸弹不能在第一行，行营须留空。';
    render();
  }

  function onCellClick(r, c) {
    if (busy || phase === 'over') return;
    if (phase === 'setup') return onSetupClick(r, c);
    // 对局阶段
    if (mode === 'ai' && turn !== 'red') return;
    const p = board[r][c];
    if (selected && hints.some(([hr, hc]) => hr === r && hc === c)) {
      const from = selected;
      selected = null; hints = [];
      doMove(from, [r, c]);
      return;
    }
    if (p && p.side === turn && isMovable(p)) {
      selected = [r, c];
      hints = pieceMoves(board, r, c);
      if (!hints.length) toast('这枚棋子无路可走');
    } else {
      selected = null; hints = [];
      if (p && p.side === turn && !isMovable(p)) {
        toast(p.type === 'mine' ? '地雷不能移动' : p.type === 'flag' ? '军旗不能移动' : '进入大本营的棋子不能再移动');
      }
    }
    render();
  }

  function onSetupClick(r, c) {
    const p = board[r][c];
    if (!selected) {
      if (p && p.side === setupSide) { selected = [r, c]; render(); }
      return;
    }
    const [sr, sc] = selected;
    if (sr === r && sc === c) { selected = null; render(); return; }
    if (!p || p.side !== setupSide) {
      toast(isCamp(r, c) ? '行营必须留空' : '只能与自己的棋子互换');
      return;
    }
    // 试探互换并校验
    const tmp = board[sr][sc];
    board[sr][sc] = board[r][c];
    board[r][c] = tmp;
    const err = validateSetup(board, setupSide);
    if (err) {
      board[r][c] = board[sr][sc];
      board[sr][sc] = tmp;
      toast('不能这样摆：' + err);
    }
    selected = null;
    render();
  }

  function showCover(title, text, onOk) {
    busy = true;
    document.getElementById('coverTitle').textContent = title;
    document.getElementById('coverText').textContent = text;
    coverEl.classList.add('show');
    render(); // 遮挡下渲染（不泄露当前视角外的信息由遮挡层保证）
    document.getElementById('btnCoverOk').onclick = () => {
      coverEl.classList.remove('show');
      busy = false;
      onOk();
    };
  }

  document.getElementById('btnRandomSetup').addEventListener('click', () => {
    if (phase !== 'setup') return;
    for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
      if (board[r][c] && board[r][c].side === setupSide) board[r][c] = null;
    }
    placeSetup(board, setupSide);
    selected = null;
    render();
  });

  document.getElementById('btnStart').addEventListener('click', () => {
    if (phase !== 'setup') return;
    const err = validateSetup(board, setupSide);
    if (err) { toast('布阵不合法：' + err); return; }
    selected = null;
    if (mode === 'local' && setupSide === 'red') {
      showCover('红方布阵完成', '请把设备交给蓝方布阵。为避免偷看，红方棋子将被扣住。', () => {
        setupSide = 'blue';
        placeSetup(board, 'blue');
        refreshSetupStatus();
      });
      return;
    }
    if (mode === 'local' && setupSide === 'blue') {
      showCover('蓝方布阵完成', '请把设备交回红方，红方先行。', () => startPlay());
      return;
    }
    startPlay();
  });

  function startPlay() {
    phase = 'play';
    turn = 'red';
    viewer = 'red';
    setupPanel.style.display = 'none';
    setStatus(mode === 'ai' ? '红方走棋（你）' : '红方走棋', 'red');
    logMove('对局开始，红方先行');
    render();
    checkNoMoves();
  }

  function endGame(winner, reason) {
    phase = 'over';
    busy = false;
    aiThinking.classList.remove('show');
    render(); // 终局亮出全部棋子
    document.getElementById('gameOverTitle').textContent =
      winner ? SIDE_NAME[winner] + '获胜！' : '和棋';
    document.getElementById('gameOverReason').textContent = reason;
    setStatus(winner ? SIDE_NAME[winner] + '获胜' : '和棋', winner || 'red');
    setTimeout(() => document.getElementById('gameOverModal').classList.add('show'), 700);
  }

  function checkNoMoves() {
    if (phase !== 'play') return true;
    if (allMoves(board, turn).length === 0) {
      endGame(otherSide(turn), SIDE_NAME[turn] + '无子可动');
      return true;
    }
    return false;
  }

  function doMove(from, to) {
    const [fr, fc] = from, [tr, tc] = to;
    const attacker = board[fr][fc];
    const defender = board[tr][tc];
    lastMove = { from, to };
    let captured = false;

    if (!defender) {
      board[tr][tc] = attacker;
      board[fr][fc] = null;
      if (isHQ(tr, tc)) attacker.frozen = true;
      logMove(SIDE_NAME[attacker.side] + ' ' + coordName(fr, fc) + ' → ' + coordName(tr, tc));
    } else {
      captured = true;
      const res = battle(attacker, defender);
      const aName = SIDE_NAME[attacker.side] + PIECE_DEFS[attacker.type].name;
      const dName = SIDE_NAME[defender.side] + PIECE_DEFS[defender.type].name;
      let msg;
      if (res.flagCaptured) {
        msg = aName + ' 扛走' + dName + '！';
        board[tr][tc] = res.attackerDies ? null : attacker;
        board[fr][fc] = null;
      } else if (res.attackerDies && res.defenderDies) {
        msg = aName + ' 与 ' + dName + ' 同归于尽';
        board[tr][tc] = null;
        board[fr][fc] = null;
      } else if (res.defenderDies) {
        msg = aName + ' 吃掉 ' + dName;
        board[tr][tc] = attacker;
        board[fr][fc] = null;
        if (isHQ(tr, tc)) attacker.frozen = true;
        attacker.knownTo[defender.side] = true; // 存活的参战棋子身份暴露
      } else {
        msg = aName + ' 撞上 ' + dName + '，进攻方阵亡';
        board[fr][fc] = null;
        defender.knownTo[attacker.side] = true;
      }
      // 司令阵亡亮军旗
      const deadCommander =
        (res.attackerDies && attacker.type === 'commander') ? attacker.side :
        (res.defenderDies && defender.type === 'commander') ? defender.side : null;
      if (deadCommander && !flagRevealed[deadCommander]) {
        flagRevealed[deadCommander] = true;
        msg += '；' + SIDE_NAME[deadCommander] + '司令阵亡，军旗亮出！';
      }
      toast(msg);
      logMove(msg);
      if (res.flagCaptured) {
        render();
        endGame(attacker.side, aName + '扛走军旗');
        return;
      }
    }

    halfMovesSinceCapture = captured ? 0 : halfMovesSinceCapture + 1;
    if (halfMovesSinceCapture >= 140) {
      render();
      endGame(null, '连续 70 步无吃子，判和');
      return;
    }

    turn = otherSide(turn);
    render();
    if (checkNoMoves()) return;

    if (mode === 'ai') {
      if (turn === 'blue') {
        busy = true;
        setStatus('蓝方走棋（AI）', 'blue');
        aiThinking.classList.add('show');
        setTimeout(() => {
          const mv = aiChooseMove(board, 'blue', difficulty, flagRevealed);
          aiThinking.classList.remove('show');
          busy = false;
          if (!mv) { checkNoMoves(); return; }
          setStatus('红方走棋（你）', 'red');
          doMove(mv.from, mv.to);
        }, 650);
      } else {
        setStatus('红方走棋（你）', 'red');
      }
    } else {
      // 本地双人：遮挡交接后切换视角
      const next = turn;
      showCover(SIDE_NAME[otherSide(next)] + '已走完',
        '请把设备交给' + SIDE_NAME[next] + '。为避免偷看，棋盘将被遮挡。', () => {
          viewer = next;
          setStatus(SIDE_NAME[next] + '走棋', next);
          render();
        });
    }
  }

  document.getElementById('btnResign').addEventListener('click', () => {
    if (phase !== 'play') { toast('还没开战呢'); return; }
    if (mode === 'ai') endGame('blue', '红方认输');
    else endGame(otherSide(turn), SIDE_NAME[turn] + '认输');
  });
  document.getElementById('btnReset').addEventListener('click', () => location.reload());

  refreshSetupStatus();
  if (mode === 'ai') {
    const diffName = { easy: '简单', medium: '中等', hard: '困难' }[difficulty];
    setupHint.textContent += '（人机模式 · ' + diffName + '难度，AI 已秘密布阵）';
  }
}
