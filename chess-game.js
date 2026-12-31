/* ===== Chess Game Engine ===== */

const PIECES = {
  w: { k: '♔', q: '♕', r: '♖', b: '♗', n: '♘', p: '♙' },
  b: { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' }
};

const PIECE_VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000 };

// Piece-Square Tables (simplified, from white's perspective)
const PST = {
  p: [
    [0,  0,  0,  0,  0,  0,  0,  0],
    [50, 50, 50, 50, 50, 50, 50, 50],
    [10, 10, 20, 30, 30, 20, 10, 10],
    [5,  5, 10, 25, 25, 10,  5,  5],
    [0,  0,  0, 20, 20,  0,  0,  0],
    [5, -5,-10,  0,  0,-10, -5,  5],
    [5, 10, 10,-20,-20, 10, 10,  5],
    [0,  0,  0,  0,  0,  0,  0,  0]
  ],
  n: [
    [-50,-40,-30,-30,-30,-30,-40,-50],
    [-40,-20,  0,  0,  0,  0,-20,-40],
    [-30,  0, 10, 15, 15, 10,  0,-30],
    [-30,  5, 15, 20, 20, 15,  5,-30],
    [-30,  0, 15, 20, 20, 15,  0,-30],
    [-30,  5, 10, 15, 15, 10,  5,-30],
    [-40,-20,  0,  5,  5,  0,-20,-40],
    [-50,-40,-30,-30,-30,-30,-40,-50]
  ],
  b: [
    [-20,-10,-10,-10,-10,-10,-10,-20],
    [-10,  0,  0,  0,  0,  0,  0,-10],
    [-10,  0,  5, 10, 10,  5,  0,-10],
    [-10,  5,  5, 10, 10,  5,  5,-10],
    [-10,  0, 10, 10, 10, 10,  0,-10],
    [-10, 10, 10, 10, 10, 10, 10,-10],
    [-10,  5,  0,  0,  0,  0,  5,-10],
    [-20,-10,-10,-10,-10,-10,-10,-20]
  ],
  r: [
    [0,  0,  0,  0,  0,  0,  0,  0],
    [5, 10, 10, 10, 10, 10, 10,  5],
    [-5,  0,  0,  0,  0,  0,  0, -5],
    [-5,  0,  0,  0,  0,  0,  0, -5],
    [-5,  0,  0,  0,  0,  0,  0, -5],
    [-5,  0,  0,  0,  0,  0,  0, -5],
    [-5,  0,  0,  0,  0,  0,  0, -5],
    [0,  0,  0,  5,  5,  0,  0,  0]
  ],
  q: [
    [-20,-10,-10, -5, -5,-10,-10,-20],
    [-10,  0,  0,  0,  0,  0,  0,-10],
    [-10,  0,  5,  5,  5,  5,  0,-10],
    [-5,  0,  5,  5,  5,  5,  0, -5],
    [0,  0,  5,  5,  5,  5,  0, -5],
    [-10,  5,  5,  5,  5,  5,  0,-10],
    [-10,  0,  5,  0,  0,  0,  0,-10],
    [-20,-10,-10, -5, -5,-10,-10,-20]
  ],
  k: [
    [-30,-40,-40,-50,-50,-40,-40,-30],
    [-30,-40,-40,-50,-50,-40,-40,-30],
    [-30,-40,-40,-50,-50,-40,-40,-30],
    [-30,-40,-40,-50,-50,-40,-40,-30],
    [-20,-30,-30,-40,-40,-30,-30,-20],
    [-10,-20,-20,-20,-20,-20,-20,-10],
    [20, 20,  0,  0,  0,  0, 20, 20],
    [20, 30, 10,  0,  0, 10, 30, 20]
  ]
};

