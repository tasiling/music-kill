// 音樂殺 × 接歌：遊戲畫面
(function () {
  var CFG = window.MK_CONFIG || {};
  var fb = new FB(CFG.firebaseUrl, CFG.apiKey);
  var CARD = {
    music: ["音樂卡", "指定一位對手，五選一接唱"],
    dodge: ["閃", "被音樂卡指定時抵銷"],
    peach: ["桃", "回一滴血，或救瀕死的人"],
    duel: ["兩軍對決", "輪流挑歌唱，先唱錯的扣血"],
    grab: ["搶歌", "先搶到的人唱，對錯定輸贏"],
    singer: ["歌手對決", "輪流唱同一位歌手的歌"]
  };
  var TARGETED = { music: 1, duel: 1, grab: 1, singer: 1 };
  var DIFF = { 1: "簡單", 2: "中等", 3: "困難" };
  var MODE_NAME = { kill: "音樂殺", relay: "接歌", guess: "猜歌" };
  var MODE_DESC = {
    kill: "卡牌對戰：出音樂卡指定對手唱歌，唱錯扣血。",
    relay: "大家一起聽一段原曲，片段停下後搶唱下一句，唱對得分。",
    guess: "聽一小段原曲，從選項裡猜出是哪首歌，越快答對分數越高。"
  };
  function modeSeg(action, cur) {
    return '<div class="seg">' + ["kill", "relay", "guess"].map(function (m) { return '<button data-a="' + action + '" data-v="' + m + '" class="' + (cur === m ? "on" : "") + '">' + MODE_NAME[m] + "</button>"; }).join("") + "</div>";
  }
  var THEMES = [["hot", "熱門金曲"], ["ktv", "KTV 熱門點歌"], ["new", "新歌排行"], ["drama", "偶像劇・台劇"], ["cdrama", "陸劇・古裝・港劇"], ["movie", "電影主題曲"], ["kdrama", "韓劇 OST"], ["jdrama", "日劇"], ["anime", "動漫"], ["disney", "迪士尼・動畫電影"], ["kids", "兒歌"], ["folk", "校園民歌"]];
  var CATS = [["zh", "華語"], ["tw", "台語"], ["yue", "粵語"], ["en", "西洋"], ["kr", "韓語"], ["jp", "日語"], ["ot", "其他"]];
  var SILENT = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

  var S = null, meta = null, host = null, hostStarting = false, busy = false;
  var sel = null, discardSel = {}, bannerSeq = null, resultSeq = null, noticeSeq = 0, libCount = null, toastTimer = null;
  var rec = null, micTest = null, micFailed = false, listeners = [], beat = null;
  var audio = new Audio(), audioUnlocked = false, clipKey = null, clipTimers = [];
  audio.preload = "auto";
  var session = null;
  try { session = JSON.parse(localStorage.getItem("mk2_session") || "null"); } catch (e) {}

  function saveSession() { try { localStorage.setItem("mk2_session", JSON.stringify(session)); } catch (e) {} }
  function clearSession() { session = null; try { localStorage.removeItem("mk2_session"); } catch (e) {} }
  function lastName() { try { return localStorage.getItem("mk_name") || ""; } catch (e) { return ""; } }
  function rid(n) { var c = "abcdefghijkmnpqrstuvwxyz23456789", s = ""; for (var i = 0; i < n; i++) s += c[Math.floor(Math.random() * c.length)]; return s; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function toast(m) {
    var t = document.getElementById("toast");
    t.textContent = m; t.style.display = "block";
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.style.display = "none"; }, 2800);
  }
  function P(id) { if (!S || !S.players) return null; for (var i = 0; i < S.players.length; i++) if (S.players[i].id === id) return S.players[i]; return null; }
  function N(id) { var p = P(id); return p ? esc(p.name) : "?"; }
  function hearts(p) { var s = ""; for (var i = 0; i < p.maxHp; i++) s += i < p.hp ? "♥" : "♡"; return s; }
  function myCount(type) { var n = 0; (S.hand || []).forEach(function (c) { if (c.type === type) n++; }); return n; }
  function scoreOf(id) { var r = (S.scores || []).filter(function (x) { return x.id === id; })[0]; return r ? r.score : 0; }
  function roomPath(x) { return "rooms/" + session.room + (x ? "/" + x : ""); }

  function send(o) {
    if (!session) return;
    o.pid = session.pid;
    o.ts = FB.SV;
    fb.post(roomPath("actions"), o).catch(function (e) { toast("送出失敗：" + e.message); });
  }

  // ── 音訊：手機瀏覽器要先在點擊時解鎖一次 ──
  function unlockAudio() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    try { audio.src = SILENT; var p = audio.play(); if (p && p.then) p.then(function () { audio.pause(); }).catch(function () {}); } catch (e) {}
  }
  function stopClip() { clipTimers.forEach(clearTimeout); clipTimers = []; try { audio.pause(); } catch (e) {} }
  function currentClip() {
    var pd = S && S.pending;
    if (!pd) return null;
    if (pd.relay && pd.step === "listen") return pd.relay.clip;
    if (pd.guess && pd.step === "answer") return pd.guess.clip;
    if (pd.sing && pd.step === "sing") return pd.sing.clip;
    return null;
  }
  function syncClip() {
    var c = currentClip();
    var key = c ? c.url + "|" + c.at : null;
    if (key === clipKey) return;
    clipKey = key;
    stopClip();
    if (!c) return;
    var dur = (c.to - c.from) * 1000, startIn = c.at - fb.now();
    if (startIn + dur < 300) return;
    audio.src = c.url;
    try { audio.load(); } catch (e) {}
    function go() {
      if (clipKey !== key) return;
      var late = Math.max(0, fb.now() - c.at) / 1000;
      try { audio.currentTime = c.from + late; } catch (e) {}
      var p = audio.play();
      if (p && p.catch) p.catch(function () { toast("瀏覽器擋住了播放，點一下畫面再試"); });
      clipTimers.push(setTimeout(function () { try { audio.pause(); } catch (e) {} }, Math.max(0, dur - late * 1000)));
    }
    clipTimers.push(setTimeout(function () {
      if (audio.readyState >= 1) go(); else audio.addEventListener("loadedmetadata", go, { once: true });
    }, Math.max(0, startIn)));
  }

  // ── 連線 ──
  function attach() {
    listeners.forEach(function (l) { l.close(); });
    listeners = [];
    listeners.push(fb.listen(roomPath("view/" + session.pid), function (d) {
      if (typeof d !== "string") return;
      var v = JSON.parse(d);
      if (v.notice && v.notice.seq > noticeSeq) { noticeSeq = v.notice.seq; toast(v.notice.msg); }
      if (v.rejected) { leaveRoom(true); return; }
      S = v;
      if (S.status !== "playing") { sel = null; discardSel = {}; }
      if (sel && !(S.hand || []).some(function (c) { return c.id === sel; })) sel = null;
      if (S.stage !== "discard" || S.turnId !== S.me) discardSel = {};
      checkBanner(); checkResult(); syncRecording(); syncClip(); render();
    }));
    listeners.push(fb.listen(roomPath("meta"), function (m) {
      meta = m;
      if (!m) return;
      if (m.host === session.pid && !host && !hostStarting) becomeHost();
      if (m.host !== session.pid && host) { host.stop(); host = null; }
    }));
    clearInterval(beat);
    beat = setInterval(heartbeat, 8000);
  }
  function heartbeat() {
    if (!session) return;
    fb.patch(roomPath("players/" + session.pid), { seen: FB.SV }).catch(function () {});
    if (meta && !host && meta.hb && fb.now() - meta.hb > 20000) tryTakeover();
  }
  function becomeHost() {
    if (host || hostStarting) return;
    hostStarting = true;
    fb.get(roomPath("engine")).then(function (str) {
      if (!str) throw new Error("找不到房間狀態");
      host = new MKHost(fb, session.room, session.pid);
      return host.init(null, JSON.parse(str));
    }).catch(function (e) { toast("接手房主失敗：" + e.message); host = null; }).then(function () { hostStarting = false; });
  }
  function tryTakeover() {
    if (hostStarting) return;
    fb.get(roomPath("players")).then(function (ps) {
      var now = fb.now();
      var live = Object.keys(ps || {}).map(function (k) { return { id: k, joined: ps[k].joined || 0, seen: ps[k].seen || 0 }; })
        .filter(function (p) { return now - p.seen < 25000 && (!meta || p.id !== meta.host); })
        .sort(function (a, b) { return a.joined - b.joined; });
      if (!live.length || live[0].id !== session.pid) return;
      return fb.patch(roomPath("meta"), { host: session.pid, hb: FB.SV }).then(function () { becomeHost(); });
    }).catch(function () {});
  }

  function createRoom(name, mode, demo) {
    if (!CFG.firebaseUrl) return toast("還沒設定 Firebase（config.js）");
    busy = true; render();
    var pid = rid(10), code;
    function tryCode(n) {
      code = String(Math.floor(1000 + Math.random() * 9000));
      return fb.get("rooms/" + code + "/meta").then(function (m) {
        if (m && fb.now() - (m.hb || 0) < 6 * 3600 * 1000 && n < 10) return tryCode(n + 1);
      });
    }
    fb.syncClock(pid).then(function () { return tryCode(0); }).then(function () {
      return fb.put("rooms/" + code, { meta: { host: pid, hb: FB.SV, created: FB.SV }, players: (function () { var o = {}; o[pid] = { name: name, joined: FB.SV, seen: FB.SV }; return o; })() });
    }).then(function () {
      session = { room: code, pid: pid, name: name };
      saveSession();
      host = new MKHost(fb, code, pid);
      return host.init({ name: name, mode: mode, demo: demo });
    }).then(function () { attach(); }).catch(function (e) { toast("開房失敗：" + e.message); session = null; })
      .then(function () { busy = false; render(); });
  }

  function joinRoom(code, name, quiet) {
    if (!CFG.firebaseUrl) return toast("還沒設定 Firebase（config.js）");
    busy = true; render();
    var reuse = session && session.room === code ? session.pid : null;
    var pid = reuse || rid(10);
    fb.syncClock(pid).then(function () { return fb.get("rooms/" + code + "/meta"); }).then(function (m) {
      if (!m) throw new Error("找不到這個房間，請確認房號");
      return fb.get("rooms/" + code + "/players/" + pid);
    }).then(function (old) {
      if (old) return fb.patch("rooms/" + code + "/players/" + pid, { seen: FB.SV, name: old.name || name });
      return fb.put("rooms/" + code + "/players/" + pid, { name: name, joined: FB.SV, seen: FB.SV });
    }).then(function () {
      session = { room: code, pid: pid, name: name };
      saveSession();
      attach();
      send({ t: "join", name: name });
    }).catch(function (e) {
      if (!quiet) toast(e.message);
      if (/找不到這個房間/.test(e.message)) clearSession();
    }).then(function () { busy = false; render(); });
  }

  function leaveRoom(rejected) {
    if (session && !rejected) send({ t: "leave" });
    listeners.forEach(function (l) { l.close(); });
    listeners = [];
    clearInterval(beat);
    if (host) { host.stop(); host = null; }
    stopClip();
    clearSession();
    S = null; meta = null; libCount = null; bannerSeq = null; resultSeq = null;
    render();
  }

  // ── 結果提示、橫幅 ──
  function pctText(v) { return v == null ? "未比對" : Math.round(v * 100) + "%"; }
  function checkResult() {
    var r = S.lastResult, seq = r ? r.seq : 0;
    if (resultSeq === null) { resultSeq = seq; return; }
    if (seq > resultSeq && r) {
      resultSeq = seq;
      var who = r.singerId === S.me ? "你" : N(r.singerId);
      var how = r.by === "auto" ? "（歌詞 " + pctText(r.lyric) + "、旋律 " + pctText(r.melody) + "）" : r.by === "vote" ? "（投票決定）" : "";
      var what = S.mode === "relay" ? "接唱" : "唱〈" + r.title + "〉";
      toast(who + what + "：" + (r.verdict === "pass" ? "判定唱對" : "判定唱錯") + how);
    }
  }
  function checkBanner() {
    var b = S.banner, seq = b ? b.seq : 0;
    if (bannerSeq === null) { bannerSeq = seq; return; }
    if (seq > bannerSeq && b) {
      bannerSeq = seq;
      var el = document.getElementById("banner");
      el.innerHTML = '<div class="big ' + S.phase + '">' + esc(b.text) + '</div><div class="small">' + esc(b.sub || "") + "</div>";
      el.style.display = "flex";
      setTimeout(function () { el.style.display = "none"; }, 2600);
    }
  }

  // ── 錄音 ──
  function singKey() {
    var pd = S && S.pending;
    if (!pd || pd.step !== "sing" || !pd.sing || pd.sing.singerId !== S.me) return null;
    return pd.kind + "|" + (pd.sing.title || "") + "|" + S.timerEndsAt;
  }
  function syncRecording() {
    if (rec && rec.key !== singKey()) { if (rec.ctrl && !rec.sending) rec.ctrl.stop(); rec = null; }
  }
  function recStart() {
    var key = singKey();
    if (!key || rec) return;
    stopClip();
    rec = { key: key, text: "", sending: false };
    rec.ctrl = MKAudio.start({
      onLevel: function (rms) { var m = document.getElementById("recLevel"); if (m) m.style.width = Math.min(100, rms * 600) + "%"; },
      onText: function (t) { if (rec) rec.text = t; var el = document.getElementById("recText"); if (el) el.textContent = t; },
      onError: function (m) { toast(m); }
    });
    rec.ctrl.ready.catch(function () { micFailed = true; if (rec) { rec = null; render(); } });
    render();
  }
  function recStop() {
    if (!rec || rec.sending) return;
    rec.sending = true;
    render();
    var key = rec.key;
    rec.ctrl.stop().then(function (res) {
      if (singKey() !== key) return;
      send({ t: "act", a: "done", analysis: res });
    });
  }
  function runMicTest() {
    if (micTest && micTest.running) return;
    if (!MKAudio.supported()) { micTest = { result: "這個瀏覽器不能錄音，遊戲中會改用投票判定。" }; return render(); }
    micTest = { running: true };
    render();
    var ctrl = MKAudio.start({
      onLevel: function (rms) { var m = document.getElementById("testLevel"); if (m) m.style.width = Math.min(100, rms * 600) + "%"; },
      onText: function (t) { var el = document.getElementById("testText"); if (el) el.textContent = t; },
      onError: function (m) { micTest = { result: m }; render(); }
    });
    setTimeout(function () {
      ctrl.stop().then(function (res) {
        var voiced = res.contour.filter(function (x) { return x != null; }).length;
        micTest = { result: "偵測到旋律 " + (voiced / 20).toFixed(1) + " 秒；語音辨識：" + (res.stt ? "可以使用，聽到「" + (res.transcript || "（沒有聽到內容）") + "」" : "這個瀏覽器不支援，只會比對旋律") };
        render();
      });
    }, 6000);
  }

  // ── 畫面 ──
  function render() {
    var app = document.getElementById("app");
    var keep = {}, active = document.activeElement && document.activeElement.id;
    app.querySelectorAll("input[id]").forEach(function (el) { keep[el.id] = el.type === "checkbox" ? el.checked : el.value; });
    var html;
    if (!session || !S) html = homeView();
    else if (S.status === "lobby") html = lobbyView();
    else html = gameView();
    app.innerHTML = html;
    Object.keys(keep).forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      if (el.type === "checkbox") el.checked = keep[id]; else el.value = keep[id];
    });
    if (active) { var a = document.getElementById(active); if (a) a.focus(); }
    tick();
  }

  var homeMode = "kill";
  function homeView() {
    var h = '<h1>音樂<span>殺</span></h1><p class="sub">出牌、搶唱、接歌。唱錯扣血，最後留下來的人獲勝。</p>';
    if (session && !S) h += '<div class="card">正在連回房間 ' + esc(session.room) + '…<p><button class="btn small ghost" data-a="forget">不連了，回首頁</button></p></div>';
    h += '<div class="card"><h2>你的暱稱</h2><input id="name" class="field" maxlength="12" placeholder="例如：全零" value="' + esc(lastName()) + '"></div>';
    h += '<div class="card"><h2>加入房間</h2><input id="room" class="field" inputmode="numeric" maxlength="4" placeholder="輸入四位數房號"><button class="btn primary full" data-a="join" ' + (busy ? "disabled" : "") + '>加入房間</button></div>';
    h += '<div class="card"><h2>建立新房間</h2>' + modeSeg("homeMode", homeMode);
    h += '<div class="muted small-t">' + MODE_DESC[homeMode] + "</div>";
    h += '<button class="btn full" data-a="create" ' + (busy ? "disabled" : "") + ">建立房間</button></div>";
    h += '<p class="muted small-t">曲庫在 <a href="admin.html">曲庫管理</a> 頁面新增。</p>';
    return h;
  }

  function lobbyView() {
    var isHost = S.hostId === S.me;
    var h = '<div class="topbar"><span class="pill">等待室</span><span class="pill">' + MODE_NAME[S.mode] + "</span></div>";
    h += '<div class="card" style="text-align:center"><div class="muted">房號</div><div class="lobby-code">' + esc(S.code) + '</div><div class="muted small-t">請大家打開同一個網址，輸入這個房號</div></div>';
    h += '<div class="card"><h2>玩家（' + S.players.length + " / 8）</h2>";
    S.players.forEach(function (p) {
      h += '<div class="list-pl"><div class="row"><b>' + esc(p.name) + "</b>" + (p.id === S.hostId ? '<span class="tag host">房主</span>' : "") + (p.id === S.me ? '<span class="tag me">你</span>' : "") + (p.connected ? "" : '<span class="tag">離線</span>') + "</div>";
      if (isHost && p.id !== S.me) h += '<button class="btn small ghost" data-a="kick" data-id="' + p.id + '">移除</button>';
      h += "</div>";
    });
    h += "</div>";
    h += '<div class="card"><h2>遊戲設定</h2>';
    if (isHost) {
      h += modeSeg("setMode", S.mode) + '<div class="muted small-t">' + MODE_DESC[S.mode] + "</div>";
      if (S.mode !== "kill") {
        h += '<div class="muted small-t">題數</div><div class="seg">' + [5, 10, 15, 20].map(function (n) { return '<button data-a="setQ" data-v="' + n + '" class="' + (S.qTotalSetting === n ? "on" : "") + '">' + n + " 題</button>"; }).join("") + "</div>";
      }
      h += '<div class="muted small-t">曲庫</div><div class="seg"><button data-a="setDemo" data-v="0" class="' + (S.useDemo ? "" : "on") + '">內建歌單</button><button data-a="setDemo" data-v="1" class="' + (S.useDemo ? "on" : "") + '">示範曲庫</button></div>';
      if (!S.useDemo) {
        var ths = (S.lib && S.lib.themes) || ["hot"];
        h += '<div class="muted small-t">主題（可複選）</div><div class="seg wrap">' + THEMES.map(function (c) { return '<button data-a="setTheme" data-v="' + c[0] + '" class="' + (ths.indexOf(c[0]) >= 0 ? "on" : "") + '">' + c[1] + "</button>"; }).join("") + "</div>";
        if (ths.indexOf("hot") >= 0) {
          var cs = (S.lib && S.lib.cats) || ["zh"];
          h += '<div class="muted small-t">熱門金曲的語言（可複選）</div><div class="seg wrap">' + CATS.map(function (c) { return '<button data-a="setCat" data-v="' + c[0] + '" class="' + (cs.indexOf(c[0]) >= 0 ? "on" : "") + '">' + c[1] + "</button>"; }).join("") + "</div>";
        }
      }
    } else h += '<div class="muted small-t">玩法：' + MODE_NAME[S.mode] + (S.mode !== "kill" ? "，" + S.qTotalSetting + " 題" : "") + "</div><div class=\"muted small-t\">" + MODE_DESC[S.mode] + "</div>";
    function nameOf(list, k) { return (list.filter(function (x) { return x[0] === k; })[0] || [k, k])[1]; }
    var lib = S.lib || {}, thNames = (lib.themes || ["hot"]).map(function (t) { return t === "hot" ? "熱門金曲（" + (lib.cats || ["zh"]).map(function (c) { return nameOf(CATS, c); }).join("、") + "）" : nameOf(THEMES, t); }).join("、");
    h += '<div class="muted small-t">' + (S.useDemo ? "這局使用示範曲庫（歌名與歌詞都是示範文字，沒有原曲片段）。" : "這局的歌：" + esc(thNames) + (lib.count != null ? "，共 " + lib.count + " 首" + (lib.mine ? "，含你自己加的 " + lib.mine + " 首" : "") : "，讀取中…") + "。" + (lib.pending ? "另外有 " + lib.pending + " 首新歌正在查原曲片段，查到就會加進來（第一次大約需要 " + Math.ceil(lib.pending * 3.5 / 60) + " 分鐘，之後就不用再等）。" : "")) + "</div></div>";
    h += '<div class="card"><h2>麥克風測試</h2><div class="muted small-t">按下後唱六秒，確認系統聽得到旋律和歌詞。</div>';
    if (micTest && micTest.running) h += '<div class="meter"><i id="testLevel"></i></div><div class="heard" id="testText"></div><div class="muted small-t"><span class="rec-dot"></span>錄音中…</div>';
    else h += '<p><button class="btn small" data-a="micTest">開始測試</button></p>' + (micTest && micTest.result ? '<div class="heard">' + esc(micTest.result) + "</div>" : "");
    h += "</div>";
    var minP = S.mode === "kill" ? 2 : 1;
    if (isHost) h += '<button class="btn primary full" data-a="start" ' + (S.players.length < minP ? "disabled" : "") + ">" + (S.players.length < minP ? "至少需要兩位玩家" : "開始遊戲") + "</button>";
    else h += '<div class="card muted" style="text-align:center">等待房主開始遊戲…</div>';
    h += '<p><button class="btn ghost small" data-a="leave">離開房間</button></p>';
    return h;
  }

  function gameView() {
    var relay = S.mode !== "kill";
    var h = '<div class="topbar"><span class="pill">房號 ' + esc(S.code) + "</span>" + (relay ? '<span class="pill">第 ' + S.qIdx + " / " + S.qTotal + " 題</span>" : '<span class="pill">第 ' + S.round + " 輪</span>") + '<span class="pill ' + S.phase + '">' + esc(S.phaseName) + "</span>" + (relay ? "" : '<span class="pill">牌堆 ' + S.deckCount + "</span>") + "</div>";
    var targetMode = !relay && !!sel && S.turnId === S.me && !S.pending;
    h += '<div class="players">';
    S.players.forEach(function (p) {
      var cls = "pl" + (p.id === S.turnId ? " turn" : "") + (p.alive ? "" : " dead");
      var pickable = targetMode && p.alive && p.id !== S.me;
      if (pickable) cls += " pickable";
      h += "<" + (pickable ? 'button data-a="target" data-id="' + p.id + '"' : "div") + ' class="' + cls + '">';
      h += '<div class="nm">' + esc(p.name) + (p.id === S.me ? ' <span class="tag me">你</span>' : "") + "</div>";
      if (relay) h += '<div class="hp" style="color:var(--warn)">' + scoreOf(p.id) + " 分</div>";
      else h += '<div class="hp">' + (p.alive ? hearts(p) : "淘汰") + "</div>";
      h += '<div class="meta">' + (relay ? "" : "手牌 " + p.handCount + (p.id === S.turnId ? " · 回合中" : "")) + (p.connected ? "" : " · 離線") + "</div>";
      h += "</" + (pickable ? "button" : "div") + ">";
    });
    h += "</div>";
    h += '<div class="stage">' + (S.mode === "guess" ? guessView() : relay ? relayView() : stageView(targetMode)) + "</div>";
    if (!relay) h += handView();
    h += '<details class="card"><summary>對局紀錄</summary><div class="log">' + S.log.slice().reverse().map(function (l) { return "<div>" + esc(l.text) + "</div>"; }).join("") + "</div></details>";
    h += '<p><button class="btn ghost small" data-a="leave">離開房間</button></p>';
    if (S.status === "ended") {
      var tops = relay ? S.players.filter(function (p) { return scoreOf(p.id) === Math.max.apply(null, S.players.map(function (q) { return scoreOf(q.id); })); }) : [];
      var tie = relay && tops.length > 1;
      h += '<div class="overlay"><div class="big warm">' + (tie ? tops.map(function (p) { return esc(p.name); }).join("、") : N(S.winnerId)) + '</div><div class="small">' + (tie ? "平手！" : "獲勝！") + "</div>";
      if (relay) {
        var rank = S.players.slice().sort(function (a, b) { return scoreOf(b.id) - scoreOf(a.id); });
        h += '<div class="ranklist">' + rank.map(function (p, i) { return "<div><span>" + (i + 1) + ". " + esc(p.name) + "</span><b>" + scoreOf(p.id) + " 分</b></div>"; }).join("") + "</div>";
      }
      if (S.hostId === S.me) h += '<p><button class="btn primary" data-a="restart">回到等待室再來一局</button></p>';
      else h += '<p class="muted">等待房主開下一局</p>';
      h += "</div>";
    }
    return h;
  }

  function timerBar() {
    if (!S.timerEndsAt) return "";
    var total = Math.max(1, S.timerEndsAt - S.now);
    return '<div class="timer"><i data-ends="' + S.timerEndsAt + '" data-total="' + total + '"></i></div><div class="timer-t" data-ends-t="' + S.timerEndsAt + '"></div>';
  }
  function diffTag(d) { return '<span class="diff d' + d + '">' + DIFF[d] + "</span>"; }
  function optBtn(s, action, enabled, used) {
    return '<button class="opt' + (used ? " used" : "") + '" ' + (enabled && !used ? 'data-a="' + action + '" data-id="' + esc(s.id) + '"' : "disabled") + '><span><div class="ti">' + esc(s.title) + '</div><div class="ar">' + esc(s.artist) + "</div></span>" + diffTag(s.difficulty) + "</button>";
  }

  // 唱歌與投票（兩種玩法共用）
  function singView(pd) {
    var me = S.me, h = "";
    var sg = pd.sing, singing = sg.singerId === me;
    h += '<div class="head">🎤 ' + N(sg.singerId) + (pd.step === "sing" ? " 正在唱" : " 唱完了，開始投票") + "</div>";
    if (!sg.hideTitle) h += '<div class="desc">〈' + esc(sg.title) + "〉" + esc(sg.artist) + (sg.noPrompt ? "（歌手對決：自由選唱）" : "") + "</div>";
    if (sg.clip && pd.step === "sing" && fb.now() < sg.clip.at + (sg.clip.to - sg.clip.from) * 1000) h += '<div class="desc">🔊 先播一段原曲，播完接著唱</div>';
    if (sg.prompt) h += '<div class="lyric"><span class="lb">提示歌詞</span>' + esc(sg.prompt) + "</div>";
    if (sg.answer) h += '<div class="lyric answer"><span class="lb">答案歌詞（給評審看）</span>' + esc(sg.answer) + "</div>";
    else if (singing && sg.prompt && pd.step === "sing") h += '<div class="desc">請接著提示歌詞唱下去！</div>';
    else if (!sg.prompt && !sg.noPrompt && pd.step === "sing") h += '<div class="desc">' + (singing ? "原曲停下的地方，接著唱下去！" : "聽原曲停在哪裡，看他接不接得下去") + "</div>";
    h += timerBar();
    var J = S.judge, rule;
    if (!sg.noPrompt && !sg.hasLyrics && !sg.hasMelody) rule = "這首還沒有歌詞和參考旋律，唱完由大家投票；判定唱對後會記下旋律，下次就能自動比對。";
    else if (!sg.noPrompt && !sg.hasLyrics) rule = "這首用旋律比對。";
    else rule = (J.mode === "all" ? "旋律和歌詞兩項都要過關" : "旋律或歌詞任一項過關") + (sg.noPrompt || sg.hasMelody ? "" : "（這題還沒有參考旋律，只比對歌詞）");
    if (pd.step === "sing") {
      if (singing) {
        if (!MKAudio.supported() || micFailed) {
          h += '<div class="desc">' + (micFailed ? "沒辦法使用麥克風" : "這個瀏覽器不能錄音") + "，唱完後改用投票判定。</div>";
          h += '<div class="row"><button class="btn primary" data-a="act" data-v="done">唱完了</button><button class="btn ghost" data-a="act" data-v="giveup">放棄（算唱錯）</button></div>';
        } else if (!rec) {
          h += '<div class="desc">按下「開始唱」會開始錄音，系統自動比對。' + esc(rule) + "</div>";
          h += '<div class="row"><button class="btn primary" data-a="recStart">🎙 開始唱</button><button class="btn ghost" data-a="act" data-v="giveup">放棄（算唱錯）</button></div>';
        } else if (rec.sending) h += '<div class="desc">分析中…</div>';
        else {
          h += '<div class="desc"><span class="rec-dot"></span>錄音中，唱完按「唱完了」；時間到會自動送出</div><div class="meter"><i id="recLevel"></i></div><div class="heard" id="recText">' + esc(rec.text) + "</div>";
          h += '<div class="row"><button class="btn primary" data-a="recStop">唱完了</button><button class="btn ghost" data-a="act" data-v="giveup">放棄（算唱錯）</button></div>';
        }
      } else h += '<div class="desc">仔細聽。系統會自動判定，分數接近門檻時才請大家投票。<br>' + esc(rule) + "</div>";
    } else {
      if (pd.scores && pd.scores.lyric == null && pd.scores.melody == null) h += '<div class="desc">這次沒辦法自動比對（沒有參考旋律，也沒有語音辨識結果），請大家投票</div>';
      else if (pd.scores) h += '<div class="desc">自動比對分數接近門檻，請大家決定</div><div class="scores"><span class="score">歌詞 ' + pctText(pd.scores.lyric) + '</span><span class="score">旋律 ' + pctText(pd.scores.melody) + "</span></div>" + (pd.scores.transcript ? '<div class="heard">系統聽到：' + esc(pd.scores.transcript) + "</div>" : "");
      var voter = (pd.voters || []).indexOf(me) >= 0;
      if (voter && pd.myVote === null) h += '<div class="vote-row"><button class="btn good" data-a="vote" data-v="1">唱對了</button><button class="btn bad" data-a="vote" data-v="0">唱錯了</button></div>';
      else h += '<div class="desc">' + (voter ? "你投了「" + (pd.myVote ? "唱對了" : "唱錯了") + "」，" : "") + "等待投票（" + (pd.voted || []).length + " / " + (pd.voters || []).length + "）</div>";
    }
    return h;
  }

  function guessView() {
    var pd = S.pending, me = S.me, h = "";
    if (S.status === "ended") return '<div class="head">猜歌結束</div>';
    if (!pd || !pd.guess) return '<div class="head">準備下一題…</div>';
    var g = pd.guess, rv = g.reveal;
    h += '<div class="head">第 ' + S.qIdx + " 題" + (S.qIdx === S.qTotal ? "（最後一題，分數加倍）" : "") + "</div>";
    if (rv) {
      if (rv.art) h += '<img class="cover" src="' + esc(rv.art) + '" alt="" onerror="this.remove()">';
      h += '<div class="reveal-title">〈' + esc(rv.title) + "〉</div><div class=\"desc\">" + esc(rv.artist) + "</div>";
      h += '<div class="ranklist">' + rv.results.slice().sort(function (x, y) { return y.pts - x.pts; }).map(function (r) {
        return "<div><span>" + N(r.pid) + "</span><b>" + (r.ok ? "+" + r.pts + "（" + r.sec + " 秒）" : r.opt ? "答錯" : "沒作答") + "</b></div>";
      }).join("") + "</div>";
      h += '<div class="opts">' + g.options.map(function (o) {
        var cls = o.id === rv.correctId ? " right" : o.id === g.mine ? " wrong" : "";
        return '<div class="opt' + cls + '"><span><div class="ti">' + esc(o.title) + '</div><div class="ar">' + esc(o.artist) + "</div></span>" + (o.id === g.mine ? "<span>你選的</span>" : "") + "</div>";
      }).join("") + "</div>";
      return h + timerBar();
    }
    var open = fb.now() >= g.openAt;
    h += '<div class="desc">' + (g.clip ? (open ? "🔊 這是哪首歌？" : "🎧 準備聽…") : "這題沒有原曲片段") + "　已作答 " + g.answered.length + " / " + S.players.filter(function (p) { return p.connected; }).length + "</div>" + timerBar();
    h += '<div class="opts">' + g.options.map(function (o) {
      var mine = g.mine === o.id, can = open && !g.mine;
      return '<button class="opt' + (mine ? " picked" : "") + '" ' + (can ? 'data-a="guess" data-id="' + esc(o.id) + '"' : "disabled") + '><span><div class="ti">' + esc(o.title) + '</div><div class="ar">' + esc(o.artist) + "</div></span></button>";
    }).join("") + "</div>";
    if (g.mine) h += '<div class="desc">已作答，等其他人…</div>';
    if (!open) setTimeout(function () { if (S && S.pending && S.pending.guess && !S.pending.guess.reveal) render(); }, Math.max(50, g.openAt - fb.now() + 30));
    return h;
  }

  function relayView() {
    var pd = S.pending, me = S.me, h = "";
    if (S.status === "ended") return '<div class="head">接歌結束</div>';
    if (!pd || !pd.relay) return '<div class="head">準備下一題…</div>';
    var r = pd.relay;
    if (pd.step === "sing" || pd.step === "vote") {
      if (!pd.sing.prompt) pd.sing.prompt = r.prompt;
      return singView(pd);
    }
    h += '<div class="head">第 ' + S.qIdx + " 題" + (S.qIdx === S.qTotal ? "（最後一題，分數加倍）" : "") + "</div>";
    if (pd.step === "reveal") {
      var rv = r.reveal || {};
      if (rv.art) h += '<img class="cover" src="' + esc(rv.art) + '" alt="" onerror="this.remove()">';
      h += '<div class="reveal-title">〈' + esc(rv.title) + "〉</div><div class=\"desc\">" + esc(rv.artist) + "</div>";
      if (r.prompt) h += '<div class="lyric"><span class="lb">提示歌詞</span>' + esc(r.prompt) + "</div>";
      if (rv.answer) h += '<div class="lyric answer"><span class="lb">下一句</span>' + esc(rv.answer) + "</div>";
      h += rv.gain ? '<div class="gain">' + N(rv.gain.pid) + " 接對了，+" + rv.gain.pts + " 分</div>" : '<div class="desc">這題沒有人接對</div>';
      return h + timerBar();
    }
    if (r.prompt) h += '<div class="lyric"><span class="lb">提示歌詞</span>' + esc(r.prompt) + "</div>";
    if (pd.step === "listen") {
      h += '<div class="desc">' + (r.clip ? "🔊 仔細聽，原曲停下後搶唱，接著唱下去" : "這題沒有原曲片段，看提示歌詞準備搶唱") + "</div>" + timerBar();
      h += '<button class="bigbtn" disabled>🙋 搶唱</button>';
      return h;
    }
    var tried = (r.tried || []).indexOf(me) >= 0;
    if (r.tried && r.tried.length) h += '<div class="desc">已經唱錯：' + r.tried.map(N).join("、") + "</div>";
    h += timerBar();
    h += tried ? '<button class="bigbtn" disabled>這題你已經唱過了</button>' : '<button class="bigbtn" data-a="relayGrab">🙋 搶唱！</button>';
    return h;
  }

  function stageView(targetMode) {
    var pd = S.pending, me = S.me, h = "";
    if (S.status === "ended") return '<div class="head">遊戲結束</div>';
    if (!pd) {
      if (S.turnId === me) {
        if (S.stage === "discard") {
          var need = S.hand.length - P(me).hp, picked = Object.keys(discardSel).length;
          h += '<div class="head">棄牌階段</div><div class="desc">手牌不能多於血量，請點選 ' + need + " 張牌棄掉（已選 " + picked + " 張）</div>";
          h += '<button class="btn primary" data-a="discard" ' + (picked === need ? "" : "disabled") + ">確認棄牌</button>";
        } else if (targetMode) {
          var c = S.hand.filter(function (x) { return x.id === sel; })[0];
          h += '<div class="head">選擇要指定的對手</div><div class="desc">準備出「' + CARD[c.type][0] + "」，點上方閃爍的玩家</div>";
          h += '<button class="btn ghost" data-a="cancelSel">取消</button>';
        } else {
          h += '<div class="head">你的回合</div><div class="desc">點下方的手牌出牌，出完按「結束出牌」</div>';
          h += '<button class="btn primary" data-a="endPlay">結束出牌</button>';
        }
      } else {
        h += '<div class="head">等待 ' + N(S.turnId) + " 出牌</div><div class=\"desc\">" + (S.stage === "discard" ? "正在棄牌" : "出牌階段") + "</div>";
      }
      return h;
    }
    if (pd.kind === "dying") {
      h += '<div class="head">' + N(pd.victim) + " 瀕死！</div>";
      if (pd.askId === me) {
        h += '<div class="desc">' + (pd.victim === me ? "要出桃自救嗎？" : "要出桃救他嗎？") + "</div>" + timerBar();
        h += '<div class="row"><button class="btn good" data-a="act" data-v="peach">出桃救援</button><button class="btn" data-a="act" data-v="pass">不救</button></div>';
      } else h += '<div class="desc">等待 ' + N(pd.askId) + " 決定是否出桃</div>" + timerBar();
      return h;
    }
    if (pd.step === "sing" || pd.step === "vote") return singView(pd);
    if (pd.kind === "music") {
      if (pd.step === "respond") {
        if (pd.target === me) {
          h += '<div class="head">' + N(pd.from) + " 對你出了音樂卡！</div><div class=\"desc\">出閃可以躲過，否則要選一首歌接唱</div>";
          h += '<div class="row">' + (myCount("dodge") ? '<button class="btn" data-a="act" data-v="dodge">出閃</button>' : "") + '<button class="btn primary" data-a="act" data-v="accept">接受挑戰，去選歌</button></div>';
        } else h += '<div class="head">' + N(pd.from) + " 對 " + N(pd.target) + " 出了音樂卡</div><div class=\"desc\">等待 " + N(pd.target) + " 回應</div>";
      } else {
        if (pd.target === me) {
          h += '<div class="head">從五首歌裡選一首你會唱的</div><div class="opts">' + pd.options.map(function (s) { return optBtn(s, "choose", true, false); }).join("") + "</div>";
          h += '<button class="btn ghost small" data-a="act" data-v="giveup">都不會唱（扣一滴血）</button>';
        } else h += '<div class="head">' + N(pd.target) + " 正在選歌</div><div class=\"opts\">" + pd.options.map(function (s) { return optBtn(s, "", false, false); }).join("") + "</div>";
      }
      return h;
    }
    if (pd.kind === "duel") {
      var my = pd.turn === me;
      h += '<div class="head">兩軍對決：' + N(pd.from) + " vs " + N(pd.target) + "</div>";
      h += '<div class="desc">' + (my ? "輪到你挑一首會唱的歌" : "輪到 " + N(pd.turn) + " 挑歌") + "</div>";
      h += '<div class="opts">' + pd.options.map(function (s) { return optBtn(s, "pick", my, (pd.used || []).indexOf(s.id) >= 0); }).join("") + "</div>";
      if (my) h += '<button class="btn ghost small" data-a="act" data-v="giveup">認輸（扣一滴血）</button>';
      return h;
    }
    if (pd.kind === "grab") {
      var mine = pd.from === me || pd.target === me;
      h += '<div class="head">搶歌：' + N(pd.from) + " vs " + N(pd.target) + "</div>";
      h += '<div class="desc">' + (mine ? "先點到的人唱！唱對對手扣血，唱錯自己扣血" : "看誰手速快") + "</div>" + timerBar();
      h += '<div class="opts">' + pd.options.map(function (s) { return optBtn(s, "grab", mine, false); }).join("") + "</div>";
      return h;
    }
    if (pd.kind === "singer") {
      var mt = pd.turn === me;
      h += '<div class="head">歌手對決：' + esc(pd.artist) + "</div>";
      h += '<div class="desc">' + N(pd.from) + " vs " + N(pd.target) + "，只算曲庫裡的歌（共 " + pd.total + " 首）。" + (mt ? "輪到你：先輸入歌名再開唱" : "輪到 " + N(pd.turn)) + "</div>";
      if ((pd.usedTitles || []).length) h += '<div class="desc">已唱過：' + pd.usedTitles.map(esc).join("、") + "</div>";
      if (mt) {
        h += '<div class="row"><input id="songTitle" class="field grow" style="margin:0" placeholder="輸入要唱的歌名"><button class="btn primary" data-a="sname">確定</button></div>';
        h += '<p><button class="btn ghost small" data-a="act" data-v="giveup">接不下去（扣一滴血）</button></p>';
      }
      return h;
    }
    return "";
  }

  function handView() {
    var me = P(S.me);
    if (!me || !me.alive) return '<div class="card muted">你已經被淘汰，可以繼續觀戰。</div>';
    var discarding = S.turnId === S.me && S.stage === "discard" && !S.pending;
    var h = '<div class="hand-head"><b>我的手牌（' + S.hand.length + '）</b><span class="muted small-t">' + (discarding ? "點選要棄掉的牌" : "") + "</span></div>";
    h += '<div class="hand">';
    S.hand.forEach(function (c) {
      var cls = "hc " + c.type + (sel === c.id ? " sel" : "") + (discardSel[c.id] ? " discard-sel" : "");
      h += '<button class="' + cls + '" data-a="card" data-id="' + c.id + '"><span class="cn">' + CARD[c.type][0] + '</span><span class="cd">' + CARD[c.type][1] + "</span></button>";
    });
    if (!S.hand.length) h += '<div class="muted small-t">沒有手牌</div>';
    return h + "</div>";
  }

  function tick() {
    var now = fb.now();
    if (rec && !rec.sending && S && S.timerEndsAt && now > S.timerEndsAt - 1500) recStop();
    document.querySelectorAll("[data-ends]").forEach(function (el) {
      var ends = +el.getAttribute("data-ends"), total = +el.getAttribute("data-total") || 1;
      el.style.width = Math.max(0, Math.min(100, ((ends - now) / total) * 100)) + "%";
    });
    document.querySelectorAll("[data-ends-t]").forEach(function (el) {
      el.textContent = "剩 " + Math.max(0, Math.ceil((+el.getAttribute("data-ends-t") - now) / 1000)) + " 秒";
    });
  }
  setInterval(tick, 250);

  // ── 操作 ──
  document.addEventListener("click", function (e) {
    unlockAudio();
    var b = e.target.closest("[data-a]");
    if (!b || b.disabled) return;
    var a = b.getAttribute("data-a"), id = b.getAttribute("data-id"), v = b.getAttribute("data-v");
    if (a === "setDemo") return send({ t: "settings", demo: v === "1" });
    if (a === "setTheme") {
      var curT = ((S.lib && S.lib.themes) || ["hot"]).slice(), j = curT.indexOf(v);
      if (j >= 0) { if (curT.length === 1) return toast("至少要選一個主題"); curT.splice(j, 1); } else curT.push(v);
      return send({ t: "settings", themes: curT.join(",") });
    }
    if (a === "setCat") {
      var cur = ((S.lib && S.lib.cats) || ["zh"]).slice(), i = cur.indexOf(v);
      if (i >= 0) { if (cur.length === 1) return toast("至少要選一種語言"); cur.splice(i, 1); } else cur.push(v);
      return send({ t: "settings", cats: cur.join(",") });
    }
    if (a === "homeMode") { homeMode = v; return render(); }
    if (a === "forget") { clearSession(); S = null; return render(); }
    if (a === "create" || a === "join") {
      var name = (document.getElementById("name").value || "").trim();
      if (!name) return toast("請先輸入暱稱");
      try { localStorage.setItem("mk_name", name); } catch (x) {}
      if (a === "create") return createRoom(name, homeMode, false);
      var room = (document.getElementById("room").value || "").trim();
      if (!/^\d{4}$/.test(room)) return toast("房號是四位數字");
      return joinRoom(room, name);
    }
    if (a === "start") return send({ t: "start" });
    if (a === "setMode") return send({ t: "settings", mode: v });
    if (a === "setQ") return send({ t: "settings", questions: Number(v) });
    if (a === "recStart") return recStart();
    if (a === "recStop") return recStop();
    if (a === "micTest") return runMicTest();
    if (a === "kick") return send({ t: "kick", target: id });
    if (a === "leave") return leaveRoom();
    if (a === "restart") { libCount = null; return send({ t: "restart" }); }
    if (a === "endPlay") return send({ t: "endPlay" });
    if (a === "cancelSel") { sel = null; return render(); }
    if (a === "discard") return send({ t: "discard", ids: Object.keys(discardSel) });
    if (a === "act") return send({ t: "act", a: v });
    if (a === "vote") return send({ t: "act", a: "vote", ok: v === "1" });
    if (a === "guess") { document.querySelectorAll('[data-a="guess"]').forEach(function (x) { x.disabled = true; }); b.classList.add("picked"); return send({ t: "act", a: "answer", optId: id }); }
    if (a === "relayGrab") { b.disabled = true; return send({ t: "act", a: "grab" }); }
    if (a === "choose" || a === "pick" || a === "grab") return send({ t: "act", a: a, songId: id });
    if (a === "sname") {
      var t = (document.getElementById("songTitle").value || "").trim();
      if (!t) return toast("請輸入歌名");
      return send({ t: "act", a: "name", title: t });
    }
    if (a === "target") { var cid = sel; sel = null; return send({ t: "play", cardId: cid, target: id }); }
    if (a === "card") return onCard(id);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Enter") return;
    if (e.target.id === "songTitle") { var b = document.querySelector('[data-a="sname"]'); if (b) b.click(); }
    if (e.target.id === "room") { var j = document.querySelector('[data-a="join"]'); if (j) j.click(); }
  });

  function onCard(id) {
    var c = S.hand.filter(function (x) { return x.id === id; })[0];
    if (!c) return;
    var myTurn = S.turnId === S.me && S.status === "playing";
    if (myTurn && S.stage === "discard" && !S.pending) {
      if (discardSel[id]) delete discardSel[id]; else discardSel[id] = 1;
      return render();
    }
    if (!myTurn) return toast("還沒輪到你出牌");
    if (S.pending) return toast("請先完成目前的互動");
    if (c.type === "dodge") return toast("閃只能在被音樂卡指定時使用");
    if (c.type === "peach") return send({ t: "play", cardId: id });
    if (TARGETED[c.type]) {
      var opp = S.players.filter(function (p) { return p.alive && p.id !== S.me; });
      if (opp.length === 1) return send({ t: "play", cardId: id, target: opp[0].id });
      sel = sel === id ? null : id;
      return render();
    }
  }

  window.MK_DEBUG = function () { return { host: host ? { stopped: host.stopped, timers: host.timers.length, kind: host.room && host.room.timerKind } : null, hostStarting: hostStarting, meta: meta, pid: session && session.pid }; };
  render();
  if (session) joinRoom(session.room, session.name, true);
})();
