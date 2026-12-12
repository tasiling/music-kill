#!/usr/bin/env python3
"""把 src/ 組成可以直接放上 GitHub Pages 的 dist/。

用法：
  python3 build.py                          # config.js 留空白，之後手動填
  python3 build.py --url https://xxx.firebasedatabase.app --key AIza...
"""
import argparse, json, pathlib, re, shutil

ROOT = pathlib.Path(__file__).parent
SRC, DIST = ROOT / "src", ROOT / "dist"

ap = argparse.ArgumentParser()
ap.add_argument("--url", default="", help="Firebase Realtime Database 網址")
ap.add_argument("--key", default="", help="Firebase 網頁 API 金鑰")
ap.add_argument("--auth-base", default="", help="測試用：替換登入服務網址")
ap.add_argument("--token-base", default="", help="測試用：替換換發權杖網址")
ap.add_argument("--itunes-base", default="", help="測試用：替換 Apple 搜尋網址")
ap.add_argument("--preview-base", default="", help="測試用：替換內建歌單的試聽網址開頭")
ap.add_argument("--resolve-gap", type=int, default=0, help="測試用：查試聽的間隔毫秒")
ap.add_argument("--out", default=str(DIST))
args = ap.parse_args()
out = pathlib.Path(args.out)


def bundle(page, scripts):
    html = (SRC / page).read_text(encoding="utf-8")
    js = "\n;\n".join((SRC / s).read_text(encoding="utf-8") for s in scripts)
    js = re.sub(r"</(script)", r"<\\/\1", js, flags=re.I)
    assert html.count("/*@@SCRIPTS*/") == 1, page
    return html.replace("/*@@SCRIPTS*/", "\n" + js + "\n")


if out.exists():
    shutil.rmtree(out)
out.mkdir(parents=True)
common = ["net.js", "audio.js", "engine.js"]
(out / "index.html").write_text(bundle("index.html", common + ["host.js", "app.js"]), encoding="utf-8")
(out / "admin.html").write_text(bundle("admin.html", common + ["admin.js"]), encoding="utf-8")

cfg = {"firebaseUrl": args.url.rstrip("/"), "apiKey": args.key}
for k, v in (("authBase", args.auth_base), ("tokenBase", args.token_base), ("itunesBase", args.itunes_base), ("previewBase", args.preview_base)):
    if v:
        cfg[k] = v if k == "previewBase" else v.rstrip("/")
if args.resolve_gap:
    cfg["resolveGapMs"] = args.resolve_gap
(out / "config.js").write_text(
    "// 部署前填入 Firebase 的資料庫網址與網頁 API 金鑰（這兩個值本來就是公開的，安全靠資料庫規則）\n"
    "window.MK_CONFIG = " + json.dumps(cfg, ensure_ascii=False, indent=2) + ";\n",
    encoding="utf-8",
)
(out / ".nojekyll").write_text("")

# 內建歌單
import importlib.util
spec = importlib.util.spec_from_file_location("make_bank", ROOT / "data" / "make_bank.py")
mb = importlib.util.module_from_spec(spec); spec.loader.exec_module(mb)
bank, _ = mb.build()
(out / "bank.json").write_text(json.dumps(bank, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
for f in sorted(out.iterdir()):
    print(f"{f.name:12} {f.stat().st_size:>8,} bytes")