/* ===== Game State ===== */
/* chess.js CDN 加载失败时用最小桩渲染初始局面，棋盘不空白（走子不可用并提示） */
function makeChessStub() {
  const back = ['r','n','b','q','k','b','n','r'];
  const board = Array.from({length:8},(_,r)=>Array.from({length:8},(_,c)=>{
    if (r===0) return {type:back[c],color:'b'};
    if (r===1) return {type:'p',color:'b'};
    if (r===6) return {type:'p',color:'w'};
    if (r===7) return {type:back[c],color:'w'};
    return null;
  }));
  return {
    board:()=>board, turn:()=>'w', game_over:()=>false, in_checkmate:()=>false,
    in_draw:()=>false, in_stalemate:()=>false, in_check:()=>false,
    insufficient_material:()=>false, get:()=>null, moves:()=>[],
    move:()=>null, undo:()=>null, load:()=>false,
    fen:()=>'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  };
}
const chessEngineOk = typeof Chess !== 'undefined';
let game = chessEngineOk ? new Chess() : makeChessStub();
let boardEl = document.getElementById('chessBoard');
let selectedSquare = null;
let validMoves = [];
let moveHistory = [];
let flipped = false;
let gameMode = 'local';
let playerColor = 'w';
let aiDepth = 2;
let isAiThinking = false;
let peer = null;
let conn = null;
let isHost = false;
/* 联机悔棋/投降申请 */
let reqMgr = null;
let historyStack = [];        // 每手前的 {fen, history} 快照栈，悔棋回退用
let onlineGameOver = false;   // 投降判负等联机终局
let playStartedAt = null;     // 开局时间（投降 2 分钟解锁）
let undoSyncWatchdog = null;
let undoAwaitingSnapshot = false; // 同意对方悔棋后等回退快照期间锁定走子
let surrenderLoser = null;

/* ===== Parse URL ===== */
const params = new URLSearchParams(location.search);
gameMode = params.get('mode') || 'local';

if (gameMode === 'online') {
  isHost = params.get('host') !== 'false';
  playerColor = isHost ? 'w' : 'b';
  flipped = !isHost;
  /* initOnline 在文件末尾、棋盘渲染之后调用：此处调用会因下方 let 变量
     （connPeerId/outbox 等）处于暂时性死区抛错，脚本中断、棋盘空白 */
} else if (gameMode === 'ai') {
  playerColor = 'w';
  const diff = params.get('difficulty') || 'medium';
  if (diff === 'easy') aiDepth = 1;
  else if (diff === 'hard') aiDepth = 3;
  else aiDepth = 2; // medium
}

/* ===== Board Rendering ===== */
function renderBoard() {
  boardEl.innerHTML = '';
  const board = game.board();

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const displayR = flipped ? 7 - r : r;
      const displayC = flipped ? 7 - c : c;
      const sq = board[displayR][displayC];
      const squareName = 'abcdefgh'[displayC] + (8 - displayR);

      const squareEl = document.createElement('div');
      squareEl.className = 'chess-square ' + ((displayR + displayC) % 2 === 0 ? 'light' : 'dark');
      squareEl.dataset.square = squareName;

      if (sq) {
        const pieceSpan = document.createElement('span');
        pieceSpan.className = 'chess-piece ' + (sq.color === 'w' ? 'piece-white' : 'piece-black');
        pieceSpan.textContent = PIECES[sq.color][sq.type];
        squareEl.appendChild(pieceSpan);
      }

      // Highlight selected
      if (selectedSquare === squareName) {
        squareEl.classList.add('selected');
      }

      // Highlight last move
      if (moveHistory.length > 0) {
        const last = moveHistory[moveHistory.length - 1];
        if (last.from === squareName || last.to === squareName) {
          squareEl.classList.add('last-move');
        }
      }

      // Highlight valid moves
      if (validMoves.includes(squareName)) {
        const targetSq = board[displayR][displayC];
        if (targetSq && targetSq.color !== game.turn()) {
          squareEl.classList.add('valid-capture');
        } else {
          squareEl.classList.add('valid-move');
        }
      }

      squareEl.addEventListener('click', () => onSquareClick(squareName));
      boardEl.appendChild(squareEl);
    }
  }
}

