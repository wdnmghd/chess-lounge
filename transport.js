/* Chess Lounge 联机传输层 v20261231g
 *
 * 背景：原 PeerJS/WebRTC 在国内网络下 NAT 穿透/ICE 不稳定，频繁断线、
 * 走子消息丢失。棋类数据量极小，改用 MQTT over WebSocket 公共 broker
 * 中继：不需要打洞，只要能连上任意一个 broker 就能互通。
 *
 * 设计：
 * - 同时连接多个公共 broker，消息向所有已连通的 broker 发布、接收端按
 *   uid 去重。任意一个 broker 可达即可通信，单个 broker 抖动/掉线不
 *   影响对局；全部掉线才算断线，且延迟 3 秒才上报，避免状态闪烁。
 * - 对外提供与 PeerJS 相同的 Peer/conn 接口（open/connection/data/
 *   close/error、connect/send/close/destroy/reconnect），大厅与三款游戏
 *   原有的 ack/seq/快照可靠同步层原样沿用。
 * - conn 是虚拟连接：broker 断开时消息排队、重连后自动补发，不关闭
 *   conn、不清空棋盘；每条 data 有传输层序号+ack+重发，接收端去重并
 *   按序交付。
 * - 在线状态用 retained presence + 遗嘱（LWT）：关页面自动变离线；
 *   同一 ID 在另一标签页/设备上线时报 unavailable-id（与旧版一致）。
 *
 * 隐私限制：公共 broker 无隐私保证，topic 名含用户 ID/房间码本身即
 * 凭证（8 位 ID / 6 位房间码不可轻易猜测），但知道 ID 的人理论上可
 * 订阅。棋局数据无敏感信息；不要在此通道传任何私密内容。
 */
