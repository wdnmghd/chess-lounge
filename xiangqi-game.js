/* ===== Chinese Chess (Xiangqi) Engine ===== */

const PIECES = {
  r: { K: '帅', A: '仕', B: '相', R: '俥', N: '傌', C: '炮', P: '兵' },
  b: { K: '将', A: '士', B: '象', R: '車', N: '馬', C: '砲', P: '卒' }
};

const PIECE_VALUES = { K: 100000, R: 900, C: 450, N: 400, B: 200, A: 200, P: 100 };

/* ===== Board Setup ===== */
// 0-9 rows, 0-8 cols. Red at bottom (rows 5-9), Black at top (rows 0-4)
const INITIAL_BOARD = [
  ['bR','bN','bB','bA','bK','bA','bB','bN','bR'],
  [''  ,''  ,''  ,''  ,''  ,''  ,''  ,''  ,''  ],
  [''  ,'bC' ,''  ,''  ,''  ,''  ,''  ,'bC' ,''  ],
  ['bP',''  ,'bP',''  ,'bP',''  ,'bP',''  ,'bP'],
  [''  ,''  ,''  ,''  ,''  ,''  ,''  ,''  ,''  ],
  [''  ,''  ,''  ,''  ,''  ,''  ,''  ,''  ,''  ],
  ['rP',''  ,'rP',''  ,'rP',''  ,'rP',''  ,'rP'],
  [''  ,'rC' ,''  ,''  ,''  ,''  ,''  ,'rC' ,''  ],
  [''  ,''  ,''  ,''  ,''  ,''  ,''  ,''  ,''  ],
  ['rR','rN','rB','rA','rK','rA','rB','rN','rR']
];

/* ===== Game State ===== */
let board = [];
let currentTurn = 'r'; // 'r' = red, 'b' = black
let selectedPos = null;
let validMoves = [];
let moveHistory = [];
let flipped = false;
let gameMode = 'local';
let playerColor = 'r';
let aiDepth = 2;
let isAiThinking = false;
let gameOver = false;
let peer = null;
let conn = null;
let isHost = false;
/* 联机悔棋/投降申请 */
let reqMgr = null;
let historyStack = [];        // 每手前的 {board,currentTurn,history} 快照栈
let playStartedAt = null;
let undoSyncWatchdog = null;
let undoAwaitingSnapshot = false; // 同意对方悔棋后等回退快照期间锁定走子
let surrenderLoser = null;

/* ===== Parse URL ===== */
const params = new URLSearchParams(location.search);
gameMode = params.get('mode') || 'local';

if (gameMode === 'online') {
  isHost = params.get('host') !== 'false';
  playerColor = isHost ? 'r' : 'b';
  flipped = !isHost;
  /* initOnline 在文件末尾、棋盘渲染之后调用：此处调用会因下方 let 变量
     （connPeerId/outbox 等）处于暂时性死区抛错，脚本中断、棋盘空白 */
} else if (gameMode === 'ai') {
  playerColor = 'r';
  const diff = params.get('difficulty') || 'medium';
  if (diff === 'easy') aiDepth = 1;
  else if (diff === 'hard') aiDepth = 2; // xiangqi depth 3 would be too slow
  else aiDepth = 2; // medium
}

/* ===== Init Board ===== */
function initBoard() {
  board = INITIAL_BOARD.map(row => [...row]);
  currentTurn = 'r';
  selectedPos = null;
  validMoves = [];
  moveHistory = [];
  gameOver = false;
}

initBoard();

/* ===== Rule Engine: Generate Moves ===== */
function getPieceColor(piece) {
  return piece ? piece[0] : null;
}

function getPieceType(piece) {
  return piece ? piece[1] : null;
}

function inBoard(r, c) {
  return r >= 0 && r <= 9 && c >= 0 && c <= 8;
}

function inRedPalace(r, c) {
  return r >= 7 && r <= 9 && c >= 3 && c <= 5;
}

function inBlackPalace(r, c) {
  return r >= 0 && r <= 2 && c >= 3 && c <= 5;
}

function inPalace(r, c, color) {
  return color === 'r' ? inRedPalace(r, c) : inBlackPalace(r, c);
}

