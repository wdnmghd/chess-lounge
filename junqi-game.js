/* ===== Chess Lounge — 军棋 (Junqi / Land Battle Chess) =====
 * 三种模式：默认（暗棋布阵）/ 混乱战斗（全盘随机背面、轮流翻棋）/
 * 全面战斗（布阵后双方全部明示）。
 * 棋盘 12 行 x 5 列，双方各 6 行（蓝方在上 rows 0-5，红方在下 rows 6-11）。
 * 每方 25 子。默认模式行营留空、对方棋子背面显示，参战后才揭示身份。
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
    faceUp: false, // 全面战斗全明示；混乱战斗翻开后为 true
    chaosMovable: false, // 混乱战斗中地雷/军旗翻开后可移动（但不能主动攻击）
    noFreeze: false, // 混乱战斗不因进入大本营冻结
  };
}
const isMovable = p => p && !p.frozen &&
  (p.chaosMovable || (p.type !== 'mine' && p.type !== 'flag'));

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

/* ---------- 模式初始化 ---------- */
/* 全面战斗：双方全部明示 */
function revealAll(board) {
  for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
    const p = board[r][c];
    if (!p) continue;
    p.faceUp = true;
    p.knownTo = { red: true, blue: true };
  }
  return board;
}

/* 混乱战斗：双方 50 子随机散布全盘（含行营/大本营），全部背面朝上，
 * 留 10 个空格。地雷/军旗翻开后可移动（不能主动攻击），进入大本营不冻结，
 * 避免随机位置把棋子卡死。行营内棋子仍不可被攻击（须先翻开/走出）。 */
function generateChaosBoard() {
  const board = emptyBoard();
  const cells = [];
  for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) cells.push([r, c]);
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  const pieces = [];
  for (const side of ['red', 'blue']) {
    for (const [type, def] of Object.entries(PIECE_DEFS)) {
      for (let i = 0; i < def.count; i++) pieces.push(makePiece(side, type));
    }
  }
  pieces.forEach((p, i) => {
    p.faceUp = false;
    p.knownTo = { red: false, blue: false };
    p.chaosMovable = p.type === 'mine' || p.type === 'flag';
    p.noFreeze = true;
    const [r, c] = cells[i];
    board[r][c] = p;
  });
  return board;
}

/* ---------- 走法生成 ---------- */
/* 某棋子的所有可达点（含吃子点），board 为当前局面。
 * opts.chaos：混乱战斗——可攻击未翻开的棋子（身份未知，可能误伤友军）；
 * 地雷/军旗只能走到空格，不能主动攻击。 */
function pieceMoves(board, r, c, opts) {
  const chaos = !!(opts && opts.chaos);
  const p = board[r][c];
  if (!isMovable(p)) return [];
  if (chaos && !p.faceUp) return []; // 未翻开的棋子不能移动
  const dests = new Map();
  const addDest = (nr, nc) => {
    const t = board[nr][nc];
    if (t && isCamp(nr, nc)) return; // 行营中的棋子不可被攻击
    if (t) {
      if (chaos && (p.type === 'mine' || p.type === 'flag')) return;
      if (t.faceUp || !chaos) {
        if (t.side === p.side) return;
      }
      // 混乱模式下未翻开的棋子身份未知，一律可攻击
    }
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
          else addDest(nr, nc); // 可吃（addDest 过滤友军），不可穿过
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
          else { addDest(nr, nc); break; }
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

/* ---------- 混乱战斗行动与 AI ---------- */
/* 混乱模式合法行动：翻开任意未翻开棋子，或移动己方已翻开棋子 */
function chaosActions(board, side) {
  const actions = [];
  for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
    const p = board[r][c];
    if (!p) continue;
    if (!p.faceUp) actions.push({ type: 'flip', at: [r, c] });
    else if (p.side === side && isMovable(p)) {
      for (const [nr, nc] of pieceMoves(board, r, c, { chaos: true })) {
        actions.push({ type: 'move', from: [r, c], to: [nr, nc], piece: p, target: board[nr][nc] });
      }
    }
  }
  return actions;
}

/* 混乱 AI：只用公开信息——已翻开棋子的身份，以及未翻开棋子的
 * 总体编制/双方剩余数量（由已翻开与阵亡情况可公开推算），不偷看单子身份。 */
function aiChooseChaosAction(board, aiSide, difficulty) {
  const actions = chaosActions(board, aiSide);
  if (!actions.length) return null;
  const enemySide = otherSide(aiSide);
  // 未翻开棋子池（只用聚合编制与双方数量，不看位置对应关系）
  const pool = []; // 未翻开棋子的聚合池（只用于期望估算）
  let ownFlagPosChaos = null;
  for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
    const p = board[r][c];
    if (!p) continue;
    if (!p.faceUp) pool.push(p);
    if (p.faceUp && p.type === 'flag' && p.side === aiSide) ownFlagPosChaos = [r, c];
  }
  const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
  const noiseAmp = difficulty === 'easy' ? 40 : difficulty === 'medium' ? 14 : 5;

  const scored = actions.map(a => {
    let score = (Math.random() * 2 - 1) * noiseAmp;
    if (a.type === 'flip') {
      // 翻棋基准分：开局主要靠翻棋；己方大子已翻开时更倾向进攻
      score += 14;
      return { action: a, score };
    }
    const myVal = PIECE_DEFS[a.piece.type].value;
    if (isCamp(a.to[0], a.to[1])) score += 5;
    if (a.target) {
      if (a.target.faceUp) {
        // 已知身份：精确判定（友军不会出现在这里，pieceMoves 已过滤）
        const res = battle(a.piece, a.target);
        if (res.flagCaptured) score += 1000;
        if (res.defenderDies && !res.flagCaptured) score += PIECE_DEFS[a.target.type].value * 1.15;
        if (res.attackerDies) score -= myVal * 1.15;
        if (a.piece.type === 'engineer' && a.target.type === 'mine') score += 25;
      } else if (pool.length) {
        // 攻击未翻开棋子：按未翻开池的聚合期望（可能误伤友军）
        let total = 0;
        for (const t of pool) {
          const res = battle(a.piece, t);
          let v = 0;
          if (res.flagCaptured) v += t.side === enemySide ? 500 : -500;
          if (res.defenderDies && !res.flagCaptured) {
            v += t.side === enemySide ? PIECE_DEFS[t.type].value : -PIECE_DEFS[t.type].value;
          }
          if (res.attackerDies) v -= myVal;
          total += v;
        }
        score += (total / pool.length) * 1.1;
        if (a.piece.rank >= 8) score -= 10; // 大子别乱撞暗子
        if (a.piece.type === 'bomb') score -= 14;
      }
    }
    // 落点威胁：旁边有已翻开的更强敌子/炸弹时扣分（行营除外）
    if (difficulty !== 'easy' && !isCamp(a.to[0], a.to[1])) {
      for (const [nr, nc] of roadNeighbors(a.to[0], a.to[1])) {
        const p = board[nr][nc];
        if (!p || !p.faceUp || p.side !== enemySide || !isMovable(p)) continue;
        if (p.type === 'bomb' || p.rank > a.piece.rank) score -= myVal * 0.4;
      }
    }
    // 护旗：己方军旗已翻开且敌子逼近时回防；军旗自己往行营躲
    if (ownFlagPosChaos) {
      if (a.piece.type === 'flag') {
        if (isCamp(a.to[0], a.to[1])) score += 30;
      } else {
        let threat = false;
        for (let r = 0; r < 12 && !threat; r++) for (let c = 0; c < 5; c++) {
          const p = board[r][c];
          if (p && p.faceUp && p.side === enemySide && isMovable(p) &&
              dist([r, c], ownFlagPosChaos) <= 3) threat = true;
        }
        if (threat) score += (dist(a.from, ownFlagPosChaos) - dist(a.to, ownFlagPosChaos)) * 3;
      }
    }
    // 朝已翻开的敌方军旗推进
    for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
      const p = board[r][c];
      if (p && p.faceUp && p.type === 'flag' && p.side === enemySide) {
        score += (dist(a.from, [r, c]) - dist(a.to, [r, c])) * 4;
      }
    }
    return { action: a, score };
  });
  scored.sort((x, y) => y.score - x.score);
  if (difficulty === 'easy' && Math.random() < 0.3) {
    return actions[Math.floor(Math.random() * actions.length)];
  }
  return scored[0].action;
}

