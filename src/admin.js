// 音樂殺：曲庫管理（Firebase 帳號登入，資料存在 /songs）
(function () {
  var CFG = window.MK_CONFIG || {};
  var fb = new FB(CFG.firebaseUrl, CFG.apiKey);
  var auth = null, songs = [], editing = null, picked = null, refreshTimer = null;
  var DIFF = { 1: "簡單", 2: "中等", 3: "困難" };
  var audio = new Audio();
  audio.preload = "auto";
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function msg(id, text, ok) { $(id).innerHTML = text ? '<div class="msg ' + (ok ? "ok" : "err") + '">' + esc(text) + "</div>" : ""; }
  function keyOf(s) { return norm(s.title) + "|" + norm(s.artist) + "|" + norm(s.prompt); }

  // ── 登入 ──
  function saveAuth(a) {
    auth = a;
    try { localStorage.setItem("mk_admin_auth", JSON.stringify({ uid: a.uid, refresh: a.refresh })); } catch (e) {}
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () { fb.refresh(auth.refresh, CFG.tokenBase).then(saveAuth).catch(function () {}); }, Math.max(60000, a.expires - Date.now() - 5 * 60000));
  }
  function showMain() { $("login").style.display = "none"; $("main").style.display = "block"; load(); }
  $("loginBtn").onclick = function () {
    msg("loginMsg", "");
    fb.signIn($("email").value.trim(), $("pw").value, CFG.authBase).then(function (a) { saveAuth(a); showMain(); }).catch(function (e) { msg("loginMsg", e.message); });
  };
  $("pw").onkeydown = function (e) { if (e.key === "Enter") $("loginBtn").click(); };
  $("logoutBtn").onclick = function () { try { localStorage.removeItem("mk_admin_auth"); } catch (e) {} location.reload(); };
  (function () {
    if (!CFG.firebaseUrl) return msg("loginMsg", "還沒設定 Firebase（config.js）");
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem("mk_admin_auth") || "null"); } catch (e) {}
    if (saved && saved.refresh) fb.refresh(saved.refresh, CFG.tokenBase).then(function (a) { saveAuth(a); showMain(); }).catch(function () {});
  })();

  $("rulesBtn").onclick = function () {
    var box = $("rulesBox");
    if (box.style.display === "block") { box.style.display = "none"; return; }
    var uid = auth ? auth.uid : "你的UID";
    var rules = {
      rules: {
        songs: {
          ".read": true,
          ".write": "auth != null && auth.uid === '" + uid + "'",
          "$id": { melody: { ".write": "(auth != null && auth.uid === '" + uid + "') || (!data.exists() && newData.isString() && newData.val().length < 20000)" } }
        },
        previews: { ".read": true, "$id": { ".write": "!data.exists() && newData.isString() && newData.val().length < 600" } },
        melodies: { ".read": true, "$id": { ".write": "!data.exists() && newData.isString() && newData.val().length < 20000" } },
        rooms: { "$code": { ".read": "$code.matches(/^[0-9]{4}$/)", ".write": "$code.matches(/^[0-9]{4}$/)" } },
        clock: { "$id": { ".read": true, ".write": true } }
      }
    };
    var text = JSON.stringify(rules, null, 2);
    box.innerHTML = '<p class="muted">按「複製規則」，到 Firebase 主控台 → Realtime Database → 規則，把原本的內容全部刪掉、貼上，然後按「發布」。你的 UID 已經填好了。</p><div class="row"><button class="primary small" id="copyRules">複製規則</button><span class="muted" id="copyState"></span></div><pre>' + esc(text) + "</pre>";
    box.style.display = "block";
    $("copyRules").onclick = function () {
      function done() { $("copyState").textContent = "已複製"; }
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(done).catch(fallback); else fallback();
      function fallback() {
        var ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select();
        try { document.execCommand("copy"); done(); } catch (e) { $("copyState").textContent = "請長按下面的文字手動複製"; }
        ta.remove();
      }
    };
  };

  // ── 曲庫 ──
  function load() {
    return fb.loadSongs().then(function (list) { songs = list; renderList(); renderStats(); msg("formMsg", ""); }).catch(function (e) {
      msg("formMsg", /denied|401|403/i.test(e.message) ? "資料庫還沒有開放：請按上方「資料庫規則」，複製後貼到 Firebase 發布，再重新整理這一頁。" : "讀取曲庫失敗：" + e.message);
    });
  }
  function renderStats() {
    var artists = {};
    songs.forEach(function (s) { artists[s.artist] = artists[s.artist] || {}; artists[s.artist][norm(s.title)] = 1; });
    var names = Object.keys(artists);
    var ready = names.filter(function (a) { return Object.keys(artists[a]).length >= 3; }).length;
    var withPv = songs.filter(function (s) { return s.preview; }).length;
    var withStop = songs.filter(function (s) { return s.preview && s.stopAt > 0; }).length;
    var withMel = songs.filter(function (s) { return s.melody; }).length;
    function st(n, t, c) { return '<div class="stat"><b' + (c ? ' class="' + c + '"' : "") + ">" + n + '</b><span class="muted">' + t + "</span></div>"; }
    $("stats").innerHTML = st(songs.length, "題") + st(names.length, "位歌手") + st(ready, "位可用於歌手對決") + st(withPv, "題有試聽") + st(withStop, "題設好停點", "d1") + st(withMel, "題有參考旋律");
    $("artists").innerHTML = names.map(function (a) { return '<option value="' + esc(a) + '">'; }).join("");
  }
  function renderList() {
    var q = ($("search").value || "").trim().toLowerCase(), todo = $("onlyTodo").checked;
    var rows = songs.filter(function (s) {
      if (q && (s.title + " " + s.artist).toLowerCase().indexOf(q) < 0) return false;
      if (todo && s.preview && s.stopAt > 0) return false;
      return true;
    });
    $("list").innerHTML = rows.map(function (s) {
      var b = '<span class="badge d' + s.difficulty + '">' + DIFF[s.difficulty] + "</span>";
      b += s.preview ? '<span class="badge ok">有試聽</span>' : '<span class="badge warn">沒有試聽</span>';
      b += s.preview ? (s.stopAt > 0 ? '<span class="badge ok">停點 ' + s.stopAt.toFixed(1) + " 秒</span>" : '<span class="badge warn">沒設停點</span>') : "";
      b += s.melody ? '<span class="badge ok">有參考旋律</span>' : '<span class="badge">沒有參考旋律</span>';
      var art = s.art ? '<img src="' + esc(s.art) + '" alt="">' : '<div class="noart"></div>';
      return '<div class="song">' + art + '<div><div class="t">' + esc(s.title) + ' <span class="muted">' + esc(s.artist) + '</span></div><div class="badges">' + b + "</div>" +
        '<div class="ly">提示：' + esc(s.prompt) + "\n答案：" + esc(s.answer) + "</div>" +
        '<div class="row" style="margin-top:6px"><button class="small" data-edit="' + s.id + '">編輯／查試聽</button>' +
        (s.preview ? '<button class="small" data-stop="' + s.id + '">設定停點</button>' : "") +
        '<button class="small" data-rec="' + s.id + '">' + (s.melody ? "重錄旋律" : "錄旋律") + "</button>" +
        (s.melody ? '<button class="small" data-clear="' + s.id + '">清除旋律</button>' : "") +
        '<button class="small" data-del="' + s.id + '">刪除</button></div></div></div>';
    }).join("") || '<p class="muted">還沒有題目</p>';
  }
  $("search").oninput = renderList;
  $("onlyTodo").onchange = renderList;
  function byId(id) { return songs.filter(function (x) { return x.id === id; })[0]; }

  // ── 新增／編輯 ──
  function formData() {
    var d = { title: $("f_title").value.trim(), artist: $("f_artist").value.trim(), difficulty: Number($("f_diff").value), prompt: $("f_prompt").value.trim(), answer: $("f_answer").value.trim() };
    if (picked) { d.preview = picked.preview; d.art = picked.art; d.trackId = String(picked.trackId || ""); }
    return d;
  }
  function resetForm() {
    editing = null; picked = null;
    ["f_title", "f_artist", "f_prompt", "f_answer"].forEach(function (id) { $(id).value = ""; });
    $("results").innerHTML = ""; $("pvState").textContent = "";
    $("formTitle").textContent = "新增一題"; $("saveBtn").textContent = "新增"; $("cancelEdit").style.display = "none";
  }
  $("saveBtn").onclick = function () {
    var d = formData();
    if (!d.title || !d.artist) return msg("formMsg", "歌名和歌手都要填");
    if (!d.prompt || !d.answer) return msg("formMsg", "提示歌詞和答案歌詞都要填");
    var p = editing ? fb.patch("songs/" + editing, d) : fb.post("songs", d);
    var wasEdit = !!editing;
    p.then(function (newId) {
      msg("formMsg", wasEdit ? "已更新" : "已新增", true);
      var id = wasEdit ? editing : newId;
      var hadPick = !!picked;
      resetForm();
      return load().then(function () { if (hadPick && id) openStop(id); });
    }).catch(function (e) { msg("formMsg", e.message); });
  };
  $("cancelEdit").onclick = function () { resetForm(); msg("formMsg", ""); };
  function openEdit(id, autoSearch) {
    var s = byId(id);
    if (!s) return;
    editing = id; picked = s.preview ? { preview: s.preview, art: s.art, trackId: s.trackId } : null;
    $("f_title").value = s.title; $("f_artist").value = s.artist; $("f_diff").value = s.difficulty; $("f_prompt").value = s.prompt; $("f_answer").value = s.answer;
    $("formTitle").textContent = "編輯：" + s.title; $("saveBtn").textContent = "儲存修改"; $("cancelEdit").style.display = "inline-block";
    $("pvState").textContent = s.preview ? "已經有試聽，可以重新查" : "";
    $("results").innerHTML = "";
    window.scrollTo({ top: $("editCard").offsetTop - 10, behavior: "smooth" });
    if (autoSearch && !s.preview) $("searchBtn").click();
  }

  // ── Apple 試聽搜尋（JSONP，不經過自己的伺服器）──
  var jsonpN = 0;
  function jsonp(url, ms) {
    return new Promise(function (resolve, reject) {
      var cb = "__mkjp" + (++jsonpN), sc = document.createElement("script"), done = false;
      var t = setTimeout(function () { finish(); reject(new Error("查詢逾時，請稍後再試")); }, ms || 8000);
      function finish() { done = true; clearTimeout(t); delete window[cb]; sc.remove(); }
      window[cb] = function (d) { if (done) return; finish(); resolve(d); };
      sc.onerror = function () { if (done) return; finish(); reject(new Error("查不到（可能被網路擋住）")); };
      sc.src = url + (url.indexOf("?") < 0 ? "?" : "&") + "callback=" + cb;
      document.head.appendChild(sc);
    });
  }
  function searchApple(term, country) {
    var base = CFG.itunesBase || "https://itunes.apple.com";
    return jsonp(base + "/search?term=" + encodeURIComponent(term) + "&country=" + (country || "TW") + "&media=music&entity=song&limit=8").then(function (d) {
      return (d.results || []).filter(function (r) { return r.previewUrl; }).map(function (r) {
        return { title: r.trackName, artist: r.artistName, preview: r.previewUrl, art: (r.artworkUrl100 || "").replace("100x100", "200x200"), trackId: r.trackId };
      });
    });
  }
  $("searchBtn").onclick = function () {
    var term = ($("f_title").value + " " + $("f_artist").value).trim();
    if (!term) return msg("formMsg", "先填歌名（和歌手）再查");
    $("pvState").textContent = "查詢中…";
    $("results").innerHTML = "";
    searchApple(term, "TW").then(function (list) {
      return list.length ? list : searchApple(term, "US");
    }).then(function (list) {
      $("pvState").textContent = list.length ? "選一個正確的版本：" : "Apple 查不到這首，可以改一下歌名或歌手再查";
      $("results").innerHTML = list.map(function (r, i) {
        return '<div class="res"><img src="' + esc(r.art) + '" alt=""><div><b>' + esc(r.title) + '</b><div class="muted">' + esc(r.artist) + '</div></div><div class="row" style="margin:0"><button class="small" data-pv="' + i + '">▶</button><button class="small primary" data-pick="' + i + '">選這首</button></div></div>';
      }).join("");
      $("results").onclick = function (e) {
        var pv = e.target.getAttribute("data-pv"), pk = e.target.getAttribute("data-pick");
        if (pv != null) { audio.src = list[pv].preview; audio.currentTime = 0; audio.play().catch(function () {}); }
        if (pk != null) {
          var r = list[pk];
          picked = r; audio.pause();
          if (!$("f_title").value.trim()) $("f_title").value = r.title;
          if (!$("f_artist").value.trim()) $("f_artist").value = r.artist;
          $("results").innerHTML = '<div class="res"><img src="' + esc(r.art) + '" alt=""><div><b>' + esc(r.title) + '</b><div class="muted">' + esc(r.artist) + '</div></div><span class="muted">已選</span></div>';
          $("pvState").textContent = "按「" + $("saveBtn").textContent + "」後就能設定停點";
        }
      };
    }).catch(function (e) { $("pvState").textContent = e.message; });
  };

  // ── 停點 ──
  var stopSong = null, stopAt = null, raf = null, tryTimer = null;
  function openStop(id) {
    stopSong = byId(id);
    if (!stopSong || !stopSong.preview) return;
    stopAt = stopSong.stopAt > 0 ? stopSong.stopAt : null;
    $("stopPanel").style.display = "block";
    $("stopTitle").textContent = "設定停點：" + stopSong.title;
    $("stopLyric").textContent = "提示歌詞：" + stopSong.prompt + "\n答案歌詞：" + stopSong.answer;
    msg("stopMsg", "");
    audio.src = stopSong.preview;
    audio.currentTime = 0;
    drawStop();
    window.scrollTo({ top: $("stopPanel").offsetTop - 10, behavior: "smooth" });
    cancelAnimationFrame(raf);
    (function loop() { drawCur(); raf = requestAnimationFrame(loop); })();
  }
  function dur() { return isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 30; }
  function drawCur() {
    $("tlCur").style.left = (audio.currentTime / dur()) * 100 + "%";
    $("curT").textContent = audio.currentTime.toFixed(1);
    $("playBtn").textContent = audio.paused ? "▶ 播放" : "⏸ 暫停";
  }
  function drawStop() {
    $("stopT").textContent = stopAt ? stopAt.toFixed(1) + " 秒" : "未設定";
    $("tlStop").style.display = stopAt ? "block" : "none";
    $("tlClip").style.display = stopAt ? "block" : "none";
    if (stopAt) {
      var from = Math.max(0, stopAt - 7);
      $("tlStop").style.left = (stopAt / dur()) * 100 + "%";
      $("tlClip").style.left = (from / dur()) * 100 + "%";
      $("tlClip").style.width = ((stopAt - from) / dur()) * 100 + "%";
    }
  }
  audio.addEventListener("loadedmetadata", drawStop);
  $("timeline").onclick = function (e) { var r = this.getBoundingClientRect(); audio.currentTime = ((e.clientX - r.left) / r.width) * dur(); };
  $("playBtn").onclick = function () { clearTimeout(tryTimer); if (audio.paused) audio.play().catch(function () {}); else audio.pause(); };
  $("back2").onclick = function () { audio.currentTime = Math.max(0, audio.currentTime - 2); };
  $("fwd05").onclick = function () { audio.currentTime = Math.min(dur(), audio.currentTime + 0.5); };
  $("markBtn").onclick = function () { stopAt = Math.round(audio.currentTime * 10) / 10; audio.pause(); drawStop(); };
  $("tryBtn").onclick = function () {
    if (!stopAt) return msg("stopMsg", "先按「停在這裡」設定停點");
    clearTimeout(tryTimer);
    var from = Math.max(0, stopAt - 7);
    audio.currentTime = from;
    audio.play().catch(function () {});
    tryTimer = setTimeout(function () { audio.pause(); }, (stopAt - from) * 1000);
  };
  $("stopSave").onclick = function () {
    if (!stopAt) return msg("stopMsg", "先按「停在這裡」設定停點");
    fb.patch("songs/" + stopSong.id, { stopAt: stopAt }).then(function () { msg("stopMsg", "已儲存停點 " + stopAt.toFixed(1) + " 秒", true); return load(); }).catch(function (e) { msg("stopMsg", e.message); });
  };
  $("stopClose").onclick = function () { audio.pause(); cancelAnimationFrame(raf); $("stopPanel").style.display = "none"; stopSong = null; };

  // ── 參考旋律 ──
  var recSong = null, recCtrl = null;
  function openRec(id) {
    if (recCtrl) return;
    recSong = byId(id);
    if (!recSong) return;
    if (!MKAudio.supported()) return alert("這個瀏覽器不能錄音，請換 Chrome 或 Safari");
    $("recPanel").style.display = "block";
    $("recTitle").textContent = "錄參考旋律：" + recSong.title + "（" + recSong.artist + "）";
    $("recLyric").textContent = recSong.answer;
    $("recBtn").textContent = "開始錄音"; $("recState").textContent = "";
    msg("recMsg", "");
    window.scrollTo({ top: $("recPanel").offsetTop - 10, behavior: "smooth" });
  }
  $("recBtn").onclick = function () {
    if (!recSong) return;
    if (!recCtrl) {
      audio.pause();
      recCtrl = MKAudio.start({
        stt: false,
        onLevel: function (rms) { $("recLevel").style.width = Math.min(100, rms * 600) + "%"; },
        onError: function (m) { msg("recMsg", m); recCtrl = null; $("recBtn").textContent = "開始錄音"; $("recState").textContent = ""; }
      });
      $("recBtn").textContent = "停止並儲存"; $("recState").textContent = "錄音中…";
      return;
    }
    var ctrl = recCtrl, song = recSong;
    recCtrl = null;
    $("recBtn").textContent = "開始錄音"; $("recState").textContent = "儲存中…";
    ctrl.stop().then(function (res) {
      var ref = melodyRef(res.contour);
      if (!ref) throw new Error("錄到的旋律太短或太小聲，請再錄一次");
      return fb.put("songs/" + song.id + "/melody", JSON.stringify(ref)).then(function () { return ref; });
    }).then(function (ref) {
      msg("recMsg", "已儲存〈" + song.title + "〉的參考旋律（有聲長度 " + (ref.voiced / 20).toFixed(1) + " 秒）", true);
      $("recState").textContent = "";
      return load();
    }).catch(function (e) { msg("recMsg", e.message); $("recState").textContent = ""; });
  };
  $("recCancel").onclick = function () { if (recCtrl) { recCtrl.stop(); recCtrl = null; } recSong = null; $("recPanel").style.display = "none"; };

  // ── 清單上的按鈕 ──
  $("list").onclick = function (e) {
    var t = e.target, id;
    if ((id = t.getAttribute("data-edit"))) openEdit(id, true);
    if ((id = t.getAttribute("data-stop"))) openStop(id);
    if ((id = t.getAttribute("data-rec"))) openRec(id);
    if ((id = t.getAttribute("data-clear")) && confirm("確定要清除這題的參考旋律嗎？")) fb.del("songs/" + id + "/melody").then(load).catch(function (er) { alert(er.message); });
    if ((id = t.getAttribute("data-del")) && confirm("確定要刪除這一題嗎？")) fb.del("songs/" + id).then(load).catch(function (er) { alert(er.message); });
  };

  // ── 整批匯入、匯出 ──
  function parseBulk(text) {
    var lines = text.split(/\r?\n/).filter(function (l) { return l.trim(); });
    var rows = lines.map(function (l) { var c = l.split("\t"); return { title: (c[0] || "").trim(), artist: (c[1] || "").trim(), difficulty: c[2], prompt: (c[3] || "").trim(), answer: (c[4] || "").trim() }; });
    if (rows.length && /歌名/.test(rows[0].title)) rows.shift();
    return rows;
  }
  function diffNum(d) { d = String(d || "").trim(); return d === "簡單" || d === "1" ? 1 : d === "困難" || d === "3" ? 3 : 2; }
  $("bulk").oninput = function () { var n = parseBulk($("bulk").value).length; $("bulkCount").textContent = n ? "偵測到 " + n + " 列" : ""; };
  $("importBtn").onclick = function () {
    var rows = parseBulk($("bulk").value);
    if (!rows.length) return msg("bulkMsg", "沒有可匯入的資料");
    var have = {}, ok = 0, skip = 0, errors = [];
    songs.forEach(function (s) { have[keyOf(s)] = 1; });
    var chain = Promise.resolve();
    rows.forEach(function (r, i) {
      chain = chain.then(function () {
        if (!r.title || !r.artist) { errors.push("第 " + (i + 1) + " 列：歌名和歌手都要填"); return; }
        if (!r.prompt || !r.answer) { errors.push("第 " + (i + 1) + " 列：提示歌詞和答案歌詞都要填"); return; }
        var k = keyOf(r);
        if (have[k]) { skip++; return; }
        have[k] = 1;
        return fb.post("songs", { title: r.title, artist: r.artist, difficulty: diffNum(r.difficulty), prompt: r.prompt, answer: r.answer }).then(function () { ok++; });
      });
    });
    chain.then(function () {
      msg("bulkMsg", "成功匯入 " + ok + " 題" + (skip ? "，略過重複 " + skip + " 題" : "") + (errors.length ? "\n有問題的列：\n" + errors.join("\n") : ""), !errors.length);
      if (!errors.length) $("bulk").value = "";
      $("bulkCount").textContent = "";
      return load();
    }).catch(function (e) { msg("bulkMsg", e.message); });
  };
  $("exportBtn").onclick = function () {
    var clean = function (x) { return String(x == null ? "" : x).replace(/[\t\r\n]+/g, " "); };
    var lines = ["歌名\t歌手\t難度\t提示歌詞\t答案歌詞\t停點（秒）\t試聽連結"].concat(songs.map(function (s) {
      return [s.title, s.artist, DIFF[s.difficulty], s.prompt, s.answer, s.stopAt > 0 ? s.stopAt : "", s.preview].map(clean).join("\t");
    }));
    var text = lines.join("\n");
    var blob = new Blob(["﻿" + text], { type: "text/tab-separated-values;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "音樂殺曲庫.tsv";
    document.body.appendChild(a); a.click(); a.remove();
    if (navigator.clipboard) navigator.clipboard.writeText(text).catch(function () {});
    msg("bulkMsg", "已下載「音樂殺曲庫.tsv」，內容也複製到剪貼簿了，可以直接貼進 Numbers 或試算表存到 iCloud", true);
  };
})();