function generateMoves(r, c) {
  const piece = board[r][c];
  if (!piece) return [];
  const color = getPieceColor(piece);
  const type = getPieceType(piece);
  const moves = [];

  const add = (nr, nc) => {
    if (!inBoard(nr, nc)) return;
    const target = board[nr][nc];
    if (!target || getPieceColor(target) !== color) {
      moves.push({ fromR: r, fromC: c, toR: nr, toC: nc });
    }
  };

  if (type === 'K') {
    const dirs = [[-1,0],[1,0],[0,-1],[0,1]];
    dirs.forEach(([dr,dc]) => add(r+dr, c+dc));
    // Filter to palace
    for (let i = moves.length - 1; i >= 0; i--) {
      if (!inPalace(moves[i].toR, moves[i].toC, color)) moves.splice(i, 1);
    }
  }
  else if (type === 'A') {
    const dirs = [[-1,-1],[-1,1],[1,-1],[1,1]];
    dirs.forEach(([dr,dc]) => add(r+dr, c+dc));
    for (let i = moves.length - 1; i >= 0; i--) {
      if (!inPalace(moves[i].toR, moves[i].toC, color)) moves.splice(i, 1);
    }
  }
  else if (type === 'B') {
    const dirs = [[-2,-2],[-2,2],[2,-2],[2,2]];
    dirs.forEach(([dr,dc]) => {
      const er = r + dr, ec = c + dc;
      const er2 = r + dr/2, ec2 = c + dc/2;
      if (inBoard(er, ec) && inBoard(er2, ec2) && !board[er2][ec2]) {
        // Cannot cross river
        if (color === 'r' && er < 5) return;
        if (color === 'b' && er > 4) return;
        add(er, ec);
      }
    });
  }
  else if (type === 'N') {
    const dirs = [
      [-2,-1,[-1,0]], [-2,1,[-1,0]], [2,-1,[1,0]], [2,1,[1,0]],
      [-1,-2,[0,-1]], [-1,2,[0,1]], [1,-2,[0,-1]], [1,2,[0,1]]
    ];
    dirs.forEach(([dr,dc,[br,bc]]) => {
      if (inBoard(r+br, c+bc) && !board[r+br][c+bc]) add(r+dr, c+dc);
    });
  }
  else if (type === 'R') {
    const dirs = [[-1,0],[1,0],[0,-1],[0,1]];
    dirs.forEach(([dr,dc]) => {
      for (let step = 1; step <= 9; step++) {
        const nr = r + dr*step, nc = c + dc*step;
        if (!inBoard(nr, nc)) break;
        if (!board[nr][nc]) { moves.push({fromR:r,fromC:c,toR:nr,toC:nc}); }
        else {
          if (getPieceColor(board[nr][nc]) !== color) {
            moves.push({fromR:r,fromC:c,toR:nr,toC:nc});
          }
          break;
        }
      }
    });
  }
  else if (type === 'C') {
    const dirs = [[-1,0],[1,0],[0,-1],[0,1]];
    dirs.forEach(([dr,dc]) => {
      let jumped = false;
      for (let step = 1; step <= 9; step++) {
        const nr = r + dr*step, nc = c + dc*step;
        if (!inBoard(nr, nc)) break;
        if (!board[nr][nc]) {
          if (!jumped) moves.push({fromR:r,fromC:c,toR:nr,toC:nc});
        } else {
          if (!jumped) jumped = true;
          else {
            if (getPieceColor(board[nr][nc]) !== color) {
              moves.push({fromR:r,fromC:c,toR:nr,toC:nc});
            }
            break;
          }
        }
      }
    });
  }
  else if (type === 'P') {
    const forward = color === 'r' ? -1 : 1;
    add(r + forward, c);
    // Crossed river
    if ((color === 'r' && r <= 4) || (color === 'b' && r >= 5)) {
      add(r, c - 1);
      add(r, c + 1);
    }
  }

  return moves;
}

function getAllMoves(color) {
  const moves = [];
  for (let r = 0; r <= 9; r++) {
    for (let c = 0; c <= 8; c++) {
      if (board[r][c] && getPieceColor(board[r][c]) === color) {
        moves.push(...generateMoves(r, c));
      }
    }
  }
  return moves;
}

function makeMove(m) {
  const piece = board[m.fromR][m.fromC];
  const captured = board[m.toR][m.toC];
  board[m.toR][m.toC] = piece;
  board[m.fromR][m.fromC] = '';
  return { piece, captured, fromR: m.fromR, fromC: m.fromC, toR: m.toR, toC: m.toC };
}

function undoMove(backup) {
  board[backup.fromR][backup.fromC] = backup.piece;
  board[backup.toR][backup.toC] = backup.captured;
}

function isCheck(color) {
  // Find king
  let kr = -1, kc = -1;
  for (let r = 0; r <= 9; r++) {
    for (let c = 0; c <= 8; c++) {
      if (board[r][c] === color + 'K') { kr = r; kc = c; break; }
    }
    if (kr !== -1) break;
  }
  const enemy = color === 'r' ? 'b' : 'r';
  const moves = getAllMoves(enemy);
  return moves.some(m => m.toR === kr && m.toC === kc);
}

function isCheckmate(color) {
  if (!isCheck(color)) return false;
  const moves = getAllMoves(color);
  for (const m of moves) {
    const backup = makeMove(m);
    const stillCheck = isCheck(color);
    undoMove(backup);
    if (!stillCheck) return false;
  }
  return true;
}

function isStalemate(color) {
  if (isCheck(color)) return false;
  const moves = getAllMoves(color);
  for (const m of moves) {
    const backup = makeMove(m);
    const stillCheck = isCheck(color);
    undoMove(backup);
    if (!stillCheck) return false;
  }
  return true;
}

/* ===== Board Rendering ===== */
function renderBoard() {
  const boardEl = document.getElementById('xiangqiBoard');
  boardEl.innerHTML = '';

  // Draw board lines on canvas
  drawBoardLines();

  for (let r = 0; r <= 9; r++) {
    for (let c = 0; c <= 8; c++) {
      const displayR = flipped ? 9 - r : r;
      const displayC = flipped ? 8 - c : c;
      const piece = board[displayR][displayC];
      const color = getPieceColor(piece);
      const type = getPieceType(piece);

      const sq = document.createElement('div');
      sq.className = 'xiangqi-square';
      sq.dataset.r = displayR;
      sq.dataset.c = displayC;

      if (piece) {
        const pieceEl = document.createElement('span');
        pieceEl.className = 'xiangqi-piece piece-' + (color === 'r' ? 'red' : 'black');
        pieceEl.textContent = PIECES[color][type];
        sq.appendChild(pieceEl);
      }

      // Highlight selected
      if (selectedPos && selectedPos.r === displayR && selectedPos.c === displayC) {
        sq.classList.add('selected');
      }

      // Highlight last move
      if (moveHistory.length > 0) {
        const last = moveHistory[moveHistory.length - 1];
        if ((last.fromR === displayR && last.fromC === displayC) ||
            (last.toR === displayR && last.toC === displayC)) {
          sq.classList.add('last-move');
        }
      }

      // Highlight valid moves (capture targets get a ring instead of a dot)
      if (validMoves.some(m => m.toR === displayR && m.toC === displayC)) {
        sq.classList.add('valid-move');
        if (piece) sq.classList.add('valid-capture');
      }

      sq.addEventListener('click', () => onSquareClick(displayR, displayC));
      boardEl.appendChild(sq);
    }
  }
}

