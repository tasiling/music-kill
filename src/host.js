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

var MK_CATS = ["zh", "tw", "yue", "en", "kr", "jp", "ot"];

// 內建歌單（bank.json，只載入一次）
MKHost.prototype.loadBank = function () {
  if (!this.bankPromise) {
    var cfg = window.MK_CONFIG || {};
    this.bankPromise = fetch(cfg.bankUrl || "bank.json", { cache: "no-cache" }).then(function (r) {
      if (!r.ok) throw new Error("讀不到內建歌單");
      return r.json();
    }).then(function (b) {
      var pu = cfg.previewBase || b.pre.u, pa = b.pre.a;
      return b.songs.map(function (x) {
        var h = parseInt(x.k.slice(1), 16) || 0;
        var known = /ktv/.test(x.g || "");
        var diff = known || (x.y >= 2000 && x.y <= 2015) ? 1 : (x.y >= 1990 && x.y < 2020) || x.y === 0 ? 2 : 3;
        return {
          id: x.k, title: x.t, alts: x.x || [], artist: x.a, year: x.y, cat: x.c, difficulty: diff,
          prompt: "", answer: "", preview: pu + x.p, art: x.r ? pa + x.r + "/200x200bb.jpg" : "",
          stopAt: 12 + (h % 121) / 10
        };
      });
    });
    this.bankPromise.catch(function () {});
  }
  return this.bankPromise;
};

// 這局要用的歌：示範曲庫，或「內建歌單（依語言篩選）＋自己在管理頁加的歌」
MKHost.prototype.library = function (room) {
  if (room.useDemo) return Promise.resolve(demoSongs());
  var fb = this.fb, cats = (room.settings && room.settings.cats) || ["zh"];
  return Promise.all([
    this.loadBank().catch(function () { return []; }),
    fb.loadSongs().catch(function () { return []; }),
    fb.get("melodies").catch(function () { return null; })
  ]).then(function (r) {
    var mel = r[2] || {};
    var bank = r[0].filter(function (s) { return cats.indexOf(s.cat) >= 0; }).map(function (s) {
      var m = mel[s.id];
      if (typeof m === "string") { try { s = Object.assign({}, s, { melody: JSON.parse(m) }); } catch (e) {} }
      return s;
    });
    var mine = r[1];
    mine.isMine = true;
    var all = bank.concat(mine);
    all.mineCount = mine.length;
    return all;
  });
};

MKHost.prototype.updateLibInfo = function () {
  var self = this, room = this.room;
  return this.library(room).then(function (songs) {
    room.libInfo = { count: songs.length, mine: songs.mineCount || 0 };
    self.flush();
  }).catch(function () {});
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
      var path = /^b[0-9a-f]+$/.test(String(id)) ? "melodies/" + id : "songs/" + id + "/melody";
      self.fb.put(path, JSON.stringify(ref)).catch(function () {});
    }
  });
};

// 新開房間：fresh = { name, mode, demo }；接手房間：snap = 原房主存下的狀態
MKHost.prototype.init = function (fresh, snap) {
  var self = this;
  var ready;
  if (snap) {
    this.room = this.makeRoom({ mode: snap.mode, demo: snap.useDemo });
    var probe = { useDemo: snap.useDemo, settings: snap.settings };
    ready = (snap.status === "lobby" ? Promise.resolve([]) : this.library(probe).catch(function () { return []; })).then(function (songs) {
      self.room.restore(snap, songs);
      self.room.hostId = self.me;
      self.room.addLog("房主換成 " + ((self.room.player(self.me) || {}).name || "新房主"));
    });
  } else {
    this.room = this.makeRoom(fresh);
    this.room.addPlayer(fresh.name, this.me);
    this.room.settings.cats = ["zh"];
    ready = Promise.resolve();
  }
  return ready.then(function () {
    self.listeners.push(self.fb.listen(self.base + "/actions", function (d) { self.onActions(d || {}); }));
    self.listeners.push(self.fb.listen(self.base + "/players", function (d) { self.seen = d || {}; }));
    self.timers.push(setInterval(function () { self.heartbeat(); }, 5000));
    self.updateLibInfo();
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
        return self.library(room).then(function (songs) { room.start(pid, songs); });
      case "play": return room.play(pid, a.cardId, a.target);
      case "endPlay": return room.endPlay(pid);
      case "discard": return room.discard(pid, Array.isArray(a.ids) ? a.ids : Object.values(a.ids || {}));
      case "act": return room.act(pid, a.a, a);
      case "restart": return room.restart(pid);
      case "kick": return room.removePlayer(pid, a.target);
      case "leave": if (room.status === "lobby") room.removePlayer(pid, pid); return;
      case "settings":
        if (room.hostId !== pid) fail("只有房主可以改設定");
        if (room.status !== "lobby") fail("遊戲已經開始");
        if (a.mode === "kill" || a.mode === "relay" || a.mode === "guess") room.mode = a.mode;
        if (typeof a.demo === "boolean") { room.useDemo = a.demo; self.updateLibInfo(); }
        if (typeof a.cats === "string") {
          var cats = a.cats.split(",").filter(function (c) { return MK_CATS.indexOf(c) >= 0; });
          if (!cats.length) fail("至少要選一種語言");
          room.settings.cats = cats;
          self.updateLibInfo();
        }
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
