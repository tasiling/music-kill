// 測試用的假 Firebase：Realtime Database REST + 串流、帳號登入、Apple 搜尋，另外提供 dist/ 靜態檔
// 用法：bun test/fakefb.js [port] [distDir] [audioFile]
const PORT = Number(process.argv[2] || 8800);
const DIST = process.argv[3] || new URL("../dist", import.meta.url).pathname;
const AUDIO = process.argv[4] || "/tmp/mk_preview.m4a";

let root = null;
const streams = new Set();
let pushLast = 0, pushSeq = 0;
const stats = { writes: 0, reads: 0, streamsOpened: 0 };

const parts = (p) => p.split("/").filter(Boolean);
function getAt(path) {
  let o = root;
  for (const k of parts(path)) { if (o === null || typeof o !== "object") return null; o = o[k]; if (o === undefined) return null; }
  return o === undefined ? null : o;
}
function prune(v) {
  if (v === null || typeof v !== "object") return v;
  const out = {};
  for (const k of Object.keys(v)) { const c = prune(v[k]); if (c !== null && c !== undefined) out[k] = c; }
  return Object.keys(out).length ? out : null;
}
function setAt(path, value) {
  const ps = parts(path);
  if (!ps.length) { root = prune(value); return; }
  if (root === null || typeof root !== "object") root = {};
  let o = root;
  for (let i = 0; i < ps.length - 1; i++) { if (o[ps[i]] === null || typeof o[ps[i]] !== "object") o[ps[i]] = {}; o = o[ps[i]]; }
  const v = prune(value);
  if (v === null) delete o[ps[ps.length - 1]]; else o[ps[ps.length - 1]] = v;
  root = prune(root);
}
function sv(v, now) {
  if (v && typeof v === "object") {
    if (v[".sv"] === "timestamp") return now;
    if (Array.isArray(v)) { const o = {}; v.forEach((x, i) => { if (x !== null) o[i] = sv(x, now); }); return o; }
    const o = {}; for (const k of Object.keys(v)) o[k] = sv(v[k], now); return o;
  }
  return v;
}
const PUSH = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
function pushId() {
  let now = Date.now();
  if (now === pushLast) pushSeq++; else { pushSeq = 0; pushLast = now; }
  let s = "";
  for (let i = 0; i < 8; i++) { s = PUSH[now % 64] + s; now = Math.floor(now / 64); }
  let seq = pushSeq, t = "";
  for (let i = 0; i < 12; i++) { t = PUSH[seq % 64] + t; seq = Math.floor(seq / 64); }
  return s + t;
}
const norm = (p) => "/" + parts(p).join("/");
function rel(base, p) { const b = parts(base), q = parts(p); return "/" + q.slice(b.length).join("/"); }
function under(p, base) { const b = parts(base), q = parts(p); return b.every((x, i) => q[i] === x); }

// 寫入後通知監聽者：寫在監聽路徑底下的，送局部 put；寫在上層的，送整份 put
function notify(path, value, isPatch) {
  for (const s of streams) {
    if (under(path, s.path)) {
      if (isPatch) s.send("patch", { path: rel(s.path, path), data: value });
      else s.send("put", { path: rel(s.path, path), data: value });
    } else if (under(s.path, path)) {
      s.send("put", { path: "/", data: getAt(s.path) });
    }
  }
}

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,PUT,PATCH,POST,DELETE,OPTIONS", "access-control-allow-headers": "content-type" };
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { ...CORS, "content-type": "application/json" } });

// 簡化版規則：曲庫只有管理員能寫，但空的 melody 誰都能補
function allowed(method, path, auth) {
  const ps = parts(path);
  if (ps[0] !== "songs" || method === "GET") return true;
  if (auth === "tok-admin") return true;
  if (ps.length === 3 && ps[2] === "melody" && method === "PUT" && getAt(path) === null) return true;
  return false;
}

const USERS = { "admin@test.dev": { pw: "secret123", uid: "admin-uid" } };
const fakeSongs = [
  { trackName: "測試歌一", artistName: "測試歌手", trackId: 101 },
  { trackName: "測試歌二", artistName: "測試歌手", trackId: 102 },
];