/* xiangqi-geometry:start */
/* Pure board geometry (no DOM): pieces sit on line intersections, and each
   grid cell is centred on its intersection, so file c / rank r map to
   ((c + 0.5) * cellW, (r + 0.5) * cellH) — NOT to cell boundaries. */
function xiangqiBoardGeometry(width, height) {
  const cellW = width / 9;
  const cellH = height / 10;
  const x = c => (c + 0.5) * cellW;
  const y = r => (r + 0.5) * cellH;
  const left = x(0), right = x(8), top = y(0), bottom = y(9);
  const riverTop = y(4), riverBottom = y(5); // river band between ranks 4 and 5
  const minCell = Math.min(cellW, cellH);

  const horizontals = [];
  for (let r = 0; r <= 9; r++) horizontals.push({ x1: left, x2: right, y: y(r) });

  const verticals = [];
  for (let c = 0; c <= 8; c++) {
    if (c === 0 || c === 8) {
      verticals.push({ x: x(c), y1: top, y2: bottom }); // edge files run full length
    } else {
      // Inner files break at the river instead of crossing it
      verticals.push({ x: x(c), y1: top, y2: riverTop });
      verticals.push({ x: x(c), y1: riverBottom, y2: bottom });
    }
  }

  // Palace diagonals join opposite palace-corner intersections
  const palaces = [
    [x(3), y(0), x(5), y(2)], [x(5), y(0), x(3), y(2)],
    [x(3), y(7), x(5), y(9)], [x(5), y(7), x(3), y(9)]
  ];

  // Cannon / pawn position marks, centred on their intersections
  const markers = [
    [2, 1], [2, 7], [3, 0], [3, 2], [3, 4], [3, 6], [3, 8],
    [6, 0], [6, 2], [6, 4], [6, 6], [6, 8], [7, 1], [7, 7]
  ].map(([r, c]) => ({ r, c, cx: x(c), cy: y(r) }));

  return {
    width, height, cellW, cellH, minCell, x, y,
    left, right, top, bottom, riverTop, riverBottom,
    riverMidY: (riverTop + riverBottom) / 2,
    riverTextLeftX: x(2), riverTextRightX: x(6),
    framePadOuter: minCell * 0.3,
    framePadInner: minCell * 0.18,
    horizontals, verticals, palaces, markers
  };
}
/* xiangqi-geometry:end */

function drawBoardLines() {
  const boardEl = document.getElementById('xiangqiBoard');
  if (!boardEl) return;
  let canvas = boardEl.querySelector('canvas.board-lines');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.classList.add('board-lines');
    boardEl.appendChild(canvas);
  }

  const rect = boardEl.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const g = xiangqiBoardGeometry(rect.width, rect.height);

  // Crisp lines on retina / HiDPI: back the canvas at devicePixelRatio
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  const ink = '#5a3d0a';
  const line = (x1, y1, x2, y2) => {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };

  // River band: a whisper of tint so the break reads at a glance
  ctx.fillStyle = 'rgba(96, 122, 84, 0.10)';
  ctx.fillRect(g.left, g.riverTop, g.right - g.left, g.riverBottom - g.riverTop);

  // Double frame just outside the outermost intersections (not stuck to the edge)
  ctx.strokeStyle = '#4a3510';
  ctx.lineWidth = Math.max(2, g.minCell * 0.045);
  ctx.strokeRect(g.left - g.framePadOuter, g.top - g.framePadOuter,
    (g.right - g.left) + g.framePadOuter * 2,
    (g.bottom - g.top) + g.framePadOuter * 2);
  ctx.lineWidth = Math.max(1, g.minCell * 0.02);
  ctx.strokeRect(g.left - g.framePadInner, g.top - g.framePadInner,
    (g.right - g.left) + g.framePadInner * 2,
    (g.bottom - g.top) + g.framePadInner * 2);

  // Grid: 10 horizontals between the edge files, 9 verticals (inner ones
  // broken at the river) — every line passes through piece centres.
  ctx.strokeStyle = ink;
  ctx.lineWidth = Math.max(1, g.minCell * 0.022);
  g.horizontals.forEach(h => line(h.x1, h.y, h.x2, h.y));
  g.verticals.forEach(v => line(v.x, v.y1, v.x, v.y2));
  g.palaces.forEach(([x1, y1, x2, y2]) => line(x1, y1, x2, y2));

  // Position marks: small corner ticks around each cannon/pawn intersection.
  // Pawns on an edge file only get the inner-side ticks.
  const gap = g.minCell * 0.07;
  const arm = g.minCell * 0.16;
  ctx.lineWidth = Math.max(1, g.minCell * 0.02);
  g.markers.forEach(({ r, c, cx, cy }) => {
    const dxs = c === 0 ? [1] : c === 8 ? [-1] : [-1, 1];
    const dys = r === 0 ? [1] : r === 9 ? [-1] : [-1, 1];
    dxs.forEach(dx => dys.forEach(dy => {
      line(cx + dx * gap, cy + dy * gap, cx + dx * (gap + arm), cy + dy * gap);
      line(cx + dx * gap, cy + dy * gap, cx + dx * gap, cy + dy * (gap + arm));
    }));
  });

  // 楚河汉界 centred in the river band, split left/right. The grid is
  // symmetric under flipping; the words swap sides (as a rotated board
  // would) but stay upright and readable for the player at the bottom.
  ctx.fillStyle = '#4a3510';
  ctx.font = 'bold ' + Math.round(g.cellH * 0.44) +
    'px "STKaiti", "KaiTi", "Noto Serif SC", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(flipped ? '汉 界' : '楚 河', g.riverTextLeftX, g.riverMidY);
  ctx.fillText(flipped ? '楚 河' : '汉 界', g.riverTextRightX, g.riverMidY);
}

