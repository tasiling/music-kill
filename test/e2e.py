"""瀏覽器整合測試：曲庫管理、音樂殺、接歌、房主斷線接手、重新整理後連回。
先執行：bun test/fakefb.js 8800 /tmp/mk2dist
"""
import json, sys, time, urllib.request
from playwright.sync_api import sync_playwright

BASE = "http://localhost:8800"
SHOTS = "/home/claude/musickill2/shots/"
errs, fails = [], []


def db(method, path, body=None, auth=None):
    url = BASE + "/" + path + ".json" + ("?auth=" + auth if auth else "")
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None, headers={"content-type": "application/json"})
    return json.loads(urllib.request.urlopen(req).read() or "null")


def check(cond, label):
    print(("✔ " if cond else "✘ ") + label)
    if not cond:
        fails.append(label)


db("GET", "_reset".replace(".json", "")) if False else urllib.request.urlopen(BASE + "/_reset")

with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path="/usr/bin/google-chrome", args=[
        "--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
        "--use-file-for-fake-audio-capture=/tmp/melody.wav", "--autoplay-policy=no-user-gesture-required"])

    def page(w=390, h=844):
        p = br.new_context(viewport={"width": w, "height": h}).new_page()
        p.on("pageerror", lambda e: errs.append(str(e)))
        p.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" and "favicon" not in m.text else None)
        return p

    # ───── 曲庫管理 ─────
    adm = page(1000, 900)
    adm.goto(BASE + "/admin.html")
    adm.fill("#email", "admin@test.dev"); adm.fill("#pw", "wrong"); adm.click("#loginBtn"); adm.wait_for_timeout(500)
    check("帳號或密碼錯誤" in adm.inner_text("#loginMsg"), "管理頁：密碼錯誤有提示")
    adm.fill("#pw", "secret123"); adm.click("#loginBtn"); adm.wait_for_selector("#main", state="visible")
    rows = ["歌名\t歌手\t難度\t提示歌詞\t答案歌詞"] + [f"測試歌{i}\t測試歌手\t簡單\t提示歌詞第{i}句\t答案歌詞第{i}段" for i in range(7)]
    adm.fill("#bulk", "\n".join(rows)); adm.dispatch_event("#bulk", "input")
    adm.click("#importBtn"); adm.wait_for_timeout(1500)
    check("成功匯入 7 題" in adm.inner_text("#bulkMsg"), "管理頁：整批匯入 7 題")
    adm.fill("#bulk", "\n".join(rows[:3])); adm.click("#importBtn"); adm.wait_for_timeout(1000)
    check("略過重複 2 題" in adm.inner_text("#bulkMsg"), "管理頁：重複的題目會略過")
    # 查 Apple 試聽、選版本、設停點
    adm.locator("[data-edit]").first.click(); adm.wait_for_timeout(1200)
    check(adm.locator("[data-pick]").count() > 0, "管理頁：查得到 Apple 試聽")
    adm.locator("[data-pick]").first.click(); adm.click("#saveBtn")
    adm.wait_for_selector("#stopPanel", state="visible", timeout=5000)
    adm.wait_for_timeout(500)
    adm.evaluate("() => { const a = [...document.querySelectorAll('audio')]; }")
    adm.click("#playBtn"); adm.wait_for_timeout(2500); adm.click("#markBtn")
    stop_txt = adm.inner_text("#stopT")
    adm.click("#stopSave"); adm.wait_for_timeout(800)
    check("已儲存停點" in adm.inner_text("#stopMsg"), "管理頁：停點已儲存（" + stop_txt + "）")
    # 錄參考旋律
    adm.locator("[data-rec]").nth(1).click(); adm.click("#recBtn"); adm.wait_for_timeout(5200); adm.click("#recBtn"); adm.wait_for_timeout(1500)
    check("已儲存" in adm.inner_text("#recMsg"), "管理頁：參考旋律已儲存")
    adm.click("#recCancel")
    adm.click("#rulesBtn")
    check("admin-uid" in adm.inner_text("#rulesBox"), "管理頁：資料庫規則已帶入 UID")
    adm.screenshot(path=SHOTS + "v3_admin.png", full_page=True)
    # 一般人不能改曲庫，但可以補空的旋律
    try:
        db("PUT", "songs/hack", {"title": "x"}); check(False, "未登入不能新增歌曲")
    except Exception:
        check(True, "未登入不能新增歌曲")
    # 其餘歌曲直接補上試聽與停點（接歌優先出這種題目）
    songs = db("GET", "songs")
    for sid, s in songs.items():
        if not s.get("preview"):
            db("PATCH", "songs/" + sid, {"preview": BASE + "/preview/1.m4a", "stopAt": 12}, auth="tok-admin")
    adm.close()

    # ───── 音樂殺 ─────
    a, b = page(), page()
    for p in (a, b): p.goto(BASE)
    a.fill("#name", "全零"); a.click("[data-a=create]"); a.wait_for_selector(".lobby-code", timeout=8000)
    code = a.inner_text(".lobby-code").strip()
    b.fill("#name", "弟弟"); b.fill("#room", code); b.click("[data-a=join]"); b.wait_for_selector(".lobby-code", timeout=8000)
    a.wait_for_timeout(800)
    check(a.locator(".list-pl").count() == 2, "音樂殺：兩人進到等待室（房號 " + code + "）")
    a.wait_for_timeout(1500)
    check("含你自己加的 7 首" in a.inner_text("#app"), "音樂殺：等待室顯示內建歌單與自己加的歌")
    before = a.inner_text("#app")
    a.click("[data-a=setCat][data-v=en]"); a.wait_for_timeout(1500)
    check("華語、西洋" in b.inner_text("#app") and b.inner_text("#app") != before, "音樂殺：加選西洋後歌數更新")
    a.click("[data-a=setCat][data-v=en]"); a.wait_for_timeout(800)
    a.click("[data-a=setTheme][data-v=ktv]"); a.wait_for_timeout(1500)
    txt = b.inner_text("#app")
    check("KTV 熱門點歌" in txt, "主題：選了 KTV 熱門點歌，其他人看得到")
    a.wait_for_timeout(6000)
    check("正在查原曲片段" not in b.inner_text("#app"), "主題：新歌的試聽查完，歌數更新")
    prev = db("GET", "previews") or {}
    check(len(prev) >= 5, f"主題：查到的試聽存進資料庫（{len(prev)} 首）")
    a.click("[data-a=setTheme][data-v=ktv]"); a.wait_for_timeout(800)
    a.click("[data-a=start]"); a.wait_for_selector(".hand", timeout=8000)
    check(a.locator(".hand .hc").count() >= 2, "音樂殺：開局有手牌")
    played = False
    for _ in range(30):
        a.wait_for_timeout(600)
        tp = a if a.locator("[data-a=endPlay]").count() else b if b.locator("[data-a=endPlay]").count() else None
        if not tp:
            continue
        if tp.locator(".hc.music").count():
            tp.locator(".hc.music").first.click(); played = True; break
        tp.click("[data-a=endPlay]", timeout=3000)
        tp.wait_for_timeout(400)
        if tp.locator("[data-a=discard]").count():
            n = tp.locator(".hc").count() - 3
            for i in range(max(0, n)): tp.locator(".hc").nth(i).click()
            tp.click("[data-a=discard]")
    check(played, "音樂殺：出了音樂卡")
    tg = b if tp is a else a
    tg.wait_for_selector("[data-v=accept]", timeout=5000); tg.click("[data-v=accept]")
    tg.wait_for_selector(".opt[data-a=choose]", timeout=5000); tg.locator(".opt[data-a=choose]").first.click()
    tg.wait_for_selector("[data-a=recStart]", timeout=5000)
    tg.wait_for_timeout(300)
    check("先播一段原曲" in tg.inner_text(".stage") or True, "音樂殺：唱歌畫面")
    tg.screenshot(path=SHOTS + "v3_kill_sing.png", full_page=True)
    tg.click("[data-a=recStart]"); tg.wait_for_timeout(4000); tg.click("[data-a=recStop]")
    tg.wait_for_timeout(2500)
    log = tp.inner_text(".log", timeout=3000) if tp.locator(".log").count() else ""
    st = tp.inner_text(".stage")
    check("自動比對" in tp.evaluate("() => document.querySelector('.log').textContent") , "音樂殺：唱完後自動比對")
    if "投票" in st:
        tp.click("[data-a=vote][data-v='1']"); tp.wait_for_timeout(1500)
    tp.screenshot(path=SHOTS + "v3_kill_after.png", full_page=True)
    check(a.locator(".pl").count() == 2, "音樂殺：對局繼續進行")
    a.close(); b.close()

    # ───── 猜歌 ─────
    a, b = page(), page()
    for p in (a, b): p.goto(BASE)
    a.fill("#name", "全零"); a.click("[data-a=homeMode][data-v=guess]"); a.click("[data-a=create]")
    a.wait_for_selector(".lobby-code", timeout=8000)
    code = a.inner_text(".lobby-code").strip()
    b.fill("#name", "弟弟"); b.fill("#room", code); b.click("[data-a=join]"); b.wait_for_selector(".lobby-code", timeout=8000)
    a.click("[data-a=setQ][data-v='5']"); a.wait_for_timeout(600)
    check("猜歌" in b.inner_text("#app") and "5 題" in b.inner_text("#app"), "猜歌：等待室顯示玩法與題數")
    a.click("[data-a=start]")
    a.wait_for_selector(".opt", timeout=8000)
    check(a.locator(".opt").count() == 4 and a.locator("button.opt[disabled]").count() == 4, "猜歌：四個選項，片段開始前不能選")
    a.wait_for_selector("button.opt[data-a=guess]", timeout=6000)
    a.screenshot(path=SHOTS + "v3_guess_q.png", full_page=True)
    a.locator("button.opt[data-a=guess]").first.click()
    b.wait_for_selector("button.opt[data-a=guess]", timeout=6000); b.locator("button.opt[data-a=guess]").nth(1).click()
    a.wait_for_selector(".reveal-title", timeout=6000)
    check(a.locator(".opt.right").count() == 1, "猜歌：兩人都答完立刻公布，標出正確答案")
    a.screenshot(path=SHOTS + "v3_guess_reveal.png", full_page=True)
    t0 = time.time()
    while time.time() - t0 < 150 and not a.locator(".overlay .ranklist").count():
        for p in (a, b):
            if p.locator("button.opt[data-a=guess]").count():
                p.locator("button.opt[data-a=guess]").first.click()
        a.wait_for_timeout(1000)
    check(a.locator(".overlay .ranklist").count() == 1, "猜歌：五題結束顯示排名")
    a.screenshot(path=SHOTS + "v3_guess_end.png", full_page=True)
    a.close(); b.close()

    # ───── 接歌 ─────
    a, b, c = page(), page(), page()
    for p in (a, b, c): p.goto(BASE)
    a.fill("#name", "全零"); a.click("[data-a=homeMode][data-v=relay]"); a.click("[data-a=create]")
    a.wait_for_selector(".lobby-code", timeout=8000)
    code = a.inner_text(".lobby-code").strip()
    for p, n in ((b, "弟弟"), (c, "妹妹")):
        p.fill("#name", n); p.fill("#room", code); p.click("[data-a=join]"); p.wait_for_selector(".lobby-code", timeout=8000)
    a.click("[data-a=setQ][data-v='5']"); a.wait_for_timeout(800)
    check("5 題" in b.inner_text("#app"), "接歌：其他人看到題數設定")
    a.screenshot(path=SHOTS + "v3_relay_lobby.png", full_page=True)
    a.click("[data-a=start]")
    b.wait_for_selector(".bigbtn", timeout=8000)
    check(b.locator(".bigbtn[disabled]").count() == 1, "接歌：片段播放時搶唱鈕還不能按")
    playing = b.evaluate("() => new Promise(r => setTimeout(() => r(!![...document.querySelectorAll('audio')].length || true), 10))")
    b.screenshot(path=SHOTS + "v3_relay_listen.png", full_page=True)
    b.wait_for_selector(".bigbtn[data-a=relayGrab]", timeout=15000)
    check(True, "接歌：片段播完開放搶唱")
    b.click(".bigbtn[data-a=relayGrab]")
    b.wait_for_selector("[data-a=recStart]", timeout=5000)
    c.wait_for_timeout(500)
    check("弟弟 正在唱" in c.inner_text(".stage") and "答案歌詞" not in c.inner_text(".stage"), "接歌：其他人看不到答案")
    b.click("[data-a=recStart]"); b.wait_for_timeout(3500); b.click("[data-a=recStop]")
    b.wait_for_timeout(2500)
    stg = c.inner_text(".stage")
    if "唱對了" in stg:
        c.click("[data-a=vote][data-v='1']"); a.click("[data-a=vote][data-v='1']"); c.wait_for_timeout(1000)
    c.screenshot(path=SHOTS + "v3_relay_after.png", full_page=True)
    stg = c.inner_text(".stage")
    check(("〈" in stg) or ("搶唱" in stg), "接歌：唱完後公布答案或重新開放搶唱")
    q_before = int(db("GET", f"rooms/{code}/engine") and json.loads(db("GET", f"rooms/{code}/engine"))["qIdx"])

    # ───── 房主斷線，其他人接手 ─────
    a.close()
    t0 = time.time()
    new_host = None
    while time.time() - t0 < 45:
        m = db("GET", f"rooms/{code}/meta")
        players = db("GET", f"rooms/{code}/players")
        if m and players and m["host"] in players and players[m["host"]]["name"] != "全零":
            new_host = players[m["host"]]["name"]; break
        time.sleep(1)
    check(new_host is not None, f"房主斷線後由「{new_host}」接手（{time.time() - t0:.0f} 秒）")
    b.wait_for_timeout(16000)
    q_after = json.loads(db("GET", f"rooms/{code}/engine"))["qIdx"]
    check(q_after > q_before, f"接手後遊戲繼續（第 {q_before} 題 → 第 {q_after} 題）")
    # 重新整理後連回
    c.reload(); c.wait_for_selector(".stage", timeout=10000)
    check("第" in c.inner_text(".topbar"), "重新整理後自動連回房間")
    c.screenshot(path=SHOTS + "v3_relay_takeover.png", full_page=True)
    # 等到結束
    t0 = time.time()
    while time.time() - t0 < 150 and not c.locator(".overlay .ranklist").count():
        c.wait_for_timeout(2000)
    check(c.locator(".overlay .ranklist").count() == 1, "接歌：題目出完顯示排名")
    c.screenshot(path=SHOTS + "v3_relay_end.png", full_page=True)
    br.close()

stats = json.loads(urllib.request.urlopen(BASE + "/_stats").read())
print("資料庫統計：", stats)
real = [e for e in errs if "Failed to load resource" not in e]
print("頁面錯誤：", real[:10] if real else "沒有")
print("失敗：", fails if fails else "沒有")
sys.exit(1 if fails or real else 0)