function onSquareClick(square) {
  if (game.game_over() || onlineGameOver) return;
  if (gameMode === 'online' && reqMgr && reqMgr.isOutgoingPending()) return; // 申请期间不能走子
  if (undoAwaitingSnapshot) return;
  if (gameMode === 'ai' && game.turn() !== playerColor) return;
  if (gameMode === 'online' && game.turn() !== playerColor) return;

  // If a valid move destination is clicked, make the move
  if (selectedSquare && validMoves.includes(square)) {
    const moves = game.moves({ square: selectedSquare, verbose: true });
    const move = moves.find(m => m.to === square);
    if (move) {
      if (move.flags.includes('p')) {
        showPromotion(selectedSquare, square, move.flags);
      } else {
        makeMove(move.san);
      }
    }
    selectedSquare = null;
    validMoves = [];
    renderBoard();
    return;
  }

  // Select a piece
  const piece = game.get(square);
  if (piece && piece.color === game.turn()) {
    selectedSquare = square;
    const moves = game.moves({ square, verbose: true });
    validMoves = moves.map(m => m.to);
    renderBoard();
  } else {
    selectedSquare = null;
    validMoves = [];
    renderBoard();
  }
}

function makeMove(san, fromRemote) {
  const preState = { fen: game.fen(), history: moveHistory.slice() };
  const move = game.move(san);
  if (!move) return null;
  historyStack.push(preState);

  moveHistory.push({ from: move.from, to: move.to, san: move.san });
  updateUI();
  renderBoard();

  // Send to opponent if online（可靠同步：ack 重发，见联机段）
  if (gameMode === 'online') {
    if (reqMgr) reqMgr.notifyMove(!!fromRemote); // 对方走子/我走子使待处理申请作废
    if (!fromRemote) sendMoveOnline({ san: move.san });
  }

  checkGameEnd();

  // AI turn
  if (gameMode === 'ai' && !game.game_over() && game.turn() !== playerColor) {
    setTimeout(aiMove, 300);
  }
  return move;
}

/* ===== Promotion ===== */
function showPromotion(from, to, flags) {
  const modal = document.getElementById('promotionModal');
  const options = document.getElementById('promotionOptions');
  const color = game.turn();
  const pieces = flags.includes('k') ? ['n', 'b', 'r', 'q'] : ['q', 'r', 'b', 'n'];

  options.innerHTML = '';
  pieces.forEach(type => {
    const btn = document.createElement('div');
    btn.className = 'promotion-piece';
    btn.textContent = PIECES[color][type];
    btn.addEventListener('click', () => {
      modal.classList.remove('show');
      makeMove(from + to + type);
    });
    options.appendChild(btn);
  });

  modal.classList.add('show');
}

/* ===== AI ===== */
function aiMove() {
  if (game.game_over()) return;
  isAiThinking = true;
  document.getElementById('aiThinking').classList.add('show');

  setTimeout(() => {
    const bestMove = findBestMove(game, aiDepth);
    if (bestMove) {
      makeMove(bestMove);
    }
    isAiThinking = false;
    document.getElementById('aiThinking').classList.remove('show');
  }, 100);
}

function findBestMove(game, depth) {
  const moves = game.moves();
  if (moves.length === 0) return null;

  let bestMove = null;
  let bestValue = -Infinity;

  for (const move of moves) {
    game.move(move);
    const value = minimax(game, depth - 1, -Infinity, Infinity, false);
    game.undo();

    if (value > bestValue) {
      bestValue = value;
      bestMove = move;
    }
  }

  return bestMove;
}

function minimax(game, depth, alpha, beta, isMaximizing) {
  if (depth === 0 || game.game_over()) {
    return evaluateBoard(game);
  }

  const moves = game.moves();

  if (isMaximizing) {
    let maxEval = -Infinity;
    for (const move of moves) {
      game.move(move);
      const eval_ = minimax(game, depth - 1, alpha, beta, false);
      game.undo();
      maxEval = Math.max(maxEval, eval_);
      alpha = Math.max(alpha, eval_);
      if (beta <= alpha) break;
    }
    return maxEval;
  } else {
    let minEval = Infinity;
    for (const move of moves) {
      game.move(move);
      const eval_ = minimax(game, depth - 1, alpha, beta, true);
      game.undo();
      minEval = Math.min(minEval, eval_);
      beta = Math.min(beta, eval_);
      if (beta <= alpha) break;
    }
    return minEval;
  }
}