/* Redraw the lines when the (responsive) board changes size; the pieces are
   percentage-sized grid items, so they need no re-render. renderBoard()
   already redraws lines on every move/selection/flip. */
let xiangqiResizeRaf = null;
window.addEventListener('resize', () => {
  if (xiangqiResizeRaf) cancelAnimationFrame(xiangqiResizeRaf);
  xiangqiResizeRaf = requestAnimationFrame(() => {
    xiangqiResizeRaf = null;
    drawBoardLines();
  });
});
function onSquareClick(r, c) {
  if (gameOver) return;
  if (gameMode === 'online' && reqMgr && reqMgr.isOutgoingPending()) return; // 申请期间不能走子
  if (undoAwaitingSnapshot) return;
  if (gameMode === 'ai' && currentTurn !== playerColor) return;
  if (gameMode === 'online' && currentTurn !== playerColor) return;

  // If valid move destination clicked
  const vm = validMoves.find(m => m.toR === r && m.toC === c);
  if (selectedPos && vm) {
    executeMove(vm);
    selectedPos = null;
    validMoves = [];
    renderBoard();
    return;
  }

  // Select piece
  const piece = board[r][c];
  if (piece && getPieceColor(piece) === currentTurn) {
    selectedPos = { r, c };
    const allMoves = generateMoves(r, c);
    // Filter out moves that leave king in check
    validMoves = [];
    for (const m of allMoves) {
      const backup = makeMove(m);
      const stillCheck = isCheck(currentTurn);
      const facing = isKingsFacing();
      undoMove(backup);
      if (!stillCheck && !facing) validMoves.push(m);
    }
    renderBoard();
  } else {
    selectedPos = null;
    validMoves = [];
    renderBoard();
  }
}

function executeMove(m, fromRemote) {
  historyStack.push({ board: board.map(row => row.slice()), currentTurn,
    history: moveHistory.slice() });
  const piece = board[m.fromR][m.fromC];
  const captured = board[m.toR][m.toC];
  const san = `${PIECES[getPieceColor(piece)][getPieceType(piece)]}${String.fromCharCode(97+m.fromC)}${10-m.fromR}-${String.fromCharCode(97+m.toC)}${10-m.toR}`;

  board[m.toR][m.toC] = piece;
  board[m.fromR][m.fromC] = '';

  moveHistory.push({ ...m, piece, captured, san });
  currentTurn = currentTurn === 'r' ? 'b' : 'r';

  updateUI();
  renderBoard();

  if (gameMode === 'online') {
    if (reqMgr) reqMgr.notifyMove(!!fromRemote);
    if (!fromRemote) sendMoveOnline({ m });
  }

  checkGameEnd();

  if (gameMode === 'ai' && !gameOver && currentTurn !== playerColor) {
    setTimeout(aiMove, 300);
  }
}

/* ===== AI ===== */
function aiMove() {
  if (gameOver) return;
  isAiThinking = true;
  document.getElementById('aiThinking').classList.add('show');

  setTimeout(() => {
    const moves = getAllMoves(currentTurn);
    // Filter legal moves
    const legalMoves = [];
    for (const m of moves) {
      const backup = makeMove(m);
      const stillCheck = isCheck(currentTurn);
      undoMove(backup);
      if (!stillCheck) legalMoves.push(m);
    }

    if (legalMoves.length === 0) {
      isAiThinking = false;
      document.getElementById('aiThinking').classList.remove('show');
      return;
    }

    let bestMove = legalMoves[0];
    let bestScore = -Infinity;

    for (const m of legalMoves) {
      const backup = makeMove(m);
      const score = minimax(aiDepth - 1, -Infinity, Infinity, false);
      undoMove(backup);
      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
      }
    }

    executeMove(bestMove);
    isAiThinking = false;
    document.getElementById('aiThinking').classList.remove('show');
  }, 100);
}

