/* ===== Chess Lounge — 大厅：好友系统 + 房间系统（纯前端 P2P，无服务器） =====
 *
 * 架构说明：
 * - 用户 ID 码：8 位短码存 localStorage，PeerJS 注册为 chesslounge-user-<ID>，
 *   好友凭 ID 码即可找到人（在线探测 / 发邀请）。
 * - 房间：房主另开一个 Peer 注册为 chesslounge-room-<6位房间码>，客人凭房间码
 *   连接进来；房主是房间状态权威，广播成员列表与准备状态。
 * - 开始游戏：双方跳转对应游戏页，沿用现有联机握手约定
 *   （sessionStorage: peerId / connPeerId / isHost，URL: ?mode=online&host=...），
 *   peerId 即各自的用户 Peer ID。
 * - 无后端限制：好友列表/昵称/ID 只存本机浏览器；换设备或清缓存会换新 ID；
 *   对方不在线（没打开大厅）时无法收到邀请，只能复制房间码手动发给对方。
 */
(function () {
  'use strict';

  /* ================= 核心逻辑（纯函数，可独立测试） ================= */
  var USER_PREFIX = 'chesslounge-user-';
  var ROOM_PREFIX = 'chesslounge-room-';
  var CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 去掉易混淆字符 0/O/1/I/L
  var USER_ID_LEN = 8;
  var ROOM_CODE_LEN = 6;
  var ROOM_MAX = 2; // 当前游戏均为双人；结构预留多人扩展
  var GAMES = {
    chess: '国际象棋',
    xiangqi: '中国象棋',
    junqi: '军棋'
  };
  var JUNQI_MODES = { default: '默认模式', chaos: '混乱战斗', open: '全面战斗' };
  var PROFILE_KEY = 'chesslounge.profile.v1';
  var FRIENDS_KEY = 'chesslounge.friends.v1';
  var PENDING_KEY = 'chesslounge.friendRequests.v1'; // 我发出的待处理好友申请

  function generateCode(len, rng) {
    var rand = rng || Math.random;
    var out = '';
    for (var i = 0; i < len; i++) {
      out += CODE_ALPHABET[Math.floor(rand() * CODE_ALPHABET.length) % CODE_ALPHABET.length];
    }
    return out;
  }
  function normalizeCode(s) {
    return String(s == null ? '' : s).trim().toUpperCase().replace(/[\s-]/g, '');
  }
  function isValidUserId(s) {
    s = normalizeCode(s);
    if (s.length !== USER_ID_LEN) return false;
    for (var i = 0; i < s.length; i++) if (CODE_ALPHABET.indexOf(s[i]) < 0) return false;
    return true;
  }
  function isValidRoomCode(s) {
    s = normalizeCode(s);
    if (s.length !== ROOM_CODE_LEN) return false;
    for (var i = 0; i < s.length; i++) if (CODE_ALPHABET.indexOf(s[i]) < 0) return false;
    return true;
  }
  function userPeerId(userId) { return USER_PREFIX + normalizeCode(userId); }
  function roomPeerId(code) { return ROOM_PREFIX + normalizeCode(code); }
  function cleanNickname(s, fallback) {
    s = String(s == null ? '' : s).trim().slice(0, 16);
    return s || fallback || '棋手';
  }

  /* ---- 个人资料（ID + 昵称）持久化 ---- */
  function loadProfile(storage, rng) {
    var raw = null;
    try { raw = storage.getItem(PROFILE_KEY); } catch (e) { /* ignore */ }
    if (raw) {
      try {
        var p = JSON.parse(raw);
        if (p && isValidUserId(p.id)) {
          return { id: normalizeCode(p.id), nickname: cleanNickname(p.nickname, '棋手' + normalizeCode(p.id).slice(-4)) };
        }
      } catch (e) { /* 损坏则重新生成 */ }
    }
    var id = generateCode(USER_ID_LEN, rng);
    var profile = { id: id, nickname: '棋手' + id.slice(-4) };
    saveProfile(storage, profile);
    return profile;
  }
  function saveProfile(storage, profile) {
    try { storage.setItem(PROFILE_KEY, JSON.stringify(profile)); } catch (e) { /* ignore */ }
  }

  /* ---- 好友列表持久化 ---- */
  function loadFriends(storage) {
    try {
      var arr = JSON.parse(storage.getItem(FRIENDS_KEY) || '[]');
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (f) { return f && isValidUserId(f.id); })
        .map(function (f) { return { id: normalizeCode(f.id), remark: String(f.remark || '').slice(0, 16) }; });
    } catch (e) { return []; }
  }
  function saveFriends(storage, friends) {
    try { storage.setItem(FRIENDS_KEY, JSON.stringify(friends)); } catch (e) { /* ignore */ }
  }
  function addFriend(friends, myId, friendId, remark) {
    var id = normalizeCode(friendId);
    if (!isValidUserId(id)) return { ok: false, error: 'ID 码格式不对，应为 8 位字母数字' };
    if (id === normalizeCode(myId)) return { ok: false, error: '不能添加自己为好友' };
    if (friends.some(function (f) { return f.id === id; })) return { ok: false, error: '这位好友已经在列表里了' };
    var next = friends.concat([{ id: id, remark: String(remark || '').trim().slice(0, 16) }]);
    return { ok: true, friends: next };
  }
  function removeFriend(friends, friendId) {
    var id = normalizeCode(friendId);
    return friends.filter(function (f) { return f.id !== id; });
  }

  /* ---- 好友申请制：发出申请 -> 对方同意/拒绝，同意后双方自动互加 ----
     待处理申请存本机：{id, remark, sent}。sent=false 表示对方不在线、
     申请排队待发，对方上线被探测到时自动补发。每次打开大厅把 sent
     重置为 false 重新补发（对方侧去重，不会重复弹窗），保证对方
     上次没处理/没收到时这次能收到。无后端：双方需同时在线才能
     完成申请流程。 */
  function loadPending(storage) {
    try {
      var arr = JSON.parse(storage.getItem(PENDING_KEY) || '[]');
      if (!Array.isArray(arr)) return [];
      var seen = {};
      return arr.filter(function (p) {
        if (!p || !isValidUserId(p.id) || seen[normalizeCode(p.id)]) return false;
        seen[normalizeCode(p.id)] = true;
        return true;
      }).map(function (p) {
        return { id: normalizeCode(p.id), remark: String(p.remark || '').slice(0, 16), sent: false };
      });
    } catch (e) { return []; }
  }
  function savePending(storage, pending) {
    try { storage.setItem(PENDING_KEY, JSON.stringify(pending)); } catch (e) { /* ignore */ }
  }
  function requestFriend(friends, pending, myId, friendId, remark) {
    var id = normalizeCode(friendId);
    if (!isValidUserId(id)) return { ok: false, error: 'ID 码格式不对，应为 8 位字母数字' };
    if (id === normalizeCode(myId)) return { ok: false, error: '不能添加自己为好友' };
    if (friends.some(function (f) { return f.id === id; })) return { ok: false, error: '你们已经是好友了' };
    if (pending.some(function (p) { return p.id === id; })) return { ok: false, error: '已向对方发送过申请，正在等待同意' };
    var next = pending.concat([{ id: id, remark: String(remark || '').trim().slice(0, 16), sent: false }]);
    return { ok: true, pending: next, targetId: id };
  }
  function cancelRequest(pending, friendId) {
    var id = normalizeCode(friendId);
    return pending.filter(function (p) { return p.id !== id; });
  }
  function markRequestSent(pending, friendId, sent) {
    var id = normalizeCode(friendId);
    return pending.map(function (p) {
      return p.id === id ? { id: p.id, remark: p.remark, sent: !!sent } : p;
    });
  }
  /* 申请人收到回复：清待处理；同意则把对方加入好友（备注用申请时填的，
     没填用对方昵称） */
  function resolveRequest(friends, pending, myId, fromId, accepted, fromNickname) {
    var id = normalizeCode(fromId);
    var entry = pending.filter(function (p) { return p.id === id; })[0];
    var nextPending = cancelRequest(pending, id);
    if (!accepted) return { friends: friends, pending: nextPending, added: false, hadPending: !!entry };
    var remark = (entry && entry.remark) || cleanNickname(fromNickname, '');
    var res = addFriend(friends, myId, id, remark === '棋手' ? '' : remark);
    return { friends: res.ok ? res.friends : friends, pending: nextPending, added: res.ok, hadPending: !!entry };
  }
  /* 被申请人同意：把申请人加入本地好友，备注用申请人昵称 */
  function acceptIncoming(friends, myId, fromId, fromNickname) {
    var res = addFriend(friends, myId, fromId, cleanNickname(fromNickname, ''));
    return { friends: res.ok ? res.friends : friends, added: res.ok };
  }
  /* 离线队列补发条件：有未发送的申请且对方被探测到在线 */
  function shouldResend(entry, presenceState) {
    return !!entry && !entry.sent && presenceState === 'online';
  }

  /* ---- 房间状态（房主权威） ---- */
  function RoomState(code, game, junqiMode, host) {
    this.code = normalizeCode(code);
    this.game = GAMES[game] ? game : 'junqi';
    this.junqiMode = JUNQI_MODES[junqiMode] ? junqiMode : 'default';
    this.maxMembers = ROOM_MAX;
    this.started = false;
    this.members = [{ userId: normalizeCode(host.userId), nickname: cleanNickname(host.nickname), isHost: true, ready: false }];
  }
  RoomState.prototype.hostId = function () {
    var h = this.members.filter(function (m) { return m.isHost; })[0];
    return h ? h.userId : null;
  };
  RoomState.prototype.find = function (userId) {
    var id = normalizeCode(userId);
    return this.members.filter(function (m) { return m.userId === id; })[0] || null;
  };
  RoomState.prototype.addMember = function (user) {
    var id = normalizeCode(user && user.userId);
    if (!isValidUserId(id)) return { ok: false, error: 'bad-id', message: '用户 ID 无效' };
    if (this.started) return { ok: false, error: 'started', message: '对局已经开始' };
    if (this.find(id)) return { ok: true, rejoined: true }; // 同一用户重连
    if (this.members.length >= this.maxMembers) return { ok: false, error: 'full', message: '房间已满（双人对局，最多 2 人）' };
    this.members.push({ userId: id, nickname: cleanNickname(user.nickname), isHost: false, ready: false });
    return { ok: true };
  };
  RoomState.prototype.removeMember = function (userId) {
    var id = normalizeCode(userId);
    var before = this.members.length;
    this.members = this.members.filter(function (m) { return m.userId !== id; });
    return this.members.length !== before;
  };
  RoomState.prototype.setReady = function (userId, ready) {
    var m = this.find(userId);
    if (!m) return false;
    m.ready = !!ready;
    return true;
  };
  RoomState.prototype.setGame = function (game, junqiMode) {
    if (GAMES[game]) this.game = game;
    if (JUNQI_MODES[junqiMode]) this.junqiMode = junqiMode;
    this.members.forEach(function (m) { m.ready = false; }); // 换游戏后重新准备
  };
  RoomState.prototype.notReadyNames = function () {
    return this.members.filter(function (m) { return !m.ready; })
      .map(function (m) { return m.nickname; });
  };
  RoomState.prototype.canStart = function () {
    return !this.started && this.members.length >= 2 &&
      this.members.every(function (m) { return m.ready; });
  };
  RoomState.prototype.snapshot = function () {
    return {
      code: this.code, game: this.game, junqiMode: this.junqiMode,
      maxMembers: this.maxMembers, started: this.started,
      members: this.members.map(function (m) {
        return { userId: m.userId, nickname: m.nickname, isHost: m.isHost, ready: m.ready };
      })
    };
  };
  RoomState.fromSnapshot = function (snap) {
    if (!snap || !isValidRoomCode(snap.code) || !Array.isArray(snap.members) || !snap.members.length) return null;
    var host = snap.members.filter(function (m) { return m.isHost; })[0] || snap.members[0];
    var room = new RoomState(snap.code, snap.game, snap.junqiMode, host);
    room.maxMembers = snap.maxMembers || ROOM_MAX;
    room.started = !!snap.started;
    room.members = snap.members.filter(function (m) { return m && isValidUserId(m.userId); })
      .map(function (m) {
        return { userId: normalizeCode(m.userId), nickname: cleanNickname(m.nickname), isHost: !!m.isHost, ready: !!m.ready };
      });
    return room.members.length ? room : null;
  };

  /* ---- 协议消息校验 ---- */
  var MSG_TYPES = ['presence-ping', 'presence-ack', 'invite', 'invite-response',
    'friend-request', 'friend-response', 'friend-removed',
    'room-join', 'room-state', 'room-ready', 'room-start', 'room-leave',
    'room-kick', 'room-error', 'room-closed'];
  function validateMessage(data) {
    if (!data || typeof data !== 'object' || MSG_TYPES.indexOf(data.type) < 0) return false;
    switch (data.type) {
      case 'presence-ping':
      case 'presence-ack':
      case 'room-join':
        return isValidUserId(data.userId);
      case 'invite':
        return isValidUserId(data.fromId) && isValidRoomCode(data.roomCode) && !!GAMES[data.game];
      case 'invite-response':
        return typeof data.accepted === 'boolean' && isValidRoomCode(data.roomCode);
      case 'friend-request':
      case 'friend-removed':
        return isValidUserId(data.fromId);
      case 'friend-response':
        return isValidUserId(data.fromId) && typeof data.accepted === 'boolean';
      case 'room-state':
        return !!RoomState.fromSnapshot(data.room);
      case 'room-ready':
        return isValidUserId(data.userId) && typeof data.ready === 'boolean';
      case 'room-start':
        return isValidRoomCode(data.roomCode) && !!GAMES[data.game] &&
          isValidUserId(data.hostId) && isValidUserId(data.guestId);
      case 'room-leave':
        return isValidUserId(data.userId);
      case 'room-kick':
      case 'room-closed':
        return true;
      case 'room-error':
        return typeof data.message === 'string';
      default:
        return false;
    }
  }
  function buildInvite(from, room) {
    return {
      type: 'invite', fromId: normalizeCode(from.id), fromNickname: cleanNickname(from.nickname),
      roomCode: normalizeCode(room.code), game: room.game,
      junqiMode: room.junqiMode || 'default'
    };
  }
  function gameUrl(game, isHost, junqiMode) {
    var url = game + '.html?mode=online&host=' + (isHost ? 'true' : 'false');
    if (game === 'junqi') url += '&gameMode=' + (JUNQI_MODES[junqiMode] ? junqiMode : 'default') + '&room=1';
    return url;
  }

  /* 重连退避：2s/5s/10s/20s，之后保持 20s；成功上线后计数清零 */
  var RECONNECT_DELAYS = [2000, 5000, 10000, 20000];
  function reconnectDelay(attempt) {
    var i = Math.max(0, Math.min(attempt, RECONNECT_DELAYS.length - 1));
    return RECONNECT_DELAYS[i];
  }

  var core = {
    USER_PREFIX: USER_PREFIX, ROOM_PREFIX: ROOM_PREFIX,
    generateCode: generateCode, normalizeCode: normalizeCode,
    isValidUserId: isValidUserId, isValidRoomCode: isValidRoomCode,
    userPeerId: userPeerId, roomPeerId: roomPeerId, cleanNickname: cleanNickname,
    loadProfile: loadProfile, saveProfile: saveProfile,
    loadFriends: loadFriends, saveFriends: saveFriends,
    addFriend: addFriend, removeFriend: removeFriend,
    loadPending: loadPending, savePending: savePending,
    requestFriend: requestFriend, cancelRequest: cancelRequest,
    markRequestSent: markRequestSent, resolveRequest: resolveRequest,
    acceptIncoming: acceptIncoming, shouldResend: shouldResend,
    RoomState: RoomState, validateMessage: validateMessage,
    buildInvite: buildInvite, gameUrl: gameUrl,
    RECONNECT_DELAYS: RECONNECT_DELAYS, reconnectDelay: reconnectDelay,
    GAMES: GAMES, JUNQI_MODES: JUNQI_MODES, ROOM_MAX: ROOM_MAX
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = core; }
  if (typeof document === 'undefined') return;

  /* ================= 大厅界面与网络 ================= */
  /* PeerJS 官方云信令（0.peerjs.com，不传 host）+ ICE 配置，四页面必须完全一致，
       否则跨页/跨设备连不上。STUN 多备；TURN 兜底 NAT 打不通（校园网/移动网/
       对称 NAT 常见，只有 STUN 时数据通道建不起来）：Open Relay Project 公共免费
       TURN（openrelayproject 公共凭据），可能限速或不稳定，另保留 PeerJS 官方
       TURN 作备。棋类数据量小，公共 TURN 足够。 */
  var PEER_OPTS = { debug: 1, config: { iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
      { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
      { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
      { urls: 'turns:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
      { urls: 'turn:0.peerjs.com:3478', username: 'peerjs', credential: 'peerjsp' }
    ] } };
  var APP_VERSION = 'v20261231e'; // 与 index.html 版本标识、资源 ?v= 同步
  var PROBE_TIMEOUT = 8000;  // 好友探测超时：跨网建连慢，4 秒常误判离线
  var JOIN_TIMEOUT = 15000;  // 加入房间超时（含 TURN 中继建连）
  var profile = loadProfile(localStorage);
  var friends = loadFriends(localStorage);
  var pendingRequests = loadPending(localStorage); // 我发出的待处理申请
  var presence = {}; // friendId -> 'online' | 'offline' | 'unknown'
  friends.forEach(function (f) { presence[f.id] = 'unknown'; });
  pendingRequests.forEach(function (p) { presence[p.id] = 'unknown'; });
  var incomingRequests = [];   // 收到待我处理的好友申请队列 {msg, conn}
  var rejectedThisSession = {}; // 本次会话拒绝过的人，不再重复弹窗
  var sendingRequests = {};    // 正在发送申请的 targetId，防并发重复发

  var userPeer = null;        // 我的用户 Peer（好友找我靠它）
  var userPeerReady = false;
  var pendingProbes = {};     // peerId -> {resolve, timer}
  var room = null;            // {role, state:RoomState, roomPeer, conns:{userId:conn}, conn}
  var currentGame = 'junqi';  // 点卡片“联机”时预选的游戏
  var pendingInvite = null;   // 收到的邀请 {msg, conn}
  var probing = false;
  var reconnectAttempt = 0;   // 已连续失败次数，成功上线清零
  var reconnectTimer = null;
  var openTimer = null;       // 上线超时看门狗
  var duplicateTab = false;   // BroadcastChannel 检测到同浏览器另一大厅标签页

  function $(id) { return document.getElementById(id); }
  var toastTimer = null;
  function toast(msg, ms) {
    var el = $('lobbyToast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, ms || 3200);
  }
  function copyText(text, okMsg) {
    function done() { toast(okMsg || '已复制'); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallback(); });
    } else fallback();
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { toast('复制失败，请手动复制：' + text); }
      ta.remove();
    }
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- 我的 ID / 昵称 ---------- */
  function renderProfile() {
    $('myNickname').value = profile.nickname;
    $('myUserId').textContent = profile.id;
  }
  function setSelfStatus(text, cls) {
    var el = $('selfStatus');
    el.textContent = '';
    el.className = 'presence-dot ' + (cls || 'unknown');
    $('selfStatusText').textContent = text;
  }

  function scheduleReconnect(reason) {
    if (reconnectTimer) return;
    var delay = reconnectDelay(reconnectAttempt);
    reconnectAttempt++;
    setSelfStatus('离线，' + Math.round(delay / 1000) + ' 秒后自动重连（第 ' +
      reconnectAttempt + ' 次）' + (reason ? '：' + reason : ''), 'offline');
    $('btnReconnect').classList.remove('hidden');
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null;
      initUserPeer();
    }, delay);
  }

  function initUserPeer() {
    if (typeof Peer === 'undefined') {
      setSelfStatus('联机组件未加载（网络问题），好友/房间暂不可用；刷新页面重试', 'offline');
      $('btnReconnect').classList.remove('hidden');
      return;
    }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (openTimer) { clearTimeout(openTimer); openTimer = null; }
    if (userPeer) { try { userPeer.destroy(); } catch (e) {} userPeer = null; }
    userPeerReady = false;
    setSelfStatus(reconnectAttempt ? '正在重连（第 ' + reconnectAttempt + ' 次）…' : '正在上线…', 'unknown');
    var peer;
    try {
      peer = new Peer(userPeerId(profile.id), PEER_OPTS);
    } catch (e) {
      scheduleReconnect(e.message);
      return;
    }
    userPeer = peer;
    // 看门狗：12 秒没 open 就判定服务器不可达，销毁重连，避免永远卡在“正在上线”
    openTimer = setTimeout(function () {
      if (userPeer === peer && !userPeerReady) {
        try { peer.destroy(); } catch (e) {}
        if (userPeer === peer) userPeer = null;
        scheduleReconnect('联机服务器无响应');
      }
    }, 12000);
    peer.on('open', function () {
      if (userPeer !== peer) return;
      if (openTimer) { clearTimeout(openTimer); openTimer = null; }
      userPeerReady = true;
      reconnectAttempt = 0;
      $('btnReconnect').classList.add('hidden');
      setSelfStatus('在线，好友可以邀请你', 'online');
      flushPendingRequests(); // 补发排队中的好友申请
      refreshPresence();
    });
    peer.on('connection', function (conn) { handleIncoming(conn); });
    peer.on('disconnected', function () {
      if (userPeer !== peer) return;
      var wasReady = userPeerReady;
      userPeerReady = false;
      // 先试 PeerJS 自带 reconnect（保留 ID）；5 秒没恢复就整 Peer 重建走退避
      setSelfStatus('连接中断，正在重连…', 'unknown');
      try { peer.reconnect(); } catch (e) {}
      setTimeout(function () {
        if (userPeer === peer && !userPeerReady && !peer.destroyed) {
          try { peer.destroy(); } catch (e) {}
          if (userPeer === peer) userPeer = null;
          scheduleReconnect(wasReady ? '连接中断' : '上线未完成');
        }
      }, 5000);
    });
    peer.on('error', function (err) {
      console.error('User peer error:', err);
      if (userPeer !== peer) return;
      if (err.type === 'unavailable-id') {
        // ID 被占：自动重试无用，等用户关掉另一处后手动重新上线
        if (openTimer) { clearTimeout(openTimer); openTimer = null; }
        userPeerReady = false;
        setSelfStatus('你的 ID 已在另一标签页/设备上线，好友邀请会发到那边；关掉那边后点“重新上线”', 'offline');
        $('btnReconnect').classList.remove('hidden');
      } else if (err.type === 'peer-unavailable') {
        // 探测/邀请对方不在线：从错误信息里解析目标 Peer ID，不影响自己在线状态
        var m = /peer\s+(\S+)/i.exec(err.message || '');
        var target = m && m[1];
        if (target && pendingProbes[target]) {
          var p = pendingProbes[target];
          delete pendingProbes[target];
          clearTimeout(p.timer);
          p.resolve('unavailable');
        }
      } else {
        // network/server-error/socket-error 等：无论是否曾上线都走退避重连
        if (openTimer) { clearTimeout(openTimer); openTimer = null; }
        var wasReady = userPeerReady;
        userPeerReady = false;
        try { peer.destroy(); } catch (e) {}
        if (userPeer === peer) userPeer = null;
        scheduleReconnect(wasReady ? '连接出错' : '上线失败');
      }
    });
  }

  /* 收到好友的探测 / 邀请连接 */
  function handleIncoming(conn) {
    conn.on('data', function (data) {
      if (!validateMessage(data)) return;
      if (data.type === 'presence-ping') {
        if (conn.open) conn.send({ type: 'presence-ack', userId: profile.id, nickname: profile.nickname });
        // 顺带把对方标记在线（他在大厅里）；若我有排队申请要发给他，立即补发
        if (presence.hasOwnProperty(data.userId)) { presence[data.userId] = 'online'; renderFriends(); }
        var queued = pendingRequests.filter(function (p) { return p.id === data.userId; })[0];
        if (shouldResend(queued, 'online')) sendFriendRequest(data.userId);
      } else if (data.type === 'invite') {
        showInvite(data, conn);
      } else if (data.type === 'friend-request') {
        handleFriendRequest(data, conn);
      } else if (data.type === 'friend-response') {
        handleFriendResponse(data);
      } else if (data.type === 'friend-removed') {
        if (friends.some(function (f) { return f.id === data.fromId; })) {
          friends = removeFriend(friends, data.fromId);
          saveFriends(localStorage, friends);
          renderFriends();
          toast('对方已将你从好友列表删除');
        }
      }
    });
  }

  /* ---------- 好友申请制 ---------- */
  /* 发送一条待处理申请。对方在线：送达后标记 sent 等待回复，回复走
     同一连接或对方新连接回来；对方不在线/连不通：留在队列（sent=false），
     对方上线被探测到时自动补发。 */
  function sendFriendRequest(targetId) {
    var entry = pendingRequests.filter(function (p) { return p.id === targetId; })[0];
    if (!entry || entry.sent || sendingRequests[targetId]) return;
    if (!userPeerReady) { renderFriends(); return; } // 自己上线后 flush 会补发
    sendingRequests[targetId] = true;
    var target = userPeerId(targetId);
    var conn = userPeer.connect(target, { reliable: true, metadata: { kind: 'friend-request' } });
    var settled = false;
    function finish(delivered) {
      if (settled) return;
      settled = true;
      delete sendingRequests[targetId];
      delete pendingProbes[target];
      pendingRequests = markRequestSent(pendingRequests, targetId, delivered);
      savePending(localStorage, pendingRequests);
      presence[targetId] = delivered ? 'online' : 'offline';
      renderFriends();
      if (!delivered) try { conn.close(); } catch (e) {}
    }
    pendingProbes[target] = {
      timer: setTimeout(function () { finish(false); }, 10000),
      resolve: function () { finish(false); } // peer-unavailable：对方不在线
    };
    conn.on('open', function () {
      conn.send({ type: 'friend-request', fromId: profile.id, fromNickname: profile.nickname });
      clearTimeout(pendingProbes[target] && pendingProbes[target].timer);
      finish(true);
      toast('好友申请已发送，等待对方同意');
    });
    conn.on('data', function (data) {
      if (validateMessage(data) && data.type === 'friend-response') {
        handleFriendResponse(data);
        try { conn.close(); } catch (e) {}
      }
    });
    conn.on('error', function () { finish(false); });
  }
  function flushPendingRequests() {
    pendingRequests.slice().forEach(function (p) { if (!p.sent) sendFriendRequest(p.id); });
  }
  /* 收到好友申请：已是好友自动回同意（帮对方同步）；本次会话拒绝过
     自动回拒绝不弹窗；重复申请只弹一次（更新为最新连接） */
  function handleFriendRequest(msg, conn) {
    if (msg.fromId === profile.id) return;
    presence[msg.fromId] = 'online';
    if (friends.some(function (f) { return f.id === msg.fromId; })) {
      respondFriendRequest(msg, conn, true);
      return;
    }
    if (rejectedThisSession[msg.fromId]) {
      respondFriendRequest(msg, conn, false);
      return;
    }
    var existing = incomingRequests.filter(function (r) { return r.msg.fromId === msg.fromId; })[0];
    if (existing) { existing.msg = msg; existing.conn = conn; return; }
    incomingRequests.push({ msg: msg, conn: conn });
    showNextFriendRequest();
  }
  function showNextFriendRequest() {
    if (!incomingRequests.length) {
      $('friend-request-modal').classList.remove('show');
      return;
    }
    var msg = incomingRequests[0].msg;
    $('friendRequestText').textContent = (msg.fromNickname || '棋手') + '（ID：' + msg.fromId +
      '）想加你为好友，同意后你们会自动互加好友。';
    $('friend-request-modal').classList.add('show');
  }
  function respondFriendRequest(msg, conn, accepted) {
    var payload = { type: 'friend-response', fromId: profile.id, fromNickname: profile.nickname, accepted: accepted };
    if (conn && conn.open) { conn.send(payload); return; }
    // 原连接已断：新开连接回给申请人
    if (!userPeerReady) return;
    var back = userPeer.connect(userPeerId(msg.fromId), { reliable: true, metadata: { kind: 'friend-response' } });
    back.on('open', function () {
      back.send(payload);
      setTimeout(function () { try { back.close(); } catch (e) {} }, 1000);
    });
  }
  function decideFriendRequest(accepted) {
    var req = incomingRequests.shift();
    if (!req) return;
    var msg = req.msg;
    if (accepted) {
      var res = acceptIncoming(friends, profile.id, msg.fromId, msg.fromNickname);
      friends = res.friends;
      saveFriends(localStorage, friends);
      presence[msg.fromId] = 'online';
      // 若我也向对方发过申请，一并清除（已互加）
      pendingRequests = cancelRequest(pendingRequests, msg.fromId);
      savePending(localStorage, pendingRequests);
      toast('已同意，你们现在是好友了');
    } else {
      rejectedThisSession[msg.fromId] = true;
      toast('已拒绝对方的好友申请');
    }
    respondFriendRequest(msg, req.conn, accepted);
    renderFriends();
    showNextFriendRequest();
  }
  /* 申请人收到回复 */
  function handleFriendResponse(data) {
    var res = resolveRequest(friends, pendingRequests, profile.id, data.fromId, data.accepted, data.fromNickname);
    if (!res.hadPending && !data.accepted) return; // 无对应申请的拒绝忽略
    friends = res.friends;
    pendingRequests = res.pending;
    saveFriends(localStorage, friends);
    savePending(localStorage, pendingRequests);
    if (data.accepted) {
      presence[data.fromId] = 'online';
      toast('对方同意了好友申请，你们现在是好友了');
      refreshPresence();
    } else {
      toast('对方拒绝了好友申请');
    }
    renderFriends();
  }

  /* ---------- 好友列表与在线状态 ---------- */
  function friendLabel(f) { return f.remark || f.id; }
  function renderFriends() {
    var list = $('friendList');
    var html = '';
    if (!friends.length && !pendingRequests.length) {
      html = '<p class="social-empty">还没有好友。把你的 ID 码发给朋友，或输入朋友的 ID 码发送好友申请，对方同意后自动互加。</p>';
    }
    html += friends.map(function (f) {
      var st = presence[f.id] || 'unknown';
      var stText = st === 'online' ? '在线' : st === 'offline' ? '离线' : st === 'checking' ? '检测中…' : '未知';
      var inviteBtn = (room && room.role === 'host')
        ? '<button class="mini-btn accent" data-invite="' + f.id + '">邀请进房</button>' : '';
      return '<div class="friend-row">' +
        '<span class="presence-dot ' + st + '" title="' + stText + '"></span>' +
        '<span class="friend-name">' + esc(friendLabel(f)) + '</span>' +
        '<span class="friend-id">' + f.id + ' · ' + stText + '</span>' +
        inviteBtn +
        '<button class="mini-btn danger" data-remove-friend="' + f.id + '">删除</button>' +
        '</div>';
    }).join('');
    if (pendingRequests.length) {
      html += '<p class="social-hint">待处理申请</p>' + pendingRequests.map(function (p) {
        var stText = p.sent ? '已发送，等待对方同意' : '对方不在线，上线后自动发送';
        return '<div class="friend-row">' +
          '<span class="presence-dot unknown"></span>' +
          '<span class="friend-name">' + esc(p.remark || p.id) + '</span>' +
          '<span class="friend-id">' + p.id + ' · ' + stText + '</span>' +
          '<button class="mini-btn danger" data-cancel-request="' + p.id + '">撤销申请</button>' +
          '</div>';
      }).join('');
    }
    list.innerHTML = html;
    list.querySelectorAll('[data-remove-friend]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var fid = btn.dataset.removeFriend;
        friends = removeFriend(friends, fid);
        saveFriends(localStorage, friends);
        renderFriends();
        // 对方在线时同步删除；不在线则对方列表仍保留（无后端无法同步）
        if (userPeerReady) {
          var conn = userPeer.connect(userPeerId(fid), { reliable: true, metadata: { kind: 'friend-removed' } });
          conn.on('open', function () {
            conn.send({ type: 'friend-removed', fromId: profile.id });
            setTimeout(function () { try { conn.close(); } catch (e) {} }, 1000);
          });
        }
        toast('已删除好友（对方在线时会同步删除，不在线时对方列表仍保留）');
      });
    });
    list.querySelectorAll('[data-cancel-request]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        pendingRequests = cancelRequest(pendingRequests, btn.dataset.cancelRequest);
        savePending(localStorage, pendingRequests);
        renderFriends();
        toast('已撤销好友申请');
      });
    });
    list.querySelectorAll('[data-invite]').forEach(function (btn) {
      btn.addEventListener('click', function () { inviteFriend(btn.dataset.invite); });
    });
  }

  /* 节制地探测好友在线状态：串行、每个 8 秒超时，手动刷新或上线时触发。
     结果区分原因：unavailable=对方不在同一信令服务器（没开大厅/缓存旧版），
     timeout=信令能找到人但数据通道打不通（多半 NAT/网络问题）。 */
  function probeFriend(friendId) {
    return new Promise(function (resolve) {
      if (!userPeerReady) return resolve({ ok: false, reason: 'self-offline' });
      var target = userPeerId(friendId);
      if (pendingProbes[target]) return resolve({ ok: false, reason: 'busy' });
      var conn = userPeer.connect(target, { reliable: true, metadata: { kind: 'presence' } });
      var done = false;
      function finish(ok, reason) {
        if (done) return;
        done = true;
        delete pendingProbes[target];
        try { conn.close(); } catch (e) {}
        resolve({ ok: ok, reason: reason || (ok ? 'online' : 'timeout') });
      }
      pendingProbes[target] = {
        resolve: function (reason) { finish(false, reason || 'unavailable'); },
        timer: setTimeout(function () { finish(false, 'timeout'); }, PROBE_TIMEOUT)
      };
      conn.on('open', function () {
        conn.send({ type: 'presence-ping', userId: profile.id, nickname: profile.nickname });
      });
      conn.on('data', function (data) {
        if (validateMessage(data) && data.type === 'presence-ack' && data.userId === friendId) finish(true);
      });
      conn.on('error', function () { finish(false, 'error'); });
    });
  }
  function refreshPresence(manual) {
    // 探测对象含待申请的人：探测到在线就自动补发排队的申请
    var targets = friends.concat(pendingRequests.filter(function (p) { return !p.sent; }));
    if (probing || !userPeerReady || !targets.length) return;
    probing = true;
    var queue = targets.slice();
    var reasons = {};
    (function next() {
      var f = queue.shift();
      if (!f) {
        probing = false;
        renderFriends();
        if (manual && reasons.unavailable) {
          toast('有好友显示离线：对方可能没打开大厅，或开着缓存旧版（不在同一联机服务器）。请双方都按 Ctrl+F5 刷新，确认大厅版本同为 ' + APP_VERSION + ' 再刷新状态', 7000);
        } else if (manual && (reasons.timeout || reasons.error)) {
          toast('有好友连不通：多半是网络/NAT 问题。试试换网络、关 VPN，或用手机流量开大厅再测', 7000);
        }
        return;
      }
      presence[f.id] = 'checking';
      renderFriends();
      probeFriend(f.id).then(function (r) {
        presence[f.id] = r.ok ? 'online' : 'offline';
        if (!r.ok) reasons[r.reason] = true;
        renderFriends();
        var queued = pendingRequests.filter(function (p) { return p.id === f.id; })[0];
        if (shouldResend(queued, presence[f.id])) sendFriendRequest(f.id);
        next();
      });
    })();
  }

  /* ---------- 邀请好友 ---------- */
  function inviteFriend(friendId) {
    if (!room || room.role !== 'host') { toast('先创建房间，再邀请好友'); return; }
    if (!userPeerReady) { toast('你还没上线成功，邀请发不出去；可复制房间码 ' + room.state.code + ' 手动发给好友'); return; }
    if (room.state.members.length >= room.state.maxMembers) { toast('房间已满'); return; }
    var target = userPeerId(friendId);
    var conn = userPeer.connect(target, { reliable: true, metadata: { kind: 'invite' } });
    var settled = false;
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      presence[friendId] = 'offline';
      renderFriends();
      toast('邀请没送达：网络可能打不通（换网络/关 VPN/手机流量试试），也可复制房间码 ' + room.state.code + ' 手动发给对方', 6000);
      try { conn.close(); } catch (e) {}
    }, 15000);
    pendingProbes[target] = {
      timer: timer,
      resolve: function () { // peer-unavailable
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        presence[friendId] = 'offline';
        renderFriends();
        toast('好友不在线：没打开大厅，或开着缓存旧版。请对方 Ctrl+F5 刷新确认版本 ' + APP_VERSION + '；也可复制房间码 ' + room.state.code + ' 手动发', 6000);
      }
    };
    conn.on('open', function () {
      presence[friendId] = 'online';
      conn.send(buildInvite(profile, room.state));
      toast('邀请已发送，等待对方确认…');
    });
    conn.on('data', function (data) {
      if (!validateMessage(data) || data.type !== 'invite-response') return;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      delete pendingProbes[target];
      toast(data.accepted ? '对方接受了邀请，正在加入房间…' : '对方拒绝了邀请');
      try { conn.close(); } catch (e) {}
    });
  }

  function showInvite(msg, conn) {
    pendingInvite = { msg: msg, conn: conn };
    $('inviteText').textContent = (msg.fromNickname || msg.fromId) + ' 邀请你玩' +
      GAMES[msg.game] + (msg.game === 'junqi' ? '（' + JUNQI_MODES[msg.junqiMode] + '）' : '') +
      '，房间码 ' + msg.roomCode;
    $('invite-modal').classList.add('show');
  }
  function respondInvite(accepted) {
    if (!pendingInvite) return;
    var msg = pendingInvite.msg, conn = pendingInvite.conn;
    pendingInvite = null;
    $('invite-modal').classList.remove('show');
    if (conn && conn.open) {
      conn.send({ type: 'invite-response', accepted: accepted, roomCode: msg.roomCode });
    }
    if (accepted) {
      if (room) leaveRoom(true);
      openRoomModal(msg.game);
      joinRoom(msg.roomCode);
    }
  }

  /* ---------- 房间系统 ---------- */
  function openRoomModal(game) {
    currentGame = GAMES[game] ? game : currentGame;
    $('roomGameSelect').value = currentGame;
    syncJunqiModeRow();
    $('room-modal').classList.add('show');
    if (!room) showRoomStep('choose');
  }
  function closeRoomModal() {
    $('room-modal').classList.remove('show');
  }
  function showRoomStep(step) {
    ['choose', 'lobby'].forEach(function (s) {
      $('room-step-' + s).classList.toggle('hidden', s !== step);
    });
  }
  function syncJunqiModeRow() {
    $('junqiModeRow').classList.toggle('hidden', $('roomGameSelect').value !== 'junqi');
  }

  function createRoom() {
    if (typeof Peer === 'undefined') { toast('联机组件未加载，请刷新页面后重试'); return; }
    // 房间 Peer 独立注册，不等用户 Peer 上线；但邀请好友需要自己在线
    if (!userPeerReady) toast('提示：你还没上线成功，房间可先创建，邀请好友需等在线');
    if (room) { toast('你已经在房间里了'); return; }
    var game = $('roomGameSelect').value;
    var junqiMode = $('junqiModeSelect').value;
    tryCreateRoom(game, junqiMode, 0);
  }
  function tryCreateRoom(game, junqiMode, attempt) {
    var code = generateCode(ROOM_CODE_LEN);
    var roomPeer = new Peer(roomPeerId(code), PEER_OPTS);
    var opened = false;
    var createTimer = setTimeout(function () {
      if (!opened) {
        try { roomPeer.destroy(); } catch (e) {}
        toast('创建房间超时：联机服务器无响应，请检查网络后点“创建房间”重试');
      }
    }, 12000);
    roomPeer.on('open', function () {
      opened = true;
      clearTimeout(createTimer);
      room = {
        role: 'host',
        state: new RoomState(code, game, junqiMode, { userId: profile.id, nickname: profile.nickname }),
        roomPeer: roomPeer,
        conns: {}
      };
      roomPeer.on('connection', handleRoomJoinConn);
      roomPeer.on('disconnected', function () {
        if (!roomPeer.destroyed) { try { roomPeer.reconnect(); } catch (e) {} }
      });
      showRoomStep('lobby');
      renderRoom();
      renderFriends(); // 好友列表出现“邀请进房”
      toast('房间已创建，房间码 ' + code);
    });
    roomPeer.on('error', function (err) {
      console.error('Room peer error:', err);
      if (!opened && err.type === 'unavailable-id' && attempt < 5) {
        try { roomPeer.destroy(); } catch (e) {}
        tryCreateRoom(game, junqiMode, attempt + 1); // 房间码撞了，换一个
      } else if (!opened) {
        clearTimeout(createTimer);
        toast('创建房间失败：' + err.message + '，请点“创建房间”重试');
      } else {
        toast('房间连接出错：' + err.message);
      }
    });
  }

  function handleRoomJoinConn(conn) {
    conn.on('data', function (data) {
      if (!room || room.role !== 'host' || !validateMessage(data)) return;
      if (data.type === 'room-join') {
        var res = room.state.addMember({ userId: data.userId, nickname: data.nickname });
        if (!res.ok) {
          if (conn.open) conn.send({ type: 'room-error', message: res.message });
          setTimeout(function () { try { conn.close(); } catch (e) {} }, 300);
          return;
        }
        room.conns[data.userId] = conn;
        conn._userId = data.userId;
        broadcastRoomState();
        renderRoom();
        toast(cleanNickname(data.nickname) + ' 加入了房间');
      } else if (data.type === 'room-ready' && conn._userId === data.userId) {
        room.state.setReady(data.userId, data.ready);
        broadcastRoomState();
        renderRoom();
      } else if (data.type === 'room-leave' && conn._userId === data.userId) {
        removeGuest(data.userId, true);
      }
    });
    conn.on('close', function () {
      if (room && room.role === 'host' && conn._userId) removeGuest(conn._userId, true);
    });
  }
  function removeGuest(userId, notify) {
    if (!room || room.role !== 'host') return;
    var member = room.state.find(userId);
    if (room.conns[userId]) { try { room.conns[userId].close(); } catch (e) {} delete room.conns[userId]; }
    if (room.state.removeMember(userId)) {
      broadcastRoomState();
      renderRoom();
      if (notify && member) toast(member.nickname + ' 离开了房间');
    }
  }
  function broadcastRoomState() {
    if (!room || room.role !== 'host') return;
    var msg = { type: 'room-state', room: room.state.snapshot() };
    Object.keys(room.conns).forEach(function (id) {
      var c = room.conns[id];
      if (c && c.open) c.send(msg);
    });
  }

  function joinRoom(codeRaw) {
    var code = normalizeCode(codeRaw);
    if (!isValidRoomCode(code)) { toast('房间码格式不对，应为 6 位字母数字'); return; }
    if (typeof Peer === 'undefined') { toast('联机组件未加载，请刷新页面后重试'); return; }
    if (room) { toast('你已经在房间里了，先离开当前房间'); return; }
    var target = roomPeerId(code);
    var joined = false;
    var conn = null;
    var connOpened = false; // 数据通道已通但房主没回 room-state，与完全连不上分开提示
    var joinSettled = false;
    function joinFail(reason) {
      if (joined || joinSettled) return;
      joinSettled = true;
      clearTimeout(timer);
      delete pendingProbes[target];
      if (reason === 'unavailable') {
        toast('没找到这个房间：房间码不对、房主已关闭房间，或双方版本不一致（旧版在另一联机服务器）。请双方 Ctrl+F5 刷新，确认大厅版本同为 ' + APP_VERSION + '，再核对房间码', 8000);
      } else if (connOpened) {
        toast('已连上房主但房间没响应：房主可能开着旧版页面，请房主 Ctrl+F5 刷新后重新创建房间', 7000);
      } else {
        toast('加入房间超时：网络打不通（NAT 问题）。试试换网络、关 VPN，或用手机流量；也确认双方版本同为 ' + APP_VERSION, 8000);
      }
      if (conn) { try { conn.close(); } catch (e) {} }
    }
    var timer = setTimeout(function () { joinFail('timeout'); }, JOIN_TIMEOUT);
    pendingProbes[target] = {
      timer: timer,
      resolve: function () { joinFail('unavailable'); }
    };
    function wireJoinConn(c) {
      conn = c;
      c.on('open', function () {
        connOpened = true;
        c.send({ type: 'room-join', userId: profile.id, nickname: profile.nickname });
      });
      c.on('error', function () { if (!joined) joinFail('error'); });
      c.on('data', function (data) {
        if (!validateMessage(data)) return;
        if (data.type === 'room-error') {
          joinSettled = true;
          clearTimeout(timer);
          delete pendingProbes[target];
          toast(data.message);
          try { c.close(); } catch (e) {}
        } else if (data.type === 'room-state') {
          var state = RoomState.fromSnapshot(data.room);
          if (!state) return;
          if (!joined) {
            joined = true;
            clearTimeout(timer);
            delete pendingProbes[target];
            room = { role: 'guest', state: state, conn: c };
            showRoomStep('lobby');
            toast('已加入房间 ' + code);
          } else if (room && room.role === 'guest') {
            room.state = state;
          }
          renderRoom();
        } else if (data.type === 'room-start') {
          startGame(data);
        } else if (data.type === 'room-kick') {
          toast('你被房主移出了房间');
          exitRoomLocal();
        } else if (data.type === 'room-closed') {
          toast('房主已关闭房间');
          exitRoomLocal();
        }
      });
      c.on('close', function () {
        if (joined && room && room.role === 'guest' && !room.starting) {
          toast('与房主的连接已断开');
          exitRoomLocal();
        }
      });
    }
    if (userPeerReady) {
      wireJoinConn(userPeer.connect(target, { reliable: true, metadata: { kind: 'room-join' } }));
    } else {
      // 自己没上线时用临时 Peer 连接房间，不被上线状态卡死
      // （进游戏页时会用正式 ID 重新注册；好友邀请仍需正式上线）
      toast('你还没上线成功，正在用临时连接加入房间…');
      var joinPeer = new Peer(PEER_OPTS);
      var started = false;
      joinPeer.on('open', function () {
        if (started) return;
        started = true;
        wireJoinConn(joinPeer.connect(target, { reliable: true, metadata: { kind: 'room-join' } }));
      });
      joinPeer.on('error', function (err) {
        if (err.type === 'peer-unavailable') {
          var pr = pendingProbes[target];
          if (pr) { delete pendingProbes[target]; pr.resolve(); }
        } else if (!joined) {
          clearTimeout(timer);
          toast('加入房间失败：' + err.message + '，请重试');
        }
      });
    }
  }

  function exitRoomLocal() {
    room = null;
    showRoomStep('choose');
    renderFriends();
  }
  function leaveRoom(silent) {
    if (!room) return;
    if (room.role === 'host') {
      Object.keys(room.conns).forEach(function (id) {
        var c = room.conns[id];
        if (c && c.open) c.send({ type: 'room-closed' });
        try { c.close(); } catch (e) {}
      });
      try { room.roomPeer.destroy(); } catch (e) {}
      if (!silent) toast('房间已关闭');
    } else {
      if (room.conn && room.conn.open) room.conn.send({ type: 'room-leave', userId: profile.id });
      try { room.conn.close(); } catch (e) {}
      if (!silent) toast('已离开房间');
    }
    exitRoomLocal();
  }

  function renderRoom() {
    if (!room) return;
    var st = room.state;
    $('roomCodeText').textContent = st.code;
    $('roomGameText').textContent = GAMES[st.game] +
      (st.game === 'junqi' ? ' · ' + JUNQI_MODES[st.junqiMode] : '');
    $('roomMemberList').innerHTML = st.members.map(function (m) {
      var me = m.userId === profile.id;
      var kick = (room.role === 'host' && !m.isHost)
        ? '<button class="mini-btn danger" data-kick="' + m.userId + '">踢出</button>' : '';
      return '<div class="member-row">' +
        '<span class="member-name">' + esc(m.nickname) + (me ? '（我）' : '') + '</span>' +
        (m.isHost ? '<span class="member-tag">房主</span>' : '') +
        '<span class="member-ready ' + (m.ready ? 'yes' : 'no') + '">' +
        (m.ready ? '✓ 已准备' : '未准备') + '</span>' + kick + '</div>';
    }).join('') +
      (st.members.length < st.maxMembers
        ? '<div class="member-row empty">等待玩家加入…把房间码或邀请发给朋友</div>' : '');
    $('roomMemberList').querySelectorAll('[data-kick]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.dataset.kick;
        var c = room.conns[id];
        if (c && c.open) c.send({ type: 'room-kick' });
        removeGuest(id, true);
      });
    });
    // 房主在房间内直接邀请好友（好友面板在弹窗后面点不到）
    var inviteBox = $('roomInviteList');
    if (room.role === 'host' && friends.length && st.members.length < st.maxMembers) {
      inviteBox.innerHTML = '<p class="social-hint" style="margin:10px 0 4px">邀请好友进房：</p>' +
        friends.map(function (f) {
          var s = presence[f.id] || 'unknown';
          return '<div class="friend-row"><span class="presence-dot ' + s + '"></span>' +
            '<span class="friend-name">' + esc(friendLabel(f)) + '</span>' +
            '<span class="friend-id">' + f.id + '</span>' +
            '<button class="mini-btn accent" data-room-invite="' + f.id + '">邀请</button></div>';
        }).join('');
      inviteBox.querySelectorAll('[data-room-invite]').forEach(function (btn) {
        btn.addEventListener('click', function () { inviteFriend(btn.dataset.roomInvite); });
      });
    } else {
      inviteBox.innerHTML = '';
    }
    var me = st.find(profile.id);
    $('btnReady').textContent = me && me.ready ? '取消准备' : '准备';
    var startBtn = $('btnStartGame');
    if (room.role === 'host') {
      startBtn.classList.remove('hidden');
      startBtn.disabled = !st.canStart();
      $('roomHint').textContent = st.members.length < 2
        ? '还差一位玩家加入'
        : st.canStart() ? '全员已准备，可以开始！'
        : '等待准备：' + st.notReadyNames().join('、');
    } else {
      startBtn.classList.add('hidden');
      $('roomHint').textContent = st.canStart()
        ? '全员已准备，等待房主开始…'
        : '点“准备”后，等全员准备、房主开始';
    }
    // 房主在房间里改游戏/模式（会重置准备状态）
    $('roomGameChange').classList.toggle('hidden', room.role !== 'host');
    if (room.role === 'host') {
      $('roomGameSelect2').value = st.game;
      $('junqiModeSelect2').value = st.junqiMode;
      $('junqiModeRow2').classList.toggle('hidden', st.game !== 'junqi');
    }
    renderFriends(); // 邀请按钮随房间状态刷新
  }

  function toggleReady() {
    if (!room) return;
    var me = room.state.find(profile.id);
    if (!me) return;
    var next = !me.ready;
    if (room.role === 'host') {
      room.state.setReady(profile.id, next);
      broadcastRoomState();
      renderRoom();
    } else if (room.conn && room.conn.open) {
      room.conn.send({ type: 'room-ready', userId: profile.id, ready: next });
      // 本地先乐观更新，房主广播会校正
      room.state.setReady(profile.id, next);
      renderRoom();
    }
  }

  function hostStartGame() {
    if (!room || room.role !== 'host') return;
    if (!room.state.canStart()) { toast('需要全员准备后才能开始'); return; }
    var guest = room.state.members.filter(function (m) { return !m.isHost; })[0];
    var msg = {
      type: 'room-start', roomCode: room.state.code, game: room.state.game,
      junqiMode: room.state.junqiMode, hostId: profile.id, guestId: guest.userId
    };
    room.state.started = true;
    Object.keys(room.conns).forEach(function (id) {
      var c = room.conns[id];
      if (c && c.open) c.send(msg);
    });
    startGame(msg);
  }

  /* 双方同步跳转游戏页，沿用现有联机握手约定 */
  function startGame(msg) {
    var isHost = msg.hostId === profile.id;
    var otherId = isHost ? msg.guestId : msg.hostId;
    if (room) room.starting = true;
    sessionStorage.setItem('peerId', userPeerId(profile.id));
    sessionStorage.setItem('connPeerId', userPeerId(otherId));
    sessionStorage.setItem('isHost', isHost ? '1' : '0');
    sessionStorage.setItem('roomCode', msg.roomCode);
    toast('开始游戏，正在进入' + GAMES[msg.game] + '…');
    // 先释放大厅的 Peer ID，游戏页才能用同一 ID 重新注册
    setTimeout(function () {
      if (room && room.roomPeer) { try { room.roomPeer.destroy(); } catch (e) {} }
      if (userPeer) { try { userPeer.destroy(); } catch (e) {} }
      window.location.href = gameUrl(msg.game, isHost, msg.junqiMode);
    }, 1200);
  }

  /* ---------- 界面事件 ---------- */
  function initUI() {
    renderProfile();
    renderFriends();

    $('btnCopyMyId').addEventListener('click', function () {
      copyText(profile.id, 'ID 码已复制，发给朋友让他添加你');
    });
    $('btnSaveNickname').addEventListener('click', function () {
      profile.nickname = cleanNickname($('myNickname').value, profile.nickname);
      saveProfile(localStorage, profile);
      renderProfile();
      toast('昵称已保存');
    });
    $('btnReconnect').addEventListener('click', function () {
      $('btnReconnect').classList.add('hidden');
      reconnectAttempt = 0;
      initUserPeer();
    });
    $('btnRegenId').addEventListener('click', function () {
      if (!confirm('换新 ID 后，朋友列表里别人存的你的旧 ID 就找不到你了，确定要换吗？')) return;
      profile.id = generateCode(USER_ID_LEN);
      saveProfile(localStorage, profile);
      renderProfile();
      initUserPeer();
      toast('已生成新 ID：' + profile.id);
    });

    $('btnAddFriend').addEventListener('click', function () {
      var res = requestFriend(friends, pendingRequests, profile.id,
        $('friendIdInput').value, $('friendRemarkInput').value);
      if (!res.ok) { toast(res.error); return; }
      pendingRequests = res.pending;
      savePending(localStorage, pendingRequests);
      presence[res.targetId] = 'unknown';
      $('friendIdInput').value = '';
      $('friendRemarkInput').value = '';
      renderFriends();
      if (userPeerReady) {
        toast('正在发送好友申请…');
        sendFriendRequest(res.targetId);
      } else {
        toast('你还没上线，申请已排队，上线后自动发送');
      }
    });
    $('btnAcceptFriendRequest').addEventListener('click', function () { decideFriendRequest(true); });
    $('btnRejectFriendRequest').addEventListener('click', function () { decideFriendRequest(false); });
    $('btnRefreshPresence').addEventListener('click', function () {
      toast('正在检测好友在线状态（每人最多约 8 秒）…');
      refreshPresence(true);
    });

    // 游戏卡片
    document.querySelectorAll('.game-card').forEach(function (card) {
      var game = card.dataset.game;
      if (!game || card.classList.contains('coming-soon')) return;
      card.querySelectorAll('.mode-btn').forEach(function (btn) {
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          var mode = btn.dataset.mode;
          if (mode === 'online') openRoomModal(game);
          else if (mode === 'ai') { currentGame = game; $('difficulty-modal').classList.add('show'); }
          else window.location.href = game + '.html?mode=' + mode;
        });
      });
    });
    document.querySelectorAll('.difficulty-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        $('difficulty-modal').classList.remove('show');
        window.location.href = currentGame + '.html?mode=ai&difficulty=' + btn.dataset.diff;
      });
    });
    $('difficulty-close').addEventListener('click', function () {
      $('difficulty-modal').classList.remove('show');
    });

    // 房间模态框
    $('roomGameSelect').addEventListener('change', syncJunqiModeRow);
    $('btnCreateRoom').addEventListener('click', createRoom);
    $('btnJoinRoom').addEventListener('click', function () { joinRoom($('roomCodeInput').value); });
    $('btnCopyRoomCode').addEventListener('click', function () {
      if (room) copyText(room.state.code, '房间码已复制，发给朋友加入');
    });
    $('btnReady').addEventListener('click', toggleReady);
    $('btnStartGame').addEventListener('click', hostStartGame);
    $('btnLeaveRoom').addEventListener('click', function () { leaveRoom(false); });
    $('room-close').addEventListener('click', closeRoomModal);
    document.querySelector('#room-modal .modal-backdrop').addEventListener('click', closeRoomModal);
    function hostChangeGame() {
      if (!room || room.role !== 'host') return;
      room.state.setGame($('roomGameSelect2').value, $('junqiModeSelect2').value);
      broadcastRoomState();
      renderRoom();
      toast('已切换为' + GAMES[room.state.game] + '，请重新准备');
    }
    $('roomGameSelect2').addEventListener('change', hostChangeGame);
    $('junqiModeSelect2').addEventListener('change', hostChangeGame);

    // 邀请弹窗
    $('btnAcceptInvite').addEventListener('click', function () { respondInvite(true); });
    $('btnDeclineInvite').addEventListener('click', function () { respondInvite(false); });

    // 导航
    document.querySelectorAll('.nav-link').forEach(function (link) {
      link.addEventListener('click', function (e) {
        e.preventDefault();
        document.querySelectorAll('.nav-link').forEach(function (l) { l.classList.remove('active'); });
        link.classList.add('active');
        if (link.dataset.view === 'friends') {
          $('social-section').scrollIntoView({ behavior: 'smooth' });
        }
      });
    });

    window.addEventListener('beforeunload', function () {
      if (room && room.role === 'guest' && room.conn && room.conn.open) {
        room.conn.send({ type: 'room-leave', userId: profile.id });
      }
    });
  }

  /* 同浏览器重复打开大厅检测：同 ID 只能一个标签页在线，提前提醒 */
  (function detectDuplicateTab() {
    if (typeof BroadcastChannel === 'undefined') return;
    var tabId = Math.random().toString(36).slice(2);
    var ch = new BroadcastChannel('chesslounge-lobby');
    ch.onmessage = function (ev) {
      var d = ev.data || {};
      if (d.tabId === tabId) return;
      if (d.type === 'hello') {
        ch.postMessage({ type: 'here', tabId: tabId });
        toast('检测到另一个大厅标签页：同一 ID 只能一个在线，建议关掉多余标签页');
      } else if (d.type === 'here' && !duplicateTab) {
        duplicateTab = true;
        toast('你已在另一个标签页打开大厅，同一 ID 只能一个在线；请关掉多余标签页后点“重新上线”');
      }
    };
    ch.postMessage({ type: 'hello', tabId: tabId });
  })();

  initUI();
  initUserPeer();
  // 从军棋页“联机”引导过来：index.html#room-junqi 直接打开房间弹窗
  if (location.hash === '#room-junqi') openRoomModal('junqi');
})();