function evaluateBoard(game) {
  if (game.in_checkmate()) {
    return game.turn() === 'w' ? -100000 : 100000;
  }
  if (game.in_draw() || game.in_stalemate() || game.in_threefold_repetition()) {
    return 0;
  }

  const board = game.board();
  let score = 0;

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const piece = board[r][c];
      if (!piece) continue;

      const value = PIECE_VALUES[piece.type];
      let pst = PST[piece.type][piece.color === 'w' ? r : 7 - r][c];
      if (piece.color === 'w') {
        score += value + pst;
      } else {
        score -= value + pst;
      }
    }
  }

  // Mobility bonus
  const mobility = game.moves().length * 10;
  score += game.turn() === 'w' ? mobility : -mobility;

  // Check bonus
  if (game.in_check()) {
    score += game.turn() === 'w' ? -50 : 50;
  }

  return game.turn() === 'w' ? score : -score;
}

/* ===== UI Updates ===== */
function updateUI() {
  const turn = game.turn();
  document.getElementById('turnDot').className = 'turn-indicator ' + (turn === 'w' ? 'turn-white' : 'turn-black');

  let statusText = '';
  if (game.in_checkmate()) {
    statusText = (turn === 'w' ? '黑方' : '白方') + '获胜！';
  } else if (game.in_draw()) {
    statusText = '和棋';
  } else if (game.in_stalemate()) {
    statusText = '逼和';
  } else if (game.in_check()) {
    statusText = (turn === 'w' ? '白方' : '黑方') + '被将军！';
  } else {
    statusText = (turn === 'w' ? '白方' : '黑方') + '走棋';
  }
  const diffLabel = gameMode === 'ai' ? ' [' + {1:'简单',2:'中等',3:'困难'}[aiDepth] + ']' : '';
  document.getElementById('statusText').textContent = statusText + diffLabel;

  // Move list
  const moveList = document.getElementById('moveList');
  moveList.innerHTML = '';
  for (let i = 0; i < moveHistory.length; i += 2) {
    const row = document.createElement('div');
    row.className = 'move-row';
    row.innerHTML = `
      <span class="move-num">${Math.floor(i / 2) + 1}.</span>
      <span class="move-white">${moveHistory[i]?.san || ''}</span>
      <span class="move-black">${moveHistory[i + 1]?.san || ''}</span>
    `;
    moveList.appendChild(row);
  }
  moveList.scrollTop = moveList.scrollHeight;
}

function checkGameEnd() {
  if (!game.game_over()) return;
  if (reqMgr) reqMgr.gameEnded();

  let title = '';
  let reason = '';

  if (game.in_checkmate()) {
    title = game.turn() === 'w' ? '黑方获胜！' : '白方获胜！';
    reason = '将杀';
  } else if (game.in_stalemate()) {
    title = '和棋';
    reason = '逼和 — 无合法走棋且未被将军';
  } else if (game.in_threefold_repetition()) {
    title = '和棋';
    reason = '三次重复局面';
  } else if (game.insufficient_material()) {
    title = '和棋';
    reason = '子力不足';
  } else {
    title = '和棋';
    reason = '50步规则';
  }

  document.getElementById('gameOverTitle').textContent = title;
  document.getElementById('gameOverReason').textContent = reason;
  document.getElementById('gameOverModal').classList.add('show');
}