function minimax(depth, alpha, beta, isMaximizing) {
  if (depth === 0) return evaluate();

  const color = isMaximizing ? (playerColor === 'r' ? 'b' : 'r') : playerColor;
  const moves = getAllMoves(color);
  const legalMoves = [];
  for (const m of moves) {
    const backup = makeMove(m);
    const stillCheck = isCheck(color);
    undoMove(backup);
    if (!stillCheck) legalMoves.push(m);
  }

  if (legalMoves.length === 0) {
    if (isCheck(color)) return isMaximizing ? -1000000 : 1000000;
    return 0;
  }

  if (isMaximizing) {
    let maxEval = -Infinity;
    for (const m of legalMoves) {
      const backup = makeMove(m);
      const eval_ = minimax(depth - 1, alpha, beta, false);
      undoMove(backup);
      maxEval = Math.max(maxEval, eval_);
      alpha = Math.max(alpha, eval_);
      if (beta <= alpha) break;
    }
    return maxEval;
  } else {
    let minEval = Infinity;
    for (const m of legalMoves) {
      const backup = makeMove(m);
      const eval_ = minimax(depth - 1, alpha, beta, true);
      undoMove(backup);
      minEval = Math.min(minEval, eval_);
      beta = Math.min(beta, eval_);
      if (beta <= alpha) break;
    }
    return minEval;
  }
}

function evaluate() {
  let score = 0;
  for (let r = 0; r <= 9; r++) {
    for (let c = 0; c <= 8; c++) {
      const piece = board[r][c];
      if (!piece) continue;
      const color = getPieceColor(piece);
      const type = getPieceType(piece);
      const val = PIECE_VALUES[type];

      // Position bonus
      let posBonus = 0;
      if (type === 'P') {
        // Pawns more valuable as they advance
        const progress = color === 'r' ? (9 - r) : r;
        posBonus = progress * 10;
        if ((color === 'r' && r <= 4) || (color === 'b' && r >= 5)) {
          posBonus += 30; // Crossed river
        }
      } else if (type === 'N') {
        posBonus = (4.5 - Math.abs(r - 4.5)) * 5 + (4 - Math.abs(c - 4)) * 5;
      } else if (type === 'C') {
        posBonus = (4 - Math.abs(c - 4)) * 3;
      }

      const total = val + posBonus;
      if (color === 'r') score += total;
      else score -= total;
    }
  }

  // Mobility
  const redMoves = getAllMoves('r').length;
  const blackMoves = getAllMoves('b').length;
  score += (redMoves - blackMoves) * 2;

  return playerColor === 'r' ? score : -score;
}

/* ===== UI Updates ===== */
function isKingsFacing() {
  let r1 = -1, c1 = -1, r2 = -1, c2 = -1;
  for (let r = 0; r <= 9; r++) {
    for (let c = 0; c <= 8; c++) {
      if (board[r][c] === 'rK') { r1 = r; c1 = c; }
      if (board[r][c] === 'bK') { r2 = r; c2 = c; }
    }
  }
  if (r1 === -1 || r2 === -1) return false;
  if (c1 !== c2) return false;
  for (let r = Math.min(r1, r2) + 1; r < Math.max(r1, r2); r++) {
    if (board[r][c1]) return false;
  }
  return true;
}

function updateUI() {
  const isRed = currentTurn === 'r';
  document.getElementById('turnDot').className = 'turn-indicator ' + (isRed ? 'turn-white' : 'turn-black');

  let statusText = '';
  if (gameOver) {
    // handled in checkGameEnd
  } else if (isCheck(currentTurn)) {
    statusText = (isRed ? '红方' : '黑方') + '被将军！';
  } else {
    statusText = (isRed ? '红方' : '黑方') + '走棋';
  }
  const diffLabel = gameMode === 'ai' ? ' [' + {1:'简单',2:'中等'}[aiDepth] + ']' : '';
  document.getElementById('statusText').textContent = statusText + diffLabel;

  // Move list
  const moveList = document.getElementById('moveList');
  moveList.innerHTML = '';
  for (let i = 0; i < moveHistory.length; i += 2) {
    const row = document.createElement('div');
    row.className = 'move-row';
    row.innerHTML = `
      <span class="move-num">${Math.floor(i/2)+1}.</span>
      <span class="move-white">${moveHistory[i]?.san || ''}</span>
      <span class="move-black">${moveHistory[i+1]?.san || ''}</span>
    `;
    moveList.appendChild(row);
  }
  moveList.scrollTop = moveList.scrollHeight;
}

function checkGameEnd() {
  if (gameOver) return;

  if (isCheckmate(currentTurn)) {
    gameOver = true;
    const winner = currentTurn === 'r' ? '黑方' : '红方';
    showGameOver(`${winner}获胜！`, '将杀');
    return;
  }

  if (isStalemate(currentTurn)) {
    gameOver = true;
    showGameOver('和棋', '困毙');
    return;
  }

  // Check for insufficient material (simplified)
  let redCount = 0, blackCount = 0;
  for (let r = 0; r <= 9; r++) {
    for (let c = 0; c <= 8; c++) {
      if (board[r][c]) {
        if (getPieceColor(board[r][c]) === 'r') redCount++;
        else blackCount++;
      }
    }
  }
  if (redCount === 1 && blackCount === 1) {
    gameOver = true;
    showGameOver('和棋', '子力不足');
  }
}

function showGameOver(title, reason) {
  if (reqMgr) reqMgr.gameEnded();
  document.getElementById('gameOverTitle').textContent = title;
  document.getElementById('gameOverReason').textContent = reason;
  document.getElementById('gameOverModal').classList.add('show');
}

