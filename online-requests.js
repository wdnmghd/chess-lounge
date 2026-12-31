/* Chess Lounge 联机悔棋/投降申请 v20261231g
 * 三款游戏共用：申请发送、对方弹窗 25 秒倒计时（超时默认拒绝）、
 * 拒绝冷却（悔棋 1 分钟 / 投降 2 分钟）、投降开局 2 分钟后解锁、
 * 消息校验与去重。棋盘回退/判负由各游戏通过回调实现。
 *
 * 协议（走现有可靠传输 sendOnline）：
 *   {type:'undo-request'|'surrender-request', gid, reqId, from}
 *   {type:'undo-response'|'surrender-response', gid, reqId, from,
 *    accepted:boolean, reason:'rejected'|'timeout'|'moved'|'busy'|'over'}
 */
(function (global) {
  'use strict';

  var REQUEST_TIMEOUT_MS = 25000;      // 对方弹窗倒计时，超时默认拒绝
  var UNDO_COOLDOWN_MS = 60000;        // 悔棋被拒/超时后 1 分钟才能再申请
  var SURRENDER_UNLOCK_MS = 120000;    // 开局 2 分钟后才能申请投降
  var SURRENDER_COOLDOWN_MS = 120000;  // 投降被拒/超时后 2 分钟才能再发起
  var KINDS = { undo: '悔棋', surrender: '投降' };

  /* 撤销申请方自己的上一手需要回退几手：
   * 刚走完轮到对方 -> 回退 1 手；已轮到自己（对方已回应一手）-> 回退 2 手。
   * 历史不足（自己还没走过）返回 0，表示不可悔棋。 */
  function undoSteps(turnIsRequester, historyLength) {
    var steps = turnIsRequester ? 2 : 1;
    return historyLength >= steps ? steps : 0;
  }

  function isValidRequestMessage(data) {
    if (!data || typeof data !== 'object') return false;
    var m = /^(undo|surrender)-(request|response)$/.exec(data.type || '');
    if (!m) return false;
    if (typeof data.reqId !== 'string' || !data.reqId || data.reqId.length > 80) return false;
    if (data.gid !== undefined && typeof data.gid !== 'number' && typeof data.gid !== 'string') return false;
    if (m[2] === 'response' && typeof data.accepted !== 'boolean') return false;
    return true;
  }

  function fmtRemain(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    return s >= 60 ? Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2) : s + '秒';
  }

  /* opts:
   *   send(msg)                 发送联机消息
   *   getGid()                  当前局号（校验残留消息）
   *   mySide / oppSide          双方标识（校验申请来源，可选）
   *   isActive()                对局进行中（可申请/可弹窗）
   *   canUndoSteps()            可回退手数，0=不可悔棋
   *   gameStartedAt()           开局时间戳（投降解锁用），null=未开局
   *   onAccepted(kind, iAmRequester)  申请被同意后的棋盘处理
   *   confirmSurrender()        投降发送前确认，返回 false 不发送（缺省浏览器 confirm）
   *   onStateChange()           刷新按钮状态
   *   notify(msg)               提示（缺省用自带 toast）
   *   now/setTimeout/clearTimeout/setInterval/clearInterval  测试注入
   */
  function createRequestManager(opts) {
    opts = opts || {};
    var now = opts.now || function () { return Date.now(); };
    var setT = opts.setTimeout || setTimeout;
    var clearT = opts.clearTimeout || clearTimeout;
    var setI = opts.setInterval || setInterval;
    var clearI = opts.clearInterval || clearInterval;
    var send = opts.send || function () {};
    var notify = opts.notify || showToast;

    var outgoing = null;   // {kind, reqId, deadline, timer}
    var incoming = null;   // {kind, reqId, deadline, timer}
    var cooldownUntil = { undo: 0, surrender: 0 };
    var seenReqIds = {};
    var seenCount = 0;
    var counter = 0;
    var tickTimer = null;

    function changed() { if (opts.onStateChange) opts.onStateChange(); }
    function gid() { return opts.getGid ? opts.getGid() : 0; }
    function active() { return !opts.isActive || opts.isActive(); }

    function markSeen(reqId) {
      if (seenReqIds[reqId]) return true;
      seenReqIds[reqId] = true;
      if (++seenCount > 200) { seenReqIds = {}; seenReqIds[reqId] = true; seenCount = 1; }
      return false;
    }

    function startTick() {
      if (tickTimer) return;
      tickTimer = setI(function () {
        changed();
        if (!outgoing && !incoming &&
            cooldownUntil.undo <= now() && cooldownUntil.surrender <= now() &&
            surrenderUnlockRemain() <= 0) {
          clearI(tickTimer); tickTimer = null;
        }
      }, 500);
    }

    function surrenderUnlockRemain() {
      var started = opts.gameStartedAt ? opts.gameStartedAt() : null;
      if (!started) return SURRENDER_UNLOCK_MS;
      return Math.max(0, started + SURRENDER_UNLOCK_MS - now());
    }
    function cooldownRemain(kind) { return Math.max(0, cooldownUntil[kind] - now()); }

    /* 按钮状态：{disabled, label} */
    function buttonState(kind) {
      var name = KINDS[kind];
      if (outgoing && outgoing.kind === kind) {
        return { disabled: true, label: name + '申请中 ' + fmtRemain(outgoing.deadline - now()) };
      }
      if (outgoing || incoming) return { disabled: true, label: name };
      if (!active()) return { disabled: true, label: name };
      if (kind === 'undo' && opts.canUndoSteps && !opts.canUndoSteps()) {
        return { disabled: true, label: name };
      }
      if (kind === 'surrender' && surrenderUnlockRemain() > 0) {
        return { disabled: true, label: '投降(' + fmtRemain(surrenderUnlockRemain()) + '后)' };
      }
      var cd = cooldownRemain(kind);
      if (cd > 0) return { disabled: true, label: name + '冷却 ' + fmtRemain(cd) };
      return { disabled: false, label: name };
    }

    function applyCooldown(kind) {
      cooldownUntil[kind] = now() + (kind === 'undo' ? UNDO_COOLDOWN_MS : SURRENDER_COOLDOWN_MS);
      startTick();
    }

    function clearOutgoing() {
      if (outgoing) { clearT(outgoing.timer); outgoing = null; }
    }
    function clearIncoming() {
      if (incoming) { clearT(incoming.timer); incoming = null; }
      hideModal();
    }

    /* 发起申请。返回 true=已发送 */
    function request(kind) {
      if (!KINDS[kind]) return false;
      if (!active()) { notify('对局未开始或已结束，不能申请' + KINDS[kind]); return false; }
      if (outgoing || incoming) { notify('已有申请待处理，请等对方回应'); return false; }
      if (kind === 'undo' && opts.canUndoSteps && !opts.canUndoSteps()) {
        notify('还没有可悔的棋'); return false;
      }
      if (kind === 'surrender' && surrenderUnlockRemain() > 0) {
        notify('开局 2 分钟后才能申请投降（还差 ' + fmtRemain(surrenderUnlockRemain()) + '）');
        return false;
      }
      var cd = cooldownRemain(kind);
      if (cd > 0) {
        notify(KINDS[kind] + '冷却中，' + fmtRemain(cd) + '后才能再次申请');
        return false;
      }
      if (kind === 'surrender') {
        var confirmed = opts.confirmSurrender ? opts.confirmSurrender()
          : (typeof confirm !== 'undefined' ? confirm('投降是gay确定吗？') : true);
        if (!confirmed) return false; // 取消不发送、不进冷却
      }
      counter++;
      var reqId = (opts.mySide || 'me') + '-' + now().toString(36) + '-' + counter;
      outgoing = { kind: kind, reqId: reqId, deadline: now() + REQUEST_TIMEOUT_MS, timer: null };
      outgoing.timer = setT(function () {
        if (!outgoing || outgoing.reqId !== reqId) return;
        outgoing = null;
        applyCooldown(kind);
        notify('对方 25 秒未回应，' + KINDS[kind] + '申请默认被拒绝，' +
          fmtRemain(cooldownRemain(kind)) + '后才能再次申请');
        changed();
      }, REQUEST_TIMEOUT_MS);
      send({ type: kind + '-request', gid: gid(), reqId: reqId, from: opts.mySide });
      notify('已发送' + KINDS[kind] + '申请，等待对方同意（25 秒）…');
      startTick(); changed();
      return true;
    }

    function respond(kind, reqId, accepted, reason) {
      send({ type: kind + '-response', gid: gid(), reqId: reqId, from: opts.mySide,
             accepted: !!accepted, reason: reason || (accepted ? 'accepted' : 'rejected') });
    }

    /* 我对收到的申请做决定（弹窗按钮/超时/走子作废都走这里） */
    function decideIncoming(accepted, reason) {
      if (!incoming) return;
      var inc = incoming;
      clearIncoming();
      respond(inc.kind, inc.reqId, accepted, reason);
      if (accepted) {
        notify('已同意对方' + KINDS[inc.kind] + '申请');
        if (opts.onAccepted) opts.onAccepted(inc.kind, false);
      } else if (reason === 'timeout') {
        notify('25 秒未回应，已默认拒绝对方' + KINDS[inc.kind] + '申请');
      } else if (reason === 'moved') {
        notify('你已走棋，对方' + KINDS[inc.kind] + '申请自动作废');
      }
      changed();
    }

    /* 处理联机消息，返回 true=已处理 */
    function handleMessage(data) {
      if (!isValidRequestMessage(data)) return false;
      if (opts.getGid && data.gid !== gid()) return true; // 上一局残留，吞掉
      if (opts.oppSide && data.from !== undefined && data.from !== opts.oppSide) return true;
      var m = /^(undo|surrender)-(request|response)$/.exec(data.type);
      var kind = m[1];

      if (m[2] === 'request') {
        if (markSeen(data.reqId)) return true; // 重发去重
        if (!active()) { respond(kind, data.reqId, false, 'over'); return true; }
        if (incoming || outgoing) { respond(kind, data.reqId, false, 'busy'); return true; }
        if (kind === 'undo' && opts.canUndoSteps && !opts.canUndoSteps()) {
          respond(kind, data.reqId, false, 'rejected'); return true;
        }
        incoming = { kind: kind, reqId: data.reqId, deadline: now() + REQUEST_TIMEOUT_MS, timer: null };
        incoming.timer = setT(function () { decideIncoming(false, 'timeout'); }, REQUEST_TIMEOUT_MS);
        showModal(kind, function (accepted) { decideIncoming(accepted); },
          function () { return incoming ? incoming.deadline - now() : 0; });
        startTick(); changed();
        return true;
      }

      /* response */
      if (!outgoing || outgoing.reqId !== data.reqId || outgoing.kind !== kind) return true;
      clearOutgoing();
      if (data.accepted) {
        notify('对方同意了你的' + KINDS[kind] + '申请');
        if (opts.onAccepted) opts.onAccepted(kind, true);
      } else if (data.reason === 'moved') {
        notify('对方已走棋，你的' + KINDS[kind] + '申请自动作废'); // 作废不进冷却
      } else if (data.reason === 'busy') {
        notify('对方正忙，' + KINDS[kind] + '申请未受理');
        applyCooldown(kind);
      } else {
        applyCooldown(kind);
        notify('对方拒绝了你的' + KINDS[kind] + '申请，' +
          fmtRemain(cooldownRemain(kind)) + '后才能再次申请');
      }
      changed();
      return true;
    }

    /* 走子通知：对方走子使我的申请作废；我走子使对方申请作废 */
    function notifyMove(fromRemote) {
      if (fromRemote && outgoing) {
        var kind = outgoing.kind;
        clearOutgoing();
        notify('对方已走棋，你的' + KINDS[kind] + '申请自动作废');
        changed();
      } else if (!fromRemote && incoming) {
        decideIncoming(false, 'moved');
      }
    }

    function isOutgoingPending() { return !!outgoing; }
    function isIncomingPending() { return !!incoming; }

    /* 新对局/回大厅：清申请与冷却 */
    function reset() {
      clearOutgoing(); clearIncoming();
      cooldownUntil = { undo: 0, surrender: 0 };
      changed();
    }
    /* 对局结束：清待处理申请（不进冷却） */
    function gameEnded() {
      clearOutgoing(); clearIncoming();
      changed();
    }

    startTick(); // 投降解锁倒计时需要刷新按钮
    return {
      request: request,
      decideIncoming: decideIncoming,
      handleMessage: handleMessage,
      notifyMove: notifyMove,
      buttonState: buttonState,
      isOutgoingPending: isOutgoingPending,
      isIncomingPending: isIncomingPending,
      cooldownRemain: cooldownRemain,
      surrenderUnlockRemain: surrenderUnlockRemain,
      reset: reset,
      gameEnded: gameEnded,
      _state: function () { return { outgoing: outgoing, incoming: incoming, cooldownUntil: cooldownUntil }; },
    };
  }

  /* ---------- 弹窗与 toast（浏览器） ---------- */
  var modalEl = null, modalTimer = null, toastEl = null, toastTimer = null;
  function ensureDom() {
    if (typeof document === 'undefined' || modalEl) return;
    modalEl = document.createElement('div');
    modalEl.className = 'online-request-modal';
    modalEl.innerHTML =
      '<div class="online-request-card">' +
      '<div class="online-request-title"></div>' +
      '<div class="online-request-count"></div>' +
      '<div class="online-request-bar"><span></span></div>' +
      '<div class="online-request-btns">' +
      '<button type="button" class="online-request-accept">同意</button>' +
      '<button type="button" class="online-request-reject">拒绝</button>' +
      '</div><div class="online-request-hint">超时默认拒绝；直接走棋则申请自动作废</div></div>';
    document.body.appendChild(modalEl);
    toastEl = document.createElement('div');
    toastEl.className = 'online-request-toast';
    document.body.appendChild(toastEl);
  }
  function showModal(kind, onDecide, remainFn) {
    ensureDom();
    if (!modalEl) return;
    modalEl.querySelector('.online-request-title').textContent =
      '对方申请' + KINDS[kind] + '，是否同意？';
    var countEl = modalEl.querySelector('.online-request-count');
    var barEl = modalEl.querySelector('.online-request-bar span');
    modalEl.querySelector('.online-request-accept').onclick = function () { onDecide(true); };
    modalEl.querySelector('.online-request-reject').onclick = function () { onDecide(false); };
    modalEl.classList.add('show');
    clearInterval(modalTimer);
    var paint = function () {
      var remain = Math.max(0, remainFn());
      countEl.textContent = Math.ceil(remain / 1000) + ' 秒';
      barEl.style.width = (remain / REQUEST_TIMEOUT_MS * 100) + '%';
    };
    paint();
    modalTimer = setInterval(paint, 200);
  }
  function hideModal() {
    if (modalEl) modalEl.classList.remove('show');
    clearInterval(modalTimer); modalTimer = null;
  }
  function showToast(msg) {
    ensureDom();
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 3200);
  }

  var api = {
    createRequestManager: createRequestManager,
    undoSteps: undoSteps,
    isValidRequestMessage: isValidRequestMessage,
    fmtRemain: fmtRemain,
    REQUEST_TIMEOUT_MS: REQUEST_TIMEOUT_MS,
    UNDO_COOLDOWN_MS: UNDO_COOLDOWN_MS,
    SURRENDER_UNLOCK_MS: SURRENDER_UNLOCK_MS,
    SURRENDER_COOLDOWN_MS: SURRENDER_COOLDOWN_MS,
    version: 'v20261231g',
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.OnlineRequests = api;
})(typeof window !== 'undefined' ? window : globalThis);
