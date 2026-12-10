# 音樂殺 × 接歌（免費版）

純靜態網頁，放在 GitHub Pages；連線與曲庫用 Firebase Realtime Database 免費方案。沒有自己的伺服器，不會產生費用（超過免費額度時 Firebase 只會暫停服務，不會扣款）。

## 檔案

- `src/engine.js`：遊戲規則（音樂殺、接歌、判定），在房主的瀏覽器裡執行
- `src/host.js`：房主端，處理大家的動作、把畫面寫回資料庫；房主斷線時由其他人接手
- `src/net.js`：Firebase REST 與即時串流
- `src/audio.js`：錄音、音高偵測、語音辨識
- `src/app.js`、`src/index.html`：遊戲畫面
- `src/admin.js`、`src/admin.html`：曲庫管理（登入、查 Apple 試聽、設停點、錄旋律、整批匯入匯出）
- `data/bank.txt`、`data/previews.json`：內建歌單（取自 songla 的歌單與 Apple 試聽連結），`data/make_bank.py` 轉成 `bank.json`
- `build.py`：組成網站（含 `bank.json`）

## 部署

1. Firebase 主控台建立專案 → 建立 Realtime Database → Authentication 開啟「電子郵件／密碼」並新增一個管理員帳號。
2. 執行 `python3 build.py --url <資料庫網址> --key <網頁 API 金鑰>`。
3. 執行 `python3 build.py --url ... --key ... --out docs`，推上 GitHub；Pages 從 main 分支的 /docs 發布。
4. 打開 `admin.html` 登入，按「資料庫規則」，把產生的規則貼到 Firebase 主控台發布。

## 測試

```
bun test/engine.test.js                      # 規則測試
python3 build.py --url http://localhost:8800 --key test-key \
  --auth-base http://localhost:8800/auth --token-base http://localhost:8800/token \
  --itunes-base http://localhost:8800/itunes --out /tmp/mk2dist
bun test/fakefb.js 8800 /tmp/mk2dist &       # 假的 Firebase
python3 test/e2e.py                          # 瀏覽器整合測試
```