/* ===== Controls ===== */
document.getElementById('btnUndo').addEventListener('click', () => {
  if (gameMode === 'online') { if (reqMgr) reqMgr.request('undo'); return; }
  if (gameMode === 'ai' && currentTurn !== playerColor) return;

  if (moveHistory.length === 0) return;
  const last = moveHistory.pop();
  board[last.fromR][last.fromC] = last.piece;
  board[last.toR][last.toC] = last.captured;
  currentTurn = getPieceColor(last.piece);

  if (gameMode === 'ai' && moveHistory.length > 0) {
    const aiLast = moveHistory.pop();
    board[aiLast.fromR][aiLast.fromC] = aiLast.piece;
    board[aiLast.toR][aiLast.toC] = aiLast.captured;
    currentTurn = getPieceColor(aiLast.piece);
  }

  gameOver = false;
  historyStack.length = Math.max(0, historyStack.length - (gameMode === 'ai' ? 2 : 1));
  document.getElementById('gameOverModal').classList.remove('show');
  selectedPos = null;
  validMoves = [];
  updateUI();
  renderBoard();
});

document.getElementById('btnReset').addEventListener('click', () => {
  initBoard();
  historyStack = [];
  surrenderLoser = null;
  playStartedAt = Date.now();
  if (reqMgr) reqMgr.reset();
  updateUI();
  renderBoard();
  document.getElementById('gameOverModal').classList.remove('show');
  if (gameMode === 'ai' && playerColor === 'b') {
    setTimeout(aiMove, 500);
  }
});

document.getElementById('btnFlip').addEventListener('click', () => {
  flipped = !flipped;
  renderBoard();
});