/* ===== Controls ===== */
document.getElementById('btnUndo').addEventListener('click', () => {
  if (gameMode === 'online') { if (reqMgr) reqMgr.request('undo'); return; }
  if (gameMode === 'ai' && game.turn() !== playerColor) return;

  game.undo();
  if (gameMode === 'ai') game.undo();
  moveHistory.pop();
  if (gameMode === 'ai') moveHistory.pop();
  historyStack.length = Math.max(0, historyStack.length - (gameMode === 'ai' ? 2 : 1));

  selectedSquare = null;
  validMoves = [];
  updateUI();
  renderBoard();
});

document.getElementById('btnReset').addEventListener('click', () => {
  game = chessEngineOk ? new Chess() : makeChessStub();
  moveHistory = [];
  historyStack = [];
  onlineGameOver = false;
  playStartedAt = Date.now();
  if (reqMgr) reqMgr.reset();
  document.getElementById('gameOverModal').classList.remove('show');
  selectedSquare = null;
  validMoves = [];
  updateUI();
  renderBoard();

  if (gameMode === 'ai' && playerColor === 'b') {
    setTimeout(aiMove, 500);
  }
});

document.getElementById('btnFlip').addEventListener('click', () => {
  flipped = !flipped;
  renderBoard();
});

/* ===== Online (PeerJS) ===== */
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
function chessHash() { return game.fen(); }
function sendSnapshot(force) {
  sendOnline({ type: 'snapshot', force: !!force, fen: game.fen(),
    history: moveHistory.map(h => h.san), senderSeq: mySeq, receivedSeq: expectedSeq - 1,
    gameOver: onlineGameOver, surrenderLoser: onlineGameOver ? surrenderLoser : null });
}
/* 快照应用后按棋谱重放重建历史栈，保证悔棋可回退 */
function rebuildHistoryStack(sans) {
  historyStack = [];
  if (!chessEngineOk) return;
  const replay = new Chess();
  const hist = [];
  for (const san of sans || []) {
    const pre = { fen: replay.fen(), history: hist.slice() };
    const mv = replay.move(san);
    if (!mv) { historyStack = []; return; }
    historyStack.push(pre);
    hist.push({ from: mv.from, to: mv.to, san: mv.san });
  }
  moveHistory = hist;
}
function requestSync() { syncPending = true; sendOnline({ type: 'sync-request' }); }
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
    if (typeof data.fen === 'string' && data.fen.split(' ')[0].replace(/[^a-zA-Z]/g,'').length >= 2 && game.load(data.fen)) {
      if (undoSyncWatchdog) { clearTimeout(undoSyncWatchdog); undoSyncWatchdog = null; }
      undoAwaitingSnapshot = false;
      rebuildHistoryStack(data.history || []);
      if (data.gameOver && data.surrenderLoser) {
        onlineGameOver = true; surrenderLoser = data.surrenderLoser;
        if (reqMgr) reqMgr.gameEnded();
        showSurrenderResult(surrenderLoser);
      }
      expectedSeq = (data.senderSeq || 0) + 1;
      mySeq = data.receivedSeq || 0;
      clearPendingAck(); syncPending = false;
      selectedSquare = null; validMoves = [];
      updateUI(); renderBoard(); checkGameEnd();
      sendOnline({ type: 'snapshot-ack', hash: chessHash() });
    }
    return;
  }
  if (data.type === 'snapshot-ack') {
    if (data.hash && data.hash !== chessHash()) sendSnapshot(true);
    return;
  }
  if (data.type === 'move-ack') {
    if (pendingAck && data.seq === pendingAck.seq) {
      clearPendingAck();
      if (data.hash && data.hash !== chessHash()) sendSnapshot(true);
    }
    return;
  }
  if (data.type === 'move') {
    if (typeof data.seq === 'number' && data.seq < expectedSeq) {
      sendOnline({ type: 'move-ack', seq: data.seq, hash: chessHash() });
      return;
    }
    if (data.seq !== expectedSeq || game.turn() === playerColor) { requestSync(); return; }
    const mv = makeMove(data.san, true);
    if (!mv) { requestSync(); return; }
    expectedSeq++;
    sendOnline({ type: 'move-ack', seq: data.seq, hash: chessHash() });
  }
}
/* ===== 联机悔棋/投降申请 ===== */
function canUndoSteps() {
  if (onlineGameOver || game.game_over()) return 0;
  return OnlineRequests.undoSteps(game.turn() === playerColor, historyStack.length);
}
function applyUndoRevert() {
  const steps = canUndoSteps();
  if (!steps) return;
  const target = historyStack[historyStack.length - steps];
  historyStack.length -= steps;
  game.load(target.fen);
  moveHistory = target.history.slice();
  clearPendingAck(); // 序号不回滚，旧 move 重发会被对方按重复忽略
  selectedSquare = null; validMoves = [];
  updateUI(); renderBoard();
  sendSnapshot(true); // 强制快照同步双方
}
function showSurrenderResult(loser) {
  const winnerName = loser === 'w' ? '黑方' : '白方';
  const loserName = loser === 'w' ? '白方' : '黑方';
  document.getElementById('gameOverTitle').textContent = winnerName + '获胜！';
  document.getElementById('gameOverReason').textContent = loserName + '投降（对方已同意）';
  document.getElementById('gameOverModal').classList.add('show');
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
    oppSide: playerColor === 'w' ? 'b' : 'w',
    isActive: () => !onlineGameOver && !game.game_over(),
    canUndoSteps,
    gameStartedAt: () => playStartedAt,
    onStateChange: refreshRequestButtons,
    onAccepted: (kind, iAmRequester) => {
      if (kind === 'undo') {
        if (iAmRequester) applyUndoRevert();
        else {
          // 等对方发来回退后的强制快照；超时未到则主动拉同步
          undoAwaitingSnapshot = true;
          clearTimeout(undoSyncWatchdog);
          undoSyncWatchdog = setTimeout(() => { undoAwaitingSnapshot = false; requestSync(); }, 5000);
        }
      } else {
        onlineGameOver = true;
        surrenderLoser = iAmRequester ? playerColor : (playerColor === 'w' ? 'b' : 'w');
        if (reqMgr) reqMgr.gameEnded();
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
    peer.on('connection', (connection) => { conn = connection; setupOnlineConnection(); });
  }
  peer.on('open', () => {
    if (!isHost && !onlineConnected) {
      conn = peer.connect(connPeerId, { reliable: true });
      setupOnlineConnection();
    }
  });
  peer.on('disconnected', () => { if (peer && !peer.destroyed) peer.reconnect(); });
  peer.on('error', (err) => {
    console.error('Peer error:', err);
    if (err.type === 'unavailable-id' && !onlineConnected && onlineRetryCount < 10) {
      /* 大厅刚释放同一 Peer ID，服务器可能还没注销：稍后重新注册 */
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
        setupOnlineConnection();
      }, 2000);
    }
  });
}
function setupOnlineConnection() {
  if (!conn) return;
  const thisConn = conn;
  function onOpen() {
    if (conn !== thisConn) return;
    onlineConnected = true;
    flushOutbox();
    document.getElementById('statusText').textContent = '已连接 — ' + (playerColor === 'w' ? '白方' : '黑方');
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
        setupOnlineConnection();
      }, 1500);
    }
  });
}

/* ===== Init ===== */
/* 先渲染棋盘，再初始化联机：连接失败也只影响同步，不影响棋盘显示 */
renderBoard();
updateUI();
if (!chessEngineOk) {
  document.getElementById('statusText').textContent = '棋盘组件加载失败，已显示初始局面，请刷新页面';
}
if (gameMode === 'online') {
  playStartedAt = Date.now();
  initRequestManager();
  document.getElementById('statusText').textContent = '联机连接中…你执' + (playerColor === 'w' ? '白' : '黑');
  try { initOnline(); } catch (e) {
    console.error('initOnline failed:', e);
    document.getElementById('statusText').textContent = '联机初始化失败，棋盘已显示，请刷新重试';
  }
}

if (gameMode !== 'online') refreshRequestButtons();
if (gameMode === 'ai' && playerColor === 'b') {
  setTimeout(aiMove, 500);
}
