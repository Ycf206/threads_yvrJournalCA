-- Migration 0060: Consolidate scattered post style settings into unified globalPostStyle + postStyleProfiles
-- Seeds the 5 templates from 帖文格式.pdf (產品帖文、餐廳/商店帖文、活動帖文、一般帖文、一般帖文（輕鬆風格）) + Flyers 傳單帖文

INSERT OR IGNORE INTO system_settings (key, value)
VALUES (
  'post_global_style',
  '{"tone":"中文書面語","rules":["所有帖文必須使用流暢自然的繁體中文書面語撰寫，切勿使用廣東話口語字詞（如：係、嘅、唔、咁、啲、喺、咗、咩）"]}'
);

INSERT OR IGNORE INTO system_settings (key, value)
VALUES (
  'post_style_profiles',
  '[{"id":"preset_product","name":"產品帖文","applicableTypes":["amazon","walmart"],"format":"【購物台】{品牌 (英文)} {產品名稱 (中文或包括少量英文)}（{原價} {折扣百分比}）\n*切勿包括折後現價在帖文中\n{其他優惠資訊}\n\n{產品特點}\n\n{產品連結}","sample":"【購物台】CHIVALZ H13 雙入 HEPA 空氣清淨機（原價 $86.99, 13% OFF）\n結帳時輸入優惠碼 WG2D3FKH 額外 49% OFF\n優惠活動已被搶購 30%\n\n🌱 採用三層高效過濾系統，包含前置濾網、H13 真 HEPA 濾網及活性碳濾網，能有效捕捉 99.97% 的微小懸浮微粒與異味\n💨 具備 360 度進氣設計與三段風速調節，運作音量低至 24 分貝，並附帶香薰棉與定時功能，打造清新舒適的居家空間\n🎁 隨附兩台輕巧主機，適合放置於臥室、客廳或辦公室等不同空間\n\nhttps://link.amazon/B067caYNB","rules":["帖文【購物台】右方的標題除了品牌名稱保留英文，產品名稱請翻譯成繁體中文（可包括少量英文）","切勿在帖文中顯示折後現價或最終實付金額","如果價格小數點前多於 4 位數，不需要每 3 個數位加上 \",\""]},{"id":"preset_restaurant","name":"餐廳/商店帖文","applicableTypes":["feed_food"],"format":"【飲食台】{主文}\n\n📍 {餐廳/商店名稱}（{詳細地址}）\n\n{連結網址}","sample":"【飲食台】源自溫哥華東區 Renfrew 一帶的人氣韓式烘焙咖啡店，最近正式進駐本拿比開設第二間分店。新店選址於交通便利的 Kingsway 街段，內部空間劃分為適合小團體與家庭的木桌區，以及適合雙人或獨處的靠牆長凳座位區，並貼心設有充電插座方便顧客停留。\n\n店內中央的長桌陳列著各式招牌鹽麵包與精緻糕點，口味涵蓋地瓜慕斯、牛奶奶油、杜拜巧克力、巧克力麻糬以及香辣火雞麵等豐富選擇。飲品部分則主打多款特色拿鐵，如蜂蜜 Biscoff 拿鐵、蜂蜜開心果拿鐵及維也納咖啡，另有與 Timbertrain Coffee 合作聯名推出的咖啡豆。\n\n為了慶祝新店開幕，官方將於 1 月 1 日至 3 日舉辦盛大試營運優惠活動。活動期間由 10:00 開始，顧客凡於店內消費即免費贈送原味鹽麵包一個，每日限量 100 名，每人限領一個，送完即止。\n\n📍 Cafe Episode（6360 Kingsway, Burnaby, BC）\n\nhttps://nomsmagazine.com/new-cafe-episode-kingsway-burnaby-open","rules":["分段介紹餐廳／商店背景、招牌餐點或商品與開幕／優惠活動","正文末端加上「📍 餐廳/商店名稱（詳細地址）」，原文未提供詳細地址則僅寫名稱或區域"]},{"id":"preset_event","name":"活動帖文","applicableTypes":["event"],"format":"【活動台】{活動名稱} {帖文主文}\n\n📅 {活動日期}\n🕗 {活動時間}\n📍 {活動地點} {(詳細地址)}\n🎟️ {票務或其他資訊}\n\n{連結網址}","sample":"【活動台】Jack and the Beanstalk 載譽歸來，Royal Canadian Theatre Company 帶來充滿歡樂的節日音樂劇，結合流行歌曲、搞笑橋段與互動環節，講述 Jack Trott 一家拯救農場免於破產的精彩故事，適合全家大小一同歡度佳節。\n\n📅 2027-01-02 至 2027-01-03\n🕗 14:30\n📍 Massey Theatre（735 Eighth Ave, New Westminster, BC V3M 2R2）\n🎟️ $33.75 – $38.75\n\nhttps://www.masseytheatre.com/event/jack-and-the-beanstalk/","rules":["必須清楚列出活動日期（yyyy-MM-dd 或 yyyy-MM-dd 至 yyyy-MM-dd）、時間、地點（含詳細地址）及票務資訊","原文未註明具體時間或票價者切勿捏造"]},{"id":"preset_general","name":"一般帖文","applicableTypes":["feed_general","manual"],"format":"【{分台}】{帖文主文}\n*分段落 & 無Emoji\n\n{連結網址}","sample":"【時事台】三名休閒漁民在卑詩省因非法採捕貝類遭到定罪，總計被判處罰款 7,500 元。漁業部門表示，漁業官員在例行巡邏時，發現三人於 Surrey 的 1001 Steps 步道海濱進行非法採捕，該處水域因受污染已禁止採捕貝類超過 50 年，且岸邊設有清晰的警示標誌。\n\n執法人員當場查獲 64 隻生蠔、35 隻馬尼拉蛤、5 隻螺及 14 隻渦螺，已全數放回海洋。涉案人員中，Fromencio Simon 因非法採捕及向漁業官員提供虛假資訊被罰款 4,000 元，另外兩人則分別被罰款 2,500 元及 1,000 元。當局強調，煮熟並不能消滅受污染貝類中的所有毒素，採捕禁令旨在保護公眾健康，民眾在採捕前務必先查詢官方地圖或聯繫辦公室確認安全開放區域\n\nhttps://www.ctvnews.ca/vancouver/article/three-fishers-fined-7500-for-illegal-shellfish-harvest-in-metro-vancouver","rules":["分段落撰寫，全文不使用 Emoji","保留原文核心事實、數據、時間與地點，客觀精準"]},{"id":"preset_general_casual","name":"一般帖文（輕鬆風格）","applicableTypes":["feed_casual"],"format":"【{分台}】{帖文主文}\n*分段落/重點列點 & 有Emoji\n\n{連結網址}","sample":"【活動台】Grouse Mountain 2026/27 雪季預購季票優惠今日最後一天，想趁冬季隨時上山滑雪或體驗雪地活動的朋友，記得把握最後機會到官網購買優惠票！\n\n🎿 提供全時段暢玩的 Unlimited Pass，以及適用於週一至週五的 Weekday Pass\n❄️ 兩款季票均享山上餐飲及零售購物折扣，更可免費暢玩多項冬季山頂設施，包括雪鞋健行步道、山頂滑冰池、燈光步道及聖誕山頂活動\n👨‍👩‍👧‍👦 以家庭套票形式購買更可享額外 10% OFF\n\nhttps://www.grousemountain.com/early-bird","rules":["採分段落搭配重點列點，每點開頭加上貼合內容的 Emoji","語氣輕鬆自然，突出優惠期限與實用重點"]},{"id":"preset_flyer","name":"Flyers 傳單帖文","applicableTypes":["flyer"],"format":"【購物台】{商店名稱} {yyyy-MM-dd 至 yyyy-MM-dd} 優惠清單\n\n{Emoji} {精簡商品名稱} {特價或折扣}\n{Emoji} {精簡商品名稱} {特價或折扣}\n\n{連結網址}","sample":"【購物台】Michaels 2026-12-18 至 2026-12-24 優惠清單\n\n🎁 Studio Decor 聖誕相框系列 50% OFF\n🍪 Makery 等聖誕烘焙用品 50% OFF\n✨ Cricut EasyPress SE 加墊組特價 $109.99\n\nhttps://flipp.com/flyers","rules":["每行開頭加上 1 個貼合商品類型的 Emoji 與 1 個空格，直接寫精簡繁體中文品名與確切價格或折扣","切勿加上問候語、開場白、編號或結語"]}]'
);

DELETE FROM system_settings
WHERE key IN (
  'gemini_writing_rules',
  'gemini_default_instruction',
  'amazon_style_reference',
  'amazon_writing_rules',
  'walmart_style_reference',
  'walmart_writing_rules',
  'event_style_reference',
  'event_writing_rules',
  'flyer_style_reference',
  'flyer_writing_rules'
);