/* ===== Online ===== */
/* 联机传输走 transport.js（MQTT 多 broker 中继），PEER_OPTS 仅保留兼容占位 */
var PEER_OPTS = {};
/* 可靠同步：消息排队补发 + move ack 重发 + 校验失败/哈希不一致快照自愈 */
let outbox = [], pendingAck = null, mySeq = 0, expectedSeq = 1;
let syncPending = false, connPeerId = null, onlineConnected = false, reconnectTimer = null;
function sendOnline(msg) {
  if (conn && conn.open) { try { conn.send(msg); return; } catch (e) {} }
  outbox.push(msg);
}
function flushOutbox() {
  if (!conn || !conn.open) return;
  const q = outbox; outbox = [];
  q.forEach(m => { try { conn.send(m); } catch (e) { outbox.push(m); } });
}
function xiangqiHash() { return JSON.stringify(board) + '|' + currentTurn; }
function sendSnapshot(force) {
  sendOnline({ type: 'snapshot', force: !!force,
    board: board.map(row => row.slice()), currentTurn, gameOver,
    history: moveHistory.map(h => ({ fromR: h.fromR, fromC: h.fromC, toR: h.toR, toC: h.toC, san: h.san })),
    senderSeq: mySeq, receivedSeq: expectedSeq - 1,
    surrenderLoser: gameOver ? surrenderLoser : null });
}
function requestSync() { syncPending = true; sendOnline({ type: 'sync-request' }); }
/* 快照应用后按棋谱重放重建历史栈，保证悔棋可回退 */
function rebuildHistoryStack(hist) {
  const savedBoard = board, savedTurn = currentTurn;
  board = INITIAL_BOARD.map(row => row.slice());
  currentTurn = 'r';
  historyStack = [];
  const rebuilt = [];
  for (const h of hist || []) {
    const piece = board[h.fromR] && board[h.fromR][h.fromC];
    if (!piece) { historyStack = []; board = savedBoard; currentTurn = savedTurn; return; }
    historyStack.push({ board: board.map(row => row.slice()), currentTurn, history: rebuilt.slice() });
    const captured = board[h.toR][h.toC];
    board[h.toR][h.toC] = piece;
    board[h.fromR][h.fromC] = '';
    rebuilt.push({ fromR: h.fromR, fromC: h.fromC, toR: h.toR, toC: h.toC, piece, captured, san: h.san });
    currentTurn = currentTurn === 'r' ? 'b' : 'r';
  }
  moveHistory = rebuilt;
  board = savedBoard; currentTurn = savedTurn;
}
function sendMoveOnline(payload) {
  mySeq++;
  const msg = Object.assign({ type: 'move', seq: mySeq }, payload);
  pendingAck = { seq: mySeq, msg, retries: 0, timer: null };
  sendOnline(msg);
  scheduleAckRetry();
}
function scheduleAckRetry() {
  if (!pendingAck) return;
  const delays = [1500, 2500, 4000, 6000, 8000, 10000];
  pendingAck.timer = setTimeout(() => {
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
  if (reqMgr && reqMgr.handleMessage(data)) return; // 悔棋/投降申请
  if (data.type === 'sync-request') { sendSnapshot(true); return; }
  if (data.type === 'snapshot') {
    const localVersion = mySeq + expectedSeq - 1;
    const snapVersion = (data.senderSeq || 0) + (data.receivedSeq || 0);
    if (!data.force && !syncPending && snapVersion < localVersion) return;
    const snapPieces = Array.isArray(data.board)
      ? data.board.reduce((n,row)=>n+(Array.isArray(row)?row.filter(x=>x).length:0),0) : 0;
    if (Array.isArray(data.board) && data.board.length === 10 &&
        data.board.every(row => Array.isArray(row) && row.length === 9) && snapPieces >= 2) {
      board = data.board.map(row => row.slice());
      currentTurn = data.currentTurn === 'b' ? 'b' : 'r';
      gameOver = !!data.gameOver;
      if (undoSyncWatchdog) { clearTimeout(undoSyncWatchdog); undoSyncWatchdog = null; }
      undoAwaitingSnapshot = false;
      rebuildHistoryStack(data.history || []);
      if (gameOver && data.surrenderLoser) {
        surrenderLoser = data.surrenderLoser;
        showSurrenderResult(surrenderLoser);
      }
      expectedSeq = (data.senderSeq || 0) + 1;
      mySeq = data.receivedSeq || 0;
      clearPendingAck(); syncPending = false;
      selectedPos = null; validMoves = [];
      updateUI(); renderBoard();
      sendOnline({ type: 'snapshot-ack', hash: xiangqiHash() });
    }
    return;
  }
  if (data.type === 'snapshot-ack') {
    if (data.hash && data.hash !== xiangqiHash()) sendSnapshot(true);
    return;
  }
  if (data.type === 'move-ack') {
    if (pendingAck && data.seq === pendingAck.seq) {
      clearPendingAck();
      if (data.hash && data.hash !== xiangqiHash()) sendSnapshot(true);
    }
    return;
  }
  if (data.type === 'move') {
    if (typeof data.seq === 'number' && data.seq < expectedSeq) {
      sendOnline({ type: 'move-ack', seq: data.seq, hash: xiangqiHash() });
      return;
    }
    const m = data.m || {};
    const piece = board[m.fromR] && board[m.fromR][m.fromC];
    if (data.seq !== expectedSeq || currentTurn === playerColor || !piece ||
        getPieceColor(piece) !== currentTurn) { requestSync(); return; }
    executeMove(m, true);
    expectedSeq++;
    sendOnline({ type: 'move-ack', seq: data.seq, hash: xiangqiHash() });
  }
}
/* ===== 联机悔棋/投降申请 ===== */
function canUndoSteps() {
  if (gameOver) return 0;
  return OnlineRequests.undoSteps(currentTurn === playerColor, historyStack.length);
}
function applyUndoRevert() {
  const steps = canUndoSteps();
  if (!steps) return;
  const target = historyStack[historyStack.length - steps];
  historyStack.length -= steps;
  board = target.board.map(row => row.slice());
  currentTurn = target.currentTurn;
  moveHistory = target.history.slice();
  gameOver = false;
  clearPendingAck(); // 序号不回滚，旧 move 重发会被对方按重复忽略
  selectedPos = null; validMoves = [];
  updateUI(); renderBoard();
  sendSnapshot(true);
}
function showSurrenderResult(loser) {
  const winnerName = loser === 'r' ? '黑方' : '红方';
  const loserName = loser === 'r' ? '红方' : '黑方';
  showGameOver(winnerName + '获胜！', loserName + '投降（对方已同意）');
  document.getElementById('statusText').textContent = winnerName + '获胜！';
}
function refreshRequestButtons() {
  const undoBtn = document.getElementById('btnUndo');
  const surBtn = document.getElementById('btnSurrender');
  if (gameMode !== 'online') { if (surBtn) surBtn.style.display = 'none'; return; }
  if (reqMgr) {
    const u = reqMgr.buttonState('undo');
    undoBtn.disabled = u.disabled; undoBtn.textContent = u.label;
    undoBtn.title = '联机悔棋需对方同意，25 秒未回应默认拒绝';
    if (surBtn) {
      surBtn.style.display = '';
      const s2 = reqMgr.buttonState('surrender');
      surBtn.disabled = s2.disabled; surBtn.textContent = s2.label;
      surBtn.title = '投降需对方同意；开局 2 分钟后可申请，被拒后冷却 2 分钟';
    }
  }
}
function initRequestManager() {
  if (typeof OnlineRequests === 'undefined') return;
  reqMgr = OnlineRequests.createRequestManager({
    send: sendOnline,
    getGid: () => 1,
    mySide: playerColor,
    oppSide: playerColor === 'r' ? 'b' : 'r',
    isActive: () => !gameOver,
    canUndoSteps,
    gameStartedAt: () => playStartedAt,
    onStateChange: refreshRequestButtons,
    onAccepted: (kind, iAmRequester) => {
      if (kind === 'undo') {
        if (iAmRequester) applyUndoRevert();
        else {
          undoAwaitingSnapshot = true;
          clearTimeout(undoSyncWatchdog);
          undoSyncWatchdog = setTimeout(() => { undoAwaitingSnapshot = false; requestSync(); }, 5000);
        }
      } else {
        gameOver = true;
        surrenderLoser = iAmRequester ? playerColor : (playerColor === 'r' ? 'b' : 'r');
        showSurrenderResult(surrenderLoser);
        if (!iAmRequester) sendSnapshot(true);
      }
      refreshRequestButtons();
    },
  });
  const surBtn = document.getElementById('btnSurrender');
  if (surBtn) surBtn.addEventListener('click', () => { if (reqMgr) reqMgr.request('surrender'); });
  refreshRequestButtons();
}
let onlineRetryCount = 0;
function initOnline() {
  const myId = sessionStorage.getItem('peerId');
  connPeerId = sessionStorage.getItem('connPeerId');
  if (!myId || !connPeerId) {
    document.getElementById('statusText').textContent = '联机信息丢失，请返回大厅重新创建房间（棋盘可查看）';
    return;
  }
  if (typeof Peer === 'undefined') {
    document.getElementById('statusText').textContent = '联机组件未加载（网络问题），棋盘已显示，请刷新重试联机';
    return;
  }
  peer = new Peer(myId, PEER_OPTS);
  if (isHost) {
    peer.on('connection', (connection) => { conn = connection; setupConnection(); });
  }
  peer.on('open', () => {
    if (!isHost && !onlineConnected) {
      conn = peer.connect(connPeerId, { reliable: true });
      setupConnection();
    }
  });
  peer.on('disconnected', () => { if (peer && !peer.destroyed) peer.reconnect(); });
  peer.on('error', (err) => {
    console.error('Peer error:', err);
    if (err.type === 'unavailable-id' && !onlineConnected && onlineRetryCount < 10) {
      onlineRetryCount++;
      document.getElementById('statusText').textContent = '正在连接…（第 ' + onlineRetryCount + ' 次）';
      const oldPeer = peer;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        try { oldPeer.destroy(); } catch (e) {}
        if (!onlineConnected) initOnline();
      }, 1500);
      return;
    }
    if (err.type === 'peer-unavailable' && !isHost && !onlineConnected) {
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        if (onlineConnected || !peer || peer.destroyed) return;
        conn = peer.connect(connPeerId, { reliable: true });
        setupConnection();
      }, 2000);
    }
  });
}
function setupConnection() {
  if (!conn) return;
  const thisConn = conn;
  function onOpen() {
    if (conn !== thisConn) return;
    onlineConnected = true;
    flushOutbox();
    document.getElementById('statusText').textContent = '已连接 — ' + (playerColor === 'r' ? '红方' : '黑方');
    if (moveHistory.length) { requestSync(); if (pendingAck) sendOnline(pendingAck.msg); }
  }
  if (conn.open) onOpen(); else conn.on('open', onOpen);
  conn.on('data', onOnlineData);
  conn.on('close', () => {
    onlineConnected = false;
    document.getElementById('statusText').textContent = '连接中断，正在重连…';
    if (!isHost && peer && !peer.destroyed && connPeerId) {
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        if (onlineConnected || !peer || peer.destroyed) return;
        conn = peer.connect(connPeerId, { reliable: true });
        setupConnection();
      }, 1500);
    }
  });
}