/* ---------- 行动执行（界面与联机共用，保证双方判定一致） ----------
 * action: {kind:'flip', at:[r,c]} | {kind:'move', from:[r,c], to:[r,c]}
 * 校验回合方与走法合法性后修改 board，返回结果描述。 */
function applyAction(board, turnSide, gameMode, action) {
  const fail = error => ({ ok: false, error });
  if (!action || (action.kind !== 'flip' && action.kind !== 'move')) return fail('未知行动');
  if (action.kind === 'flip') {
    if (gameMode !== 'chaos') return fail('只有混乱战斗能翻棋');
    const [r, c] = action.at || [];
    if (!inBoard(r, c)) return fail('位置越界');
    const p = board[r][c];
    if (!p || p.faceUp) return fail('这枚棋子不能翻');
    p.faceUp = true;
    p.knownTo = { red: true, blue: true };
    return {
      ok: true, kind: 'flip', at: [r, c], captured: false, progress: true,
      flipped: { side: p.side, type: p.type }, winner: null,
    };
  }
  const [fr, fc] = action.from || [];
  const [tr, tc] = action.to || [];
  if (!inBoard(fr, fc) || !inBoard(tr, tc)) return fail('位置越界');
  const attacker = board[fr][fc];
  const defender = board[tr][tc];
  if (!attacker || attacker.side !== turnSide) return fail('不是行动方的棋子');
  const legal = pieceMoves(board, fr, fc, { chaos: gameMode === 'chaos' })
    .some(([r, c]) => r === tr && c === tc);
  if (!legal) return fail('走法不合法');
  const result = {
    ok: true, kind: 'move', from: [fr, fc], to: [tr, tc],
    captured: !!defender, progress: !!defender, winner: null,
    attacker: { side: attacker.side, type: attacker.type },
    defender: defender ? { side: defender.side, type: defender.type } : null,
    attackerDies: false, defenderDies: false, flagCaptured: false,
    commanderRevealed: null,
  };
  if (!defender) {
    board[tr][tc] = attacker;
    board[fr][fc] = null;
    if (isHQ(tr, tc) && !attacker.noFreeze) attacker.frozen = true;
    return result;
  }
  defender.faceUp = true; // 参战即亮身份（混乱模式攻击暗子同理）
  defender.knownTo = { red: true, blue: true };
  const res = battle(attacker, defender);
  result.attackerDies = res.attackerDies;
  result.defenderDies = res.defenderDies;
  result.flagCaptured = res.flagCaptured;
  if (res.flagCaptured) {
    board[tr][tc] = res.attackerDies ? null : attacker;
    board[fr][fc] = null;
    result.winner = otherSide(defender.side); // 混乱模式误伤友军军旗时胜者为对方
  } else if (res.attackerDies && res.defenderDies) {
    board[tr][tc] = null;
    board[fr][fc] = null;
  } else if (res.defenderDies) {
    board[tr][tc] = attacker;
    board[fr][fc] = null;
    if (isHQ(tr, tc) && !attacker.noFreeze) attacker.frozen = true;
    attacker.knownTo[defender.side] = true; // 存活的参战棋子身份暴露
  } else {
    board[fr][fc] = null;
    defender.knownTo[attacker.side] = true;
  }
  const deadCommander =
    (res.attackerDies && attacker.type === 'commander') ? attacker.side :
    (res.defenderDies && defender.type === 'commander') ? defender.side : null;
  if (deadCommander) result.commanderRevealed = deadCommander;
  return result;
}

/* ---------- 联机序列化 ----------
 * 休闲 P2P 信任模型：布阵/混乱布局数据会传到对方浏览器，界面上不泄露
 * 未参战棋子身份，但懂技术的人可从数据里看到——防作弊需服务器仲裁，
 * 本实现不做。 */
function serializeSetup(board, side) {
  const out = [];
  for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
    const p = board[r][c];
    if (p && p.side === side) out.push({ r, c, type: p.type });
  }
  return out;
}
/* 把对方布阵放进 board 并校验（编制数量 + 布阵规则），成功返回 true */
function applySetup(board, side, list) {
  if (!Array.isArray(list) || list.length !== 25) return false;
  const counts = {};
  const seen = new Set();
  for (const item of list) {
    if (!item || !PIECE_DEFS[item.type] || !inBoard(item.r, item.c)) return false;
    if (sideOfRow(item.r) !== side) return false;
    const key = item.r + ',' + item.c;
    if (seen.has(key) || board[item.r][item.c]) return false;
    seen.add(key);
    counts[item.type] = (counts[item.type] || 0) + 1;
    if (counts[item.type] > PIECE_DEFS[item.type].count) return false;
  }
  for (const [type, def] of Object.entries(PIECE_DEFS)) {
    if ((counts[type] || 0) !== def.count) return false;
  }
  const placed = list.map(({ r, c, type }) => ({ r, c, piece: makePiece(side, type) }));
  placed.forEach(({ r, c, piece }) => { board[r][c] = piece; });
  if (validateSetup(board, side)) {
    placed.forEach(({ r, c }) => { board[r][c] = null; });
    return false;
  }
  return true;
}
function serializeChaos(board) {
  const out = [];
  for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
    const p = board[r][c];
    if (p) out.push({ r, c, side: p.side, type: p.type });
  }
  return out;
}
function boardFromChaos(list) {
  if (!Array.isArray(list) || list.length !== 50) return null;
  const board = emptyBoard();
  const counts = { red: {}, blue: {} };
  for (const item of list) {
    if (!item || !PIECE_DEFS[item.type] || !inBoard(item.r, item.c)) return null;
    if (item.side !== 'red' && item.side !== 'blue') return null;
    if (board[item.r][item.c]) return null;
    counts[item.side][item.type] = (counts[item.side][item.type] || 0) + 1;
    if (counts[item.side][item.type] > PIECE_DEFS[item.type].count) return null;
    const p = makePiece(item.side, item.type);
    p.faceUp = false;
    p.knownTo = { red: false, blue: false };
    p.chaosMovable = p.type === 'mine' || p.type === 'flag';
    p.noFreeze = true;
    board[item.r][item.c] = p;
  }
  for (const side of ['red', 'blue']) {
    for (const [type, def] of Object.entries(PIECE_DEFS)) {
      if ((counts[side][type] || 0) !== def.count) return null;
    }
  }
  return board;
}
/* 行动消息序号防护：只接受恰好下一个序号，重复/乱序/跳号一律拒绝 */
function createSeqGuard(startAt) {
  let expected = startAt || 1;
  return {
    accept(seq) {
      if (seq !== expected) return false;
      expected++;
      return true;
    },
    expected: () => expected,
    reset(next) { expected = next || 1; },
  };
}

