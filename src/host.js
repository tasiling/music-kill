// 房主：在房主的瀏覽器裡執行遊戲引擎，處理大家送來的動作，再把每個人的畫面寫回資料庫
function MKHost(fb, code, me) {
  this.fb = fb;
  this.code = code;
  this.me = me;
  this.base = "rooms/" + code;
  this.room = null;
  this.done = {};
  this.notices = {};
  this.rejected = {};
  this.seen = {};
  this.queue = Promise.resolve();
  this.listeners = [];
  this.timers = [];
  this.flushing = false;
  this.stopped = false;
}

MKHost.prototype.library = function (useDemo) {
  return useDemo ? Promise.resolve(demoSongs()) : this.fb.loadSongs();
};

MKHost.prototype.makeRoom = function (opts) {
  var self = this;
  return new Room(this.code, {
    mode: opts.mode,
    demo: opts.demo,
    now: function () { return self.fb.now(); },
    onChange: function () { self.flush(); },
    onLearn: function (id, ref) {
      if (/^demo/.test(String(id))) return;
      self.fb.put("songs/" + id + "/melody", JSON.stringify(ref)).catch(function () {});
    }
  });
};

// 新開房間：fresh = { name, mode, demo }；接手房間：snap = 原房主存下的狀態
MKHost.prototype.init = function (fresh, snap) {
  var self = this;
  var ready;
  if (snap) {
    this.room = this.makeRoom({ mode: snap.mode, demo: snap.useDemo });
    ready = (snap.status === "lobby" ? Promise.resolve([]) : this.library(snap.useDemo).catch(function () { return []; })).then(function (songs) {
      self.room.restore(snap, songs);
      self.room.hostId = self.me;
      self.room.addLog("房主換成 " + ((self.room.player(self.me) || {}).name || "新房主"));
    });
  } else {
    this.room = this.makeRoom(fresh);
    this.room.addPlayer(fresh.name, this.me);
    ready = Promise.resolve();
  }
  return ready.then(function () {
    self.listeners.push(self.fb.listen(self.base + "/actions", function (d) { self.onActions(d || {}); }));
    self.listeners.push(self.fb.listen(self.base + "/players", function (d) { self.seen = d || {}; }));
    self.timers.push(setInterval(function () { self.heartbeat(); }, 5000));
    return self.flush();
  });
};

MKHost.prototype.stop = function () {
  this.stopped = true;
  this.listeners.forEach(function (l) { l.close(); });
  this.timers.forEach(function (t) { clearInterval(t); });
  if (this.room) this.room.clearTimer();
};

MKHost.prototype.heartbeat = function () {
  if (this.stopped) return;
  var changed = false, now = this.fb.now(), self = this;
  this.room.players.forEach(function (p) {
    var s = self.seen[p.id];
    var on = p.id === self.me || !!(s && s.seen && now - s.seen < 25000);
    if (p.connected !== on) { p.connected = on; changed = true; }
  });
  if (changed) this.flush();
  else this.fb.patch(this.base + "/meta", { hb: FB.SV }).catch(function () {});
};

MKHost.prototype.onActions = function (all) {
  var self = this;
  var keys = Object.keys(all).sort().filter(function (k) { return !self.done[k]; });
  if (!keys.length) return;
  keys.forEach(function (k) { self.done[k] = 1; });
  this.queue = this.queue.then(function () {
    var chain = Promise.resolve();
    keys.forEach(function (k) { chain = chain.then(function () { return self.handle(all[k] || {}); }); });
    return chain.then(function () {
      var del = {};
      keys.forEach(function (k) { del[k] = null; });
      self.fb.patch(self.base + "/actions", del).catch(function () {});
      return self.flush();
    });
  });
};

MKHost.prototype.notice = function (pid, msg) {
  var old = this.notices[pid];
  this.notices[pid] = { seq: (old ? old.seq : 0) + 1, msg: msg };
};

MKHost.prototype.handle = function (a) {
  var room = this.room, pid = a.pid, self = this;
  if (!pid || this.stopped) return Promise.resolve();
  var p = Promise.resolve().then(function () {
    if (a.t === "join") {
      var me = room.player(pid);
      if (me) { me.connected = true; return; }
      room.addPlayer(a.name, pid);
      delete self.rejected[pid];
      return;
    }
    if (!room.player(pid)) return;
    switch (a.t) {
      case "start":
        if (room.hostId !== pid) fail("只有房主可以開始遊戲");
        return self.library(room.useDemo).then(function (songs) { room.start(pid, songs); });
      case "play": return room.play(pid, a.cardId, a.target);
      case "endPlay": return room.endPlay(pid);
      case "discard": return room.discard(pid, a.ids);
      case "act": return room.act(pid, a.a, a);
      case "restart": return room.restart(pid);
      case "kick": return room.removePlayer(pid, a.target);
      case "leave": if (room.status === "lobby") room.removePlayer(pid, pid); return;
      case "settings":
        if (room.hostId !== pid) fail("只有房主可以改設定");
        if (room.status !== "lobby") fail("遊戲已經開始");
        if (a.mode === "kill" || a.mode === "relay") room.mode = a.mode;
        if (typeof a.demo === "boolean") room.useDemo = a.demo;
        if (a.questions) room.settings.questions = Math.max(3, Math.min(30, Number(a.questions) || 10));
        return;
    }
  });
  return p.catch(function (e) {
    if (e instanceof GameError) {
      self.notice(pid, e.message);
      if (a.t === "join") self.rejected[pid] = true;
    } else console.error(e);
  });
};

MKHost.prototype.flush = function () {
  var self = this;
  if (this.flushing || this.stopped) return this.flushing || Promise.resolve();
  this.flushing = Promise.resolve().then(function () {
    self.flushing = false;
    if (self.stopped) return;
    var room = self.room, patch = { engine: JSON.stringify(room.snapshot()), "meta/hb": FB.SV };
    room.players.forEach(function (p) {
      var v = room.view(p.id);
      v.notice = self.notices[p.id] || null;
      patch["view/" + p.id] = JSON.stringify(v);
    });
    Object.keys(self.rejected).forEach(function (pid) {
      if (!room.player(pid)) patch["view/" + pid] = JSON.stringify({ rejected: true, notice: self.notices[pid] || null });
    });
    return self.fb.patch(self.base, patch).catch(function (e) { console.error(e); });
  });
  return this.flushing;
};