/* ===== Init ===== */
/* 先渲染棋盘，再初始化联机：连接失败也只影响同步，不影响棋盘显示 */
renderBoard();
updateUI();
if (gameMode === 'online') {
  playStartedAt = Date.now();
  initRequestManager();
  document.getElementById('statusText').textContent = '联机连接中…你执' + (playerColor === 'r' ? '红' : '黑');
  try { initOnline(); } catch (e) {
    console.error('initOnline failed:', e);
    document.getElementById('statusText').textContent = '联机初始化失败，棋盘已显示，请刷新重试';
  }
}

if (gameMode !== 'online') refreshRequestButtons();
if (gameMode === 'ai' && playerColor === 'b') {
  setTimeout(aiMove, 500);
}

/* ===== Background Music ===== */
const MUSIC_TRACKS = [
  {
    name: '古筝 - 高山流水',
    url: 'https://cdn.pixabay.com/download/audio/2022/10/14/audio_9939f792cb.mp3?filename=chinese-guzheng-111205.mp3'
  },
  {
    name: '笛子 - 江南春色',
    url: 'https://cdn.pixabay.com/download/audio/2022/03/24/audio_c8c91e3327.mp3?filename=chinese-traditional-9659.mp3'
  },
  {
    name: '古琴 - 渔舟唱晚',
    url: 'https://cdn.pixabay.com/download/audio/2022/01/18/audio_d0a13f69d2.mp3?filename=asian-background-9656.mp3'
  }
];

let currentTrackIndex = Math.floor(Math.random() * MUSIC_TRACKS.length);
let audioPlayer = new Audio();
audioPlayer.volume = 0.3;
audioPlayer.loop = false;

function loadTrack(index) {
  const track = MUSIC_TRACKS[index];
  audioPlayer.src = track.url;
  document.getElementById('musicName').textContent = track.name;
}

function toggleMusic() {
  if (audioPlayer.paused) {
    audioPlayer.play().catch(() => {
      // Auto-play blocked, wait for user interaction
    });
    document.getElementById('btnMusicPlay').textContent = '⏸';
  } else {
    audioPlayer.pause();
    document.getElementById('btnMusicPlay').textContent = '▶';
  }
}

function nextTrack() {
  let nextIndex;
  do {
    nextIndex = Math.floor(Math.random() * MUSIC_TRACKS.length);
  } while (nextIndex === currentTrackIndex && MUSIC_TRACKS.length > 1);
  currentTrackIndex = nextIndex;
  loadTrack(currentTrackIndex);
  audioPlayer.play().catch(() => {});
  document.getElementById('btnMusicPlay').textContent = '⏸';
}

audioPlayer.addEventListener('ended', nextTrack);

loadTrack(currentTrackIndex);

document.getElementById('btnMusicPlay').addEventListener('click', toggleMusic);
document.getElementById('btnMusicNext').addEventListener('click', nextTrack);
document.getElementById('musicVolume').addEventListener('input', (e) => {
  audioPlayer.volume = e.target.value / 100;
});

// Try to autoplay after first user interaction
document.addEventListener('click', function tryAutoplay() {
  if (audioPlayer.paused && audioPlayer.src) {
    audioPlayer.play().then(() => {
      document.getElementById('btnMusicPlay').textContent = '⏸';
    }).catch(() => {});
  }
  document.removeEventListener('click', tryAutoplay);
}, { once: true });