Bun.serve({
  port: PORT,
  idleTimeout: 0,
  async fetch(req) {
    const u = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

    // ── 帳號登入 ──
    if (u.pathname === "/auth/accounts:signInWithPassword") {
      const b = await req.json();
      const usr = USERS[b.email];
      if (!usr || usr.pw !== b.password) return json({ error: { message: "INVALID_LOGIN_CREDENTIALS" } }, 400);
      return json({ idToken: "tok-admin", localId: usr.uid, refreshToken: "ref-admin", expiresIn: "3600" });
    }
    if (u.pathname === "/token/token") {
      const b = new URLSearchParams(await req.text());
      if (b.get("refresh_token") !== "ref-admin") return json({ error: { message: "INVALID_REFRESH_TOKEN" } }, 400);
      return json({ id_token: "tok-admin", user_id: "admin-uid", refresh_token: "ref-admin", expires_in: "3600" });
    }
    // ── Apple 搜尋（JSONP）──
    if (u.pathname === "/itunes/search") {
      const cb = u.searchParams.get("callback");
      const term = u.searchParams.get("term") || "";
      const results = fakeSongs.map((s) => ({ ...s, previewUrl: u.origin + "/preview/" + s.trackId + ".m4a", artworkUrl100: "" }))
        .filter((s) => term.split(/\s+/).some((w) => w && (s.trackName + s.artistName).includes(w)));
      // 補充歌單的歌：回一筆同名的結果（歌名和歌手都是搜尋字），讓測試能查到
      if (!results.length && !/測試/.test(term)) results.push({ trackName: term, artistName: term, collectionName: term, trackId: 900, previewUrl: u.origin + "/preview/x.m4a", artworkUrl100: "" });
      return new Response(cb + "(" + JSON.stringify({ resultCount: results.length, results }) + ");", { headers: { "content-type": "text/javascript" } });
    }
    if (u.pathname.startsWith("/preview/")) {
      const f = Bun.file(AUDIO);
      return new Response(f, { headers: { ...CORS, "content-type": "audio/mp4", "accept-ranges": "bytes" } });
    }
    if (u.pathname === "/_stats") return json({ ...stats, streams: streams.size, size: JSON.stringify(root || {}).length });
    if (u.pathname === "/_reset") { root = null; return json(true); }

    // ── 資料庫（dist 裡真的有的 .json 檔當成靜態檔）──
    if (u.pathname.endsWith(".json") && !(await Bun.file(DIST + u.pathname).exists())) {
      const path = norm(decodeURIComponent(u.pathname.slice(0, -5)));
      const auth = u.searchParams.get("auth");
      if (!allowed(req.method, path, auth)) return json({ error: "Permission denied" }, 401);
      const now = Date.now();
      if (req.method === "GET" && (req.headers.get("accept") || "").includes("text/event-stream")) {
        stats.streamsOpened++;
        let ctrl, s;
        const body = new ReadableStream({
          start(c) {
            ctrl = c;
            s = { path, send(ev, d) { try { ctrl.enqueue("event: " + ev + "\ndata: " + JSON.stringify(d) + "\n\n"); } catch (e) { streams.delete(s); } } };
            streams.add(s);
            s.send("put", { path: "/", data: getAt(path) });
          },
          cancel() { streams.delete(s); },
        });
        return new Response(body, { headers: { ...CORS, "content-type": "text/event-stream", "cache-control": "no-cache" } });
      }
      if (req.method === "GET") { stats.reads++; return json(getAt(path)); }
      stats.writes++;
      if (req.method === "DELETE") { setAt(path, null); notify(path, null); return json(null); }
      const body = sv(await req.json(), now);
      if (req.method === "PUT") { setAt(path, body); notify(path, getAt(path)); return json(body); }
      if (req.method === "POST") {
        const id = pushId(), p = path + "/" + id;
        setAt(p, body); notify(p, getAt(p)); return json({ name: id });
      }
      if (req.method === "PATCH") {
        for (const k of Object.keys(body)) setAt(path + "/" + k, body[k]);
        notify(path, body, true);
        return json(body);
      }
    }

    // ── 靜態檔 ──
    let f = u.pathname === "/" ? "/index.html" : u.pathname;
    const file = Bun.file(DIST + f);
    if (await file.exists()) return new Response(file);
    return new Response("not found", { status: 404 });
  },
});
console.log("fake firebase on http://localhost:" + PORT);
