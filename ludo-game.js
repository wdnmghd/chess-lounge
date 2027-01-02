/* ===== Chess Lounge — 飞行棋 (Ludo) v20261231k =====
 *
 * 规则（常用版，本站判法，规则弹窗同步说明）：
 * - 2-4 人，每人 4 子；切角方形环轨道 52 格、四角方形基地、起飞格、
 *   同色格、捷径飞行点、终点道（每色 5 格）、终点中心。
 * - 颜色顺时针为黄（左上）→蓝（右上）→红（右下）→绿（左下），
 *   黄与红对角、蓝与绿对角。2 人局用黄/红，3 人局黄/蓝/红，4 人全上。
 * - 棋盘按参考图：白底黑描边、矩形格一格一格四色循环实心+白圆点、
 *   切角三角格、双色分割格、白色 chevron 捷径带、起点标记。
 * - 掷 6 才能起飞（基地→起飞格），掷 6 再掷一次；连续三次掷 6：
 *   自动把自己最靠前的一枚未完成棋子送回基地（无子可送则仅结束回合），
 *   本回合结束、不再掷。
 * - 落在同色格跳到下一个同色格（+4，只跳一次不连锁；轨道最后一个
 *   同色格——进度 48——不跳，下一步拐进终点道）。
 * - 捷径飞行点：每色一个（进度 16 的同色格，棋盘画 ✈ 与白色箭头带）。
 *   直接落在飞行点时沿捷径带飞到对角区域（+12，进度 28）再跳 4 格（进度 32）；
 *   飞行格本身是同色格，只按飞行处理、不额外再跳；跳格落到飞行点
 *   不连锁触发飞行；飞完落点是同色格也不再跳。
 * - 吃子只看最终落点：落在对手棋子格，对手该格全部棋子回基地
 *   （起飞落到起飞格同样吃子）。对方两枚以上叠子为阻塞格，不能
 *   落子（可以越过）；跳格/飞行落点被阻塞时该奖励取消、停在掷骰
 *   落点。己方棋子可叠放，叠子不整叠移动。
 * - 终点道顺序前进；刚好步数进终点，超过则从终点反弹退回多余步数。
 * - 4 子全进终点按完成顺序排名，其余继续决出名次；2 人局直接结束。
 * - 联机为 2 人（房主黄方先行、客人红方对角）：房间保持双人上限，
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

  /* 颜色按棋盘顺时针：黄(左上) 蓝(右上) 红(右下) 绿(左下)，与参考图一致。
     终点道错位一侧：黄左、蓝上、红右、绿下；中心三角同色对应。 */
  var COLORS = [
    { id: 'yellow', name: '黄方', short: '黄', main: '#f2b705', dark: '#8a6500', light: '#ffe3a1', pale: '#fff8e6', start: 0,  base: [15, 15] },
    { id: 'blue',   name: '蓝方', short: '蓝', main: '#2477e0', dark: '#174f96', light: '#bfd6ff', pale: '#eef4ff', start: 13, base: [755, 15] },
    { id: 'red',    name: '红方', short: '红', main: '#e53935', dark: '#9c1f1c', light: '#ffc9c9', pale: '#fff3f3', start: 26, base: [755, 755] },
    { id: 'green',  name: '绿方', short: '绿', main: '#2eab4f', dark: '#1d7a38', light: '#bde8c8', pale: '#effaf1', start: 39, base: [15, 755] }
  ];
  /* 人数 → 参赛颜色（COLORS 下标）：2 人黄红对角 */
  var COLOR_ORDER = { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };

  /* ===== 棋盘几何（1000×1000，白底黑描边，一格一格） =====
     公共轨道是单格宽的切角方形环：4 条直边各 5 格 + 4 条切角斜边各 8 格
     = 52 格。位置序 pos 从上边左端顺时针数；逻辑下标 = (pos + 9) % 52，
     这样四色起飞格（黄 pos43 左边上端、蓝 pos4 上边右端、红 pos17 右边
     下端、绿 pos30 下边左端）正好间隔 13 格，且进度 50 的拐弯格落在各色
     终点道口（黄左中、蓝上中、红右中、绿下中），进度 16 的飞行点与
     进度 32 的落点正好由四条白色 chevron 捷径带相连。 */
  var BOARD_SIZE = 1000;
  var RING_VERTICES = [[398,138],[602,138],[862,398],[862,602],
                       [602,862],[398,862],[138,602],[138,398]];
  var RING_OUTER = [[386,110],[614,110],[890,386],[890,614],
                    [614,890],[386,890],[110,614],[110,386]];
  var RING_INNER = [[410,166],[590,166],[834,410],[834,590],
                    [590,834],[410,834],[166,590],[166,410]];
  var SEGMENT_CELLS = [5, 8, 5, 8, 5, 8, 5, 8];
  var RING_HALF = 28; // 轨道格半宽

  function buildTrack() {
    /* 每格为沿轨道方向的矩形（直边格横/竖、切角格斜置），一格一格分明；
       顶点处相邻两格之间的三角空隙由渲染层补双色三角格。 */
    var byPos = [];
    var pos = 0;
    for (var seg = 0; seg < 8; seg++) {
      var a = RING_VERTICES[seg], b = RING_VERTICES[(seg + 1) % 8];
      var n = SEGMENT_CELLS[seg];
      var dx = b[0] - a[0], dy = b[1] - a[1];
      var len = Math.hypot(dx, dy);
      var ux = dx / len, uy = dy / len;      // 行进方向
      var nx = -uy, ny = ux;                 // 左侧法线（朝外）
      var cellLen = len / n;
      for (var i = 0; i < n; i++, pos++) {
        var cx = a[0] + dx * (i + 0.5) / n;
        var cy = a[1] + dy * (i + 0.5) / n;
        var hx = ux * cellLen / 2, hy = uy * cellLen / 2;
        var wx = nx * RING_HALF, wy = ny * RING_HALF;
        byPos.push({
          pos: pos,
          index: (pos + 9) % 52,
          x: cx, y: cy,
          polygon: [
            [cx - hx + wx, cy - hy + wy], // 外缘-前
            [cx + hx + wx, cy + hy + wy], // 外缘-后
            [cx + hx - wx, cy + hy - wy], // 内缘-后
            [cx - hx - wx, cy - hy - wy]  // 内缘-前
          ]
        });
      }
    }
    var byIndex = [];
    byPos.forEach(function (cell) { byIndex[cell.index] = cell; });
    return { byPos: byPos, byIndex: byIndex };
  }
  var TRACK_BUILD = buildTrack();
  var TRACK = TRACK_BUILD.byIndex;      // 按逻辑下标（0/13/26/39 为起飞格）
  var TRACK_POS = TRACK_BUILD.byPos;    // 按顺时针位置序

  /* 终点道（每色 5 格，进度 51-55，由外向中心）：黄左 蓝上 红右 绿下 */
  var HOME_COLUMNS = [
    [[192,500],[246,500],[300,500],[354,500],[408,500]], // 黄：左道 →
    [[500,192],[500,246],[500,300],[500,354],[500,408]], // 蓝：上道 ↓
    [[808,500],[754,500],[700,500],[646,500],[592,500]], // 红：右道 ←
    [[500,808],[500,754],[500,700],[500,646],[500,592]]  // 绿：下道 ↑
  ];

  /* 基地停机位中心（方形基地 230×230 内 4 个大白圆 2×2） */
  var BASE_SPOTS = COLORS.map(function (c) {
    var bx = c.base[0], by = c.base[1];
    return [[bx+65,by+65],[bx+165,by+65],[bx+65,by+165],[bx+165,by+165]];
  });
  /* 终点中心停放位（中心方块四三角内各 4 个小位）：黄左 蓝上 红右 绿下 */
  var FINISH_SPOTS = [
    [[468,487],[468,513],[488,487],[488,513]], // 黄 左三角
    [[487,468],[513,468],[487,488],[513,488]], // 蓝 上三角
    [[532,487],[532,513],[512,487],[512,513]], // 红 右三角
    [[487,532],[513,532],[487,512],[513,512]]  // 绿 下三角
  ];

  var FINISH = 56;          // 完成进度
  var HOME_START = 51;      // 终点道第一格进度
  var TRACK_LAST = 50;      // 轨道最后一格进度（拐进终点道前）
  var FLIGHT_PROGRESS = 16; // 捷径飞行点进度（同色格）
  var FLY_TO = 28;          // 沿捷径带飞到的进度（+12，对角区域）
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
  /* 棋子坐标：{x, y} 为棋盘单位（0-1000），与逻辑格一一对应 */
  function pieceCoord(colorIndex, progress, pieceIndex) {
    var spot;
    if (progress < 0) {
      spot = BASE_SPOTS[colorIndex][pieceIndex || 0];
    } else if (progress >= FINISH) {
      spot = FINISH_SPOTS[colorIndex][pieceIndex || 0];
    } else if (progress >= HOME_START) {
      spot = HOME_COLUMNS[colorIndex][progress - HOME_START];
    } else {
      var cell = TRACK[trackIndexOf(colorIndex, progress)];
      spot = [cell.x, cell.y];
    }
    return { x: spot[0], y: spot[1], col: spot[0], row: spot[1] };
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
      current: 0,            // 黄方先行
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
          /* 捷径飞行：飞到对角区域再跳 4 格；落点被阻塞则奖励取消 */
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
    COLORS: COLORS, COLOR_ORDER: COLOR_ORDER, TRACK: TRACK, TRACK_POS: TRACK_POS,
    BOARD_SIZE: BOARD_SIZE, RING_OUTER: RING_OUTER, RING_INNER: RING_INNER,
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
  var myPlayer = mode === 'online' ? (isHost ? 0 : 1) : 0; // 联机房主黄、客人红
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

  /* ---------- SVG 棋盘（1000×1000，先渲染棋盘再联机） ---------- */
  var SIZE = BOARD_SIZE;
  var svgNS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs, parent) {
    var el = document.createElementNS(svgNS, tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(el);
    return el;
  }
  var boardSvg = null, piecesLayer = null, hintsLayer = null, pieceEls = {};

  function pointsAttr(pts) {
    return pts.map(function (pt) {
      return Math.round(pt[0] * 10) / 10 + ',' + Math.round(pt[1] * 10) / 10;
    }).join(' ');
  }
  function chevron(cx, cy, dir, color, parent) {
    /* dir: 0 右 1 下 2 左 3 上；三个一组指示捷径飞行方向 */
    var pts = [[-11,-15],[9,0],[-11,15]].map(function (pt) {
      var x = pt[0], y = pt[1], rx, ry;
      if (dir === 0) { rx = x; ry = y; }
      else if (dir === 1) { rx = -y; ry = x; }
      else if (dir === 2) { rx = -x; ry = -y; }
      else { rx = y; ry = -x; }
      return [cx + rx, cy + ry];
    });
    svgEl('polyline', { points: pointsAttr(pts), fill: 'none', stroke: color,
      'stroke-width': 9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, parent);
  }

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

    /* 白底方形棋盘，细黑描边 */
    svgEl('rect', { x: 4, y: 4, width: SIZE - 8, height: SIZE - 8, rx: 16,
      fill: '#ffffff', stroke: '#111111', 'stroke-width': 4 }, boardSvg);

    /* 四条白色捷径带（横穿留白区，chevron 指示顺时针飞行方向）：
       上绿向右、右黄向下、下蓝向左、左红向上；带端压在飞行点/落点格下 */
    var bands = [
      { x: 219, y: 299, w: 562, h: 36, dir: 0, color: COLORS[3].main,
        chevrons: [[360,317],[430,317],[600,317]] },   // 上：绿 →
      { x: 665, y: 219, w: 36, h: 562, dir: 1, color: COLORS[0].main,
        chevrons: [[683,360],[683,430],[683,600]] },   // 右：黄 ↓
      { x: 219, y: 665, w: 562, h: 36, dir: 2, color: COLORS[1].main,
        chevrons: [[640,683],[570,683],[400,683]] },   // 下：蓝 ←
      { x: 299, y: 219, w: 36, h: 562, dir: 3, color: COLORS[2].main,
        chevrons: [[317,640],[317,570],[317,400]] }    // 左：红 ↑
    ];
    bands.forEach(function (band) {
      svgEl('rect', { x: band.x, y: band.y, width: band.w, height: band.h,
        fill: '#ffffff', stroke: '#9a9a9a', 'stroke-width': 2 }, boardSvg);
    });

    /* 四角大方形基地：实心色块 + 4 个大白圆停机位 */
    COLORS.forEach(function (c, ci) {
      svgEl('rect', { x: c.base[0], y: c.base[1], width: 230, height: 230,
        fill: c.main, stroke: '#111111', 'stroke-width': 3 }, boardSvg);
      BASE_SPOTS[ci].forEach(function (spot) {
        svgEl('circle', { cx: spot[0], cy: spot[1], r: 34,
          fill: '#ffffff', stroke: '#111111', 'stroke-width': 2.5 }, boardSvg);
      });
    });

    /* 公共轨道环：外/内八边形描边打底，52 格一格一格实心四色循环 */
    svgEl('polygon', { points: pointsAttr(RING_OUTER), fill: '#ffffff',
      stroke: '#111111', 'stroke-width': 3, 'stroke-linejoin': 'round' }, boardSvg);
    svgEl('polygon', { points: pointsAttr(RING_INNER), fill: '#ffffff',
      stroke: '#111111', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }, boardSvg);

    var flightOwnerByIndex = {}, junctionArrowByIndex = {};
    COLORS.forEach(function (c, ci) {
      flightOwnerByIndex[flightCells(ci).fromIndex] = ci;
      junctionArrowByIndex[(c.start + TRACK_LAST) % 52] =
        ['→', '↓', '←', '↑'][ci]; // 黄左道→ 蓝上道↓ 红右道← 绿下道↑
    });
    /* 切角斜边中段的双色分割格（环内侧四角，各带白圆） */
    var splitPos = { 8: 1, 21: 1, 34: 1, 47: 1 };
    TRACK_POS.forEach(function (cell) {
      var ci = colorOfTrackIndex(cell.index);
      var c = COLORS[ci];
      var poly = cell.polygon;
      if (splitPos[cell.pos]) {
        var nextColor = COLORS[(ci + 1) % 4];
        svgEl('polygon', { points: pointsAttr([poly[0], poly[1], poly[2]]),
          fill: c.main }, boardSvg);
        svgEl('polygon', { points: pointsAttr([poly[0], poly[2], poly[3]]),
          fill: nextColor.main }, boardSvg);
        svgEl('polygon', { points: pointsAttr(poly), fill: 'none',
          stroke: '#111111', 'stroke-width': 2.2, 'stroke-linejoin': 'round' }, boardSvg);
        svgEl('line', { x1: poly[0][0], y1: poly[0][1], x2: poly[2][0], y2: poly[2][1],
          stroke: '#111111', 'stroke-width': 2 }, boardSvg);
      } else {
        svgEl('polygon', { points: pointsAttr(poly), fill: c.main,
          stroke: '#111111', 'stroke-width': 2.2, 'stroke-linejoin': 'round' }, boardSvg);
      }
      var isStart = COLORS.some(function (x) { return x.start === cell.index; });
      svgEl('circle', { cx: cell.x, cy: cell.y, r: isStart ? 15 : 14,
        fill: '#ffffff', stroke: isStart ? '#111111' : 'rgba(17,17,17,0.6)',
        'stroke-width': isStart ? 3.2 : 1.8 }, boardSvg);
      if (flightOwnerByIndex[cell.index] != null) {
        var ft = svgEl('text', { x: cell.x, y: cell.y + 7,
          'class': 'ludo-flight-icon',
          fill: COLORS[flightOwnerByIndex[cell.index]].dark,
          'text-anchor': 'middle' }, boardSvg);
        ft.textContent = '✈';
      } else if (junctionArrowByIndex[cell.index]) {
        var jt = svgEl('text', { x: cell.x, y: cell.y + 7,
          'class': 'ludo-junction-arrow', fill: '#111111',
          'text-anchor': 'middle' }, boardSvg);
        jt.textContent = junctionArrowByIndex[cell.index];
      }
    });

    /* 切角顶点三角格：补齐相邻直边/斜边格之间的三角空隙，双色区分 */
    [[4,5,1],[12,13,2],[17,18,3],[25,26,4],[30,31,5],[38,39,6],[43,44,7],[51,0,0]]
    .forEach(function (tri) {
      var a = TRACK_POS[tri[0]], b = TRACK_POS[tri[1]], v = tri[2];
      svgEl('polygon', { points: pointsAttr([RING_OUTER[v], a.polygon[1], b.polygon[0]]),
        fill: COLORS[colorOfTrackIndex(a.index)].main,
        stroke: '#111111', 'stroke-width': 2, 'stroke-linejoin': 'round' }, boardSvg);
      svgEl('polygon', { points: pointsAttr([RING_INNER[v], b.polygon[3], a.polygon[2]]),
        fill: COLORS[colorOfTrackIndex(b.index)].main,
        stroke: '#111111', 'stroke-width': 2, 'stroke-linejoin': 'round' }, boardSvg);
    });

    /* 终点道：十字通向中心，一排小方格各带白圆 */
    HOME_COLUMNS.forEach(function (col, ci) {
      var c = COLORS[ci];
      col.forEach(function (spot) {
        svgEl('rect', { x: spot[0] - 27, y: spot[1] - 27, width: 54, height: 54,
          fill: c.main, stroke: '#111111', 'stroke-width': 2.2 }, boardSvg);
        svgEl('circle', { cx: spot[0], cy: spot[1], r: 14,
          fill: '#ffffff', stroke: 'rgba(17,17,17,0.6)', 'stroke-width': 1.8 }, boardSvg);
      });
    });

    /* chevron 画在终点道之上、留白区内（避开终点道格） */
    bands.forEach(function (band) {
      band.chevrons.forEach(function (pt) {
        chevron(pt[0], pt[1], band.dir, band.color, boardSvg);
      });
    });

    /* 中心方块对角分四三角：上蓝右红下绿左黄，各带白圆 */
    var centerTris = [
      [[450,450],[450,550],[500,500]], // 黄 左
      [[450,450],[550,450],[500,500]], // 蓝 上
      [[550,450],[550,550],[500,500]], // 红 右
      [[450,550],[550,550],[500,500]]  // 绿 下
    ];
    var centerDots = [[475,500],[500,475],[525,500],[500,525]];
    centerTris.forEach(function (pts, ci) {
      svgEl('polygon', { points: pointsAttr(pts), fill: COLORS[ci].main,
        stroke: '#111111', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }, boardSvg);
      svgEl('circle', { cx: centerDots[ci][0], cy: centerDots[ci][1], r: 11,
        fill: '#ffffff', stroke: 'rgba(17,17,17,0.6)', 'stroke-width': 1.6 }, boardSvg);
    });

    /* 起点标记：基地旁轨道外小实心圆标「起点」+ 同色箭头指向起飞格 */
    var startMarkers = [
      { x: 56, y: 418, arrow: '→', ax: 100, ay: 418 },  // 黄
      { x: 582, y: 56, arrow: '↓', ax: 582, ay: 100 },  // 蓝
      { x: 944, y: 582, arrow: '←', ax: 900, ay: 582 }, // 红
      { x: 418, y: 944, arrow: '↑', ax: 418, ay: 900 }  // 绿
    ];
    startMarkers.forEach(function (m, ci) {
      var c = COLORS[ci];
      svgEl('circle', { cx: m.x, cy: m.y, r: 28, fill: c.main,
        stroke: '#111111', 'stroke-width': 2.5 }, boardSvg);
      var label = svgEl('text', { x: m.x, y: m.y + 7, 'class': 'ludo-start-label',
        fill: ci === 0 ? '#111111' : '#ffffff', 'text-anchor': 'middle' }, boardSvg);
      label.textContent = '起点';
      var arrow = svgEl('text', { x: m.ax, y: m.ay + 9, 'class': 'ludo-start-arrow',
        fill: c.dark, 'text-anchor': 'middle' }, boardSvg);
      arrow.textContent = m.arrow;
    });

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
        svgEl('ellipse', { cx: 3, cy: 7, rx: 20, ry: 14, fill: 'rgba(60,40,20,0.28)' }, g);
        var body = svgEl('circle', { cx: 0, cy: 0, r: 23, fill: 'url(#ludo-grad-' + c.id + ')',
          stroke: c.dark, 'stroke-width': 3.4, 'class': 'ludo-piece-body' }, g);
        svgEl('circle', { cx: -7, cy: -8, r: 8, fill: 'rgba(255,255,255,0.75)' }, g);
        var icon = svgEl('text', { x: 0, y: 8, 'class': 'ludo-piece-icon',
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

  var STACK_OFFSETS = [[0,0],[-13,-13],[13,-13],[-13,13],[13,13],
    [0,-15],[0,15],[-15,0],[15,0]];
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
        var progress = state.players[item.pi].pieces[item.piece];
        var scale = progress >= FINISH ? 0.55 : (group.length > 1 ? 0.78 : 1);
        var x = item.coord.x + off[0];
        var y = item.coord.y + off[1];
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
        svgEl('circle', { cx: coord.x, cy: coord.y, r: 27,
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
    else if (move.flew) text = name + '飞机' + (move.piece + 1) + '沿捷径带飞到对角区域，再跳 4 格 ✈';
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
      hint = '棋盘已就绪，连接成功后房主（黄方）先行';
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
      '，黄方先行。掷 6 起飞！');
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
    $('setupNote').textContent = '联机为双人对战：房主黄方先行，客人红方（对角）。' +
      '4 人联机需改房间广播/开始协议，本次不做；本地多人/人机支持 4 人。';
    $('modeLabel').textContent = '飞行棋 · 联机双人';
  } else if (mode === 'ai') {
    $('modeLabel').textContent = '飞行棋 · 人机对战';
    $('setupNote').textContent = '你执黄方先行，其余为 AI。改人数/难度后点「重新开始」生效。';
  } else {
    $('difficultySelect').disabled = true;
    $('modeLabel').textContent = '飞行棋 · 本地多人';
    $('setupNote').textContent = '同一设备轮流掷骰走子。改人数后点「重新开始」生效。';
  }
  buildBoard();
  renderDice(6);
  addLog('对局开始：' + state.players.map(function (_, i) { return playerLabel(i); }).join('、') +
    '，黄方先行。掷 6 起飞！');
  renderAll();
  if (mode === 'online') {
    try { initOnline(); } catch (e) {
      console.error('initOnline failed:', e);
      $('statusText').textContent = '联机初始化失败，棋盘已显示，请刷新重试';
    }
  }
})();
