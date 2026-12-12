// 音樂殺 × 接歌：遊戲引擎（瀏覽器與測試共用，由房主的瀏覽器執行）
// ───────── 規則參數 ─────────
const CARD_COUNTS = { music: 30, dodge: 15, peach: 8, duel: 4, grab: 4, singer: 3 };
const CARD_NAMES = { music: "音樂卡", dodge: "閃", peach: "桃", duel: "兩軍對決", grab: "搶歌", singer: "歌手對決" };
const TARGET_CARDS = ["music", "duel", "grab", "singer"];
const MAX_HP = 3;
const START_HAND = 4;
const DRAW_N = 2;
const VOTE_SEC = 10;
const GRAB_SEC = 15;
const SING_GRACE_SEC = 5;
const DYING_SEC = 20;
const CLIP_SEC = 7; // 唱歌前播的原曲長度（停點之前幾秒）
const CLIP_LEAD_MS = 1500; // 大家一起開始播放前的緩衝
const RELAY_GRAB_SEC = 10;
const RELAY_REGRAB_SEC = 8;
const RELAY_REVEAL_SEC = 5;
// 猜歌：每個階段的選項數、片段長度、作答時間（從片段開始播算起）
const GUESS = {
  warm: { opts: 4, clip: 10, answer: 16, sub: "四選一，聽 10 秒，越快答對分數越高" },
  heat: { opts: 4, clip: 7, answer: 12, sub: "片段縮短成 7 秒，錯的選項會出現同歌手的歌" },
  final: { opts: 6, clip: 5, answer: 10, sub: "六選一、只聽 5 秒，大多是同一位歌手的歌" },
};
const PHASES = {
  warm: { name: "暖身期", rank: 0, answerSec: 20, diffs: [1, 1, 1, 2] },
  heat: { name: "升溫期", rank: 1, answerSec: 15, diffs: [1, 2, 2, 3] },
  final: { name: "決戰期", rank: 2, answerSec: 10, diffs: [2, 3, 3, 3] },
};
const HEAT_ROUND = 4; // 第三輪結束後進入升溫期
const FINAL_ROUND = 7; // 第六輪結束後進入決戰期
const DIFF_NAMES = { 1: "簡單", 2: "中等", 3: "困難" };