(function (global) {
  'use strict';

  var BROKERS = [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://test.mosquitto.org:8081/mqtt',
    'wss://broker-cn.emqx.io:8084/mqtt'
  ];
  var TOPIC_PREFIX = 'chesslounge2/';
  var DISCONNECT_GRACE_MS = 3000; // 全部 broker 掉线超过此时长才上报断线
  var PRESENCE_FRESH_MS = 25000;
  var HELLO_TRIES = 8;

  function rand(n) {
    var s = '';
    var chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (var i = 0; i < n; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }
  function instanceId() {
    try {
      var k = 'chesslounge.transport.inst';
      var v = global.sessionStorage && global.sessionStorage.getItem(k);
      if (!v) { v = rand(10); if (global.sessionStorage) global.sessionStorage.setItem(k, v); }
      return v;
    } catch (e) { return rand(10); }
  }
  var INST = instanceId();

  /* ---------- MQTT 3.1.1 最小实现（CONNECT/SUBSCRIBE/PUBLISH QoS1/PING） ---------- */
  function encStr(s) {
    var b = unescape(encodeURIComponent(s));
    var out = [ (b.length >> 8) & 255, b.length & 255 ];
    for (var i = 0; i < b.length; i++) out.push(b.charCodeAt(i) & 255);
    return out;
  }
  function encRemaining(len) {
    var out = [];
    do { var d = len % 128; len = Math.floor(len / 128); if (len > 0) d |= 128; out.push(d); } while (len > 0);
    return out;
  }
  function packet(typeByte, body) {
    return new Uint8Array([typeByte].concat(encRemaining(body.length), body));
  }
  function buildConnect(clientId, willTopic, willPayload) {
    var body = encStr('MQTT').concat([4, 0x2e, 0, 30]); // clean + will QoS1 retained
    body = body.concat(encStr(clientId), encStr(willTopic), encStr(willPayload));
    return packet(0x10, body);
  }
  function buildSubscribe(pid, topic) {
    return packet(0x82, [ (pid >> 8) & 255, pid & 255 ].concat(encStr(topic), [1]));
  }
  function buildPublish(pid, topic, payload, retain) {
    var body = encStr(topic).concat([ (pid >> 8) & 255, pid & 255 ]);
    var b = unescape(encodeURIComponent(payload));
    for (var i = 0; i < b.length; i++) body.push(b.charCodeAt(i) & 255);
    return packet(retain ? 0x33 : 0x32, body); // QoS1
  }
  function buildPuback(pid) { return packet(0x40, [ (pid >> 8) & 255, pid & 255 ]); }
  var PINGREQ = new Uint8Array([0xc0, 0]);
  var DISCONNECT = new Uint8Array([0xe0, 0]);

  function parsePackets(buf, onPacket) {
    var offset = 0;
    while (offset < buf.length) {
      var type = buf[offset] >> 4;
      var idx = offset + 1, mult = 1, remaining = 0, digit;
      do {
        if (idx >= buf.length) return buf.slice(offset);
        digit = buf[idx++];
        remaining += (digit & 127) * mult;
        mult *= 128;
      } while (digit & 128);
      if (idx + remaining > buf.length) return buf.slice(offset);
      onPacket(type, buf[offset] & 15, buf.slice(idx, idx + remaining));
      offset = idx + remaining;
    }
    return new Uint8Array(0);
  }
  function decStr(bytes, offset) {
    var len = (bytes[offset] << 8) | bytes[offset + 1];
    var s = '';
    for (var i = 0; i < len; i++) s += String.fromCharCode(bytes[offset + 2 + i]);
    return { value: decodeURIComponent(escape(s)), next: offset + 2 + len };
  }

  /* ---------- 事件发射 ---------- */
  function Emitter() { this._handlers = {}; }
  Emitter.prototype.on = function (ev, fn) {
    (this._handlers[ev] = this._handlers[ev] || []).push(fn);
    return this;
  };
  Emitter.prototype.emit = function (ev, arg) {
    var list = (this._handlers[ev] || []).slice();
    for (var i = 0; i < list.length; i++) { try { list[i](arg); } catch (e) { /* 单个 handler 异常不拖垮传输 */ } }
  };

  /* ---------- 虚拟连接（PeerJS DataConnection 兼容） ---------- */
  function Conn(peer, remoteId, cid, metadata, initiator) {
    Emitter.call(this);
    this.peer = remoteId;
    this.metadata = metadata || {};
    this.open = false;
    this._peer = peer;
    this._cid = cid;
    this._initiator = initiator;
    this._closed = false;
    this._sendSeq = 0;
    this._recvSeq = 0;
    this._recvBuffer = {};
    this._gapTimer = null;
    this._unacked = {}; // seq -> {env, timer, tries}
    this._preOpenQueue = [];
  }
  Conn.prototype = Object.create(Emitter.prototype);
  Conn.prototype.on = function (ev, fn) {
    Emitter.prototype.on.call(this, ev, fn);
    if (ev === 'open' && this.open) setTimeout(function () { try { fn(); } catch (e) {} }, 0);
    return this;
  };
  Conn.prototype.send = function (data) {
    if (this._closed) return;
    if (!this.open) { this._preOpenQueue.push(data); return; }
    var seq = ++this._sendSeq;
    var env = this._peer._envelope(this.peer, this._cid, 'data', data);
    env.seq = seq;
    var self = this;
    var entry = { env: env, tries: 0, timer: null };
    this._unacked[seq] = entry;
    var resend = function () {
      if (self._closed || !self._unacked[seq]) return;
      entry.tries++;
      self._peer._publish(env);
      entry.timer = setTimeout(resend, Math.min(2000 * entry.tries, 8000));
    };
    resend();
  };
  Conn.prototype.close = function () {
    if (this._closed) return;
    this._closed = true;
    this.open = false;
    for (var k in this._unacked) clearTimeout(this._unacked[k].timer);
    this._unacked = {};
    this._peer._publish(this._peer._envelope(this.peer, this._cid, 'bye', null));
    delete this._peer._conns[this._cid];
    this.emit('close');
  };
  Conn.prototype._markOpen = function () {
    if (this.open || this._closed) return;
    this.open = true;
    var q = this._preOpenQueue; this._preOpenQueue = [];
    this.emit('open');
    for (var i = 0; i < q.length; i++) this.send(q[i]);
  };
  Conn.prototype._onData = function (env) {
    // 传输层 ack（去重后仍回 ack，让发送方停止重发）
    this._peer._publish(this._peer._envelope(this.peer, this._cid, 'tack', null, env.seq));
    if (env.seq <= this._recvSeq) return;
    this._recvBuffer[env.seq] = env.data;
    this._drain();
    if (Object.keys(this._recvBuffer).length && !this._gapTimer) {
      var self = this;
      this._gapTimer = setTimeout(function () {
        // 缺口长时间补不上：跳过缺口交付已收到的，上层快照机制会自愈
        self._gapTimer = null;
        var seqs = Object.keys(self._recvBuffer).map(Number).sort(function (a, b) { return a - b; });
        if (seqs.length) { self._recvSeq = seqs[0] - 1; self._drain(); }
      }, 3000);
    }
  };
  Conn.prototype._drain = function () {
    while (this._recvBuffer[this._recvSeq + 1] !== undefined) {
      this._recvSeq++;
      var data = this._recvBuffer[this._recvSeq];
      delete this._recvBuffer[this._recvSeq];
      this.emit('data', data);
    }
    if (!Object.keys(this._recvBuffer).length && this._gapTimer) {
      clearTimeout(this._gapTimer); this._gapTimer = null;
    }
  };
  Conn.prototype._onTack = function (seq) {
    var entry = this._unacked[seq];
    if (entry) { clearTimeout(entry.timer); delete this._unacked[seq]; }
  };
  Conn.prototype._remoteClose = function () {
    if (this._closed) return;
    this._closed = true;
    this.open = false;
    for (var k in this._unacked) clearTimeout(this._unacked[k].timer);
    this._unacked = {};
    delete this._peer._conns[this._cid];
    this.emit('close');
  };

  /* ---------- Peer（PeerJS 兼容） ---------- */
  function Peer(id, opts) {
    Emitter.call(this);
    if (id && typeof id === 'object') { opts = id; id = null; }
    this.id = id || ('anon-' + rand(12));
    this.destroyed = false;
    this.disconnected = false;
    this._conns = {};
    this._seen = {};       // uid 去重
    this._seenOrder = [];
    this._outbox = [];     // 无 broker 可用时排队
    this._links = [];
    this._opened = false;
    this._unavailable = false;
    this._presenceChecked = false;
    this._disconnectTimer = null;
    this._heartbeat = null;
    this._helloTimers = {};
    var self = this;
    var brokers = (Peer._brokers || BROKERS);
    brokers.forEach(function (url) { self._links.push(self._makeLink(url)); });
    // 给 presence 检查留时间：发现同 ID 另一实例在线则报 unavailable-id
    this._presenceTimer = setTimeout(function () {
      self._presenceChecked = true;
      self._maybeOpen();
    }, 900);
    this._heartbeat = setInterval(function () { self._publishPresence(); }, 10000);
  }
  Peer.prototype = Object.create(Emitter.prototype);
  Peer.prototype.on = function (ev, fn) {
    Emitter.prototype.on.call(this, ev, fn);
    if (ev === 'open' && this._opened && !this.disconnected) {
      var id = this.id;
      setTimeout(function () { try { fn(id); } catch (e) {} }, 0);
    }
    return this;
  };
  Peer._brokers = null;   // 测试可注入
  Peer._WebSocket = null; // 测试可注入

  Peer.prototype._inboxTopic = function (id) { return TOPIC_PREFIX + id + '/in'; };
  Peer.prototype._presenceTopic = function (id) { return TOPIC_PREFIX + id + '/p'; };
  Peer.prototype._envelope = function (to, cid, kind, data, seq) {
    return { v: 2, uid: INST + '-' + rand(10) + '-' + Date.now(), from: this.id, to: to, cid: cid, kind: kind, data: data, seq: seq || 0, inst: INST };
  };
  Peer.prototype._anyLinkUp = function () {
    return this._links.some(function (l) { return l.up; });
  };
  Peer.prototype._publish = function (env) {
    if (this.destroyed) return;
    var payload = JSON.stringify(env);
    var sent = false;
    var topic = this._inboxTopic(env.to);
    this._links.forEach(function (l) { if (l.up) { l.publish(topic, payload, false); sent = true; } });
    if (!sent) this._outbox.push(env);
  };
  Peer.prototype._flushOutbox = function () {
    if (!this._anyLinkUp() || !this._outbox.length) return;
    var q = this._outbox; this._outbox = [];
    var self = this;
    q.forEach(function (env) { self._publish(env); });
  };
  Peer.prototype._publishPresence = function () {
    if (this.destroyed || this._unavailable) return;
    var payload = JSON.stringify({ inst: INST, ts: Date.now() });
    var topic = this._presenceTopic(this.id);
    this._links.forEach(function (l) { if (l.up) l.publish(topic, payload, true); });
  };
  Peer.prototype._maybeOpen = function () {
    if (this.destroyed || this._unavailable || this._opened) return;
    if (!this._presenceChecked || !this._anyLinkUp()) return;
    this._opened = true;
    this.disconnected = false;
    this._publishPresence();
    this._flushOutbox();
    this.emit('open', this.id);
  };
  Peer.prototype._onLinkUp = function () {
    if (this._disconnectTimer) { clearTimeout(this._disconnectTimer); this._disconnectTimer = null; }
    this._publishPresence();
    this._flushOutbox();
    // 重连后重发未 ack 的 data 与未完成的 hello
    for (var cid in this._conns) {
      var conn = this._conns[cid];
      for (var seq in conn._unacked) this._publish(conn._unacked[seq].env);
    }
    this._maybeOpen();
    if (this._opened && this.disconnected) {
      this.disconnected = false;
      this.emit('open', this.id);
    }
  };
  Peer.prototype._onLinkDown = function () {
    if (this.destroyed || this._anyLinkUp() || !this._opened) return;
    if (this._disconnectTimer) return;
    var self = this;
    this._disconnectTimer = setTimeout(function () {
      self._disconnectTimer = null;
      if (!self.destroyed && !self._anyLinkUp() && !self.disconnected) {
        self.disconnected = true;
        self.emit('disconnected', self.id);
      }
    }, DISCONNECT_GRACE_MS);
  };

  Peer.prototype._makeLink = function (url) {
    var self = this;
    var WS = Peer._WebSocket || global.WebSocket;
    var link = { url: url, up: false, ws: null, pid: 0, buf: new Uint8Array(0), backoff: 0, pingTimer: null, reconnectTimer: null };
    link.publish = function (topic, payload, retain) {
      if (!link.up || !link.ws) return;
      link.pid = (link.pid + 1) % 65535;
      try { link.ws.send(buildPublish(link.pid + 1, topic, payload, retain)); } catch (e) { /* 掉线由 onclose 处理 */ }
    };
    function connect() {
      if (self.destroyed || self._unavailable) return;
      var ws;
      try { ws = new WS(url, 'mqtt'); } catch (e) { schedule(); return; }
      link.ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.onopen = function () {
        var will = JSON.stringify({ inst: INST, ts: 0, off: 1 });
        try { ws.send(buildConnect('cl-' + INST + '-' + rand(6), self._presenceTopic(self.id), will)); } catch (e) {}
        // broker 接受 WS 却不回 CONNACK 时超时关闭并重试，避免永久卡住
        link.connackTimer = setTimeout(function () {
          if (!link.up) { try { ws.close(); } catch (e) {} }
        }, 5000);
      };
      ws.onmessage = function (ev) {
        var chunk = new Uint8Array(ev.data);
        var merged = new Uint8Array(link.buf.length + chunk.length);
        merged.set(link.buf); merged.set(chunk, link.buf.length);
        link.buf = parsePackets(merged, function (type, flags, body) {
          if (type === 2) { // CONNACK
            if (link.connackTimer) { clearTimeout(link.connackTimer); link.connackTimer = null; }
            if (body[1] !== 0) { try { ws.close(); } catch (e) {} return; }
            link.up = true;
            link.backoff = 0;
            link.pid = (link.pid + 1) % 65535;
            try {
              ws.send(buildSubscribe(link.pid + 1, self._inboxTopic(self.id)));
              link.pid = (link.pid + 1) % 65535;
              ws.send(buildSubscribe(link.pid + 1, self._presenceTopic(self.id)));
            } catch (e) {}
            link.pingTimer = setInterval(function () {
              try { ws.send(PINGREQ); } catch (e) {}
            }, 15000);
            self._onLinkUp();
          } else if (type === 3) { // PUBLISH
            var qos = (flags >> 1) & 3;
            var t = decStr(body, 0);
            var offset = t.next;
            if (qos > 0) {
              var pid = (body[offset] << 8) | body[offset + 1];
              offset += 2;
              try { ws.send(buildPuback(pid)); } catch (e) {}
            }
            var payload = '';
            for (var i = offset; i < body.length; i++) payload += String.fromCharCode(body[i]);
            try { payload = decodeURIComponent(escape(payload)); } catch (e) {}
            self._onMessage(t.value, payload);
          }
        });
      };
      ws.onclose = function () {
        var wasUp = link.up;
        link.up = false;
        if (link.pingTimer) { clearInterval(link.pingTimer); link.pingTimer = null; }
        if (wasUp) self._onLinkDown();
        schedule();
      };
      ws.onerror = function () { try { ws.close(); } catch (e) {} };
    }
    function schedule() {
      if (self.destroyed || self._unavailable || link.reconnectTimer) return;
      var delays = [1000, 2000, 3000, 5000, 5000];
      var delay = delays[Math.min(link.backoff, delays.length - 1)] + Math.random() * 500;
      link.backoff++;
      link.reconnectTimer = setTimeout(function () { link.reconnectTimer = null; connect(); }, delay);
    }
    link.close = function (graceful) {
      if (link.reconnectTimer) { clearTimeout(link.reconnectTimer); link.reconnectTimer = null; }
      if (link.pingTimer) { clearInterval(link.pingTimer); link.pingTimer = null; }
      if (link.ws) {
        try { if (graceful && link.up) link.ws.send(DISCONNECT); } catch (e) {}
        try { link.ws.close(); } catch (e) {}
        link.ws = null;
      }
      link.up = false;
    };
    connect();
    return link;
  };

  Peer.prototype._onMessage = function (topic, payload) {
    if (topic === this._presenceTopic(this.id)) {
      // 同 ID 另一实例在线检测（自己发的心跳 inst 相同，忽略）
      try {
        var p = JSON.parse(payload);
        if (p && p.inst && p.inst !== INST && p.ts && Date.now() - p.ts < PRESENCE_FRESH_MS && !this._opened) {
          this._unavailable = true;
          var err = new Error('ID ' + this.id + ' is taken');
          err.type = 'unavailable-id';
          var self = this;
          this._links.forEach(function (l) { l.close(true); }); // 优雅断开，不触发遗嘱覆盖对方 presence
          setTimeout(function () { self.emit('error', err); }, 0);
        }
      } catch (e) {}
      return;
    }
    if (topic !== this._inboxTopic(this.id)) return;
    var env;
    try { env = JSON.parse(payload); } catch (e) { return; }
    if (!env || env.v !== 2 || env.to !== this.id || !env.uid) return;
    if (this._seen[env.uid]) return;
    this._seen[env.uid] = 1;
    this._seenOrder.push(env.uid);
    if (this._seenOrder.length > 800) delete this._seen[this._seenOrder.shift()];

    var conn = this._conns[env.cid];
    if (env.kind === 'hello') {
      if (!conn) {
        conn = new Conn(this, env.from, env.cid, env.meta, false);
        this._conns[env.cid] = conn;
        this.emit('connection', conn);
        setTimeout(function () { conn._markOpen(); }, 0);
      }
      this._publish(this._envelope(env.from, env.cid, 'hello-ack', null));
    } else if (env.kind === 'hello-ack') {
      if (conn) {
        if (this._helloTimers[env.cid]) { clearInterval(this._helloTimers[env.cid]); delete this._helloTimers[env.cid]; }
        conn._markOpen();
      }
    } else if (env.kind === 'data') {
      if (conn) conn._onData(env);
    } else if (env.kind === 'tack') {
      if (conn) conn._onTack(env.seq);
    } else if (env.kind === 'bye') {
      if (conn) conn._remoteClose();
    }
  };

  Peer.prototype.connect = function (targetId, opts) {
    opts = opts || {};
    var cid = INST + '-' + rand(10);
    var conn = new Conn(this, targetId, cid, opts.metadata, true);
    this._conns[cid] = conn;
    var self = this;
    var hello = this._envelope(targetId, cid, 'hello', null);
    hello.meta = opts.metadata || {};
    var tries = 0;
    var sendHello = function () {
      if (conn.open || conn._closed || self.destroyed) {
        if (self._helloTimers[cid]) { clearInterval(self._helloTimers[cid]); delete self._helloTimers[cid]; }
        return;
      }
      tries++;
      if (tries > HELLO_TRIES) {
        clearInterval(self._helloTimers[cid]);
        delete self._helloTimers[cid];
        var err = new Error('Could not connect to peer ' + targetId);
        err.type = 'peer-unavailable';
        self.emit('error', err);
        conn.emit('error', err);
        conn._remoteClose();
        return;
      }
      self._publish(hello);
    };
    sendHello();
    this._helloTimers[cid] = setInterval(sendHello, 1000);
    return conn;
  };
  Peer.prototype.reconnect = function () {
    // 传输层自动重连各 broker；此处仅在全部掉线时立即重试一轮
    if (this.destroyed || this._unavailable) return;
    var self = this;
    this._links.forEach(function (l) {
      if (!l.up && l.reconnectTimer) {
        clearTimeout(l.reconnectTimer); l.reconnectTimer = null;
        l.backoff = 0;
        self._links[self._links.indexOf(l)] = self._makeLink(l.url);
      }
    });
  };
  Peer.prototype.destroy = function () {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this._heartbeat) clearInterval(this._heartbeat);
    if (this._presenceTimer) clearTimeout(this._presenceTimer);
    if (this._disconnectTimer) clearTimeout(this._disconnectTimer);
    for (var cid in this._helloTimers) clearInterval(this._helloTimers[cid]);
    for (var c in this._conns) {
      var conn = this._conns[c];
      conn._closed = true; conn.open = false;
      for (var seq in conn._unacked) clearTimeout(conn._unacked[seq].timer);
    }
    this._conns = {};
    if (!this._unavailable) {
      var payload = JSON.stringify({ inst: INST, ts: 0, off: 1 });
      var topic = this._presenceTopic(this.id);
      this._links.forEach(function (l) { if (l.up) l.publish(topic, payload, true); });
    }
    this._links.forEach(function (l) { l.close(true); });
  };

  global.Peer = Peer;
  global.ChessLoungeTransport = { Peer: Peer, BROKERS: BROKERS, version: 'v20261231g' };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { Peer: Peer, BROKERS: BROKERS, _parsePackets: parsePackets, _buildPublish: buildPublish, _buildConnect: buildConnect };
  }
})(typeof window !== 'undefined' ? window : globalThis);