/* ---------- 联机可靠同步：全量快照 + 状态哈希 ----------
 * 快照含每子 side/type/faceUp/knownTo/frozen 等全部状态字段，双方以
 * 同一绝对坐标系（蓝上红下）序列化，渲染翻转不影响坐标。 */
function serializeSnapshot(board, state) {
  const pieces = [];
  for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
    const p = board[r][c];
    if (p) pieces.push({
      r, c, side: p.side, type: p.type, faceUp: !!p.faceUp,
      knownTo: { red: !!(p.knownTo && p.knownTo.red), blue: !!(p.knownTo && p.knownTo.blue) },
      frozen: !!p.frozen, chaosMovable: !!p.chaosMovable, noFreeze: !!p.noFreeze,
    });
  }
  return {
    pieces,
    turn: state.turn, phase: state.phase, gameMode: state.gameMode,
    flagRevealed: { red: !!state.flagRevealed.red, blue: !!state.flagRevealed.blue },
    halfMovesSinceCapture: state.halfMovesSinceCapture || 0,
    lastMove: state.lastMove || null,
    winner: state.winner || null, winReason: state.winReason || null,
    senderSeq: state.senderSeq || 0,       // 发送方已发出的行动数
    receivedSeq: state.receivedSeq || 0,   // 发送方已收到的对方行动数
  };
}
function boardFromSnapshot(snap) {
  if (!snap || !Array.isArray(snap.pieces) || snap.pieces.length === 0 || snap.pieces.length > 50) return null; // 空快照不得清空棋盘
  const board = emptyBoard();
  const counts = { red: {}, blue: {} };
  for (const item of snap.pieces) {
    if (!item || !PIECE_DEFS[item.type] || !inBoard(item.r, item.c)) return null;
    if (item.side !== 'red' && item.side !== 'blue') return null;
    if (board[item.r][item.c]) return null;
    counts[item.side][item.type] = (counts[item.side][item.type] || 0) + 1;
    if (counts[item.side][item.type] > PIECE_DEFS[item.type].count) return null;
    const p = makePiece(item.side, item.type);
    p.faceUp = !!item.faceUp;
    p.knownTo = item.knownTo
      ? { red: !!item.knownTo.red, blue: !!item.knownTo.blue }
      : { red: item.side === 'red', blue: item.side === 'blue' };
    p.frozen = !!item.frozen;
    p.chaosMovable = !!item.chaosMovable;
    p.noFreeze = !!item.noFreeze;
    board[item.r][item.c] = p;
  }
  return board;
}
/* 状态哈希（FNV-1a）：棋盘 + 回合 + 阶段，双方算法一致即可比对 */
function stateHash(board, turn, phase) {
  let s = turn + '|' + phase + '|';
  for (let r = 0; r < 12; r++) for (let c = 0; c < 5; c++) {
    const p = board[r][c];
    s += p ? (p.side[0] + p.type + (p.faceUp ? 'u' : 'd') +
      (p.knownTo.red ? 'R' : '') + (p.knownTo.blue ? 'B' : '') +
      (p.frozen ? 'f' : '') + ';') : '.';
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    PIECE_DEFS, isCamp, isHQ, isRail, railEdge, roadNeighbors, localRow,
    makePiece, isMovable, validateSetup, generateSetup, emptyBoard, placeSetup,
    pieceMoves, allMoves, battle, aiChooseMove,
    revealAll, generateChaosBoard, chaosActions, aiChooseChaosAction,
    applyAction, serializeSetup, applySetup, serializeChaos, boardFromChaos,
    createSeqGuard, otherSide, serializeSnapshot, boardFromSnapshot, stateHash,
  };
}

