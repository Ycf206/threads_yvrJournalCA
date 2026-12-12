# YVR Journal CA · Threads 智能帖文系統（Cloudflare Workers 免費方案）

專為 **Threads** 帳號打造的自動化資訊爬取、**Gemini AI** 多風格生成、**分台管理**、**發佈審批**與**數據分析**系統，完整部署於 **Cloudflare Workers + D1 SQLite + Workers Static Assets**，內建免費額度即時檢查與保護機制。

---

## 核心功能（5 大分頁）

1. **資訊（Feed）**
   - 自動定時爬取溫哥華新聞、交通與優惠（預載 604 Now、TransLink、RedFlagDeals、City of Vancouver、CBC BC、Amazon.ca）。
   - **三重防重複機制**：標準化 Canonical URL（自動去除 `utm_*` 追蹤參數並統一 Amazon ASIN）、標題指紋比對，以及「刪除墓碑（Soft Delete）」確保已刪除項目永不重複抓取。
   - 支援**分台選擇**、**一鍵 Gemini 生成指定風格帖文**、**即時預覽與編輯帖文**、**發佈審批**與**刪除按鈕**。
2. **資料來源（Sources）**
   - 支援 **RSS / Atom Feed**、**HTML 網頁爬取**（內建 RedFlagDeals / City of Vancouver / TransLink 智能規則及自訂正則）與 **Amazon Creators API**（自動取得優惠與 Associate 聯盟付款連結）。
   - 支援設定更新頻率：**10 分鐘、1 小時、6 小時、12 小時、1 天**。
   - 內建 **Cloudflare Workers + D1 免費額度安全檢查儀表板**（檢核每日請求 100k、單次子請求 50、D1 每日寫入 100k / 讀取 5M、Cron 觸發器 2/3），超出風險時主動攔截提示。
   - 支援全域「啟動／暫停自動更新」、個別來源開關、手動更新全部／單一來源、新增／編輯／刪除與測試解析。
3. **帖文管理（Posts & Analytics）**
   - 顯示所有草稿、待審批、已審批、已發佈與退回帖文。
   - **Threads 數據分析**：一鍵／每日自動同步帳號追蹤數與單篇帖文瀏覽、讚好、回覆、轉發與引用數，附帶各分台表現長條圖與每日趨勢圖。
   - 刪除已發佈帖文時，可選擇「僅刪除系統記錄」或「同時透過 Threads API 從帳號刪除」。
4. **設定（Settings）**
   - **分台管理**：簡潔列表清單（新增、編輯名稱、刪除；預設：購物台、飲食台、生活台、遊戲台、影視台、財經台）。
   - **自定帖文風格** CRUD（系統提示詞、字數上限、Emoji 程度、連結與標籤設定）。
   - **Gemini 模型與思考深度選擇**：下拉式選單支援 `gemini-4-hydrogen`（預設、`low` 思考深度）、`gemini-3.5-flash-lite`、`gemini-4-carbon`、`gemini-4-neon`。
   - **API 連線測試**（Gemini / Threads / Amazon OAuth2）與 **Threads 60 天長效憑證自動續期狀態管理**。
5. **系統日誌（Logs）**
   - 可自訂日誌**保存時限**（3 / 7 / 14 / 30 / 90 天，每日 Cron 自動清理過期日誌）。
   - 支援依 **日誌等級 Level（INFO / SUCCESS / WARNING / ERROR）** 快速篩選，以及全文搜尋、分類篩選、日期區間與 JSON 詳細資料展開。

---

## Cloudflare 免費額度設計保證

| 項目 | 免費額度上限 | 本系統設計 |
| --- | --- | --- |
| 靜態前端頁面 (Workers Static Assets) | **無限免費** | React SPA 直接由邊緣快取提供，不消耗 Worker 請求額度 |
| Workers 請求數 | 100,000 / 天 | Cron 僅 145 次/天（`*/10 * * * *` + 每日維護），預估總用量 < 1% |
| Cron 觸發器 | 3 個 / Worker | 僅使用 **2 個** |
| 單次子請求數 (Subrequests) | 50 / 次 | 強制分批抓取（每次 Cron 預設最多 6 個到期來源，≤ 14 子請求） |
| CPU 時間 | 10 ms / 次 | 串流限幅讀取（上限 512 KB）與輕量解析，維持極低 CPU 耗時 |
| D1 SQLite | 讀 500 萬 / 寫 10 萬 / 天 | 批次寫入 (`db.batch`) + 索引查詢，預估寫入 < 2% |

---

## 如何取得 Threads API 憑證並加入 GitHub Secrets

你需要取得三個數值：`THREADS_APP_SECRET`、`THREADS_ACCESS_TOKEN`（**60 天長效 Token**）、`THREADS_USER_ID`。