// ───────── 工具 ─────────
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}
function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
function norm(s) { return String(s || "").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, ""); }
function rid(n) {
  const chars = "abcdefghijkmnpqrstuvwxyz23456789";
  let s = "";
  for (let i = 0; i < n; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
class GameError extends Error {}
function fail(msg) { throw new GameError(msg); }

// ───────── 自動判定：歌詞比對與旋律比對 ─────────
const JUDGE = {
  warm: { mode: "any", lyric: 0.5, melody: 0.6 },
  heat: { mode: "any", lyric: 0.6, melody: 0.66 },
  final: { mode: "all", lyric: 0.65, melody: 0.72 },
  margin: 0.15, // 低於門檻但在這個範圍內，交給投票
  minVoiced: 10, // 旋律至少要偵測到的有聲音框數（每框 0.05 秒）
  keySearch: 4, // 對齊調性後再嘗試上下幾個半音
  scale: 1.8, // 平均每個音框差幾個半音算零分
  warpCost: 0.35, // 拉長或壓縮時間的額外成本
};

function lyricNorm(s) { return String(s || "").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, ""); }

function lcsLen(a, b) {
  if (!a.length || !b.length) return 0;
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[b.length];
}

// 答案歌詞有多少比例出現在玩家唱出的內容裡（依序）
function lyricSim(transcript, answer) {
  const a = Array.from(lyricNorm(answer)).slice(0, 300);
  const t = Array.from(lyricNorm(transcript)).slice(0, 600);
  if (!a.length) return null;
  return lcsLen(a, t) / a.length;
}

// 玩家唱的內容有多少比例落在已知歌詞裡（歌手對決用）
function lyricCoverage(transcript, refText) {
  const t = Array.from(lyricNorm(transcript)).slice(0, 300);
  const r = Array.from(lyricNorm(refText)).slice(0, 1500);
  if (!t.length || !r.length) return 0;
  return lcsLen(t, r) / t.length;
}

// 旋律曲線前處理：去掉無聲框、以中位數對齊調性、限制長度
function melodyPrep(contour, maxLen = 90) {
  if (!Array.isArray(contour)) return null;
  const v = contour.filter((x) => typeof x === "number" && isFinite(x) && x > 20 && x < 110);
  if (v.length < JUDGE.minVoiced) return null;
  // 去掉孤立的八度跳動：和前後鄰居都差超過 9 個半音的點改成鄰居平均
  const sm = v.slice();
  for (let i = 1; i < v.length - 1; i++) {
    if (Math.abs(v[i] - v[i - 1]) > 9 && Math.abs(v[i] - v[i + 1]) > 9) sm[i] = (v[i - 1] + v[i + 1]) / 2;
  }
  const sorted = sm.slice().sort((x, y) => x - y);
  const med = sorted[Math.floor(sorted.length / 2)];
  let arr = sm.map((x) => x - med);
  if (arr.length > maxLen) {
    const out = [];
    for (let i = 0; i < maxLen; i++) {
      const s = Math.floor((i * arr.length) / maxLen), e = Math.max(s + 1, Math.floor(((i + 1) * arr.length) / maxLen));
      const seg = arr.slice(s, e).sort((x, y) => x - y);
      out.push(seg[Math.floor(seg.length / 2)]);
    }
    arr = out;
  }
  return { arr, voiced: v.length };
}

function noteDist(a, b) {
  const d = Math.abs(a - b);
  return Math.min(d, Math.abs(d - 12) + 1, 4);
}

function subDtw(ua, r, off) {
  const n = ua.length, m = r.length;
  const INF = 1e9;
  let prev = new Array(m + 1).fill(INF);
  let prevLen = new Array(m + 1).fill(0);
  prev[0] = 0;
  let bestEnd = INF, bestLen = 1;
  for (let i = 1; i <= n; i++) {
    const cur = new Array(m + 1).fill(INF);
    const curLen = new Array(m + 1).fill(0);
    cur[0] = 0;
    const x = ua[i - 1] + off;
    for (let j = 1; j <= m; j++) {
      const c = noteDist(x, r[j - 1]);
      let best = prev[j - 1], bl = prevLen[j - 1];
      if (prev[j] + JUDGE.warpCost < best) { best = prev[j] + JUDGE.warpCost; bl = prevLen[j]; }
      if (cur[j - 1] + JUDGE.warpCost < best) { best = cur[j - 1] + JUDGE.warpCost; bl = curLen[j - 1]; }
      cur[j] = best + c;
      curLen[j] = bl + 1;
    }
    // 路徑長度至少要有參考旋律的七成，避免只對上很短一段
    if (curLen[m] >= m * 0.7 && cur[m] / curLen[m] < bestEnd / bestLen) { bestEnd = cur[m]; bestLen = curLen[m]; }
    prev = cur;
    prevLen = curLen;
  }
  return bestEnd >= INF ? Infinity : bestEnd / Math.max(1, bestLen);
}

// DTW：回傳 0～1 的相似度。ref = { arr, voiced }
function melodySim(userContour, ref) {
  const u = melodyPrep(userContour);
  const r = ref && Array.isArray(ref.arr) && ref.arr.length >= JUDGE.minVoiced ? ref.arr : null;
  if (!u || !r) return null;
  // 子序列 DTW：參考旋律要完整對上，但玩家可以在前後多唱（例如先唱一遍提示歌詞）
  // 玩家多唱的部分會影響調性對齊，所以再試一組移調，取最好的結果
  let avg = Infinity;
  for (let off = -JUDGE.keySearch; off <= JUDGE.keySearch; off += 1) avg = Math.min(avg, subDtw(u.arr, r, off));
  if (!isFinite(avg)) return 0;
  let score = Math.max(0, 1 - avg / JUDGE.scale);
  // 唱得太短：有聲長度不到參考的四成就打折
  const ratio = u.voiced / Math.max(1, ref.voiced || r.length);
  if (ratio < 0.4) score *= ratio / 0.4;
  return Math.round(score * 100) / 100;
}

// 依時期門檻決定：pass、fail 或 vote
function verdict(phase, scores) {
  const cfg = JUDGE[phase];
  const items = [];
  if (scores.lyric != null) items.push([scores.lyric, cfg.lyric]);
  if (scores.melody != null) items.push([scores.melody, cfg.melody]);
  if (!items.length) return "vote";
  const pass = items.map(([s, t]) => s >= t);
  const near = items.map(([s, t]) => s >= t - JUDGE.margin);
  if (cfg.mode === "any") {
    if (pass.some(Boolean)) return "pass";
    return near.some(Boolean) ? "vote" : "fail";
  }
  if (pass.every(Boolean)) return "pass";
  return near.every(Boolean) ? "vote" : "fail";
}

function melodyRef(contour) {
  const p = melodyPrep(contour);
  return p ? { arr: p.arr.map((x) => Math.round(x * 10) / 10), voiced: p.voiced } : null;
}


function pct(v, label) { return label + (v == null ? "未比對" : " " + Math.round(v * 100) + "%"); }

function demoSongs() {
  const out = [];
  const artists = ["示範歌手甲", "示範歌手乙", "示範歌手丙", "示範歌手丁", "示範歌手戊"];
  let id = 1;
  for (const a of artists) {
    for (let k = 1; k <= 5; k++) {
      out.push({
        id: "demo" + id++,
        title: a.replace("示範歌手", "") + "之歌" + k,
        artist: a,
        difficulty: ((k - 1) % 3) + 1,
        prompt: "（示範提示歌詞：" + a + " 第 " + k + " 首）",
        answer: "（示範答案歌詞：請接唱這一段）",
      });
    }
  }
  return out;
}

// ───────── 房間與遊戲引擎 ─────────
class Room {
  constructor(code, opts = {}) {
    this.code = code;
    this.useDemo = !!opts.demo;
    this.schedule = opts.schedule || ((ms, fn) => setTimeout(fn, ms));
    this.cancel = opts.cancel || ((h) => clearTimeout(h));
    this.onChange = opts.onChange || (() => {});
    this.now = opts.now || (() => Date.now());
    this.mode = opts.mode === "relay" || opts.mode === "guess" ? opts.mode : "kill";
    this.settings = { questions: 10 };
    this.timerKind = null;
    this.onLearn = opts.onLearn || null;
    this.lastResult = null;
    this.players = [];
    this.hostId = null;
    this.status = "lobby";
    this.log = [];
    this.logSeq = 0;
    this.timer = null;
    this.timerSeq = 0;
    this.timerEndsAt = null;
    this.banner = null;
    this.lastActive = this.now();
    this.resetGame();
  }

  resetGame() {
    this.deck = [];
    this.discardPile = [];
    this.turnIdx = 0;
    this.round = 1;
    this.phase = "warm";
    this.stage = "play";
    this.pending = null;
    this.songs = [];
    this.usedSongIds = new Set();
    this.winnerId = null;
    this.scores = {};
    this.streak = {};
    this.qIdx = 0;
    this.qTotal = 0;
    this.clearTimer();
  }

  // ── 玩家 ──
  player(id) { return this.players.find((p) => p.id === id); }
  alive() { return this.players.filter((p) => p.alive); }
  current() { return this.players[this.turnIdx]; }
  addLog(text) {
    this.log.push({ seq: ++this.logSeq, text });
    if (this.log.length > 60) this.log.shift();
  }

  addPlayer(name, id) {
    name = String(name || "").trim().slice(0, 12);
    if (!name) fail("請輸入暱稱");
    if (this.status !== "lobby") fail("遊戲已經開始，無法加入新玩家");
    if (this.players.some((p) => p.name === name)) fail("這個暱稱已經有人用了");
    if (this.players.length >= 8) fail("房間已滿（最多八人）");
    const p = { id: id || rid(8), name, seat: this.players.length, hp: MAX_HP, hand: [], alive: true, connected: true };
    this.players.push(p);
    if (!this.hostId) this.hostId = p.id;
    this.addLog(name + " 加入房間");
    return p;
  }

  removePlayer(byId, pid) {
    if (this.status !== "lobby") fail("遊戲進行中無法移除玩家");
    if (byId !== pid && byId !== this.hostId) fail("只有房主可以移除其他玩家");
    const p = this.player(pid);
    if (!p) return;
    this.players = this.players.filter((x) => x.id !== pid);
    this.players.forEach((x, i) => (x.seat = i));
    if (this.hostId === pid) this.hostId = this.players[0] ? this.players[0].id : null;
    this.addLog(p.name + " 離開房間");
  }

  // ── 開局 ──
  start(byId, librarySongs) {
    if (this.status !== "lobby") fail("遊戲已經開始");
    if (byId !== this.hostId) fail("只有房主可以開始遊戲");
    if (this.players.length < (this.mode === "kill" ? 2 : 1)) fail("至少需要兩位玩家");
    const songs = this.useDemo ? demoSongs() : (librarySongs || []).map((s) => ({ ...s, id: String(s.id) }));
    if (songs.length < 5) fail("曲庫至少需要五首歌（目前 " + songs.length + " 首）。可以先勾選示範曲庫試玩");
    this.resetGame();
    this.songs = songs;
    if (this.mode !== "kill") return this.startRelay();
    const deck = [];
    let n = 1;
    for (const [type, count] of Object.entries(CARD_COUNTS)) for (let i = 0; i < count; i++) deck.push({ id: "c" + n++, type });
    this.deck = shuffle(deck);
    shuffle(this.players);
    this.players.forEach((p, i) => { p.seat = i; p.hp = MAX_HP; p.hand = []; p.alive = true; });
    for (const p of this.players) this.draw(p, START_HAND);
    this.status = "playing";
    this.log = [];
    this.addLog("遊戲開始！座位順序：" + this.players.map((p) => p.name).join(" → "));
    this.banner = { seq: (this.banner ? this.banner.seq : 0) + 1, text: "暖身期", sub: "旋律或歌詞任一項過關就算唱對" };
    this.turnIdx = 0;
    this.startTurn();
  }

  restart(byId) {
    if (byId !== this.hostId) fail("只有房主可以重新開局");
    if (this.status !== "ended") fail("遊戲還沒結束");
    this.resetGame();
    this.status = "lobby";
    this.players.forEach((p) => { p.hp = MAX_HP; p.hand = []; p.alive = true; });
    this.addLog("回到等待室，房主可以重新開局");
  }

  draw(p, n) {
    for (let i = 0; i < n; i++) {
      if (!this.deck.length) {
        if (!this.discardPile.length) break;
        this.deck = shuffle(this.discardPile);
        this.discardPile = [];
        this.addLog("牌堆用完，棄牌堆洗回牌堆");
      }
      p.hand.push(this.deck.pop());
    }
  }

  takeCard(p, cardId) {
    const i = p.hand.findIndex((c) => c.id === cardId);
    if (i < 0) fail("手上沒有這張牌");
    const [c] = p.hand.splice(i, 1);
    this.discardPile.push(c);
    return c;
  }
  takeType(p, type) {
    const c = p.hand.find((x) => x.type === type);
    if (!c) fail("手上沒有" + CARD_NAMES[type]);
    return this.takeCard(p, c.id);
  }
  hasType(p, type) { return p.hand.some((c) => c.type === type); }

  // ── 回合 ──
  startTurn() {
    const p = this.current();
    this.stage = "play";
    this.draw(p, DRAW_N);
    this.addLog("輪到 " + p.name + "（第 " + this.round + " 輪），抽兩張牌");
  }

  nextTurn() {
    if (this.status !== "playing") return;
    const len = this.players.length;
    let i = this.turnIdx;
    for (let k = 0; k < len; k++) {
      i = (i + 1) % len;
      if (this.players[i].alive) break;
    }
    if (i <= this.turnIdx) this.round++; // 繞過最後一個座位，視為新的一輪
    this.turnIdx = i;
    this.updatePhase();
    this.startTurn();
  }

  updatePhase() {
    let target = this.round >= FINAL_ROUND ? "final" : this.round >= HEAT_ROUND ? "heat" : "warm";
    if (target === "warm" && this.players.some((p) => !p.alive)) target = "heat";
    if (PHASES[target].rank > PHASES[this.phase].rank) {
      this.phase = target;
      const sub = target === "final" ? "旋律和歌詞兩項都要過關" : "比對門檻提高，作答時間縮短";
      this.banner = { seq: (this.banner ? this.banner.seq : 0) + 1, text: PHASES[target].name, sub };
      this.addLog("進入" + PHASES[target].name + "！");
    }
  }

  requireTurn(pid) {
    if (this.status !== "playing") fail("遊戲尚未開始");
    if (this.current().id !== pid) fail("還沒輪到你");
    if (this.pending) fail("請先完成目前的互動");
  }

  play(pid, cardId, targetId) {
    this.requireTurn(pid);
    if (this.stage !== "play") fail("現在是棄牌階段");
    const p = this.player(pid);
    const card = p.hand.find((c) => c.id === cardId);
    if (!card) fail("手上沒有這張牌");
    if (card.type === "dodge") fail("閃只能在被音樂卡指定時使用");
    if (card.type === "peach") {
      if (p.hp >= MAX_HP) fail("血量已滿，不能用桃");
      this.takeCard(p, cardId);
      p.hp++;
      this.addLog(p.name + " 用了桃，回一滴血（剩 " + p.hp + " 滴）");
      return;
    }
    const t = this.player(targetId);
    if (!t || !t.alive || t.id === pid) fail("請選擇一位存活的對手");
    if (card.type === "singer") {
      const artists = this.singerArtists();
      if (!artists.length) fail("曲庫裡沒有收錄三首以上歌曲的歌手，不能用歌手對決");
      this.takeCard(p, cardId);
      const artist = pick(artists);
      const total = this.artistSongs(artist).length;
      this.pending = { kind: "singer", from: pid, target: t.id, turn: t.id, artist, total, usedTitles: [], step: "name" };
      this.addLog(p.name + " 對 " + t.name + " 發動歌手對決：" + artist + "（曲庫共 " + total + " 首）");
      return;
    }
    this.takeCard(p, cardId);
    if (card.type === "music") {
      this.pending = { kind: "music", from: pid, target: t.id, step: "respond" };
      this.addLog(p.name + " 對 " + t.name + " 出了音樂卡");
    } else if (card.type === "duel") {
      this.pending = { kind: "duel", from: pid, target: t.id, turn: t.id, step: "pick", options: this.pickSongs(5), used: [] };
      this.addLog(p.name + " 對 " + t.name + " 發動兩軍對決");
    } else if (card.type === "grab") {
      this.pending = { kind: "grab", from: pid, target: t.id, step: "grab", options: this.pickSongs(5) };
      this.addLog(p.name + " 對 " + t.name + " 發動搶歌");
      this.setTimer(GRAB_SEC * 1000, "grab");
    }
  }

  endPlay(pid) {
    this.requireTurn(pid);
    if (this.stage !== "play") fail("現在是棄牌階段");
    const p = this.player(pid);
    if (p.hand.length > p.hp) {
      this.stage = "discard";
      this.addLog(p.name + " 需要棄 " + (p.hand.length - p.hp) + " 張牌");
    } else {
      this.nextTurn();
    }
  }

  discard(pid, ids) {
    this.requireTurn(pid);
    if (this.stage !== "discard") fail("現在不是棄牌階段");
    const p = this.player(pid);
    const need = p.hand.length - p.hp;
    ids = Array.from(new Set(ids || []));
    if (ids.length !== need) fail("請選 " + need + " 張牌棄掉");
    for (const id of ids) if (!p.hand.some((c) => c.id === id)) fail("手上沒有這張牌");
    for (const id of ids) this.takeCard(p, id);
    this.addLog(p.name + " 棄了 " + need + " 張牌");
    this.nextTurn();
  }

  // ── 曲庫抽歌 ──
  pickSongs(n) {
    const chosen = [];
    const diffs = PHASES[this.phase].diffs;
    const unusedPool = () => this.songs.filter((s) => !this.usedSongIds.has(s.id) && !chosen.includes(s));
    for (let k = 0; k < n; k++) {
      const d = pick(diffs);
      let pool = unusedPool().filter((s) => Number(s.difficulty) === d);
      if (!pool.length) pool = unusedPool();
      if (!pool.length) {
        this.usedSongIds.clear();
        pool = unusedPool();
      }
      if (!pool.length) break;
      chosen.push(pick(pool));
    }
    return chosen;
  }
  artistSongs(artist) {
    const seen = new Set();
    return this.songs.filter((s) => {
      if (s.artist !== artist) return false;
      const k = norm(s.title);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  singerArtists() {
    const artists = Array.from(new Set(this.songs.map((s) => s.artist)));
    return artists.filter((a) => this.artistSongs(a).length >= 3);
  }

  // ── 計時器 ──
  setTimer(ms, kind) {
    this.clearTimer();
    const seq = this.timerSeq;
    this.timerKind = kind;
    this.timerEndsAt = this.now() + ms;
    this.timer = this.schedule(ms, () => {
      if (seq !== this.timerSeq) return;
      this.timer = null;
      this.timerEndsAt = null;
      this.timerKind = null;
      try { this.fireTimer(kind); } catch (e) { if (!(e instanceof GameError)) console.error(e); }
      this.onChange(this);
    });
  }
  clearTimer() {
    if (this.timer) this.cancel(this.timer);
    this.timer = null;
    this.timerSeq++;
    this.timerEndsAt = null;
    this.timerKind = null;
  }
  // 計時器到時的處理（用名稱分派，房主交接後才能重新排程）
  fireTimer(kind) {
    const pd = this.pending;
    if (kind === "grab") {
      if (pd && pd.kind === "grab" && pd.step === "grab") { this.addLog("沒有人搶歌，搶歌結束"); this.endInteraction(null); }
    } else if (kind === "sing") this.beginVote();
    else if (kind === "vote") this.tally();
    else if (kind === "dying") { if (pd && pd.kind === "dying") this.act(pd.order[pd.idx], "pass"); }
    else if (kind === "listen") { if (pd && pd.kind === "relay" && pd.step === "listen") this.openGrab(RELAY_GRAB_SEC); }
    else if (kind === "rgrab") { if (pd && pd.kind === "relay" && pd.step === "grab") { this.addLog("沒有人搶唱"); this.reveal(); } }
    else if (kind === "reveal") { if (pd && (pd.kind === "relay" || pd.kind === "guess") && pd.step === "reveal") this.nextQuestion(); }
    else if (kind === "gtime") { if (pd && pd.kind === "guess" && pd.step === "answer") this.guessReveal(); }
  }
  rearm() {
    if (this.timerKind && this.timerEndsAt) {
      const kind = this.timerKind;
      this.setTimer(Math.max(0, this.timerEndsAt - this.now()), kind);
    }
  }

  // ── 演唱與投票 ──
  clipFor(song) {
    if (!song || !song.preview || song.stopAt == null || !(Number(song.stopAt) > 0)) return null;
    const to = Number(song.stopAt);
    return { at: this.now() + CLIP_LEAD_MS, from: Math.max(0, to - CLIP_SEC), to, url: song.preview };
  }
  beginSing(singerId, song, noPrompt, noClip) {
    const pd = this.pending;
    pd.step = "sing";
    pd.sing = { singerId, song, noPrompt: !!noPrompt };
    pd.votes = {};
    this.usedSongIds.add(song.id);
    let extra = 0;
    if (!noPrompt && !noClip) {
      const clip = this.clipFor(song);
      if (clip) { pd.sing.clip = clip; extra = CLIP_LEAD_MS + (clip.to - clip.from) * 1000; }
    }
    this.addLog(this.player(singerId).name + (this.mode === "relay" ? " 開始接唱" : " 開始唱〈" + song.title + "〉"));
    const sec = PHASES[this.phase].answerSec + SING_GRACE_SEC;
    this.setTimer(sec * 1000 + extra, "sing");
  }

  beginVote() {
    const pd = this.pending;
    if (!pd || pd.step !== "sing") return;
    pd.step = "vote";
    pd.votes = {};
    pd.sawAnswer = true;
    pd.voters = this.alive().filter((p) => p.id !== pd.sing.singerId && p.connected !== false).map((p) => p.id);
    if (!pd.voters.length) return this.tally();
    this.setTimer(VOTE_SEC * 1000, "vote");
  }

  tally() {
    const pd = this.pending;
    if (!pd || pd.step !== "vote") return;
    const vals = Object.values(pd.votes);
    const yes = vals.filter((v) => v).length;
    const no = vals.length - yes;
    const ok = yes >= no;
    this.addLog("投票結果：唱對 " + yes + " 票、唱錯 " + no + " 票 → " + (ok ? "判定唱對" : "判定唱錯"));
    this.setResult(ok ? "pass" : "fail", "vote");
    if (ok && pd.contour) this.learn(pd.sing.song, pd.contour);
    this.resolveSing(ok);
  }

  setResult(v, by) {
    const pd = this.pending;
    const sc = pd.scores || {};
    this.lastResult = {
      seq: (this.lastResult ? this.lastResult.seq : 0) + 1,
      singerId: pd.sing.singerId,
      title: pd.sing.song.title,
      lyric: sc.lyric == null ? null : sc.lyric,
      melody: sc.melody == null ? null : sc.melody,
      verdict: v,
      by,
    };
  }

  // 自動判定：玩家瀏覽器送來旋律曲線與語音辨識文字
  autoJudge(an) {
    const pd = this.pending;
    const song = pd.sing.song;
    const contour = Array.isArray(an.contour) ? an.contour.slice(0, 2000).map((x) => (typeof x === "number" && isFinite(x) ? x : null)) : [];
    const transcript = an.stt && typeof an.transcript === "string" ? an.transcript.slice(0, 500) : null;
    const singerKind = pd.kind === "singer";
    let lyric = null, melody = null;
    if (transcript !== null) {
      if (singerKind) {
        const ref = this.songs.filter((s) => s.artist === song.artist && norm(s.title) === norm(song.title)).map((s) => s.prompt + s.answer).join("");
        lyric = ref ? Math.round(lyricCoverage(transcript, ref) * 100) / 100 : null;
      } else {
        const ls = lyricSim(transcript, song.answer);
        lyric = ls == null ? null : Math.round(ls * 100) / 100;
      }
    }
    if (!singerKind && song.melody) melody = melodySim(contour, song.melody);
    pd.scores = { lyric, melody, transcript };
    pd.contour = contour;
    let v = verdict(this.phase, { lyric, melody });
    if (singerKind && v === "fail") v = "vote";
    const label = { pass: "判定唱對", fail: "判定唱錯", vote: "接近門檻，交給投票" }[v];
    this.addLog("自動比對：" + pct(lyric, "歌詞") + "、" + pct(melody, "旋律") + " → " + label);
    if (v === "vote") return this.beginVote();
    this.setResult(v, "auto");
    if (v === "pass") this.learn(song, contour);
    this.resolveSing(v === "pass");
  }

  // 沒有參考旋律的題目：第一次被判定唱對時，把這次的旋律存成參考
  learn(song, contour) {
    if (!song || song.melody || !this.pending || this.pending.kind === "singer") return;
    const ref = melodyRef(contour);
    if (!ref || ref.voiced < 15) return;
    for (const s of this.songs) if (s.id === song.id) s.melody = ref;
    song.melody = ref;
    this.addLog("〈" + song.title + "〉的參考旋律已自動建立");
    if (this.onLearn) this.onLearn(song.id, ref);
  }

  resolveSing(ok) {
    const pd = this.pending;
    const singer = this.player(pd.sing.singerId);
    if (pd.kind === "relay") return this.relayResult(ok, singer);
    if (pd.kind === "music") {
      this.endInteraction(ok ? null : singer);
    } else if (pd.kind === "duel") {
      if (!ok) return this.endInteraction(singer);
      pd.turn = pd.turn === pd.from ? pd.target : pd.from;
      pd.step = "pick";
      delete pd.sing; delete pd.scores; delete pd.contour;
      this.clearTimer();
      if (pd.options.every((s) => pd.used.includes(s.id))) {
        pd.options = this.pickSongs(5);
        pd.used = [];
        this.addLog("五首都唱完了，再發五首歌");
      }
    } else if (pd.kind === "grab") {
      const other = this.player(singer.id === pd.from ? pd.target : pd.from);
      this.endInteraction(ok ? other : singer);
    } else if (pd.kind === "singer") {
      if (!ok) return this.endInteraction(singer);
      pd.usedTitles.push(pd.sing.song.title);
      pd.turn = pd.turn === pd.from ? pd.target : pd.from;
      pd.step = "name";
      delete pd.sing; delete pd.scores; delete pd.contour;
      this.clearTimer();
      if (pd.usedTitles.length >= pd.total) {
        this.addLog(pd.artist + " 在曲庫裡的歌全部唱完了，歌手對決平手結束");
        this.endInteraction(null);
      }
    }
  }

  endInteraction(loser) {
    this.clearTimer();
    this.pending = null;
    if (loser) this.hit(loser);
    if (!this.pending) this.postCheck();
  }

  hit(p) {
    p.hp--;
    this.addLog(p.name + " 扣一滴血（剩 " + Math.max(p.hp, 0) + " 滴）");
    if (p.hp > 0) return;
    const len = this.players.length;
    const order = [];
    for (let k = 0; k < len; k++) {
      const q = this.players[(p.seat + k) % len];
      if (q.alive && this.hasType(q, "peach")) order.push(q.id);
    }
    if (!order.length) return this.eliminate(p);
    this.pending = { kind: "dying", victim: p.id, order, idx: 0, step: "ask" };
    this.addLog(p.name + " 瀕死！等待有人出桃救援");
    this.armDyingTimer();
  }

  armDyingTimer() {
    this.setTimer(DYING_SEC * 1000, "dying");
  }

  eliminate(p) {
    p.alive = false;
    for (const c of p.hand) this.discardPile.push(c);
    p.hand = [];
    this.addLog(p.name + " 被淘汰了");
    const left = this.alive();
    if (left.length <= 1) {
      this.status = "ended";
      this.winnerId = left[0] ? left[0].id : null;
      this.clearTimer();
      this.pending = null;
      this.addLog("遊戲結束！" + (left[0] ? left[0].name + " 獲勝" : ""));
      return;
    }
    this.updatePhase();
  }

  postCheck() {
    if (this.status !== "playing") return;
    if (!this.current().alive) this.nextTurn();
  }

  // ── 互動動作 ──
  act(pid, a, data = {}) {
    if (this.status !== "playing") fail("遊戲尚未開始");
    const pd = this.pending;
    if (!pd) fail("目前沒有需要回應的互動");
    const me = this.player(pid);
    if (!me) fail("找不到玩家");

    if (pd.kind === "dying") {
      if (pd.order[pd.idx] !== pid) fail("還沒輪到你決定");
      const v = this.player(pd.victim);
      if (a === "peach") {
        this.takeType(me, "peach");
        v.hp = 1;
        this.addLog(me.name + " 出桃救了 " + v.name + (me.id === v.id ? "（自救）" : ""));
        this.clearTimer();
        this.pending = null;
        return this.postCheck();
      }
      if (a === "pass") {
        pd.idx++;
        if (pd.idx >= pd.order.length) {
          this.clearTimer();
          this.pending = null;
          this.eliminate(v);
          return this.postCheck();
        }
        this.armDyingTimer();
        return;
      }
      fail("無效的動作");
    }

    if (pd.step === "vote") {
      if (a !== "vote") fail("現在是投票時間");
      if (!pd.voters.includes(pid)) fail("你不在這次投票的名單裡");
      pd.votes[pid] = !!data.ok;
      if (pd.voters.every((id) => id in pd.votes)) this.tally();
      return;
    }

    if (pd.step === "sing") {
      if (pd.sing.singerId !== pid) fail("現在不是你唱");
      if (a === "done") return data.analysis && typeof data.analysis === "object" ? this.autoJudge(data.analysis) : this.beginVote();
      if (a === "giveup") {
        this.addLog(me.name + " 放棄這一題");
        this.setResult("fail", "giveup");
        return this.resolveSing(false);
      }
      fail("無效的動作");
    }

    if (pd.kind === "guess") {
      if (a === "answer") return this.guessAnswer(pid, data.optId);
      fail("無效的動作");
    }
    if (pd.kind === "relay") {
      if (a === "grab") return this.relayGrab(pid);
      fail("無效的動作");
    }

    if (pd.kind === "music") {
      if (pd.target !== pid) fail("不是你要回應");
      if (pd.step === "respond") {
        if (a === "dodge") {
          this.takeType(me, "dodge");
          this.addLog(me.name + " 出閃，躲過了音樂卡");
          return this.endInteraction(null);
        }
        if (a === "accept") {
          pd.step = "choose";
          pd.options = this.pickSongs(5);
          return;
        }
      }
      if (pd.step === "choose" && a === "choose") {
        const s = (pd.options || []).find((x) => x.id === data.songId);
        if (!s) fail("請從五首歌裡選一首");
        return this.beginSing(pid, s);
      }
      if (pd.step === "choose" && a === "giveup") {
        this.addLog(me.name + " 放棄這一題");
        return this.endInteraction(me);
      }
      fail("無效的動作");
    }

    if (pd.kind === "duel") {
      if (pd.turn !== pid) fail("還沒輪到你");
      if (a === "pick") {
        const s = pd.options.find((x) => x.id === data.songId);
        if (!s || pd.used.includes(s.id)) fail("這首不能選");
        pd.used.push(s.id);
        return this.beginSing(pid, s);
      }
      if (a === "giveup") {
        this.addLog(me.name + " 在兩軍對決中認輸");
        return this.endInteraction(me);
      }
      fail("無效的動作");
    }

    if (pd.kind === "grab") {
      if (a !== "grab") fail("無效的動作");
      if (pid !== pd.from && pid !== pd.target) fail("只有對決雙方可以搶歌");
      if (pd.step !== "grab") fail("已經被搶走了");
      const s = pd.options.find((x) => x.id === data.songId);
      if (!s) fail("找不到這首歌");
      pd.grabber = pid;
      this.addLog(me.name + " 搶到〈" + s.title + "〉！");
      return this.beginSing(pid, s);
    }

    if (pd.kind === "singer") {
      if (pd.turn !== pid) fail("還沒輪到你");
      if (a === "name") {
        const input = norm(data.title);
        if (!input) fail("請輸入歌名");
        const list = this.artistSongs(pd.artist);
        const names = (s) => [s.title].concat(s.alts || []).map(norm).filter(Boolean);
        let found = list.find((s) => names(s).includes(input));
        if (!found && input.length >= 2) {
          const loose = list.filter((s) => names(s).some((t) => t.includes(input) || input.includes(t)));
          if (loose.length === 1) found = loose[0];
        }
        if (!found) fail("曲庫裡找不到 " + pd.artist + " 的這首歌，請確認歌名");
        if (pd.usedTitles.some((t) => norm(t) === norm(found.title))) fail("〈" + found.title + "〉已經唱過了");
        return this.beginSing(pid, found, true);
      }
      if (a === "giveup") {
        this.addLog(me.name + " 在歌手對決中認輸");
        return this.endInteraction(me);
      }
      fail("無效的動作");
    }
    fail("無效的動作");
  }

  // ── 接歌模式 ──
  startRelay() {
    this.players.forEach((p, i) => { p.seat = i; p.hp = MAX_HP; p.hand = []; p.alive = true; this.scores[p.id] = 0; this.streak[p.id] = 0; });
    this.qTotal = Number(this.settings.questions) || 10;
    this.qIdx = 0;
    this.status = "playing";
    this.log = [];
    const guess = this.mode === "guess";
    this.addLog((guess ? "猜歌" : "接歌") + "開始！共 " + this.qTotal + " 題");
    this.banner = { seq: (this.banner ? this.banner.seq : 0) + 1, text: "暖身期", sub: guess ? GUESS.warm.sub : "旋律或歌詞任一項過關就算唱對" };
    this.nextQuestion();
  }
  relayPhaseUpdate() {
    const r = this.qIdx / Math.max(1, this.qTotal);
    const target = r > 0.6 ? "final" : r > 0.3 ? "heat" : "warm";
    if (PHASES[target].rank > PHASES[this.phase].rank) {
      this.phase = target;
      const sub = this.mode === "guess" ? GUESS[target].sub : target === "final" ? "旋律和歌詞兩項都要過關" : "比對門檻提高，作答時間縮短";
      this.banner = { seq: (this.banner ? this.banner.seq : 0) + 1, text: PHASES[target].name, sub };
      this.addLog("進入" + PHASES[target].name + "！");
    }
  }
  nextQuestion() {
    this.clearTimer();
    if (this.qIdx >= this.qTotal) return this.endRelay();
    this.qIdx++;
    this.relayPhaseUpdate();
    const withClip = this.songs.filter((s) => s.preview && Number(s.stopAt) > 0 && !this.usedSongIds.has(s.id));
    const d = pick(PHASES[this.phase].diffs);
    const sameDiff = withClip.filter((s) => Number(s.difficulty) === d);
    const song = sameDiff.length ? pick(sameDiff) : withClip.length ? pick(withClip) : this.pickSongs(1)[0];
    if (!song) return this.endRelay();
    this.usedSongIds.add(song.id);
    if (this.mode === "guess") return this.startGuess(song);
    const clip = this.clipFor(song);
    if (clip) clip.at = this.now() + 3000;
    this.pending = { kind: "relay", step: "listen", song, clip, tried: [] };
    this.addLog("第 " + this.qIdx + " 題");
    this.setTimer(clip ? 3000 + (clip.to - clip.from) * 1000 : 4000, "listen");
  }
  openGrab(sec) {
    const pd = this.pending;
    pd.step = "grab";
    pd.grabOpenAt = this.now();
    pd.grabWindow = sec * 1000;
    delete pd.sing; delete pd.scores; delete pd.contour; delete pd.grabber;
    this.setTimer(sec * 1000, "rgrab");
  }
  relayGrab(pid) {
    const pd = this.pending;
    if (pd.step !== "grab") fail(pd.step === "listen" ? "片段播完才能搶唱" : "已經有人搶到了");
    const p = this.player(pid);
    if (!p) fail("找不到玩家");
    if (pd.tried.includes(pid)) fail("這題你已經唱過了");
    const react = this.now() - pd.grabOpenAt;
    pd.potential = Math.round(500 + 500 * Math.max(0, 1 - react / pd.grabWindow));
    pd.grabber = pid;
    this.addLog(p.name + " 搶到了！");
    this.beginSing(pid, pd.song, false, true);
  }
  relayResult(ok, singer) {
    const pd = this.pending;
    const id = singer.id;
    if (ok) {
      let pts = pd.potential + Math.min(300, 100 * (this.streak[id] || 0));
      if (this.qIdx === this.qTotal) pts *= 2;
      this.scores[id] = (this.scores[id] || 0) + pts;
      this.streak[id] = (this.streak[id] || 0) + 1;
      pd.gain = { pid: id, pts };
      this.addLog(singer.name + " 接對了，得 " + pts + " 分");
      for (const p of this.players) if (p.id !== id) this.streak[p.id] = 0;
      return this.reveal();
    }
    this.scores[id] = (this.scores[id] || 0) - 200;
    this.streak[id] = 0;
    pd.tried.push(id);
    this.addLog(singer.name + " 唱錯，扣 200 分");
    const left = this.players.filter((p) => !pd.tried.includes(p.id));
    // 投票時大家已經看過答案，不能再重新搶
    if (left.length && !pd.sawAnswer) { this.addLog("這題重新開放搶唱"); return this.openGrab(RELAY_REGRAB_SEC); }
    this.reveal();
  }
  reveal() {
    const pd = this.pending;
    pd.step = "reveal";
    delete pd.sing; delete pd.contour;
    this.setTimer(RELAY_REVEAL_SEC * 1000, "reveal");
  }
  endRelay() {
    this.clearTimer();
    this.pending = null;
    this.status = "ended";
    const rank = this.players.slice().sort((x, y) => (this.scores[y.id] || 0) - (this.scores[x.id] || 0));
    this.winnerId = rank[0] ? rank[0].id : null;
    this.addLog((this.mode === "guess" ? "猜歌" : "接歌") + "結束！" + rank.map((p) => p.name + " " + (this.scores[p.id] || 0) + " 分").join("、"));
  }

  // ── 猜歌模式 ──
  guessOptions(song, n) {
    const others = this.songs.filter((s) => s.id !== song.id && norm(s.title) !== norm(song.title));
    const sameArtist = shuffle(others.filter((s) => s.artist === song.artist));
    const sameCat = shuffle(others.filter((s) => s.artist !== song.artist && (!song.cat || s.cat === song.cat)));
    const rest = shuffle(others.filter((s) => s.artist !== song.artist && song.cat && s.cat !== song.cat));
    const wantSame = this.phase === "final" ? n - 1 : this.phase === "heat" ? 1 : 0;
    const picked = sameArtist.slice(0, wantSame);
    const seen = new Set(picked.map((s) => norm(s.title)));
    for (const s of sameCat.concat(rest, sameArtist.slice(wantSame))) {
      if (picked.length >= n - 1) break;
      if (seen.has(norm(s.title))) continue;
      seen.add(norm(s.title));
      picked.push(s);
    }
    return shuffle(picked.concat([song])).map((s) => ({ id: s.id, title: s.title, artist: s.artist }));
  }
  startGuess(song) {
    const G = GUESS[this.phase];
    let clip = null;
    if (song.preview && Number(song.stopAt) > 0) {
      const to = Number(song.stopAt);
      clip = { at: this.now() + 2500, from: Math.max(0, to - G.clip), to, url: song.preview };
    }
    const at = clip ? clip.at : this.now() + 2500;
    this.pending = { kind: "guess", step: "answer", song, clip, options: this.guessOptions(song, G.opts), openAt: at, window: G.answer * 1000, answers: {} };
    this.addLog("第 " + this.qIdx + " 題");
    this.setTimer(at - this.now() + G.answer * 1000, "gtime");
  }
  guessAnswer(pid, optId) {
    const pd = this.pending;
    if (pd.step !== "answer") fail("這題已經結束了");
    if (!this.player(pid)) fail("找不到玩家");
    if (this.now() < pd.openAt) fail("片段開始播之後才能作答");
    if (pd.answers[pid]) fail("每題只能選一次");
    if (!pd.options.some((o) => o.id === optId)) fail("沒有這個選項");
    pd.answers[pid] = { opt: optId, t: this.now() - pd.openAt };
    const waiting = this.players.filter((p) => p.connected !== false && !pd.answers[p.id]);
    if (!waiting.length) this.guessReveal();
  }
  guessReveal() {
    const pd = this.pending;
    const results = [];
    let best = null;
    for (const p of this.players) {
      const a = pd.answers[p.id];
      const ok = !!a && a.opt === pd.song.id;
      let pts = 0;
      if (ok) {
        pts = Math.round(500 + 500 * Math.max(0, 1 - a.t / pd.window)) + Math.min(300, 100 * (this.streak[p.id] || 0));
        if (this.qIdx === this.qTotal) pts *= 2;
        this.scores[p.id] = (this.scores[p.id] || 0) + pts;
        this.streak[p.id] = (this.streak[p.id] || 0) + 1;
        if (!best || a.t < best.t) best = { name: p.name, t: a.t };
      } else this.streak[p.id] = 0;
      results.push({ pid: p.id, opt: a ? a.opt : null, ok, pts, sec: a ? Math.round(a.t / 100) / 10 : null });
    }
    pd.results = results;
    this.addLog("答案是〈" + pd.song.title + "〉" + (best ? "，" + best.name + " 最快答對（" + (best.t / 1000).toFixed(1) + " 秒）" : "，沒有人答對"));
    this.reveal();
  }

  // ── 房主交接：存成 JSON、從 JSON 還原 ──
  snapshot() {
    return {
      code: this.code, mode: this.mode, settings: this.settings, useDemo: this.useDemo,
      players: this.players, hostId: this.hostId, status: this.status, log: this.log, logSeq: this.logSeq,
      banner: this.banner, lastResult: this.lastResult, deck: this.deck, discardPile: this.discardPile,
      turnIdx: this.turnIdx, round: this.round, phase: this.phase, stage: this.stage, pending: this.pending,
      usedSongIds: Array.from(this.usedSongIds), winnerId: this.winnerId, scores: this.scores, streak: this.streak,
      qIdx: this.qIdx, qTotal: this.qTotal, timerKind: this.timerKind, timerEndsAt: this.timerEndsAt,
    };
  }
  restore(snap, songs) {
    const keys = ["mode", "settings", "useDemo", "players", "hostId", "status", "log", "logSeq", "banner", "lastResult", "deck", "discardPile",
      "turnIdx", "round", "phase", "stage", "pending", "winnerId", "scores", "streak", "qIdx", "qTotal"];
    for (const k of keys) if (snap[k] !== undefined) this[k] = snap[k];
    this.players = this.players || [];
    this.log = this.log || [];
    this.deck = this.deck || [];
    this.discardPile = this.discardPile || [];
    this.scores = this.scores || {};
    this.streak = this.streak || {};
    for (const p of this.players) { p.hand = p.hand || []; }
    this.usedSongIds = new Set(snap.usedSongIds || []);
    this.songs = songs || [];
    this.timerKind = snap.timerKind || null;
    this.timerEndsAt = snap.timerEndsAt || null;
    this.rearm();
  }

  // ── 給每位玩家的畫面資料 ──
  view(pid) {
    const me = this.player(pid);
    const songBrief = (s) => ({ id: s.id, title: s.title, artist: s.artist, difficulty: Number(s.difficulty) });
    let pending = null;
    const pd = this.pending;
    if (pd) {
      pending = { kind: pd.kind, step: pd.step, from: pd.from, target: pd.target, turn: pd.turn };
      if (pd.options) pending.options = pd.options.map(songBrief);
      if (pd.used) pending.used = pd.used;
      if (pd.kind === "singer") Object.assign(pending, { artist: pd.artist, total: pd.total, usedTitles: pd.usedTitles });
      if (pd.grabber) pending.grabber = pd.grabber;
      if (pd.sing) {
        const s = pd.sing.song;
        const isSinger = pd.sing.singerId === pid;
        pending.sing = {
          singerId: pd.sing.singerId,
          title: s.title,
          artist: s.artist,
          prompt: pd.sing.noPrompt ? null : s.prompt,
          answer: isSinger || pd.sing.noPrompt || (pd.kind === "relay" && pd.step !== "vote") ? null : s.answer,
          noPrompt: pd.sing.noPrompt,
          hasMelody: !!s.melody,
          hasLyrics: !!s.answer,
          hideTitle: pd.kind === "relay",
          clip: pd.sing.clip || null,
        };
        if (pd.kind === "relay") { pending.sing.title = ""; }
        if (pd.scores) pending.scores = { lyric: pd.scores.lyric, melody: pd.scores.melody, transcript: pd.scores.transcript };
      }
      if (pd.step === "vote") {
        pending.voters = pd.voters;
        pending.voted = Object.keys(pd.votes);
        pending.myVote = pid in pd.votes ? pd.votes[pid] : null;
      }
      if (pd.kind === "dying") Object.assign(pending, { victim: pd.victim, askId: pd.order[pd.idx] });
      if (pd.kind === "guess") {
        const s = pd.song, rev = pd.step === "reveal";
        pending.guess = {
          clip: pd.clip,
          options: pd.options,
          openAt: pd.openAt,
          answered: Object.keys(pd.answers),
          mine: pd.answers[pid] ? pd.answers[pid].opt : null,
          reveal: rev ? { correctId: s.id, title: s.title, artist: s.artist, art: s.art || "", results: pd.results || [] } : null,
        };
      }
      if (pd.kind === "relay") {
        const s = pd.song, rev = pd.step === "reveal";
        pending.relay = {
          prompt: s.prompt,
          clip: pd.clip,
          grabOpenAt: pd.grabOpenAt || null,
          tried: pd.tried,
          grabber: pd.grabber || null,
          reveal: rev ? { title: s.title, artist: s.artist, answer: s.answer, art: s.art || "", gain: pd.gain || null } : null,
        };
      }
    }
    return {
      code: this.code,
      status: this.status,
      hostId: this.hostId,
      me: pid,
      useDemo: this.useDemo,
      lib: { cats: this.settings.cats || ["zh"], themes: this.settings.themes || ["hot"], count: this.libInfo ? this.libInfo.count : null, mine: this.libInfo ? this.libInfo.mine : null, pending: this.libInfo ? this.libInfo.pending || 0 : 0 },
      phase: this.phase,
      phaseName: PHASES[this.phase].name,
      answerSec: PHASES[this.phase].answerSec,
      round: this.round,
      turnId: this.status === "playing" && this.mode === "kill" ? this.current().id : null,
      mode: this.mode,
      qTotalSetting: Number(this.settings.questions) || 10,
      qIdx: this.qIdx,
      qTotal: this.qTotal,
      scores: this.mode !== "kill" ? this.players.map((p) => ({ id: p.id, score: this.scores[p.id] || 0, streak: this.streak[p.id] || 0 })) : null,
      stage: this.stage,
      deckCount: this.deck.length,
      players: this.players.map((p) => ({ id: p.id, name: p.name, seat: p.seat, hp: p.hp, maxHp: MAX_HP, handCount: p.hand.length, alive: p.alive, connected: p.connected })),
      hand: me ? me.hand : [],
      pending,
      timerEndsAt: this.timerEndsAt,
      now: this.now(),
      log: this.log.slice(-15),
      winnerId: this.winnerId,
      banner: this.banner,
      judge: JUDGE[this.phase],
      lastResult: this.lastResult,
    };
  }
}


if (typeof module !== "undefined") module.exports = { Room, GameError, demoSongs, norm, PHASES, CARD_COUNTS, JUDGE, melodySim, melodyRef, lyricSim, verdict };