/* ---------- 界面与对局流程 ---------- */
if (typeof document !== 'undefined') {
  const params = new URLSearchParams(location.search);
  // URL 参数作为模式选择界面的预选默认值
  let mode = ['local', 'online'].includes(params.get('mode')) ? params.get('mode') : 'ai'; // ai | local | online
  const isHost = params.get('host') === 'true' || sessionStorage.getItem('isHost') === '1';
  const mySide = isHost ? 'red' : 'blue'; // 联机：房主红方先行，客人蓝方
  let difficulty = ['easy', 'medium', 'hard'].includes(params.get('difficulty'))
    ? params.get('difficulty') : 'medium';
  let gameMode = ['chaos', 'open'].includes(params.get('gameMode'))
    ? params.get('gameMode') : 'default'; // default | chaos | open
  const GAME_MODE_NAME = { default: '默认模式', chaos: '混乱战斗', open: '全面战斗' };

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
  let phase = 'select';          // select | setup | play | over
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

  /* 联机状态 */
  let peer = null, conn = null, onlineConnected = false;
  let gameId = 0;                // 每局递增，忽略上一局的残留消息
  let mySeq = 0;                 // 我发出的行动序号
  let seqGuard = createSeqGuard(1);
  let myReady = false, oppReady = false;       // 布阵完成标记
  let myRematch = false, oppRematch = false;   // 再来一局确认
  let chaosAcked = false;
  let winner = null, winReason = null;
  /* 可靠同步状态 */
  let outbox = [];                 // conn 未 open 时排队，open 后补发
  let pendingAck = null;           // {seq,msg,retries,timer} 等待对方 ack 的行动
  let syncPending = false;         // 已请求快照，收到即应用
  let reliableTimers = {};         // start/setup/chaos-board 重发定时器
  let connPeerId = null;           // 对方 Peer ID（客人重连用）
  let onlineRetryCount = 0;        // unavailable-id 重新注册次数
  let reconnectTimer = null;
  /* 联机悔棋/投降申请 */
  let reqMgr = null;
  let historyStack = [];           // 每手前的 {snap,moveListHtml,moveNo} 快照栈
  let playStartedAt = null;        // 开战时间（投降 2 分钟解锁）
  let undoSyncWatchdog = null;
  let undoAwaitingSnapshot = false; // 同意对方悔棋后等回退快照期间锁定走子
  function markPlayStarted() { if (!playStartedAt) playStartedAt = Date.now(); }
  function captureHistoryEntry() {
    return {
      snap: serializeSnapshot(board, {
        turn, phase, gameMode, flagRevealed, halfMovesSinceCapture,
        lastMove, winner, winReason,
        senderSeq: mySeq, receivedSeq: seqGuard.expected() - 1,
      }),
      moveListHtml: moveListEl.innerHTML, moveNo,
    };
  }

  /* 选完模式点开始后初始化对局 */
  function initGame() {
    board = emptyBoard();
    setupSide = mode === 'online' ? mySide : 'red';
    turn = 'red';
    viewer = mode === 'online' ? mySide : 'red';
    selected = null; hints = []; lastMove = null;
    flagRevealed = { red: false, blue: false };
    halfMovesSinceCapture = 0;
    moveNo = 0;
    busy = false;
    myReady = false; oppReady = false;
    myRematch = false; oppRematch = false;
    chaosAcked = false;
    winner = null; winReason = null;
    historyStack = [];
    playStartedAt = null;
    if (reqMgr) reqMgr.reset();
    clearPendingAck();
    syncPending = false;
    moveListEl.innerHTML = '';
    document.getElementById('gameOverModal').classList.remove('show');
    document.getElementById('btnRematch').textContent = '再来一局';
    document.getElementById('btnStart').disabled = false;

    if (gameMode === 'chaos') {
      setupPanel.style.display = 'none';
      if (mode === 'online' && !isHost) {
        // 客人等房主发来随机布局
        phase = 'setup';
        busy = true;
        setStatus('混乱战斗 · 等待房主生成布局…', mySide);
        render();
        return;
      }
      board = generateChaosBoard();
      if (mode === 'online') {
        // 房主把布局发给客人，等客人确认收到再开局，避免首步丢失
        phase = 'setup';
        busy = true;
        setStatus('混乱战斗 · 布局已生成，等待对方确认…', mySide);
        sendReliable('chaos', { type: 'chaos-board', gid: gameId, pieces: serializeChaos(board) });
        render();
        return;
      }
      phase = 'play';
      markPlayStarted();
      setStatus('混乱战斗 · 红方行动（翻棋或移动）', 'red');
      logMove('混乱战斗开始：50 子随机散布，红方先行');
      render();
      return;
    }
    // 默认 / 全面战斗：布阵阶段
    phase = 'setup';
    setupPanel.style.display = '';
    if (mode === 'online') {
      placeSetup(board, mySide); // 只摆自己的，对方布阵通过网络传来
    } else {
      placeSetup(board, 'red');
      if (mode === 'ai') placeSetup(board, 'blue'); // AI 已秘密布阵
      // 本地双人：蓝方布阵前再生成，避免红方偷看
    }
    refreshSetupStatus();
    if (mode === 'ai') {
      const diffName = { easy: '简单', medium: '中等', hard: '困难' }[difficulty];
      setupHint.textContent += '（' + GAME_MODE_NAME[gameMode] + ' · 人机' + diffName + '难度，AI 已秘密布阵）';
    } else if (mode === 'online') {
      setupHint.textContent += '（' + GAME_MODE_NAME[gameMode] + ' · 联机，你执' +
        (mySide === 'red' ? '红' : '蓝') + '，双方都完成布阵后开局，红方先行）';
    } else {
      setupHint.textContent += '（' + GAME_MODE_NAME[gameMode] + ' · 本地双人）';
    }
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
    if (p.faceUp) return true; // 全面战斗全明示；混乱战斗已翻开
    if (gameMode === 'chaos') return false; // 未翻开谁都看不见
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
        // 混乱战斗未翻开的棋子用中性背面，不泄露归属
        el.className = 'junqi-piece ' +
          (visible ? p.side : (gameMode === 'chaos' ? 'back neutral' : p.side + ' back'));
        el.textContent = visible ? PIECE_DEFS[p.type].name : '★';
        if (visible && p.side !== viewer && gameMode === 'default') {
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
    setStatus(SIDE_NAME[setupSide] + '布阵' +
      (mode === 'ai' ? '（你执红）' : mode === 'online' ? '（你执' + (mySide === 'red' ? '红' : '蓝') + '）' : ''),
      setupSide);
    setupHint.textContent = '点两枚自己的棋子互换位置。军旗须在大本营，地雷只能在后两行，炸弹不能在第一行，行营须留空。';
    render();
  }

  function onCellClick(r, c) {
    if (busy || phase === 'over' || phase === 'select') return;
    if (mode === 'online' && phase === 'play' && reqMgr && reqMgr.isOutgoingPending()) return; // 申请期间不能走子
    if (undoAwaitingSnapshot) return;
    if (phase === 'setup') return onSetupClick(r, c);
    // 对局阶段
    if (mode === 'ai' && turn !== 'red') return;
    if (mode === 'online' && turn !== mySide) { toast('等待对方行动…'); return; }
    const p = board[r][c];
    if (selected && hints.some(([hr, hc]) => hr === r && hc === c)) {
      const from = selected;
      selected = null; hints = [];
      doMove(from, [r, c]);
      return;
    }
    // 混乱战斗：点未翻开的棋子即翻开（消耗一回合）
    if (gameMode === 'chaos' && p && !p.faceUp) {
      selected = null; hints = [];
      doFlip(r, c);
      return;
    }
    if (p && p.side === turn && isMovable(p) && (gameMode !== 'chaos' || p.faceUp)) {
      selected = [r, c];
      hints = pieceMoves(board, r, c, { chaos: gameMode === 'chaos' });
      if (!hints.length) toast('这枚棋子无路可走');
    } else {
      selected = null; hints = [];
      if (p && p.side === turn && p.faceUp && !isMovable(p)) {
        toast('进入大本营的棋子不能再移动');
      } else if (p && p.side === turn && !p.faceUp && gameMode !== 'chaos' && !isMovable(p)) {
        toast(p.type === 'mine' ? '地雷不能移动' : p.type === 'flag' ? '军旗不能移动' : '进入大本营的棋子不能再移动');
      }
    }
    render();
  }

  function onSetupClick(r, c) {
    if (mode === 'online' && myReady) { toast('已完成布阵，等待对方…'); return; }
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
    if (phase !== 'setup' || (mode === 'online' && myReady)) return;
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
    if (mode === 'online') {
      if (myReady) return;
      myReady = true;
      document.getElementById('btnStart').disabled = true;
      sendReliable('setup', { type: 'setup', gid: gameId, pieces: serializeSetup(board, mySide) });
      if (oppReady) startPlay();
      else {
        setStatus('布阵完成，等待对方布阵…', mySide);
        toast('已发送布阵，等待对方完成');
        render();
      }
      return;
    }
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
    markPlayStarted();
    turn = 'red';
    viewer = mode === 'online' ? mySide : 'red';
    busy = false;
    setupPanel.style.display = 'none';
    if (gameMode === 'open') revealAll(board); // 全面战斗：全部明示
    setStatus(mode === 'ai' ? '红方走棋（你）'
      : mode === 'online' ? (mySide === 'red' ? '红方走棋（你先行）' : '红方走棋（对方先行）')
      : '红方走棋', 'red');
    logMove(GAME_MODE_NAME[gameMode] + '开始，红方先行' +
      (gameMode === 'open' ? '（双方棋子全部翻开）' : ''));
    render();
    checkNoMoves();
  }

  function endGame(w, reason) {
    winner = w; winReason = reason;
    phase = 'over';
    busy = false;
    if (reqMgr) reqMgr.gameEnded();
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
    const hasAction = gameMode === 'chaos'
      ? chaosActions(board, turn).length > 0
      : allMoves(board, turn).length > 0;
    if (!hasAction) {
      endGame(otherSide(turn), SIDE_NAME[turn] + (gameMode === 'chaos' ? '无棋可翻、无子可动' : '无子可动'));
      return true;
    }
    return false;
  }

  /* 混乱战斗翻棋 */
  function doFlip(r, c, fromRemote) {
    const preEntry = captureHistoryEntry();
    const res = applyAction(board, turn, gameMode, { kind: 'flip', at: [r, c] });
    if (!res.ok) return false;
    historyStack.push(preEntry);
    if (mode === 'online' && reqMgr) reqMgr.notifyMove(!!fromRemote);
    lastMove = { from: [r, c], to: [r, c] };
    const msg = SIDE_NAME[turn] + '翻开 ' + coordName(r, c) + '：' +
      SIDE_NAME[res.flipped.side] + PIECE_DEFS[res.flipped.type].name;
    toast(msg);
    logMove(msg);
    if (mode === 'online' && !fromRemote) sendAction({ kind: 'flip', at: [r, c] });
    advanceTurn(true); // 翻棋算进展，重置判和计数
    return true;
  }

  /* 一回合结束：判和计数、换边、AI/本地交接 */
  function advanceTurn(progressMade) {
    halfMovesSinceCapture = progressMade ? 0 : halfMovesSinceCapture + 1;
    if (halfMovesSinceCapture >= 140) {
      render();
      endGame(null, '连续 70 步无吃子，判和');
      return;
    }
    turn = otherSide(turn);
    render();
    if (checkNoMoves()) return;

    if (mode === 'online') {
      viewer = mySide;
      setStatus(turn === mySide
        ? SIDE_NAME[turn] + (gameMode === 'chaos' ? '行动（翻棋或移动）' : '走棋') + '（你）'
        : '等待对方' + (gameMode === 'chaos' ? '行动' : '走棋') + '…', turn);
      render();
    } else if (mode === 'ai') {
      if (turn === 'blue') {
        busy = true;
        setStatus('蓝方' + (gameMode === 'chaos' ? '行动' : '走棋') + '（AI）', 'blue');
        aiThinking.classList.add('show');
        setTimeout(() => {
          aiThinking.classList.remove('show');
          busy = false;
          setStatus('红方' + (gameMode === 'chaos' ? '行动（翻棋或移动）' : '走棋') + '（你）', 'red');
          if (gameMode === 'chaos') {
            const act = aiChooseChaosAction(board, 'blue', difficulty);
            if (!act) { checkNoMoves(); return; }
            if (act.type === 'flip') doFlip(act.at[0], act.at[1]);
            else doMove(act.from, act.to);
          } else {
            const mv = aiChooseMove(board, 'blue', difficulty, flagRevealed);
            if (!mv) { checkNoMoves(); return; }
            doMove(mv.from, mv.to);
          }
        }, 650);
      } else {
        setStatus('红方' + (gameMode === 'chaos' ? '行动（翻棋或移动）' : '走棋') + '（你）', 'red');
      }
    } else if (gameMode === 'chaos') {
      // 混乱战斗本地双人无需遮挡（未翻开的谁都看不见），视角固定
      setStatus('混乱战斗 · ' + SIDE_NAME[turn] + '行动（翻棋或移动）', turn);
      render();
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

  function doMove(from, to, fromRemote) {
    const [fr, fc] = from, [tr, tc] = to;
    const preEntry = captureHistoryEntry();
    const res = applyAction(board, turn, gameMode, { kind: 'move', from, to });
    if (!res.ok) return false;
    historyStack.push(preEntry);
    if (mode === 'online' && reqMgr) reqMgr.notifyMove(!!fromRemote);
    lastMove = { from, to };
    if (mode === 'online' && !fromRemote) sendAction({ kind: 'move', from, to });

    if (!res.defender) {
      const mvMsg = SIDE_NAME[res.attacker.side] + ' ' + coordName(fr, fc) + ' → ' + coordName(tr, tc);
      logMove(mvMsg);
      if (fromRemote) toast('对方走棋：' + mvMsg);
    } else {
      const aName = SIDE_NAME[res.attacker.side] + PIECE_DEFS[res.attacker.type].name;
      const dName = SIDE_NAME[res.defender.side] + PIECE_DEFS[res.defender.type].name;
      let msg;
      if (res.flagCaptured) msg = aName + ' 扛走' + dName + '！';
      else if (res.attackerDies && res.defenderDies) msg = aName + ' 与 ' + dName + ' 同归于尽';
      else if (res.defenderDies) msg = aName + ' 吃掉 ' + dName;
      else msg = aName + ' 撞上 ' + dName + '，进攻方阵亡';
      if (res.commanderRevealed && !flagRevealed[res.commanderRevealed]) {
        flagRevealed[res.commanderRevealed] = true;
        msg += '；' + SIDE_NAME[res.commanderRevealed] + '司令阵亡，军旗亮出！';
      }
      toast(msg);
      logMove(msg);
      if (res.flagCaptured) {
        render();
        endGame(res.winner, aName + '扛走' + dName);
        return true;
      }
    }
    advanceTurn(res.captured);
    return true;
  }

  document.getElementById('btnResign').addEventListener('click', () => {
    if (phase !== 'play') { toast('还没开战呢'); return; }
    if (mode === 'online') {
      /* 联机改为投降申请制：需对方同意才结束，开局 2 分钟后可申请 */
      if (reqMgr) reqMgr.request('surrender');
    } else if (mode === 'ai') endGame('blue', '红方认输');
    else endGame(otherSide(turn), SIDE_NAME[turn] + '认输');
  });
  document.getElementById('btnUndo').addEventListener('click', () => {
    if (mode !== 'online') return;
    if (phase !== 'play') { toast('还没开战呢'); return; }
    if (reqMgr) reqMgr.request('undo');
  });
  function backToModeSelect() {
    phase = 'select';
    busy = false;
    historyStack = [];
    playStartedAt = null;
    if (reqMgr) reqMgr.reset();
    aiThinking.classList.remove('show');
    document.getElementById('gameOverModal').classList.remove('show');
    modeSelectEl.classList.remove('hidden');
    syncModeSelect();
    updateOnlineSelectUI();
    setStatus('选择模式', 'red');
  }
  document.getElementById('btnReset').addEventListener('click', () => {
    if (mode === 'online' && phase !== 'over' && phase !== 'select') {
      toast('联机对局中，请先投降（需对方同意）或等对局结束');
      return;
    }
    if (mode === 'online' && phase === 'over') { requestRematch(); return; }
    backToModeSelect();
  });
  /* 联机再来一局：双方都确认后回到模式选择（房主重新选模式） */
  function requestRematch() {
    if (myRematch) { toast('已发出请求，等待对方确认…'); return; }
    myRematch = true;
    sendOnline({ type: 'rematch', gid: gameId });
    document.getElementById('btnRematch').textContent = '等待对方确认…';
    if (oppRematch) backToModeSelect();
    else toast('已请求再来一局，等待对方确认');
  }
  document.getElementById('btnRematch').addEventListener('click', () => {
    if (mode === 'online') requestRematch();
    else location.reload();
  });

  /* ---------- 模式选择界面 ---------- */
  const modeSelectEl = document.getElementById('modeSelect');
  const modeSubEl = document.getElementById('modeSub');
  const btnModeStart = document.getElementById('btnModeStart');
  function syncModeSelect() {
    document.querySelectorAll('.mode-card').forEach(card => {
      card.classList.toggle('selected', card.dataset.gamemode === gameMode);
      card.disabled = mode === 'online' && !isHost; // 联机由房主选模式
    });
    document.querySelectorAll('[data-opponent]').forEach(chip => {
      chip.classList.toggle('selected', chip.dataset.opponent === mode);
      chip.disabled = mode === 'online'; // 联机进入后对手固定
    });
    document.querySelectorAll('[data-difficulty]').forEach(chip => {
      chip.classList.toggle('selected', chip.dataset.difficulty === difficulty);
      chip.disabled = mode !== 'ai';
    });
  }
  function updateOnlineSelectUI() {
    if (mode !== 'online') {
      modeSubEl.textContent = '选好模式和对手，点开始进入对局';
      btnModeStart.disabled = false;
      btnModeStart.textContent = '开始对局';
      return;
    }
    if (!onlineConnected) {
      modeSubEl.textContent = '🌐 联机连接中…（你执' + (mySide === 'red' ? '红' : '蓝') + '）可先进入布阵，连接后自动同步';
      btnModeStart.disabled = false;
      btnModeStart.textContent = isHost ? '开始对局（连接中）' : '先进入布阵';
    } else if (isHost) {
      modeSubEl.textContent = '🌐 已连接！你是房主（红方，先行），请选择模式后点开始';
      btnModeStart.disabled = false;
      btnModeStart.textContent = '开始对局';
    } else {
      modeSubEl.textContent = '🌐 已连接！你是客人（蓝方），房主选择了「' +
        GAME_MODE_NAME[gameMode] + '」，等待房主开始…';
      btnModeStart.disabled = false;
      btnModeStart.textContent = '先进入布阵';
    }
  }
  document.querySelectorAll('.mode-card').forEach(card =>
    card.addEventListener('click', () => {
      if (mode === 'online' && !isHost) return;
      gameMode = card.dataset.gamemode;
      syncModeSelect();
      if (mode === 'online' && isHost) sendOnline({ type: 'mode', gameMode });
    }));
  document.querySelectorAll('[data-opponent]').forEach(chip =>
    chip.addEventListener('click', () => {
      if (mode === 'online') return;
      if (chip.dataset.opponent === 'online') {
        modeSubEl.textContent = '🌐 联机要从大厅进：点军棋“联机”创建房间，把房间码发给朋友，全员准备后开始。正在带你去大厅…';
        toast('联机请从大厅创建/加入房间，正在跳转…');
        setTimeout(() => { location.href = 'index.html#room-junqi'; }, 900);
        return;
      }
      mode = chip.dataset.opponent;
      syncModeSelect();
    }));
  document.querySelectorAll('[data-difficulty]').forEach(chip =>
    chip.addEventListener('click', () => { difficulty = chip.dataset.difficulty; syncModeSelect(); }));
  btnModeStart.addEventListener('click', () => {
    if (mode === 'online' && isHost) {
      /* 未连接也可先进入布阵：start 消息排队，连接 open 后补发 */
      gameId++;
      mySeq = 0;
      seqGuard = createSeqGuard(1);
      sendReliable('start', { type: 'start', gid: gameId, gameMode });
    }
    modeSelectEl.classList.add('hidden');
    initGame();
  });

  /* ---------- 联机可靠同步（PeerJS P2P） ----------
   * 旧版问题：sendOnline 在 conn 未 open 时静默丢弃；action 校验失败
   * （seq 跳号/phase/turn 不符/走法执行失败）静默 return 且序号已被
   * 消费，双方永久卡死无自愈。新版：消息排队补发 + action ack 重发 +
   * 校验失败回 sync-request 拉全量快照 + ack 带状态哈希比对纠正 +
   * 断线重连后自动请求快照。 */
  function sendOnline(msg) {
    if (conn && conn.open) { try { conn.send(msg); return; } catch (e) {} }
    outbox.push(msg); // 不静默丢弃，open 后补发
  }
  function flushOutbox() {
    if (!conn || !conn.open) return;
    const q = outbox; outbox = [];
    q.forEach(m => { try { conn.send(m); } catch (e) { outbox.push(m); } });
  }
  function currentHash() { return stateHash(board, turn, phase); }
  function makeSnapshot(force, extra) {
    return Object.assign({
      type: 'snapshot', gid: gameId, force: !!force,
      snap: serializeSnapshot(board, {
        turn, phase, gameMode, flagRevealed, halfMovesSinceCapture,
        lastMove, winner, winReason,
        senderSeq: mySeq, receivedSeq: seqGuard.expected() - 1,
      }),
      hash: currentHash(),
    }, extra || {});
  }
  function sendSnapshot(force, extra) { sendOnline(makeSnapshot(force, extra)); }
  function requestSync(reason) {
    syncPending = true;
    sendOnline({ type: 'sync-request', gid: gameId, reason: reason || '' });
    toast('棋盘同步中…');
  }
  function clearPendingAck() {
    if (pendingAck && pendingAck.timer) clearTimeout(pendingAck.timer);
    pendingAck = null;
  }
  function sendAction(action) {
    mySeq++;
    const msg = { type: 'action', gid: gameId, seq: mySeq, action };
    pendingAck = { seq: mySeq, msg, retries: 0, timer: null };
    sendOnline(msg);
    scheduleAckRetry();
  }
  function scheduleAckRetry() {
    if (!pendingAck) return;
    const delays = [1500, 2500, 4000, 6000, 8000, 10000];
    const delay = delays[Math.min(pendingAck.retries, delays.length - 1)];
    pendingAck.timer = setTimeout(() => {
      if (!pendingAck) return;
      pendingAck.retries++;
      if (pendingAck.retries > 8) {
        // 多次重发仍无 ack：发全量快照兜底（对方以快照为准恢复）
        toast('同步超时，正在发送棋盘快照恢复…');
        sendSnapshot(true);
        pendingAck.retries = 0;
        scheduleAckRetry();
        return;
      }
      toast('同步中…（重发第 ' + pendingAck.retries + ' 次）');
      sendOnline(pendingAck.msg);
      scheduleAckRetry();
    }, delay);
  }
  /* start/setup/chaos-board 等关键消息重发直到对方 ack */
  function sendReliable(key, msg) {
    stopReliable(key);
    let tries = 0;
    const send = () => { sendOnline(msg); };
    send();
    reliableTimers[key] = setInterval(() => {
      if (++tries > 10) { stopReliable(key); return; }
      send();
    }, 2000);
  }
  function stopReliable(key) {
    if (reliableTimers[key]) { clearInterval(reliableTimers[key]); delete reliableTimers[key]; }
  }
  function applySnapshot(data) {
    const snap = data.snap;
    const b = boardFromSnapshot(snap);
    if (!b) return false;
    const localVersion = mySeq + (seqGuard.expected() - 1);
    const snapVersion = (snap.senderSeq || 0) + (snap.receivedSeq || 0);
    if (!data.force && !syncPending && snapVersion < localVersion) return false; // 旧快照忽略
    if (undoSyncWatchdog) { clearTimeout(undoSyncWatchdog); undoSyncWatchdog = null; }
    undoAwaitingSnapshot = false;
    if (data.undo) {
      /* 对方悔棋回退：我的历史栈同步截断，战报记一笔 */
      historyStack.length = Math.max(0, historyStack.length - (data.undoSteps || 1));
    } else if (data.hash && data.hash !== currentHash()) {
      historyStack = []; // 状态被快照纠正，旧历史不可信，重新积累
    }
    board = b;
    turn = snap.turn === 'blue' ? 'blue' : 'red';
    gameMode = ['chaos', 'open'].includes(snap.gameMode) ? snap.gameMode : 'default';
    flagRevealed = snap.flagRevealed || { red: false, blue: false };
    halfMovesSinceCapture = snap.halfMovesSinceCapture || 0;
    lastMove = snap.lastMove || null;
    winner = snap.winner || null; winReason = snap.winReason || null;
    // 序号对齐：对方已发的我下次期望 senderSeq+1；我已发的以对方收到的为准
    seqGuard.reset((snap.senderSeq || 0) + 1);
    mySeq = snap.receivedSeq || 0;
    clearPendingAck();
    syncPending = false;
    viewer = mySide;
    selected = null; hints = [];
    if (snap.phase === 'over' || winner) {
      phase = 'over'; busy = false;
      setupPanel.style.display = 'none';
      endGame(winner, winReason || '对局结束');
    } else if (snap.phase === 'play') {
      phase = 'play'; busy = false;
      markPlayStarted();
      if (data.undo) logMove('对方悔棋成功，棋盘已回退');
      setupPanel.style.display = 'none';
      setStatus(turn === mySide
        ? SIDE_NAME[turn] + (gameMode === 'chaos' ? '行动（翻棋或移动）' : '走棋') + '（你）'
        : '等待对方' + (gameMode === 'chaos' ? '行动' : '走棋') + '…', turn);
      toast('棋盘已同步' + (turn === mySide ? '，轮到你走棋' : ''));
    } else {
      phase = snap.phase || 'setup';
      busy = false;
      setupPanel.style.display = gameMode === 'chaos' ? 'none' : '';
    }
    render();
    sendOnline({ type: 'snapshot-ack', gid: gameId, hash: currentHash() });
    return true;
  }
  function onOnlineData(data) {
    if (!data || typeof data.type !== 'string') return;
    if (data.type === 'mode') {
      if (!isHost && ['default', 'chaos', 'open'].includes(data.gameMode)) {
        gameMode = data.gameMode;
        syncModeSelect();
        updateOnlineSelectUI();
      }
      return;
    }
    if (data.type === 'start') {
      if (isHost) return;
      sendOnline({ type: 'start-ack', gid: data.gid });
      if (phase !== 'select') {
        /* 已先进入布阵：只同步局号/模式，不重置棋盘 */
        gameId = data.gid;
        if (['chaos', 'open'].includes(data.gameMode)) gameMode = data.gameMode;
        return;
      }
      gameId = data.gid;
      gameMode = ['chaos', 'open'].includes(data.gameMode) ? data.gameMode : 'default';
      mySeq = 0;
      seqGuard = createSeqGuard(1);
      syncModeSelect();
      modeSelectEl.classList.add('hidden');
      initGame();
      return;
    }
    if (data.type === 'start-ack') { stopReliable('start'); return; }
    if (data.gid !== gameId) {
      // gid 不符多为上一局残留；但若我还在 select 而对方已开局，请求快照自愈
      if (phase !== 'select' && (data.type === 'action' || data.type === 'sync-request')) {
        sendOnline({ type: 'sync-request', gid: gameId, reason: 'gid-mismatch' });
      }
      return;
    }
    if (reqMgr && reqMgr.handleMessage(data)) return; // 悔棋/投降申请
    if (data.type === 'rematch') {
      oppRematch = true;
      if (myRematch) backToModeSelect();
      else {
        toast('对方想再来一局，点“再来一局”同意');
        document.getElementById('btnRematch').textContent = '对方想再来一局，点此同意';
      }
      return;
    }
    if (data.type === 'setup') {
      sendOnline({ type: 'setup-ack', gid: gameId });
      if (oppReady) return;
      if (!applySetup(board, otherSide(mySide), data.pieces)) {
        toast('收到对方布阵但校验失败，正在请求同步…');
        requestSync('setup-invalid');
        return;
      }
      oppReady = true;
      toast('对方已完成布阵');
      if (myReady && phase === 'setup') startPlay();
      else render();
      return;
    }
    if (data.type === 'setup-ack') { stopReliable('setup'); return; }
    if (data.type === 'chaos-board') {
      if (isHost) return;
      sendOnline({ type: 'chaos-ack', gid: gameId });
      if (phase === 'play') return; // 重发去重
      const b = boardFromChaos(data.pieces);
      if (!b) { toast('收到布局但校验失败，正在请求同步…'); requestSync('chaos-invalid'); return; }
      board = b;
      phase = 'play';
      markPlayStarted();
      busy = false;
      turn = 'red';
      viewer = mySide;
      setupPanel.style.display = 'none';
      setStatus('混乱战斗 · 等待对方行动…', 'red');
      logMove('混乱战斗开始：50 子随机散布，红方先行');
      render();
      return;
    }
    if (data.type === 'chaos-ack') {
      stopReliable('chaos');
      if (!isHost || chaosAcked) return;
      chaosAcked = true;
      phase = 'play';
      markPlayStarted();
      busy = false;
      turn = 'red';
      viewer = mySide;
      setStatus('混乱战斗 · 红方行动（翻棋或移动）（你）', 'red');
      logMove('混乱战斗开始：50 子随机散布，红方先行');
      render();
      return;
    }
    if (data.type === 'resign') {
      if (phase === 'play') endGame(mySide, SIDE_NAME[otherSide(mySide)] + '认输');
      return;
    }
    if (data.type === 'sync-request') {
      // 对方状态与我不一致：发全量快照（我方为准，因为对方主动请求）
      if (phase === 'play' || phase === 'over') sendSnapshot(true);
      else if (phase === 'setup' && myReady) {
        sendReliable('setup', { type: 'setup', gid: gameId, pieces: serializeSetup(board, mySide) });
      } else if (phase === 'setup' && gameMode === 'chaos' && isHost) {
        sendReliable('chaos', { type: 'chaos-board', gid: gameId, pieces: serializeChaos(board) });
      }
      return;
    }
    if (data.type === 'snapshot') { applySnapshot(data); return; }
    if (data.type === 'snapshot-ack') {
      if (data.hash && data.hash !== currentHash() && phase === 'play') {
        // 对方应用快照后仍与我不一致，再发一次强制快照
        sendSnapshot(true);
      }
      return;
    }
    if (data.type === 'action-ack') {
      if (pendingAck && data.seq === pendingAck.seq) {
        clearPendingAck();
        if (data.hash && data.hash !== currentHash() && (phase === 'play' || phase === 'over')) {
          toast('双方棋盘不一致，正在同步纠正…');
          sendSnapshot(true);
        }
      }
      return;
    }
    if (data.type === 'action') {
      const expected = seqGuard.expected();
      if (typeof data.seq === 'number' && data.seq < expected) {
        // 重复 action：不重复执行，但回 ack 让对方停止重发
        sendOnline({ type: 'action-ack', gid: gameId, seq: data.seq, hash: currentHash() });
        return;
      }
      if (data.seq !== expected || phase !== 'play' || turn === mySide) {
        // 跳号/阶段不对/回合不对：不静默丢弃，请求快照自愈
        requestSync('seq-or-phase');
        return;
      }
      const a = data.action || {};
      let ok = false;
      if (a.kind === 'flip' && Array.isArray(a.at)) ok = doFlip(a.at[0], a.at[1], true);
      else if (a.kind === 'move' && Array.isArray(a.from) && Array.isArray(a.to)) ok = doMove(a.from, a.to, true);
      if (!ok) { requestSync('apply-failed'); return; }
      seqGuard.accept(data.seq);
      sendOnline({ type: 'action-ack', gid: gameId, seq: data.seq, hash: currentHash() });
      if (phase === 'play' && turn === mySide) {
        setStatus(SIDE_NAME[turn] + (gameMode === 'chaos' ? '行动（翻棋或移动）' : '走棋') + '（你）', turn);
        render();
      }
    }
  }
  function onOnlineDisconnect() {
    if (!onlineConnected) return;
    onlineConnected = false;
    busy = true;
    setStatus('连接中断，正在重连…', mySide);
    toast('连接中断，正在重连…');
    updateOnlineSelectUI();
    // 客人主动重连房主；房主等待客人重连进来（connection 处理器常驻）
    if (!isHost && peer && !peer.destroyed && connPeerId) {
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        if (onlineConnected || !peer || peer.destroyed) return;
        conn = peer.connect(connPeerId, { reliable: true });
        setupOnlineConnection();
      }, 1500);
    }
  }
  function setupOnlineConnection() {
    if (!conn) return;
    const thisConn = conn;
    const onOpen = () => {
      if (conn !== thisConn) return;
      const wasConnected = onlineConnected;
      onlineConnected = true;
      busy = phase === 'select' ? busy : false;
      coverEl.classList.remove('show');
      flushOutbox();
      toast('联机已连接，你执' + (mySide === 'red' ? '红' : '蓝'));
      if (isHost) sendOnline({ type: 'mode', gameMode });
      syncModeSelect();
      updateOnlineSelectUI();
      if (phase === 'play' || phase === 'over') {
        // 重连后自动请求快照同步，确保不卡死
        requestSync('reconnect');
        if (pendingAck) sendOnline(pendingAck.msg);
      }
      if (isHost && params.get('room') === '1' && phase === 'select' && !window.__junqiRoomAutoStarted) {
        window.__junqiRoomAutoStarted = true;
        setTimeout(() => { if (phase === 'select') btnModeStart.click(); }, 300);
      }
    };
    if (conn.open) onOpen(); else conn.on('open', onOpen);
    conn.on('data', onOnlineData);
    conn.on('close', onOnlineDisconnect);
    conn.on('error', onOnlineDisconnect);
  }
  /* ===== 联机悔棋/投降申请 ===== */
  function canUndoSteps() {
    if (phase !== 'play') return 0;
    return OnlineRequests.undoSteps(turn === mySide, historyStack.length);
  }
  function applyUndoRevert() {
    const steps = canUndoSteps();
    if (!steps) return;
    const entry = historyStack[historyStack.length - steps];
    historyStack.length -= steps;
    const b = boardFromSnapshot(entry.snap);
    if (!b) { requestSync('undo-invalid'); return; }
    board = b;
    turn = entry.snap.turn === 'blue' ? 'blue' : 'red';
    flagRevealed = entry.snap.flagRevealed || { red: false, blue: false };
    halfMovesSinceCapture = entry.snap.halfMovesSinceCapture || 0;
    lastMove = entry.snap.lastMove || null;
    winner = null; winReason = null;
    phase = 'play'; busy = false; viewer = mySide;
    selected = null; hints = [];
    moveListEl.innerHTML = entry.moveListHtml;
    moveNo = entry.moveNo;
    clearPendingAck(); // 序号不回滚，旧 action 重发会被对方按重复忽略
    setStatus(SIDE_NAME[turn] + (gameMode === 'chaos' ? '行动（翻棋或移动）' : '走棋') + '（你）', turn);
    logMove('悔棋成功，棋盘已回退');
    render();
    sendSnapshot(true, { undo: true, undoSteps: steps }); // 强制快照同步双方
  }
  function refreshRequestButtons() {
    const undoBtn = document.getElementById('btnUndo');
    const resignBtn = document.getElementById('btnResign');
    if (mode !== 'online') {
      undoBtn.style.display = 'none';
      resignBtn.disabled = false;
      resignBtn.textContent = '认输';
      return;
    }
    undoBtn.style.display = '';
    if (reqMgr) {
      const u = reqMgr.buttonState('undo');
      undoBtn.disabled = u.disabled; undoBtn.textContent = u.label;
      undoBtn.title = '联机悔棋需对方同意，25 秒未回应默认拒绝';
      const s2 = reqMgr.buttonState('surrender');
      resignBtn.disabled = s2.disabled; resignBtn.textContent = s2.label;
      resignBtn.title = '投降需对方同意；开局 2 分钟后可申请，被拒后冷却 2 分钟';
    }
  }
  function initRequestManager() {
    if (typeof OnlineRequests === 'undefined') return;
    reqMgr = OnlineRequests.createRequestManager({
      send: sendOnline,
      getGid: () => gameId,
      mySide: mySide,
      oppSide: otherSide(mySide),
      isActive: () => phase === 'play',
      canUndoSteps,
      gameStartedAt: () => playStartedAt,
      notify: toast,
      onStateChange: refreshRequestButtons,
      onAccepted: (kind, iAmRequester) => {
        if (kind === 'undo') {
          if (iAmRequester) applyUndoRevert();
          else {
            undoAwaitingSnapshot = true;
            clearTimeout(undoSyncWatchdog);
            undoSyncWatchdog = setTimeout(() => { undoAwaitingSnapshot = false; requestSync('undo-wait'); }, 5000);
          }
        } else {
          const loser = iAmRequester ? mySide : otherSide(mySide);
          endGame(otherSide(loser), SIDE_NAME[loser] + '投降（对方已同意）');
          if (!iAmRequester) sendSnapshot(true);
        }
        refreshRequestButtons();
      },
    });
    refreshRequestButtons();
  }
  /* 联机传输走 transport.js（MQTT 多 broker 中继），PEER_OPTS 仅保留兼容占位 */
  var PEER_OPTS = {};
  function initOnline() {
    const myId = sessionStorage.getItem('peerId');
    connPeerId = sessionStorage.getItem('connPeerId');
    if (!myId || !connPeerId || typeof Peer === 'undefined') {
      modeSubEl.textContent = typeof Peer === 'undefined'
        ? '🌐 联机组件未加载（网络问题），可先进入布阵，刷新后再联机'
        : '🌐 联机信息丢失，请从大厅重新联机进入（可先进入布阵查看棋盘）';
      btnModeStart.disabled = false;
      btnModeStart.textContent = '先进入布阵';
      return;
    }
    peer = new Peer(myId, PEER_OPTS); // 官方云 + ICE/TURN，与大厅同一配置
    // connection 处理器在 peer open 之前就注册，避免客人先连进来时漏接
    if (isHost) {
      peer.on('connection', connection => {
        conn = connection;
        setupOnlineConnection();
      });
    }
    peer.on('open', () => {
      if (!isHost && !onlineConnected) {
        conn = peer.connect(connPeerId, { reliable: true });
        setupOnlineConnection();
      }
    });
    peer.on('disconnected', () => { if (peer && !peer.destroyed) peer.reconnect(); });
    peer.on('error', err => {
      console.error('Peer error:', err);
      if (err.type === 'unavailable-id' && !onlineConnected && onlineRetryCount < 10) {
        /* 大厅刚释放同一 Peer ID，服务器可能还没注销：稍后重新注册 */
        onlineRetryCount++;
        modeSubEl.textContent = '🌐 正在连接…（第 ' + onlineRetryCount + ' 次）';
        const oldPeer = peer;
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          try { oldPeer.destroy(); } catch (e) {}
          if (!onlineConnected) initOnline();
        }, 1500);
        return;
      }
      if (err.type === 'peer-unavailable' && !isHost && !onlineConnected) {
        // 房主 peer 可能还没上线，稍后重试连接而不是直接失败
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          if (onlineConnected || !peer || peer.destroyed) return;
          conn = peer.connect(connPeerId, { reliable: true });
          setupOnlineConnection();
        }, 2000);
        modeSubEl.textContent = '🌐 正在连接对方…';
        return;
      }
      if (!onlineConnected) {
        modeSubEl.textContent = '🌐 联机出错：' + err.message + '，请返回大厅重试';
      }
    });
  }

  syncModeSelect();
  updateOnlineSelectUI();
  setStatus('选择模式', 'red');
  render(); // 选择界面下垫空棋盘
  if (mode === 'online') initRequestManager();
  refreshRequestButtons();
  if (mode === 'online') initOnline();
}
