/* ===== Chess Lounge — 飞行棋 (Ludo) v20261231i =====
 *
 * 规则（常用版，本站判法，规则弹窗同步说明）：
 * - 2-4 人，每人 4 子；十字轨道 52 格、四角基地、起飞格、同色格、
 *   虚线飞行点、终点道（每色 5 格）、终点中心。
 * - 颜色顺时针为红（左上）→蓝（右上）→黄（右下）→绿（左下），
 *   红与黄对角、蓝与绿对角。2 人局用红/黄，3 人局红/蓝/黄，4 人全上。
 * - 掷 6 才能起飞（基地→起飞格），掷 6 再掷一次；连续三次掷 6：
 *   自动把自己最靠前的一枚未完成棋子送回基地（无子可送则仅结束回合），
 *   本回合结束、不再掷。
 * - 落在同色格跳到下一个同色格（+4，只跳一次不连锁；轨道最后一个
 *   同色格——进度 48——不跳，下一步拐进终点道）。
 * - 虚线飞行点：每色一个（进度 16 的同色格，棋盘画虚线）。直接落在
 *   飞行点时沿虚线飞到对角区域（+12，进度 28）再跳 4 格（进度 32）；
 *   飞行格本身是同色格，只按飞行处理、不额外再跳；跳格落到飞行点
 *   不连锁触发飞行；飞完落点是同色格也不再跳。
 * - 吃子只看最终落点：落在对手棋子格，对手该格全部棋子回基地
 *   （起飞落到起飞格同样吃子）。对方两枚以上叠子为阻塞格，不能
 *   落子（可以越过）；跳格/飞行落点被阻塞时该奖励取消、停在掷骰
 *   落点。己方棋子可叠放，叠子不整叠移动。
 * - 终点道顺序前进；刚好步数进终点，超过则从终点反弹退回多余步数。
 * - 4 子全进终点按完成顺序排名，其余继续决出名次；2 人局直接结束。
 * - 联机为 2 人（房主红方先行、客人黄方对角）：房间保持双人上限，
 *   4 人联机需改房间广播/开始协议、风险高，本次不做；本地/人机 4 人。
 *
 * 进度编码（piece progress）：-1 基地，0 起飞格，0-50 轨道，
 * 51-55 终点道，56 终点（完成）。轨道下标 = (该色起飞下标 + 进度) % 52，
 * 进度 50 是拐进终点道前的最后一格，进度 51 起进入自家终点道。
 *
 * 核心逻辑与 UI 分离：createGame/legalMoves/applyRoll/applyMove/
 * aiChooseMove/坐标表经 module.exports 导出供独立测试（Node 下不跑 UI）。
 */
