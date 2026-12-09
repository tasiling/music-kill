// Firebase Realtime Database：用 REST 讀寫、用 EventSource 即時串流，不需要 SDK
var FB = (function () {
  function FB(base, apiKey) {
    this.base = String(base || "").replace(/\/+$/, "");
    this.apiKey = apiKey || "";
    this.idToken = null;
    this.offset = 0; // 伺服器時間 - 本機時間
  }
  var SV = { ".sv": "timestamp" };
  FB.SV = SV;

  FB.prototype.url = function (path) {
    var u = this.base + "/" + String(path || "").replace(/^\/+/, "") + ".json";
    return this.idToken ? u + "?auth=" + encodeURIComponent(this.idToken) : u;
  };
  FB.prototype.req = function (method, path, body) {
    var opt = { method: method };
    if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers = { "content-type": "application/json" }; }
    return fetch(this.url(path), opt).then(function (r) {
      return r.text().then(function (t) {
        var d = t ? JSON.parse(t) : null;
        if (!r.ok) {
          var msg = d && d.error ? String(d.error) : "HTTP " + r.status;
          if (/permission/i.test(msg)) msg = "沒有權限（請確認資料庫規則或重新登入）";
          throw new Error(msg);
        }
        return d;
      });
    });
  };
  FB.prototype.get = function (p) { return this.req("GET", p); };
  FB.prototype.put = function (p, v) { return this.req("PUT", p, v); };
  FB.prototype.patch = function (p, v) { return this.req("PATCH", p, v); };
  FB.prototype.post = function (p, v) { return this.req("POST", p, v).then(function (d) { return d && d.name; }); };
  FB.prototype.del = function (p) { return this.req("DELETE", p); };
  FB.prototype.now = function () { return Date.now() + this.offset; };

  // 校正伺服器時間：寫入伺服器時間戳，取往返中點
  FB.prototype.syncClock = function (id) {
    var self = this, t0 = Date.now();
    return this.put("clock/" + id, SV).then(function (ts) {
      var t1 = Date.now();
      if (typeof ts === "number") self.offset = ts - (t0 + t1) / 2;
      return self.offset;
    }).catch(function () { return self.offset; });
  };

  function setAt(root, path, value) {
    var parts = String(path || "/").split("/").filter(Boolean);
    if (!parts.length) return value;
    if (root === null || typeof root !== "object") root = {};
    var obj = root;
    for (var i = 0; i < parts.length - 1; i++) {
      if (obj[parts[i]] === null || typeof obj[parts[i]] !== "object") obj[parts[i]] = {};
      obj = obj[parts[i]];
    }
    var last = parts[parts.length - 1];
    if (value === null) delete obj[last]; else obj[last] = value;
    return root;
  }

  // 監聽一個路徑；cb(資料) 會在每次變動時呼叫。串流連不上就改成每秒查一次
  FB.prototype.listen = function (path, cb) {
    var self = this, data = null, es = null, poll = null, closed = false, fails = 0;
    function emit() { try { cb(data); } catch (e) { console.error(e); } }
    function startPolling() {
      if (poll || closed) return;
      var last = undefined;
      poll = setInterval(function () {
        self.get(path).then(function (d) {
          var s = JSON.stringify(d);
          if (s !== last) { last = s; data = d; emit(); }
        }).catch(function () {});
      }, 1000);
    }
    function open() {
      if (closed) return;
      if (typeof EventSource === "undefined") return startPolling();
      try { es = new EventSource(self.url(path)); } catch (e) { return startPolling(); }
      es.addEventListener("put", function (e) {
        fails = 0;
        var m = JSON.parse(e.data);
        data = setAt(data, m.path, m.data);
        emit();
      });
      es.addEventListener("patch", function (e) {
        var m = JSON.parse(e.data);
        for (var k in m.data) data = setAt(data, (m.path === "/" ? "" : m.path) + "/" + k, m.data[k]);
        emit();
      });
      es.addEventListener("cancel", function () { es.close(); startPolling(); });
      es.addEventListener("auth_revoked", function () { es.close(); setTimeout(open, 1000); });
      es.onerror = function () {
        fails++;
        if (fails >= 4) { es.close(); startPolling(); }
      };
    }
    open();
    return { close: function () { closed = true; if (es) es.close(); if (poll) clearInterval(poll); } };
  };

  // Firebase 帳號登入（曲庫管理員用）
  FB.prototype.signIn = function (email, password, authBase) {
    var self = this;
    var base = authBase || "https://identitytoolkit.googleapis.com/v1";
    return fetch(base + "/accounts:signInWithPassword?key=" + encodeURIComponent(this.apiKey), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: email, password: password, returnSecureToken: true })
    }).then(function (r) { return r.json(); }).then(function (d) {
      if (!d.idToken) throw new Error(d.error && /INVALID|NOT_FOUND|PASSWORD/.test(d.error.message) ? "帳號或密碼錯誤" : "登入失敗：" + (d.error ? d.error.message : ""));
      self.idToken = d.idToken;
      return { uid: d.localId, refresh: d.refreshToken, expires: Date.now() + Number(d.expiresIn || 3600) * 1000 };
    });
  };
  FB.prototype.refresh = function (refreshToken, tokenBase) {
    var self = this;
    var base = tokenBase || "https://securetoken.googleapis.com/v1";
    return fetch(base + "/token?key=" + encodeURIComponent(this.apiKey), {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=refresh_token&refresh_token=" + encodeURIComponent(refreshToken)
    }).then(function (r) { return r.json(); }).then(function (d) {
      if (!d.id_token) throw new Error("登入已過期，請重新登入");
      self.idToken = d.id_token;
      return { uid: d.user_id, refresh: d.refresh_token, expires: Date.now() + Number(d.expires_in || 3600) * 1000 };
    });
  };

  // 讀曲庫：/songs 底下每首歌一筆，旋律存成 JSON 字串
  FB.prototype.loadSongs = function () {
    return this.get("songs").then(function (d) {
      var out = [];
      for (var id in d || {}) {
        var s = d[id] || {};
        var m = null;
        try { m = s.melody ? JSON.parse(s.melody) : null; } catch (e) { m = null; }
        out.push({ id: id, title: s.title || "", artist: s.artist || "", difficulty: Number(s.difficulty) || 2, prompt: s.prompt || "", answer: s.answer || "",
          preview: s.preview || "", art: s.art || "", trackId: s.trackId || "", stopAt: s.stopAt == null ? null : Number(s.stopAt), melody: m });
      }
      out.sort(function (a, b) { return (a.artist + a.title).localeCompare(b.artist + b.title, "zh-Hant"); });
      return out;
    });
  };

  return FB;
})();
if (typeof module !== "undefined") module.exports = FB;