### 步驟 1：在 Meta for Developers 建立 Threads App
1. 前往 [Meta for Developers](https://developers.facebook.com/apps/) 並登入。
2. 點擊 **建立應用程式 (Create App)** → 使用案例選擇 **存取 Threads API (Access the Threads API)**。
3. 建立完成後，在左側選單進入 **應用程式角色 (App Roles) → 角色 (Roles)** → 在 **Threads 測試人員 (Threads Testers)** 新增你的 Threads 帳號。
4. 打開手機或網頁版 **Threads** → **設定 (Settings) → 帳號 (Account) → 網站權限 (Website permissions) → 邀請 (Invitations)**，點擊 **接受 (Accept)**。

### 步驟 2：取得 `THREADS_APP_SECRET`
1. 回到 Meta App 後台，點左側 **使用案例 (Use Cases) → 自訂 (Customize)** → 進入 **設定 (Settings)**（注意：是 **Threads 專用** 的 App Settings，不要拿成主 Facebook App 的 Secret！）。
2. 找到 **Threads 應用程式密鑰 (Threads App Secret)**，點「顯示 (Show)」並複製 → 這就是 **`THREADS_APP_SECRET`**。

### 步驟 3：產生初始權限 Token（務必勾選 4 項權限）
1. 在同一個 Threads **使用案例 → 自訂** 頁面中，確認已新增以下權限 (Permissions)：
   - `threads_basic`（基本資料與讀取）
   - `threads_content_publish`（發佈帖文）
   - `threads_manage_insights`（讀取帖文與帳號數據分析）
   - `threads_delete`（從後台刪除已發佈帖文）
2. 捲動至 **使用者權杖產生器 (User Token Generator)**，在你的 Threads 測試帳號旁點擊 **產生權杖 (Generate Token)**，依指示授權登入並複製產生的短期 Token（有效期 1 小時）。

### 步驟 4：將短期 Token 換成 60 天長效 `THREADS_ACCESS_TOKEN`
在終端機執行以下指令（將兩個佔位符換成你的真實值）：

```bash
curl -s "https://graph.threads.net/access_token?grant_type=th_exchange_token&client_secret=你的_THREADS_APP_SECRET&access_token=剛才產生的短期_TOKEN"
```

成功後會回傳 JSON：
```json
{
  "access_token": "THQWJ...",
  "token_type": "bearer",
  "expires_in": 5184000
}
```
其中的 `"access_token"`（有效 60 天）就是 **`THREADS_ACCESS_TOKEN`**！

> **一鍵換取與自動續期說明**：
> - 若你已於 GitHub Secrets 設定 `THREADS_APP_SECRET`，部署完成後可直接進入網站後台「**設定 → Meta Threads API**」貼上短期 Token 一鍵轉換為 60 天長效憑證（或執行 GitHub Actions 的 **Exchange Threads Short-Lived Token** 工作流程）。
> - 系統每天 UTC 09:00（溫哥華凌晨 1:00/2:00）的 Cron 任務會自動檢查 Token 剩餘天數，當少於 15 天時自動呼叫 `https://graph.threads.net/refresh_access_token` 延長 60 天並以 AES-GCM 加密存於 Cloudflare D1，之後無需再手動更換！

### 步驟 5：取得 `THREADS_USER_ID`
使用剛才拿到的長效 `THREADS_ACCESS_TOKEN` 執行：

```bash
curl -s "https://graph.threads.net/v1.0/me?fields=id,username,name&access_token=你的_THREADS_ACCESS_TOKEN"
```

回傳結果中的 `"id"`（一串純數字，例如 `17841400000000000`）就是 **`THREADS_USER_ID`**。

---

## 加入 GitHub Secrets（自動部署設定）

前往 GitHub Repo 設定頁面：
`https://github.com/Ycf206/threads_yvrJournalCA/settings/secrets/actions`

點擊 **New repository secret**，逐一新增以下項目：

| Secret 名稱 | 必填 | 說明 |
| --- | :---: | --- |
| `CLOUDFLARE_API_TOKEN` | 必填 | 到 Cloudflare Dashboard → My Profile → API Tokens 建立（權限：Workers Scripts Edit + D1 Edit + Account Settings Read） |
| `CLOUDFLARE_ACCOUNT_ID` | 必填 | Cloudflare Dashboard 首頁右側的 Account ID |
| `CLOUDFLARE_D1_DATABASE_ID` | 必填 | 執行 `npx wrangler d1 create threads_yvr_db` 後取得的 `database_id` |
| `GEMINI_API_KEY` | 必填 | Google AI Studio 取得的 Gemini API Key |
| `THREADS_ACCESS_TOKEN` | 必填 | 步驟 4 換得的 60 天長效 Token |
| `THREADS_APP_SECRET` | 必填 | 步驟 2 取得的 Threads App Secret |
| `THREADS_USER_ID` | 必填 | 步驟 5 取得的 Threads 數字 User ID |
| `AMAZON_CREDENTIAL_ID` | 選填 | Amazon Associates → Tools → Creators API 取得的 Credential ID |
| `AMAZON_CREDENTIAL_SECRET` | 選填 | Amazon Creators API Credential Secret |
| `AMAZON_PARTNER_TAG` | 選填 | 你的 Amazon Associates Tracking ID（如 `yvrjournal-20`） |
| `ADMIN_PASSWORD` | 建議 | 保護公開後台的管理密碼（建議務必設定！） |

---

## 本地開發與初次部署指令

```bash
# 1. 安裝依賴
npm install

# 2. 複製本地機密設定檔並填入你的 API Keys
cp .dev.vars.example .dev.vars

# 3. 建立本地 D1 資料表與預設資料（溫哥華來源、分台、風格）
npm run db:migrate:local

# 4. 啟動本地開發伺服器（React + Cloudflare Worker + 本地 D1）
npm run dev
```

初次部署至 Cloudflare：
```bash
# 建立遠端 D1 資料庫（記下輸出的 database_id 填入 wrangler.jsonc 或 GitHub Secret）
npx wrangler d1 create threads_yvr_db

# 推送至 main 分支即自動透過 GitHub Actions 建置、遷移 D1、部署並同步 Secrets！
git push -u origin main
```
