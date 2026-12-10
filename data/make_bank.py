"""把 data/bank.txt（歌單）與 data/previews.json（Apple 試聽連結）轉成遊戲讀取的 bank.json。"""
import json, pathlib, sys

D = pathlib.Path(__file__).parent


def fnv(s):
    h = 0x811C9DC5
    for b in s.encode("utf-8"):
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return h


def build():
    pre = json.loads((D / "previews.json").read_text(encoding="utf-8"))
    P, prefix = pre["p"], pre.get("pre", {})
    out, cat, missing = [], None, 0
    for line in (D / "bank.txt").read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("@"):
            cat = line[1:].split()[0]
            continue
        f = line.split("|")
        titles = [t.strip() for t in f[0].split("/") if t.strip()]
        artist = f[1].strip()
        e = P.get(titles[0] + "|" + artist)
        if not e or not e[0]:
            missing += 1
            continue
        h = fnv(titles[0] + "|" + artist)
        out.append({
            "t": titles[0],
            **({"x": titles[1:]} if len(titles) > 1 else {}),
            "a": artist,
            "y": int(f[2]) if len(f) > 2 and f[2].strip().isdigit() else 0,
            "c": cat,
            **({"g": f[3].strip()} if len(f) > 3 and f[3].strip() else {}),
            "p": e[0],
            "r": e[1] or "",
            "k": "b" + format(h, "x"),
        })
    return {"pre": prefix, "songs": out}, missing


if __name__ == "__main__":
    bank, missing = build()
    print(len(bank["songs"]), "首有試聽，", missing, "首沒有", file=sys.stderr)
    print(json.dumps(bank, ensure_ascii=False, separators=(",", ":")))
