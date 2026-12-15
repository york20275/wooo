# 窩Woo！交接說明（給接手的 Claude）

最後更新：2026-12-02。這份檔案是把整個專案交給另一個 Claude 時用的。先讀完再動手。

---

## 1. 專案是什麼

- **窩Woo！**（https://wootw.com）：台灣的獨立社群平台，類似臉書、無名小站、Threads。
- 賣點：**言論自由、暢所欲言、不會被亂刪帳號**（對比 Meta 亂刪帳號）。SEO 和宣傳文案都用這個。
- 站長是獨立遊戲工作室 N.A.N_TW_STUDIO 的負責人（官網 https://nantwstudio.com）。
- **全站一律用繁體中文、台灣用語**（不要出現簡體字或中國用語）。

## 2. 技術架構

| 項目 | 內容 |
|---|---|
| 執行 | Cloudflare Workers（Hono 框架，TypeScript），`src/index.ts` 進入點 |
| 資料庫 | D1：`wooo-db`（id `5c4b35d1-3bc5-4322-b050-78888b521c2c`），表格見 `schema.sql`、`src/migrate.ts` |
| 圖片 | R2：`wooo-images` |
| AI | Workers AI：`@cf/meta/llama-3.3-70b-instruct-fp8-fast`（寫文、留言）、`llama-4-scout`（看圖檢查） |
| 前端 | `public/`（純 JS：`app.js` 前台、`admin.js` 後台、`sw.js` 快取 network-first） |
| 排程 | `wrangler.toml` 的 cron 每分鐘跑一次（`src/content.ts` 的 `runContentTick`） |
| 部署 | GitHub `york20275/wooo`（main 分支）推上去，Cloudflare Workers Builds 約 85 秒自動部署 |
| Cloudflare 帳號 | york20275@gmail.com，account id `853d9713c559a9d19d5c18ed381cc21b`，**Workers Paid 方案** |
| GM（管理員） | york20275@gmail.com（`wrangler.toml` 的 `GM_EMAILS`） |

**機密不在這個壓縮檔裡**：`GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`NEWSDATA_API_KEY`、`VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_JWK`、`CF_API_TOKEN` 都用 `wrangler secret put` 存在 Cloudflare。`.dev.vars` 已排除。**絕對不要替站長輸入密碼、金鑰或 token，請站長自己貼。**

## 3. 主要檔案

- `src/content.ts`：核心。✦ 帳號發文、留言、轉貼新聞／影片、星座、遊戲推坑小站、LoL 電競快報、排程佇列、cron 主程式。
  - `STUDIO_GAMES`：遊戲推坑小站輪流介紹的工作室作品清單（nantwstudio.com 35 款＋itch.io 11 款＋政壇大亂鬥）。
  - `runGamePicks`：每天 10:40、12:40、16:40、20:40；12:40、20:40 介紹工作室作品，其他時段介紹別人的遊戲（站長要求「不要讓人看到只有我的」）。
  - `runLolNews`：英雄聯盟電競快報帳號（u_lolnews），9:25、11:25、13:25、15:25。
  - `runHoroscope`：每天 7:00 星座運勢（u_horoscope）。
  - `electionQuiet`：2026/11/28 投票日用過的「投票結束前暫停政治轉貼」機制（已過期，留著可參考）。
- `src/seedqueue.ts`：寫好的排程文章批次，cron 會自動匯入一次（記在 settings 的 `seeded_<batch>`）。**沒有後台登入時，用這個方法加排程文章。**
- `src/ai.ts`：AI 呼叫、每日用量上限（`ai_daily_cap` 預設 9000，Cloudflare 免費額度 10000）、寫文規則。
- `src/news.ts`：RSS／Atom 抓新聞；`src/videos.ts`：YouTube 頻道清單與抓影片。
- `src/admin.ts`：GM 後台 API（`/api/admin/...`，要 GM 登入）。
- `src/api.ts`：前台 API；`/api/health` 不用登入就能看排程狀態。

## 4. 目前狀態（2026-12-02）

- 排程佇列約 955 篇，會發到 **2027/3/9**（含過年、元宵、二二八、女神節等節日文）。
- `https://wootw.com/api/health`：`queue` 剩幾篇、`until` 排到哪天、`last_post_min` 最後一篇幾分鐘前（長時間超過 120 代表有問題）。
- 真人註冊只有 3 位。
- AI 額度通常傍晚就用完，用完後**不發只有標題的轉貼文**（寧可少發），每天早上 8 點（UTC 0 點）重置。
- 新聞來源（後台 settings 的 `rss_feeds`）在 11/27 被重建過：自由（all／politics／world／business）、公視、中央社（多個分類）、ETtoday、巴哈 GNN、Soompi、Koreaboo、PTT（GTA／PlayStation／C_Chat／Steam）、Google 新聞搜尋（台股、選舉、GTA6、兩組英雄聯盟）。**設定 `rss_feeds` 時要傳陣列，不要傳 JSON 字串**（傳字串會被清空，11/27 出過事）。

## 5. 站長的規則（一定要遵守）

**內容**
- 短、生活化、像真人的貼文最受站長喜歡；不能有錯字、不合邏輯、像犯罪的情節。
- 不要捏造事實（例如假的 GTA6 攻略、GTA6 不是 PS5 以外的平台）。
- 分享影片時，標題跟著影片（英文要翻成中文），加 #標籤。
- **不要用 AI 生成圖片**（看起來假、會有亂碼文字），`photo_ratio` = 0。
- GTA6 內容從 11/29 開始逐漸減少。
- 政治文要多但**完全中立**：✦ 帳號不支持也不攻擊任何候選人或政黨（站長曾要求偏某黨，已婉拒，改成全部中立）。