(function () {
  'use strict';

  /* ================= 核心逻辑（纯函数，可独立测试） ================= */

  /* 颜色按棋盘顺时针：红(左上) 蓝(右上) 黄(右下) 绿(左下) */
  var COLORS = [
    { id: 'red',    name: '红方', short: '红', main: '#e5484d', dark: '#a81e26', light: '#ffc9c9', pale: '#fff3f3', start: 0,  corner: [0, 0] },
    { id: 'blue',   name: '蓝方', short: '蓝', main: '#2f6fed', dark: '#1c4fb0', light: '#bfd6ff', pale: '#eef4ff', start: 13, corner: [0, 9] },
    { id: 'yellow', name: '黄方', short: '黄', main: '#f2a900', dark: '#9c6d00', light: '#ffe3a1', pale: '#fff8e6', start: 26, corner: [9, 9] },
    { id: 'green',  name: '绿方', short: '绿', main: '#2fa84f', dark: '#1d7a38', light: '#bde8c8', pale: '#effaf1', start: 39, corner: [9, 0] }
  ];
  /* 人数 → 参赛颜色（COLORS 下标）：2 人红黄对角 */
  var COLOR_ORDER = { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };

  /* 十字轨道 52 格 [row, col]，15×15 棋盘，顺时针行进。
     下标 0/13/26/39 为红/蓝/黄/绿起飞格；下标 %4 决定格子颜色。 */
  var TRACK = [
    [6,1],[6,2],[6,3],[6,4],[6,5],                 // 0-4   左臂上排 →
    [5,6],[4,6],[3,6],[2,6],[1,6],[0,6],           // 5-10  上臂左列 ↑
    [0,7],[0,8],                                   // 11-12 顶部 →
    [1,8],[2,8],[3,8],[4,8],[5,8],                 // 13-17 上臂右列 ↓（13 蓝起飞）
    [6,9],[6,10],[6,11],[6,12],[6,13],[6,14],      // 18-23 右臂上排 →
    [7,14],[8,14],                                 // 24-25 右端 ↓
    [8,13],[8,12],[8,11],[8,10],[8,9],             // 26-30 右臂下排 ←（26 黄起飞）
    [9,8],[10,8],[11,8],[12,8],[13,8],[14,8],      // 31-36 下臂右列 ↓
    [14,7],[14,6],                                 // 37-38 底部 ←
    [13,6],[12,6],[11,6],[10,6],[9,6],             // 39-43 下臂左列 ↑（39 绿起飞）
    [8,5],[8,4],[8,3],[8,2],[8,1],[8,0],           // 44-49 左臂下排 ←
    [7,0],[6,0]                                    // 50-51 左端 ↑
  ];

  /* 终点道（每色 5 格，进度 51-55，由外向中心） */
  var HOME_COLUMNS = [
    [[7,1],[7,2],[7,3],[7,4],[7,5]],        // 红：左臂中排 →
    [[1,7],[2,7],[3,7],[4,7],[5,7]],        // 蓝：上臂中列 ↓
    [[7,13],[7,12],[7,11],[7,10],[7,9]],    // 黄：右臂中排 ←
    [[13,7],[12,7],[11,7],[10,7],[9,7]]     // 绿：下臂中列 ↑
  ];

  /* 基地停机位中心（棋盘单位 x,y，0-15；格 (r,c) 中心为 c+0.5, r+0.5） */
  var BASE_SPOTS = [
    [[2,2],[4,2],[2,4],[4,4]],        // 红 左上
    [[11,2],[13,2],[11,4],[13,4]],    // 蓝 右上
    [[11,11],[13,11],[11,13],[13,13]],// 黄 右下
    [[2,11],[4,11],[2,13],[4,13]]     // 绿 左下
  ];
  /* 终点中心停放位（四色三角内各 4 个小位） */
  var FINISH_SPOTS = [
    [[6.6,7.5],[7.0,7.1],[7.0,7.9],[7.35,7.5]],     // 红 左三角
    [[7.5,6.6],[7.1,7.0],[7.9,7.0],[7.5,7.35]],     // 蓝 上三角
    [[8.4,7.5],[8.0,7.1],[8.0,7.9],[7.65,7.5]],     // 黄 右三角
    [[7.5,8.4],[7.1,8.0],[7.9,8.0],[7.5,7.65]]      // 绿 下三角
  ];

  var FINISH = 56;          // 完成进度
  var HOME_START = 51;      // 终点道第一格进度
  var TRACK_LAST = 50;      // 轨道最后一格进度（拐进终点道前）
  var FLIGHT_PROGRESS = 16; // 虚线飞行点进度（同色格）
  var FLY_TO = 28;          // 沿虚线飞到的进度（+12，对角区域）
  var FLIGHT_FINAL = 32;    // 飞到后再跳 4 格的进度

  function clampPlayerCount(n) {
    n = Math.floor(Number(n));
    if (!(n >= 2)) return 2;
    return Math.min(4, n);
  }
  function trackIndexOf(colorIndex, progress) {
    return (COLORS[colorIndex].start + progress) % 52;
  }
  function colorOfTrackIndex(index) { return ((index % 52) + 52) % 52 % 4; }
  function flightCells(colorIndex) {
    return {
      fromProgress: FLIGHT_PROGRESS, toProgress: FLY_TO, finalProgress: FLIGHT_FINAL,
      fromIndex: trackIndexOf(colorIndex, FLIGHT_PROGRESS),
      toIndex: trackIndexOf(colorIndex, FLY_TO),
      finalIndex: trackIndexOf(colorIndex, FLIGHT_FINAL)
    };
  }
  /* 棋子坐标：{x, y} 为棋盘单位（0-15），row/col 为格坐标（基地/终点为小数） */
  function pieceCoord(colorIndex, progress, pieceIndex) {
    var x, y, cell;
    if (progress < 0) {
      var spot = BASE_SPOTS[colorIndex][pieceIndex || 0];
      x = spot[0]; y = spot[1];
    } else if (progress >= FINISH) {
      var fspot = FINISH_SPOTS[colorIndex][pieceIndex || 0];
      x = fspot[0]; y = fspot[1];
    } else if (progress >= HOME_START) {
      cell = HOME_COLUMNS[colorIndex][progress - HOME_START];
      x = cell[1] + 0.5; y = cell[0] + 0.5;
    } else {
      cell = TRACK[trackIndexOf(colorIndex, progress)];
      x = cell[1] + 0.5; y = cell[0] + 0.5;
    }
    return { x: x, y: y, col: x - 0.5, row: y - 0.5 };
  }

  function createGame(options) {
    var opts = (typeof options === 'number') ? { playerCount: options } : (options || {});
    var playerCount = clampPlayerCount(opts.playerCount == null ? 4 : opts.playerCount);
    var order = COLOR_ORDER[playerCount];
    var players = order.map(function (colorIndex, i) {
      return {
        colorIndex: colorIndex,
        color: COLORS[colorIndex].id,
        name: (opts.names && opts.names[i]) || COLORS[colorIndex].name,
        pieces: [-1, -1, -1, -1],
        finished: 0,
        rank: null
      };
    });
    return {
      version: 1,
      playerCount: playerCount,
      players: players,
      current: 0,            // 红方先行
      phase: 'roll',         // roll | move | over
      dice: null,
      sixStreak: 0,          // 连续掷 6 次数
      rankings: [],          // 已排名玩家下标（按完成顺序）
      winner: null,
      over: false,
      rollCount: 0
    };
  }

  function rollDice(rng) {
    var rand = rng || Math.random;
    return 1 + Math.floor(rand() * 6) % 6;
  }
  function isValidDice(d) { return Number.isInteger(d) && d >= 1 && d <= 6; }

  /* 某轨道格上的对手棋子（按玩家分组计数） */
  function opponentsAt(state, playerIdx, trackIndex) {
    var list = [];
    state.players.forEach(function (p, pi) {
      if (pi === playerIdx) return;
      p.pieces.forEach(function (progress, piece) {
        if (progress >= 0 && progress <= TRACK_LAST &&
            trackIndexOf(p.colorIndex, progress) === trackIndex) {
          list.push({ player: pi, piece: piece, progress: progress });
        }
      });
    });
    return list;
  }
  /* 阻塞格：任一对手在该格有两枚以上叠子 */
  function isBlocked(state, playerIdx, progress) {
    if (progress < 0 || progress > TRACK_LAST) return false;
    var colorIndex = state.players[playerIdx].colorIndex;
    var counts = {};
    opponentsAt(state, playerIdx, trackIndexOf(colorIndex, progress)).forEach(function (o) {
      counts[o.player] = (counts[o.player] || 0) + 1;
    });
    return Object.keys(counts).some(function (k) { return counts[k] >= 2; });
  }
  function ownCountAt(state, playerIdx, progress) {
    if (progress < 0 || progress > TRACK_LAST) return 0;
    var trackIndex = trackIndexOf(state.players[playerIdx].colorIndex, progress);
    return state.players[playerIdx].pieces.filter(function (p) {
      return p >= 0 && p <= TRACK_LAST &&
        trackIndexOf(state.players[playerIdx].colorIndex, p) === trackIndex;
    }).length;
  }

  /* 当前玩家在给定点数下的全部合法走法（dice 省略时用 state.dice） */
  function legalMoves(state, diceValue) {
    var dice = (diceValue == null) ? state.dice : diceValue;
    if (!state || state.over || !isValidDice(dice)) return [];
    var playerIdx = state.current;
    var player = state.players[playerIdx];
    if (!player || player.rank != null) return [];
    var moves = [];
    player.pieces.forEach(function (from, piece) {
      if (from >= FINISH) return;
      var to, kind, diceLanding, jumped = false, flew = false, bounced = false;
      if (from < 0) {
        if (dice !== 6) return;               // 掷 6 才能起飞
        kind = 'takeoff';
        to = 0;
        diceLanding = 0;
        if (isBlocked(state, playerIdx, to)) return; // 起飞格被叠子阻塞
      } else {
        kind = 'move';
        var raw = from + dice;
        if (raw > FINISH) {                   // 超过终点反弹退回
          to = FINISH - (raw - FINISH);
          bounced = true;
        } else {
          to = raw;
        }
        diceLanding = to;
        if (to <= TRACK_LAST && isBlocked(state, playerIdx, to)) return; // 不能落阻塞格（可越过）
        if (to === FLIGHT_PROGRESS) {
          /* 虚线飞行：飞到对角区域再跳 4 格；落点被阻塞则奖励取消 */
          if (!isBlocked(state, playerIdx, FLIGHT_FINAL)) {
            to = FLIGHT_FINAL;
            flew = true;
            jumped = true; // 飞后跳 4 格
          }
        } else if (to > 0 && to < 48 && to % 4 === 0) {
          /* 同色格跳到下一个同色格（+4，只跳一次；进度 48 的最后一个同色格不跳） */
          if (!isBlocked(state, playerIdx, to + 4)) {
            to = to + 4;
            jumped = true;
          }
        }
      }
      var captures = (to <= TRACK_LAST)
        ? opponentsAt(state, playerIdx, trackIndexOf(player.colorIndex, to))
        : [];
      moves.push({
        player: playerIdx, piece: piece, dice: dice, kind: kind,
        from: from, diceLanding: diceLanding, to: to,
        jumped: jumped, flew: flew, bounced: bounced,
        captures: captures,
        entersHome: from <= TRACK_LAST && to >= HOME_START && to < FINISH,
        finishesPiece: to >= FINISH,
        ownStackAfter: ownCountAt(state, playerIdx, to) + (from === to ? 0 : 1)
      });
    });
    return moves;
  }

  function nextPlayer(state) {
    var n = state.players.length;
    for (var step = 1; step <= n; step++) {
      var idx = (state.current + step) % n;
      if (state.players[idx].rank == null) return idx;
    }
    return state.current;
  }
  function advanceTurn(state) {
    state.current = nextPlayer(state);
    state.sixStreak = 0;
    state.dice = null;
    state.phase = state.over ? 'over' : 'roll';
  }

  /* 掷骰：处理三连 6 惩罚、无子可走、进入选子阶段。原地修改 state。 */
  function applyRoll(state, diceValue) {
    if (!state || state.over) return { ok: false, error: '对局已结束' };
    if (state.phase !== 'roll') return { ok: false, error: '当前不是掷骰阶段' };
    var dice = (diceValue == null) ? rollDice() : diceValue;
    if (!isValidDice(dice)) return { ok: false, error: '骰子点数无效' };
    var playerIdx = state.current;
    var player = state.players[playerIdx];
    state.dice = dice;
    state.rollCount++;
    var events = [{ type: 'roll', player: playerIdx, dice: dice }];
    if (dice === 6) state.sixStreak++; else state.sixStreak = 0;

    if (state.sixStreak >= 3) {
      /* 连续三次 6：最靠前一枚未完成棋子回基地（无子可送则仅结束回合） */
      var penaltyPiece = -1, best = -1;
      player.pieces.forEach(function (progress, piece) {
        if (progress >= 0 && progress < FINISH && progress > best) {
          best = progress; penaltyPiece = piece;
        }
      });
      var penalty = null;
      if (penaltyPiece >= 0) {
        penalty = { player: playerIdx, piece: penaltyPiece, from: best };
        player.pieces[penaltyPiece] = -1;
      }
      events.push({ type: 'triple-six', player: playerIdx, penalty: penalty });
      advanceTurn(state);
      events.push({ type: 'turn', player: state.current });
      return { ok: true, dice: dice, moves: [], events: events, penalty: penalty,
               extraRoll: false, turnEnded: true };
    }

    var moves = legalMoves(state, dice);
    if (!moves.length) {
      events.push({ type: 'no-move', player: playerIdx, dice: dice });
      if (dice === 6) {
        /* 掷 6 无子可走仍再掷一次（连 6 计数保留） */
        state.dice = null;
        state.phase = 'roll';
        return { ok: true, dice: dice, moves: [], events: events,
                 extraRoll: true, turnEnded: false };
      }
      advanceTurn(state);
      events.push({ type: 'turn', player: state.current });
      return { ok: true, dice: dice, moves: [], events: events,
               extraRoll: false, turnEnded: true };
    }
    state.phase = 'move';
    return { ok: true, dice: dice, moves: moves, events: events,
             extraRoll: dice === 6, turnEnded: false };
  }

  /* 走子：pieceOrMove 为棋子下标或 legalMoves 返回的走法。原地修改 state。 */
  function applyMove(state, pieceOrMove) {
    if (!state || state.over) return { ok: false, error: '对局已结束' };
    if (state.phase !== 'move') return { ok: false, error: '当前不是走子阶段' };
    var piece = (pieceOrMove && typeof pieceOrMove === 'object')
      ? pieceOrMove.piece : pieceOrMove;
    var move = legalMoves(state).filter(function (m) { return m.piece === piece; })[0];
    if (!move) return { ok: false, error: '这枚棋子不能这样走' };
    var playerIdx = state.current;
    var player = state.players[playerIdx];
    var dice = state.dice;
    var events = [];

    move.captures.forEach(function (cap) {
      state.players[cap.player].pieces[cap.piece] = -1;
    });
    player.pieces[move.piece] = move.to;
    player.finished = player.pieces.filter(function (p) { return p >= FINISH; }).length;
    events.push({ type: 'move', player: playerIdx, move: move });
    if (move.captures.length) {
      events.push({ type: 'capture', player: playerIdx, captures: move.captures });
    }

    var rankAssigned = null;
    if (player.finished >= 4 && player.rank == null) {
      rankAssigned = state.rankings.length + 1;
      player.rank = rankAssigned;
      state.rankings.push(playerIdx);
      events.push({ type: 'rank', player: playerIdx, rank: rankAssigned });
    }

    var remaining = state.players.filter(function (p) { return p.rank == null; });
    var gameOver = false;
    if (rankAssigned != null && (state.playerCount === 2 || remaining.length <= 1)) {
      /* 2 人局有人完成直接结束；多人局只剩一家时自动排末位 */
      if (remaining.length === 1) {
        var lastIdx = state.players.indexOf(remaining[0]);
        remaining[0].rank = state.rankings.length + 1;
        state.rankings.push(lastIdx);
        events.push({ type: 'rank', player: lastIdx, rank: remaining[0].rank, auto: true });
      }
      gameOver = true;
      state.over = true;
      state.winner = state.rankings[0];
      state.phase = 'over';
      state.dice = null;
      state.sixStreak = 0;
      events.push({ type: 'over', rankings: state.rankings.slice() });
    } else if (dice === 6 && rankAssigned == null) {
      /* 掷 6 再掷一次（连 6 计数保留，第三次 6 触发惩罚） */
      state.dice = null;
      state.phase = 'roll';
      events.push({ type: 'extra-roll', player: playerIdx });
    } else {
      advanceTurn(state);
      events.push({ type: 'turn', player: state.current });
    }
    return { ok: true, move: move, events: events, dice: dice,
             extraRoll: !gameOver && dice === 6 && rankAssigned == null,
             rankAssigned: rankAssigned, over: gameOver };
  }

  /* ---- AI 启发式：起飞/吃子/进终点/飞行跳格优先，避开被吃风险，推进靠前子 ---- */
  function threatenedAt(state, playerIdx, trackIndex) {
    /* 对手在身后 1-6 格内（下一次掷骰可能吃到）；对手起飞吃起飞格另计 */
    var threatened = false;
    state.players.forEach(function (p, pi) {
      if (pi === playerIdx || threatened) return;
      p.pieces.forEach(function (progress) {
        if (progress < 0 || progress > TRACK_LAST) return;
        var dist = (trackIndex - trackIndexOf(p.colorIndex, progress) + 52) % 52;
        if (dist >= 1 && dist <= 6) threatened = true;
      });
    });
    return threatened;
  }
  function scoreMove(state, move) {
    var playerIdx = state.current;
    var player = state.players[playerIdx];
    var score = move.to * 0.9;                       // 推进靠前棋子
    if (move.kind === 'takeoff') score += 55;        // 优先起飞
    if (move.finishesPiece) score += 75;             // 优先进终点
    if (move.flew) score += 55;                      // 飞行大捷径
    else if (move.jumped) score += 28;               // 跳格
    if (move.entersHome) score += 24;                // 进入终点道（安全区）
    if (move.to >= HOME_START && move.to < FINISH) score += 14;
    move.captures.forEach(function (cap) {           // 吃子，吃越靠前的越值
      score += 46 + cap.progress * 0.8;
    });
    if (move.bounced) score -= 10;
    if (move.to <= TRACK_LAST) {
      var landIndex = trackIndexOf(player.colorIndex, move.to);
      var protectedStack = move.ownStackAfter >= 2;  // 叠成阻塞格自保
      if (protectedStack) score += 18;
      if (!protectedStack && threatenedAt(state, playerIdx, landIndex)) score -= 40;
      /* 落在对手起飞格且对手基地有子：对方掷 6 起飞即可吃掉 */
      state.players.forEach(function (p, pi) {
        if (pi === playerIdx) return;
        if (landIndex === COLORS[p.colorIndex].start &&
            p.pieces.some(function (x) { return x < 0; }) && !protectedStack) score -= 20;
      });
    }
    if (move.from >= 0 && move.from <= TRACK_LAST) {
      var fromIndex = trackIndexOf(player.colorIndex, move.from);
      if (ownCountAt(state, playerIdx, move.from) < 2 &&
          threatenedAt(state, playerIdx, fromIndex)) score += 22; // 逃离被吃风险
      if (ownCountAt(state, playerIdx, move.from) === 2 &&
          move.ownStackAfter < 2) score -= 8;       // 拆掉自家叠子略亏
    }
    return score;
  }
  function aiChooseMove(state, difficulty, rng) {
    var opts = (difficulty && typeof difficulty === 'object') ? difficulty : {};
    var diff = opts.difficulty || (typeof difficulty === 'string' ? difficulty : 'medium');
    var rand = rng || opts.rng || Math.random;
    var moves = legalMoves(state);
    if (!moves.length) return null;
    if (moves.length === 1) return moves[0];
    /* easy 更随机：多数时候随机选，其余带大噪声评分 */
    if (diff === 'easy' && rand() < 0.65) {
      return moves[Math.floor(rand() * moves.length) % moves.length];
    }
    var noise = diff === 'easy' ? 60 : (diff === 'hard' ? 0.01 : 12);
    var best = null, bestScore = -Infinity;
    moves.forEach(function (move) {
      var s = scoreMove(state, move) + rand() * noise;
      move.aiScore = s;
      if (s > bestScore) { bestScore = s; best = move; }
    });
    return best;
  }

  /* ---- 快照序列化/校验（联机自愈用） ---- */
  function serializeState(state) {
    return JSON.parse(JSON.stringify(state));
  }
  function deserializeState(data) {
    if (!data || typeof data !== 'object') return null;
    var playerCount = clampPlayerCount(data.playerCount);
    if (!Array.isArray(data.players) || data.players.length !== playerCount) return null;
    var seenColors = {};
    var players = [];
    for (var i = 0; i < data.players.length; i++) {
      var p = data.players[i];
      if (!p || !Number.isInteger(p.colorIndex) || p.colorIndex < 0 || p.colorIndex > 3 ||
          seenColors[p.colorIndex] || !Array.isArray(p.pieces) || p.pieces.length !== 4) return null;
      seenColors[p.colorIndex] = true;
      var pieces = [];
      for (var j = 0; j < 4; j++) {
        if (!Number.isInteger(p.pieces[j]) || p.pieces[j] < -1 || p.pieces[j] > FINISH) return null;
        pieces.push(p.pieces[j]);
      }
      players.push({
        colorIndex: p.colorIndex, color: COLORS[p.colorIndex].id,
        name: String(p.name || COLORS[p.colorIndex].name).slice(0, 16),
        pieces: pieces,
        finished: pieces.filter(function (x) { return x >= FINISH; }).length,
        rank: null
      });
    }
    if (!Number.isInteger(data.current) || data.current < 0 || data.current >= playerCount) return null;
    if (['roll', 'move', 'over'].indexOf(data.phase) < 0) return null;
    if (data.dice != null && !isValidDice(data.dice)) return null;
    if (data.phase === 'move' && !isValidDice(data.dice)) return null;
    var rankings = Array.isArray(data.rankings) ? data.rankings : [];
    var seenRank = {};
    for (var k = 0; k < rankings.length; k++) {
      var idx = rankings[k];
      if (!Number.isInteger(idx) || idx < 0 || idx >= playerCount || seenRank[idx]) return null;
      seenRank[idx] = true;
      players[idx].rank = k + 1;
    }
    var over = !!data.over;
    return {
      version: 1, playerCount: playerCount, players: players,
      current: data.current, phase: over ? 'over' : data.phase,
      dice: over ? null : (data.dice == null ? null : data.dice),
      sixStreak: Math.max(0, Math.min(2, Math.floor(Number(data.sixStreak) || 0))),
      rankings: rankings.slice(),
      winner: rankings.length ? rankings[0] : null,
      over: over,
      rollCount: Math.max(0, Math.floor(Number(data.rollCount) || 0))
    };
  }
  function stateHash(state) {
    return JSON.stringify({
      p: state.players.map(function (p) { return p.pieces; }),
      c: state.current, ph: state.phase, d: state.dice,
      s: state.sixStreak, r: state.rankings, o: state.over
    });
  }

  var core = {
    COLORS: COLORS, COLOR_ORDER: COLOR_ORDER, TRACK: TRACK,
    HOME_COLUMNS: HOME_COLUMNS, BASE_SPOTS: BASE_SPOTS, FINISH_SPOTS: FINISH_SPOTS,
    FINISH: FINISH, HOME_START: HOME_START, TRACK_LAST: TRACK_LAST,
    FLIGHT_PROGRESS: FLIGHT_PROGRESS, FLY_TO: FLY_TO, FLIGHT_FINAL: FLIGHT_FINAL,
    createGame: createGame, legalMoves: legalMoves,
    applyRoll: applyRoll, applyMove: applyMove, aiChooseMove: aiChooseMove,
    scoreMove: scoreMove, rollDice: rollDice, isValidDice: isValidDice,
    trackIndexOf: trackIndexOf, colorOfTrackIndex: colorOfTrackIndex,
    flightCells: flightCells, pieceCoord: pieceCoord,
    isBlocked: isBlocked, opponentsAt: opponentsAt,
    serializeState: serializeState, deserializeState: deserializeState,
    stateHash: stateHash
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = core; }
  if (typeof document === 'undefined') return;
  if (typeof window !== 'undefined') window.LudoCore = core;

  /* ================= 界面与联机 ================= */
  var params = new URLSearchParams(location.search);
  var mode = params.get('mode') || 'ai';
  if (['ai', 'local', 'online'].indexOf(mode) < 0) mode = 'ai';
  var difficulty = params.get('difficulty') || 'medium';
  if (['easy', 'medium', 'hard'].indexOf(difficulty) < 0) difficulty = 'medium';
  var isHost = params.get('host') !== 'false';
  var myPlayer = mode === 'online' ? (isHost ? 0 : 1) : 0; // 联机房主红、客人黄
  var playerCount = mode === 'online' ? 2
    : clampPlayerCount(params.get('players') || 4);

  var state = createGame({ playerCount: playerCount });
  var animating = false;
  var aiTimer = null;
  var gameGen = 0; // 重开后作废旧 AI 定时器
  var onlineConnected = false;
  var onlineReady = mode !== 'online';

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function playerLabel(idx) {
    var p = state.players[idx];
    var colorName = COLORS[p.colorIndex].name;
    if (mode === 'online') return (idx === myPlayer ? '你（' : '对手（') + colorName + '）';
    if (mode === 'ai') return idx === 0 ? '你（' + colorName + '）' : 'AI（' + colorName + '）';
    return '玩家' + (idx + 1) + '（' + colorName + '）';
  }
  function isHumanTurn() {
    if (state.over) return false;
    if (mode === 'local') return true;
    return state.current === myPlayer;
  }

  /* ---------- SVG 棋盘（15×15，先渲染棋盘再联机） ---------- */
  var CELL = 40, SIZE = 600;
  var svgNS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs, parent) {
    var el = document.createElementNS(svgNS, tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(el);
    return el;
  }
  var boardSvg = null, piecesLayer = null, hintsLayer = null, pieceEls = {};

  function buildBoard() {
    var wrap = $('ludoBoard');
    wrap.innerHTML = '';
    boardSvg = svgEl('svg', {
      viewBox: '0 0 ' + SIZE + ' ' + SIZE, 'class': 'ludo-svg',
      role: 'img', 'aria-label': '飞行棋棋盘'
    }, wrap);
    var defs = svgEl('defs', {}, boardSvg);
    COLORS.forEach(function (c) {
      var grad = svgEl('radialGradient', { id: 'ludo-grad-' + c.id, cx: '35%', cy: '30%', r: '80%' }, defs);
      svgEl('stop', { offset: '0%', 'stop-color': '#ffffff', 'stop-opacity': '0.95' }, grad);
      svgEl('stop', { offset: '35%', 'stop-color': c.light }, grad);
      svgEl('stop', { offset: '100%', 'stop-color': c.main }, grad);
    });
    svgEl('rect', { x: 2, y: 2, width: SIZE - 4, height: SIZE - 4, rx: 22,
      fill: '#fff8ec', stroke: '#d8c9ae', 'stroke-width': 3 }, boardSvg);

    /* 四角基地：圆角大色块 + 内白框 + 4 个停机位 */
    COLORS.forEach(function (c, ci) {
      var bx = c.corner[1] * CELL, by = c.corner[0] * CELL;
      svgEl('rect', { x: bx + 10, y: by + 10, width: 6 * CELL - 20, height: 6 * CELL - 20,
        rx: 26, fill: c.light, stroke: c.main, 'stroke-width': 3 }, boardSvg);
      svgEl('rect', { x: bx + 34, y: by + 34, width: 6 * CELL - 68, height: 6 * CELL - 68,
        rx: 20, fill: '#ffffff', opacity: 0.82 }, boardSvg);
      BASE_SPOTS[ci].forEach(function (spot) {
        svgEl('circle', { cx: spot[0] * CELL, cy: spot[1] * CELL, r: 21,
          fill: c.pale, stroke: c.main, 'stroke-width': 2.5, 'stroke-dasharray': '5 4' }, boardSvg);
      });
      var label = svgEl('text', { x: bx + 3 * CELL, y: by + 30, 'class': 'ludo-base-label',
        fill: c.dark, 'text-anchor': 'middle' }, boardSvg);
      label.textContent = c.name + '基地';
    });

    /* 终点道（着色 + 朝中心箭头） */
    HOME_COLUMNS.forEach(function (col, ci) {
      var c = COLORS[ci];
      col.forEach(function (cell, i) {
        svgEl('rect', { x: cell[1] * CELL + 2.5, y: cell[0] * CELL + 2.5,
          width: CELL - 5, height: CELL - 5, rx: 8,
          fill: c.main, opacity: 0.55 + i * 0.1, stroke: c.dark, 'stroke-width': 1.4 }, boardSvg);
      });
      var last = col[4];
      var arrow = svgEl('text', { x: (last[1] + 0.5) * CELL, y: (last[0] + 0.5) * CELL + 6,
        'class': 'ludo-home-arrow', 'text-anchor': 'middle' }, boardSvg);
      arrow.textContent = ['›', '⌄', '‹', '⌃'][ci];
    });

    /* 十字轨道 52 格：同色格着色、起飞格标记、飞行格飞机图标 */
    TRACK.forEach(function (cell, index) {
      var ci = colorOfTrackIndex(index);
      var c = COLORS[ci];
      var isStart = COLORS.some(function (x) { return x.start === index; });
      var flightOwner = -1;
      COLORS.forEach(function (x, xi) {
        if (flightCells(xi).fromIndex === index) flightOwner = xi;
      });
      svgEl('rect', { x: cell[1] * CELL + 2.5, y: cell[0] * CELL + 2.5,
        width: CELL - 5, height: CELL - 5, rx: 8,
        fill: c.light, stroke: c.main,
        'stroke-width': (isStart || flightOwner >= 0) ? 2.6 : 1.4 }, boardSvg);
      if (isStart) {
        var t = svgEl('text', { x: cell[1] * CELL + 9, y: cell[0] * CELL + 14,
          'class': 'ludo-cell-tag', fill: c.dark }, boardSvg);
        t.textContent = '起';
      }
      if (flightOwner >= 0) {
        var ft = svgEl('text', { x: (cell[1] + 0.5) * CELL, y: (cell[0] + 0.5) * CELL + 7,
          'class': 'ludo-flight-icon', fill: COLORS[flightOwner].dark, 'text-anchor': 'middle' }, boardSvg);
        ft.textContent = '✈';
      }
    });

    /* 虚线飞行航线：飞行点 → 对角区域落点 */
    COLORS.forEach(function (c, ci) {
      var f = flightCells(ci);
      var from = TRACK[f.fromIndex], to = TRACK[f.toIndex];
      svgEl('line', {
        x1: (from[1] + 0.5) * CELL, y1: (from[0] + 0.5) * CELL,
        x2: (to[1] + 0.5) * CELL, y2: (to[0] + 0.5) * CELL,
        stroke: c.dark, 'stroke-width': 3, 'stroke-dasharray': '8 7',
        'stroke-linecap': 'round', opacity: 0.75, 'class': 'ludo-flight-line'
      }, boardSvg);
      svgEl('circle', { cx: (to[1] + 0.5) * CELL, cy: (to[0] + 0.5) * CELL, r: 6,
        fill: 'none', stroke: c.dark, 'stroke-width': 2.5, 'stroke-dasharray': '3 3' }, boardSvg);
    });

    /* 中心终点：四色三角（左红 上蓝 右黄 下绿） */
    var cx0 = 6 * CELL, cy0 = 6 * CELL, cx1 = 9 * CELL, cy1 = 9 * CELL, mx = 7.5 * CELL, my = 7.5 * CELL;
    var tris = [
      [cx0 + ',' + cy0, cx0 + ',' + cy1, mx + ',' + my],   // 红 左
      [cx0 + ',' + cy0, cx1 + ',' + cy0, mx + ',' + my],   // 蓝 上
      [cx1 + ',' + cy0, cx1 + ',' + cy1, mx + ',' + my],   // 黄 右
      [cx0 + ',' + cy1, cx1 + ',' + cy1, mx + ',' + my]    // 绿 下
    ];
    tris.forEach(function (pts, ci) {
      svgEl('polygon', { points: pts.join(' '), fill: COLORS[ci].main, opacity: 0.88,
        stroke: '#fff8ec', 'stroke-width': 2 }, boardSvg);
    });
    svgEl('circle', { cx: mx, cy: my, r: 25, fill: '#ffffff', stroke: '#d8c9ae', 'stroke-width': 2.5 }, boardSvg);
    var centerText = svgEl('text', { x: mx, y: my + 6, 'class': 'ludo-center-label', 'text-anchor': 'middle' }, boardSvg);
    centerText.textContent = '终点';

    hintsLayer = svgEl('g', { 'class': 'ludo-hints' }, boardSvg);
    piecesLayer = svgEl('g', { 'class': 'ludo-pieces' }, boardSvg);
    buildPieces();
  }

  function buildPieces() {
    piecesLayer.innerHTML = '';
    pieceEls = {};
    state.players.forEach(function (p, pi) {
      var c = COLORS[p.colorIndex];
      p.pieces.forEach(function (_, piece) {
        var g = svgEl('g', { 'class': 'ludo-piece', 'data-player': pi, 'data-piece': piece }, piecesLayer);
        svgEl('ellipse', { cx: 2.5, cy: 5, rx: 14, ry: 10, fill: 'rgba(60,40,20,0.28)' }, g);
        var body = svgEl('circle', { cx: 0, cy: 0, r: 16, fill: 'url(#ludo-grad-' + c.id + ')',
          stroke: c.dark, 'stroke-width': 2.6, 'class': 'ludo-piece-body' }, g);
        svgEl('circle', { cx: -5, cy: -6, r: 5.5, fill: 'rgba(255,255,255,0.75)' }, g);
        var icon = svgEl('text', { x: 0, y: 5.5, 'class': 'ludo-piece-icon',
          fill: c.id === 'yellow' ? '#6b4e00' : '#ffffff', 'text-anchor': 'middle' }, g);
        icon.textContent = '✈';
        var title = svgEl('title', {}, g);
        title.textContent = c.name + '飞机' + (piece + 1);
        g.addEventListener('click', function () { onPieceClick(pi, piece); });
        /* 首次定位不做过渡，避免棋子从左上角飞入 */
        g.style.transition = 'none';
        requestAnimationFrame(function () {
          requestAnimationFrame(function () { g.style.transition = ''; });
        });
        pieceEls[pi + '-' + piece] = { g: g, body: body };
      });
    });
  }

  var STACK_OFFSETS = [[0,0],[-0.17,-0.17],[0.17,-0.17],[-0.17,0.17],[0.17,0.17],
    [0,-0.2],[0,0.2],[-0.2,0],[0.2,0]];
  function renderPieces(movable) {
    var groups = {};
    state.players.forEach(function (p, pi) {
      p.pieces.forEach(function (progress, piece) {
        var coord = pieceCoord(p.colorIndex, progress, piece);
        var key = coord.x.toFixed(2) + ',' + coord.y.toFixed(2);
        (groups[key] = groups[key] || []).push({ pi: pi, piece: piece, coord: coord });
      });
    });
    Object.keys(groups).forEach(function (key) {
      var group = groups[key];
      group.forEach(function (item, i) {
        var entry = pieceEls[item.pi + '-' + item.piece];
        if (!entry) return;
        var off = group.length > 1 ? STACK_OFFSETS[i % STACK_OFFSETS.length] : [0, 0];
        var scale = group.length > 1 ? 0.78 : 1;
        var x = (item.coord.x + off[0]) * CELL;
        var y = (item.coord.y + off[1]) * CELL;
        entry.g.setAttribute('transform', 'translate(' + x + ',' + y + ') scale(' + scale + ')');
        entry.g.classList.toggle('movable', !!movable[item.pi + '-' + item.piece]);
        entry.g.classList.toggle('dimmed', state.phase === 'move' && isHumanTurn() &&
          item.pi === state.current && !movable[item.pi + '-' + item.piece]);
      });
    });
    /* 可移动棋子的落点提示圈 */
    hintsLayer.innerHTML = '';
    if (state.phase === 'move' && isHumanTurn()) {
      legalMoves(state).forEach(function (move) {
        var p = state.players[move.player];
        var coord = pieceCoord(p.colorIndex, move.to, move.piece);
        svgEl('circle', { cx: coord.x * CELL, cy: coord.y * CELL, r: 18,
          'class': 'ludo-hint-ring' }, hintsLayer);
      });
    }
  }

  /* ---------- 侧栏：玩家卡片 / 骰子 / 战报 / 状态 ---------- */
  var PIP_MAP = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8],
                  5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  function renderDice(value) {
    var face = $('diceFace');
    face.innerHTML = '';
    face.setAttribute('aria-label', value ? '骰子 ' + value + ' 点' : '骰子');
    var pips = PIP_MAP[value] || [];
    for (var i = 0; i < 9; i++) {
      var span = document.createElement('span');
      span.className = 'ludo-pip' + (pips.indexOf(i) >= 0 ? ' on' : '');
      face.appendChild(span);
    }
  }
  function renderCards() {
    var wrap = $('playerCards');
    wrap.innerHTML = '';
    state.players.forEach(function (p, pi) {
      var c = COLORS[p.colorIndex];
      var inBase = p.pieces.filter(function (x) { return x < 0; }).length;
      var card = document.createElement('div');
      card.className = 'ludo-player-card' +
        (!state.over && state.current === pi ? ' active' : '') +
        (p.rank != null ? ' ranked' : '');
      card.style.borderColor = (!state.over && state.current === pi) ? c.main : '';
      card.innerHTML =
        '<span class="ludo-player-dot" style="background:' + c.main + '"></span>' +
        '<span class="ludo-player-main"><b>' + esc(playerLabel(pi)) + '</b>' +
        '<small>已完成 ' + p.finished + '/4 · 基地 ' + inBase + ' 架</small></span>' +
        (p.rank != null ? '<span class="ludo-rank-badge">第 ' + p.rank + ' 名</span>'
          : (!state.over && state.current === pi ? '<span class="ludo-turn-badge">回合中</span>' : ''));
      wrap.appendChild(card);
    });
  }
  function addLog(text, colorIndex) {
    var list = $('moveList');
    var row = document.createElement('div');
    row.className = 'ludo-log-row';
    if (colorIndex != null) {
      var dot = document.createElement('span');
      dot.className = 'ludo-log-dot';
      dot.style.background = COLORS[colorIndex].main;
      row.appendChild(dot);
    }
    var span = document.createElement('span');
    span.textContent = text;
    row.appendChild(span);
    list.appendChild(row);
    list.scrollTop = list.scrollHeight;
  }
  function describeMove(playerIdx, move) {
    var name = playerLabel(playerIdx);
    var text;
    if (move.kind === 'takeoff') text = name + '飞机' + (move.piece + 1) + '起飞！';
    else if (move.finishesPiece) text = name + '飞机' + (move.piece + 1) + '到达终点 🎉';
    else if (move.flew) text = name + '飞机' + (move.piece + 1) + '沿虚线飞到对角区域，再跳 4 格 ✈';
    else if (move.jumped) text = name + '飞机' + (move.piece + 1) + '落在同色格，跳 4 格';
    else if (move.bounced) text = name + '飞机' + (move.piece + 1) + '步数超过终点，反弹退回';
    else if (move.entersHome) text = name + '飞机' + (move.piece + 1) + '进入终点道';
    else text = name + '飞机' + (move.piece + 1) + '前进 ' + move.dice + ' 格';
    if (move.captures.length) {
      var names = move.captures.map(function (cap) {
        return playerLabel(cap.player) + '飞机' + (cap.piece + 1);
      });
      text += '，吃掉' + names.join('、') + '，送回基地！';
    }
    return text;
  }
  function logEvents(events) {
    (events || []).forEach(function (ev) {
      var ci = ev.player != null ? state.players[ev.player].colorIndex : null;
      if (ev.type === 'roll') addLog(playerLabel(ev.player) + '掷出 ' + ev.dice + ' 点' +
        (ev.dice === 6 ? '（掷 6 再掷一次）' : ''), ci);
      else if (ev.type === 'move') addLog(describeMove(ev.player, ev.move), ci);
      else if (ev.type === 'no-move') addLog(playerLabel(ev.player) + '无子可走' +
        (ev.dice === 6 ? '，再掷一次' : '，跳过回合'), ci);
      else if (ev.type === 'triple-six') addLog(playerLabel(ev.player) + '连续三次掷 6！' +
        (ev.penalty ? '最靠前的飞机' + (ev.penalty.piece + 1) + '被送回基地，回合结束'
                    : '无子可送回，回合结束'), ci);
      else if (ev.type === 'rank') addLog(playerLabel(ev.player) + '全部到达终点，获得第 ' +
        ev.rank + ' 名' + (ev.auto ? '（自动排名）' : ''), ci);
    });
  }
  function renderAll() {
    var movable = {};
    if (state.phase === 'move' && isHumanTurn()) {
      legalMoves(state).forEach(function (m) { movable[m.player + '-' + m.piece] = true; });
    }
    renderPieces(movable);
    renderCards();
    var currentColor = COLORS[state.players[state.current].colorIndex];
    $('turnDot').style.background = currentColor.main;
    var status, hint;
    if (state.over) {
      status = '对局结束 · ' + playerLabel(state.winner) + '获胜';
      hint = '查看结算，或重新开始一局';
    } else if (mode === 'online' && !onlineReady) {
      status = '联机连接中…你执' + COLORS[state.players[myPlayer].colorIndex].short;
      hint = '棋盘已就绪，连接成功后房主（红方）先行';
    } else if (state.phase === 'roll') {
      status = playerLabel(state.current) + '回合';
      hint = isHumanTurn() ? '点「掷骰子」开始' + (state.sixStreak ? '（已连掷 ' + state.sixStreak + ' 次 6）' : '')
        : (mode === 'ai' ? 'AI 思考中…' : '等待对手掷骰…');
    } else {
      status = playerLabel(state.current) + '掷出 ' + state.dice + ' 点';
      hint = isHumanTurn() ? '点选高亮脉冲的飞机走子' : '等待对方走子…';
    }
    $('statusText').textContent = status;
    $('turnHint').textContent = hint;
    var rollBtn = $('btnRoll');
    rollBtn.disabled = animating || state.over || state.phase !== 'roll' ||
      !isHumanTurn() || (mode === 'online' && !onlineConnected);
    rollBtn.textContent = state.phase === 'move' ? '已掷 ' + state.dice + ' 点' : '🎲 掷骰子';
  }

  function showGameOver() {
    var lines = state.rankings.map(function (idx, i) {
      var c = COLORS[state.players[idx].colorIndex];
      return '<div class="ludo-ranking-row"><span class="ludo-player-dot" style="background:' +
        c.main + '"></span>第 ' + (i + 1) + ' 名 · ' + esc(playerLabel(idx)) + '</div>';
    });
    $('gameOverTitle').textContent = '🏆 ' + playerLabel(state.winner) + '获胜！';
    $('gameOverReason').textContent = '共掷骰 ' + state.rollCount + ' 次，最终排名：';
    $('rankingList').innerHTML = lines.join('');
    $('gameOverModal').classList.add('show');
  }
  function afterAction() {
    renderAll();
    if (state.over) { showGameOver(); return; }
    scheduleAi();
  }

  /* ---------- 掷骰动画与走子流程 ---------- */
  function animateDice(finalValue, done) {
    animating = true;
    renderAll();
    var face = $('diceFace');
    face.classList.add('rolling');
    var ticks = 0;
    var timer = setInterval(function () {
      renderDice(rollDice());
      ticks++;
      if (ticks >= 9) {
        clearInterval(timer);
        face.classList.remove('rolling');
        renderDice(finalValue);
        animating = false;
        done();
      }
    }, 55);
  }
  function doRoll(diceValue, fromRemote) {
    var result = applyRoll(state, diceValue);
    if (!result.ok) { renderAll(); return result; }
    renderDice(result.dice);
    logEvents(result.events);
    if (mode === 'online' && !fromRemote) sendAction({ action: 'roll', dice: result.dice });
    afterAction();
    return result;
  }
  function doMove(piece, fromRemote) {
    var result = applyMove(state, piece);
    if (!result.ok) { renderAll(); return result; }
    logEvents(result.events);
    if (mode === 'online' && !fromRemote) sendAction({ action: 'move', piece: piece });
    afterAction();
    return result;
  }
  function onPieceClick(playerIdx, piece) {
    if (animating || state.phase !== 'move' || !isHumanTurn()) return;
    if (playerIdx !== state.current) return;
    doMove(piece, false);
  }
  $('btnRoll').addEventListener('click', function () {
    if (animating || state.phase !== 'roll' || !isHumanTurn()) return;
    if (mode === 'online' && !onlineConnected) return;
    var dice = rollDice();
    animateDice(dice, function () { doRoll(dice, false); });
  });

  function scheduleAi() {
    if (mode !== 'ai' || state.over || state.current === 0 || animating) return;
    var gen = gameGen;
    clearTimeout(aiTimer);
    aiTimer = setTimeout(function () {
      if (gen !== gameGen || state.over || state.current === 0) return;
      if (state.phase === 'roll') {
        var dice = rollDice();
        animateDice(dice, function () {
          if (gen !== gameGen) return;
          doRoll(dice, false); // afterAction 会再次 scheduleAi 处理走子/下一家
        });
      } else if (state.phase === 'move') {
        var move = aiChooseMove(state, difficulty);
        if (move) doMove(move.piece, false);
        else renderAll();
      }
    }, state.phase === 'move' ? 620 : 700);
  }

  /* ---------- 重新开始 / 设置 ---------- */
  function resetGame(fromRemote) {
    gameGen++;
    clearTimeout(aiTimer);
    animating = false;
    if (mode !== 'online') {
      playerCount = clampPlayerCount($('countSelect').value);
      difficulty = $('difficultySelect').value;
    }
    state = createGame({ playerCount: playerCount });
    buildPieces();
    $('moveList').innerHTML = '';
    $('gameOverModal').classList.remove('show');
    renderDice(6);
    addLog('新对局开始：' + state.players.map(function (_, i) { return playerLabel(i); }).join('、') +
      '，红方先行。掷 6 起飞！');
    if (mode === 'online' && !fromRemote) sendAction({ action: 'restart' });
    afterAction();
  }
  $('btnReset').addEventListener('click', function () { resetGame(false); });
  $('btnRematch').addEventListener('click', function () { resetGame(false); });
  $('btnCloseGameOver').addEventListener('click', function () {
    $('gameOverModal').classList.remove('show');
  });
  $('btnRules').addEventListener('click', function () { $('rulesModal').classList.add('show'); });
  $('btnCloseRules').addEventListener('click', function () { $('rulesModal').classList.remove('show'); });
  $('rulesModal').addEventListener('click', function (e) {
    if (e.target === $('rulesModal')) $('rulesModal').classList.remove('show');
  });

  /* ---------- 联机：seq+ack 重发 + 快照自愈（参考象棋模式简化） ----------
     动作消息 {type:'ludo-action', seq, action:'roll'|'move'|'restart', dice/piece}
     掷骰点数由掷骰方生成并同步，对方按同一点数应用（与站内其他联机一致的信任模型）。 */
  var peer = null, conn = null, connPeerId = null;
  var outbox = [], pendingAck = null, mySeq = 0, expectedSeq = 1;
  var syncPending = false, reconnectTimer = null, onlineRetryCount = 0;
  function sendOnline(msg) {
    if (conn && conn.open) { try { conn.send(msg); return; } catch (e) { /* 入队补发 */ } }
    outbox.push(msg);
  }
  function flushOutbox() {
    if (!conn || !conn.open) return;
    var q = outbox; outbox = [];
    q.forEach(function (m) { try { conn.send(m); } catch (e) { outbox.push(m); } });
  }
  function sendSnapshot(force) {
    sendOnline({ type: 'ludo-snapshot', force: !!force, state: serializeState(state),
      senderSeq: mySeq, receivedSeq: expectedSeq - 1 });
  }
  function requestSync() { syncPending = true; sendOnline({ type: 'ludo-sync-request' }); }
  function sendAction(payload) {
    mySeq++;
    var msg = Object.assign({ type: 'ludo-action', seq: mySeq }, payload);
    pendingAck = { seq: mySeq, msg: msg, retries: 0, timer: null };
    sendOnline(msg);
    scheduleAckRetry();
  }
  function scheduleAckRetry() {
    if (!pendingAck) return;
    var delays = [1500, 2500, 4000, 6000, 8000, 10000];
    pendingAck.timer = setTimeout(function () {
      if (!pendingAck) return;
      pendingAck.retries++;
      if (pendingAck.retries > 8) { sendSnapshot(true); pendingAck.retries = 0; }
      else sendOnline(pendingAck.msg);
      scheduleAckRetry();
    }, delays[Math.min(pendingAck.retries, delays.length - 1)]);
  }
  function clearPendingAck() {
    if (pendingAck && pendingAck.timer) clearTimeout(pendingAck.timer);
    pendingAck = null;
  }
  function onOnlineData(data) {
    if (!data || typeof data.type !== 'string') return;
    if (data.type === 'ludo-sync-request') { sendSnapshot(true); return; }
    if (data.type === 'ludo-snapshot') {
      var localVersion = mySeq + expectedSeq - 1;
      var snapVersion = (data.senderSeq || 0) + (data.receivedSeq || 0);
      if (!data.force && !syncPending && snapVersion < localVersion) return;
      var restored = deserializeState(data.state);
      if (restored && restored.playerCount === 2) {
        gameGen++;
        state = restored;
        buildPieces();
        expectedSeq = (data.senderSeq || 0) + 1;
        mySeq = data.receivedSeq || 0;
        clearPendingAck();
        syncPending = false;
        if (state.dice) renderDice(state.dice);
        addLog('已与对方同步对局状态');
        sendOnline({ type: 'ludo-snapshot-ack', hash: stateHash(state) });
        afterAction();
      }
      return;
    }
    if (data.type === 'ludo-snapshot-ack') {
      if (data.hash && data.hash !== stateHash(state)) sendSnapshot(true);
      return;
    }
    if (data.type === 'ludo-ack') {
      if (pendingAck && data.seq === pendingAck.seq) {
        clearPendingAck();
        if (data.hash && data.hash !== stateHash(state)) sendSnapshot(true);
      }
      return;
    }
    if (data.type === 'ludo-action') {
      if (typeof data.seq === 'number' && data.seq < expectedSeq) {
        sendOnline({ type: 'ludo-ack', seq: data.seq, hash: stateHash(state) });
        return;
      }
      if (data.seq !== expectedSeq) { requestSync(); return; }
      var opponent = 1 - myPlayer;
      var result = null;
      if (data.action === 'restart') {
        resetGame(true);
        result = { ok: true };
      } else if (state.current !== opponent || state.over) {
        requestSync(); return;
      } else if (data.action === 'roll' && state.phase === 'roll' && isValidDice(data.dice)) {
        /* 远程掷骰立即应用（保证 ack 哈希与对方一致），骰子面只做滚动动画 */
        result = doRoll(data.dice, true);
        var face = $('diceFace');
        face.classList.add('rolling');
        setTimeout(function () { face.classList.remove('rolling'); }, 450);
      } else if (data.action === 'move' && state.phase === 'move' &&
                 Number.isInteger(data.piece)) {
        result = doMove(data.piece, true);
      }
      if (!result || !result.ok) { requestSync(); return; }
      expectedSeq++;
      sendOnline({ type: 'ludo-ack', seq: data.seq, hash: stateHash(state) });
    }
  }
  function setupConnection() {
    if (!conn) return;
    var thisConn = conn;
    function onOpen() {
      if (conn !== thisConn) return;
      onlineConnected = true;
      onlineReady = true;
      flushOutbox();
      addLog('联机已连接，你执' + COLORS[state.players[myPlayer].colorIndex].name +
        (isHost ? '，先行掷骰' : '，等待房主先行'));
      renderAll();
      if (state.rollCount > 0) {
        requestSync();
        if (pendingAck) sendOnline(pendingAck.msg);
      }
    }
    if (conn.open) onOpen(); else conn.on('open', onOpen);
    conn.on('data', onOnlineData);
    conn.on('close', function () {
      onlineConnected = false;
      $('statusText').textContent = '连接中断，正在重连…（棋盘保留）';
      if (!isHost && peer && !peer.destroyed && connPeerId) {
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(function () {
          if (onlineConnected || !peer || peer.destroyed) return;
          conn = peer.connect(connPeerId, { reliable: true });
          setupConnection();
        }, 1500);
      }
    });
  }
  function initOnline() {
    var myId = sessionStorage.getItem('peerId');
    connPeerId = sessionStorage.getItem('connPeerId');
    if (!myId || !connPeerId) {
      $('statusText').textContent = '联机信息丢失，请返回大厅重新创建房间（棋盘可查看）';
      $('turnHint').textContent = '从大厅点飞行棋「联机」创建/加入房间进入';
      return;
    }
    if (typeof Peer === 'undefined') {
      $('statusText').textContent = '联机组件未加载（网络问题），棋盘已显示，请刷新重试联机';
      return;
    }
    peer = new Peer(myId, {});
    if (isHost) {
      peer.on('connection', function (connection) { conn = connection; setupConnection(); });
    }
    peer.on('open', function () {
      if (!isHost && !onlineConnected) {
        conn = peer.connect(connPeerId, { reliable: true });
        setupConnection();
      }
    });
    peer.on('disconnected', function () { if (peer && !peer.destroyed) peer.reconnect(); });
    peer.on('error', function (err) {
      console.error('Peer error:', err);
      if (err.type === 'unavailable-id' && !onlineConnected && onlineRetryCount < 10) {
        onlineRetryCount++;
        $('statusText').textContent = '正在连接…（第 ' + onlineRetryCount + ' 次）';
        var oldPeer = peer;
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(function () {
          try { oldPeer.destroy(); } catch (e) { /* ignore */ }
          if (!onlineConnected) initOnline();
        }, 1500);
        return;
      }
      if (err.type === 'peer-unavailable' && !isHost && !onlineConnected) {
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(function () {
          if (onlineConnected || !peer || peer.destroyed) return;
          conn = peer.connect(connPeerId, { reliable: true });
          setupConnection();
        }, 2000);
      }
    });
  }

  /* ---------- 初始化：先渲染棋盘，再初始化联机 ---------- */
  $('countSelect').value = String(playerCount);
  $('difficultySelect').value = difficulty;
  if (mode === 'online') {
    $('countSelect').disabled = true;
    $('difficultySelect').disabled = true;
    $('setupNote').textContent = '联机为双人对战：房主红方先行，客人黄方（对角）。' +
      '4 人联机需改房间广播/开始协议，本次不做；本地多人/人机支持 4 人。';
    $('modeLabel').textContent = '飞行棋 · 联机双人';
  } else if (mode === 'ai') {
    $('modeLabel').textContent = '飞行棋 · 人机对战';
    $('setupNote').textContent = '你执红方先行，其余为 AI。改人数/难度后点「重新开始」生效。';
  } else {
    $('difficultySelect').disabled = true;
    $('modeLabel').textContent = '飞行棋 · 本地多人';
    $('setupNote').textContent = '同一设备轮流掷骰走子。改人数后点「重新开始」生效。';
  }
  buildBoard();
  renderDice(6);
  addLog('对局开始：' + state.players.map(function (_, i) { return playerLabel(i); }).join('、') +
    '，红方先行。掷 6 起飞！');
  renderAll();
  if (mode === 'online') {
    try { initOnline(); } catch (e) {
      console.error('initOnline failed:', e);
      $('statusText').textContent = '联机初始化失败，棋盘已显示，请刷新重试';
    }
  }
})();
