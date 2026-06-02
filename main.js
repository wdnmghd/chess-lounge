/* ===== Chess Lounge — Lobby & Network ===== */

const modal = document.getElementById('online-modal');
const stepCreate = document.getElementById('step-create');
const stepWait = document.getElementById('step-wait');
const stepJoin = document.getElementById('step-join');
const stepConnected = document.getElementById('step-connected');
const myPeerIdEl = document.getElementById('my-peer-id');
const peerIdInput = document.getElementById('peer-id-input');

let peer = null;
let conn = null;
let currentGame = null;
let currentMode = null;

/* ===== Modal Helpers ===== */
function showModal() {
  modal.classList.add('show');
  resetModal();
}

function hideModal() {
  modal.classList.remove('show');
  if (conn) { conn.close(); conn = null; }
  if (peer) { peer.destroy(); peer = null; }
}

function resetModal() {
  stepCreate.classList.remove('hidden');
  stepWait.classList.add('hidden');
  stepJoin.classList.add('hidden');
  stepConnected.classList.add('hidden');
  peerIdInput.value = '';
}

function showStep(step) {
  [stepCreate, stepWait, stepJoin, stepConnected].forEach(s => s.classList.add('hidden'));
  step.classList.remove('hidden');
}

document.querySelector('.modal-backdrop').addEventListener('click', hideModal);
document.querySelector('.modal-close').addEventListener('click', hideModal);

/* ===== Game Card Clicks ===== */
document.querySelectorAll('.game-card').forEach(card => {
  const game = card.dataset.game;
  if (!game || card.classList.contains('coming-soon')) return;

  card.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const mode = btn.dataset.mode;
      currentGame = game;
      currentMode = mode;

      if (mode === 'online') {
        showModal();
      } else if (mode === 'ai') {
        currentGame = game;
        showDifficultyModal();
      } else {
        const url = `${game}.html?mode=${mode}`;
        window.location.href = url;
      }
    });
  });
});

/* ===== PeerJS P2P ===== */
function initPeer() {
  if (peer) peer.destroy();

  peer = new Peer({
    host: 'peerjs.92k.de',
    port: 443,
    secure: true,
    debug: 1
  });

  peer.on('open', (id) => {
    myPeerIdEl.textContent = id;
    showStep(stepWait);
  });

  peer.on('connection', (connection) => {
    conn = connection;
    setupConnection(true); // Host side
  });

  peer.on('error', (err) => {
    console.error('Peer error:', err);
    alert('联机出错: ' + err.message);
    hideModal();
  });
}

function setupConnection(isHost) {
  if (!conn) return;

  conn.on('open', () => {
    showStep(stepConnected);
    setTimeout(() => {
      const hostParam = isHost ? 'true' : 'false';
      const url = `${currentGame}.html?mode=online&host=${hostParam}`;
      sessionStorage.setItem('peerId', peer.id);
      sessionStorage.setItem('connPeerId', conn.peer);
      sessionStorage.setItem('isHost', isHost ? '1' : '0');
      window.location.href = url;
    }, 800);
  });

  conn.on('error', (err) => {
    console.error('Connection error:', err);
    alert('连接出错');
    hideModal();
  });
}

document.getElementById('btn-create-room').addEventListener('click', () => {
  initPeer();
});

document.getElementById('btn-show-join').addEventListener('click', () => {
  showStep(stepJoin);
});

document.getElementById('btn-copy-id').addEventListener('click', () => {
  navigator.clipboard.writeText(myPeerIdEl.textContent).then(() => {
    const btn = document.getElementById('btn-copy-id');
    const old = btn.textContent;
    btn.textContent = '已复制';
    setTimeout(() => btn.textContent = old, 1500);
  });
});

document.getElementById('btn-join-room').addEventListener('click', () => {
  const targetId = peerIdInput.value.trim();
  if (!targetId) return;

  initPeer();

  peer.on('open', () => {
    conn = peer.connect(targetId, { reliable: true });
    setupConnection(false); // Joiner side
  });
});

/* ===== Difficulty Modal ===== */
const diffModal = document.getElementById('difficulty-modal');

function showDifficultyModal() {
  diffModal.classList.add('show');
}

function hideDifficultyModal() {
  diffModal.classList.remove('show');
}

document.getElementById('difficulty-close').addEventListener('click', hideDifficultyModal);
document.querySelector('#difficulty-modal .modal-backdrop').addEventListener('click', hideDifficultyModal);

document.querySelectorAll('.difficulty-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const diff = btn.dataset.diff;
    hideDifficultyModal();
    const url = `${currentGame}.html?mode=ai&difficulty=${diff}`;
    window.location.href = url;
  });
});

/* ===== Nav ===== */
document.querySelectorAll('.nav-link').forEach(link => {
  link.addEventListener('click', (e) => {
    e.preventDefault();
    document.querySelectorAll('.nav-link').forEach(l => l.classList.remove('active'));
    link.classList.add('active');
  });
});