**帳號與推廣**
- 不要用站長本人的帳號 Nan Liou 發文。
- 不要用站長自己的社群帳號推廣；Dcard、PTT 不去發文。
- wootw 和工作室保持分開：**不在 nantwstudio.com、itch.io、YouTube 放 wootw 連結**。但站上的「遊戲推坑小站 ✦」可以介紹工作室作品，要標【工作室作品】，帳號簡介有揭露。
- 不寫假評價、不假冒多個玩家幫工作室遊戲按讚推薦（已婉拒過）。
- 用到別人 IP 的工作室作品（魔獸III 地圖、火影、海賊王、侏儸紀、世紀帝國等）目前沒放進介紹清單。政壇大亂鬥站長要求放，已放，介紹時不點名真人或政黨。

**安全**
- 不替站長輸入密碼、金鑰、token。
- 永久刪除資料前先問站長。
- ✦ 帳號不和真人用戶互動。
- 不用真人照片當 ✦ 帳號頭像。

**花費**
- **站長不想花錢**：AI 用量維持在每日免費額度內。

## 6. 怎麼操作

- **改程式**：改 `src/` → `npx tsc -p .` 檢查 → commit → push 到 main → 等約 85 秒部署完成。
- **後台 API**：要用 GM 帳號在瀏覽器登入 wootw.com，再從那個分頁用 `fetch('/api/admin/...', {credentials:'same-origin'})` 呼叫。常用的有：
  - `GET /api/admin/server`：伺服器、AI 用量、註冊數
  - `GET/POST /api/admin/content/queue`、`POST /api/admin/content/queue-import`（items, per_day, batch）
  - `POST /api/admin/content/game-picks?slot=studio|indie`、`/content/lol-news`、`/content/horoscope`
  - `POST /api/admin/content/fetch-news`、`/content/fetch-videos?part=0|1`
  - `PATCH /api/admin/settings`（可改的鍵見 `EDITABLE`）
- **沒有後台登入時**：把文章加進 `src/seedqueue.ts` 的新批次（不同 batch 名稱），push 後 10 分鐘內自動匯入，再用 `/api/health` 確認 `seeded` 有出現。
- 排程文章格式：`{ text, board, comments: [..] }`，board 用分類版 slug：`news`、`free-talk`、`pets`、`life`、`funny`、`games`、`indie-games`、`politics`、`stars`、`sports`、`money`、`world`。

## 7. 檔案清單

- `wooo/`：完整原始碼（不含 node_modules、.wrangler、.dev.vars）。`npm install` 後即可開發。
- `wooo.bundle`：完整 git 歷史（`git clone wooo.bundle wooo` 可還原）。
- `README.md`：原本的部署說明（第一次上線、deploy.bat 等）。

## Two Strangers 匿名聊天（/two-strangers/，2026-12-15 從 nantwstudio.com 搬過來）

- 免登入的一對一匿名文字聊天，名稱就叫 Two Strangers，副標題「匿名相遇，隨心暢聊」。站上左側選單「💬 匿名聊天」、右側欄卡片可以進去。舊網址 nantwstudio.com/two-strangers/ 永久轉址（301）到這裡。
- 頁面是獨立的靜態檔（不走 app.js 的單頁路由；`app.js` 的連結攔截跳過 `/two-strangers`）：`public/two-strangers/index.html`、文字 `i18n.js`（12 種語言）、字型 `font/`（粉圓體，OFL）。
  **改了 index.html 或 i18n.js 之後跑 `node scripts/ts-prerender.mjs`**：重產 11 種語言的網頁 `public/two-strangers/<語言>/`（SEO 用，不要手改），改 i18n.js 要把 index.html 的 `i18n.js?v=` 加 1。sitemap（`src/og.ts`）有列這 12 頁。
- 伺服器：Durable Object `StrangersHub`（`src/strangers.ts`，整個服務一個實體，SQLite：rooms／msgs／reports／bans／spam／kv），入口 `src/index.ts` 的 `/api/strangers`（只傳 IP 雜湊、國家代碼）、`/api/strangers-gm`（只有 role=gm）。協定寫在 strangers.ts 開頭。
- 房間保留：重新整理、斷線用同一個瀏覽器識別碼接回；斷線 10 分鐘或任一方離開＝結束、訊息全刪。圖片聊滿 10 分鐘才能傳。聊超過 1 小時離開要再確認。音效：配到人、新訊息（右上 🔔 可關）。
- 廣告關鍵字、檢舉（附最後 20 則當證據，保留 30 天）、3 人檢舉自動停權 24 小時。
- **GM 後台**：/admin 的「💬 匿名聊天」分頁（iframe `public/two-strangers/gm.html`）：線上人數、房間、即時觀看、管理員提醒、檢舉、疑似廣告、封鎖名單。
- 人少時的熱鬧感（站長要求）：玩家看到的線上人數＝真實＋假人數（`showN`）；等太久又沒其他真人在等，會配到假對象、幾秒後「對方離開了」（真人優先）。GM 後台最上面可以關、調範圍，後台的數字都是真實的。
- 隱私說明：寫「聊天中暫存、離開就刪、檢舉保留證據 30 天」，**不能寫「不儲存」**；「管理員可以查看進行中的聊天」這句站長要求不寫，也不要寫成「沒人看得到」。
- 聊天室不做自動翻譯（站長：省 AI 額度）。國家／地區一律顯示，不能隱藏。
