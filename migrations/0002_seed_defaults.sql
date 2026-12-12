-- Migration 0002: Default seed data for YVR Journal CA
-- Pre-configured styles, Vancouver channels, default sources, and safe free-tier settings

INSERT OR IGNORE INTO post_styles (
  id, name, description, system_prompt, tone, max_length, include_link, include_hashtags, emoji_level, is_default
) VALUES
  (
    'style_yvr_local',
    '溫哥華生活情報',
    '親切貼地的繁體中文（港/加語感），重點清晰，適合溫哥華本地新聞與生活資訊',
    '你係經營溫哥華本地資訊 Threads 帳號「YVR Journal CA」嘅小編。請用自然親切嘅繁體中文（適量帶香港/溫哥華華人日常語感，但保持容易閱讀），將資料整理成一篇吸引人睇同互動嘅 Threads 帖文。先用一句吸睛開頭點題，中間用 2-3 個重點簡短列出核心資訊（時間、地點、影響或亮點），結尾加一句輕鬆互動提問。避免官腔、避免過長段落。',
    'friendly',
    450,
    1,
    1,
    'moderate',
    1
  ),
  (
    'style_hot_deals',
    '著數優惠速報',
    '購物台專用：突出折扣幅度、原價對比、購買重點與聯盟購買連結',
    '你係溫哥華精明消費小編，專門喺 Threads 分享加拿大最新著數同 Amazon.ca 優惠。開頭直接標明「🔥 優惠速報」或核心折扣，清楚列明特價/原價/慳幾多（如有）、必買賣點，語氣爽快真誠唔誇大。如果資料附有 Amazon Affiliate 或購買連結，請保留於文末方便讀者直達購買。',
    'energetic',
    460,
    1,
    1,
    'high',
    0
  ),
  (
    'style_breaking_alert',
    '突發交通/市政快訊',
    '簡潔精準，優先講出影響路段、時間與替代方案，適合 TransLink 及溫哥華市政府公告',
    '請以快訊形式用繁體中文總結以下溫哥華交通或市政公告。結構：1) 標題式重點（加上合適警示 emoji）；2) 影響時間、路線或區域；3) 市民需要注意事項或建議。力求準確、簡短、唔廢話，方便通勤人士一眼睇明。',
    'concise',
    420,
    1,
    1,
    'light',
    0
  ),
  (
    'style_casual_chat',
    '吹水互動討論',
    '輕鬆有趣、帶點幽默感，主打引發 Threads 留言討論與轉發',
    '請將以下資訊改寫成一篇輕鬆、有共鳴、適合喺 Threads 引發討論嘅繁體中文短文。開頭用生活化切入點或反問句，簡述事件後拋出一個二選一或開放式問題，鼓勵大溫地區街坊留言分享意見。字數精簡有力。',
    'witty',
    380,
    1,
    0,
    'moderate',
    0
  );

INSERT OR IGNORE INTO channels (
  id, name, slug, icon, color, description, default_topic_tag, default_style_id, prompt_hint, sort_order
) VALUES
  ('ch_shopping', '購物台', 'shopping', '🛍️', '#f97316', '加拿大優惠、RedFlagDeals 著數、Amazon.ca 特價好物', '加拿大優惠', 'style_hot_deals', '著重性價比、加拿大幣價錢與實惠程度，提醒優惠可能隨時結束。', 1),
  ('ch_food', '飲食台', 'food', '🍜', '#ef4444', '大溫新餐廳、美食推介、咖啡店及飲食優惠', '溫哥華美食', 'style_yvr_local', '突出美食特色、地點區域（如列治文、Downtown、Burnaby）同埋值唔值得排隊。', 2),
  ('ch_lifestyle', '生活台', 'lifestyle', '🌲', '#10b981', '溫哥華市政、TransLink 交通、社區活動及天氣生活資訊', '溫哥華生活', 'style_yvr_local', '著重對大溫居民日常生活、出行或週末好去處嘅實際影響。', 3),
  ('ch_gaming', '遊戲台', 'gaming', '🎮', '#8b5cf6', '主機/PC 遊戲快訊、折扣、電競及科技周邊', '遊戲情報', 'style_casual_chat', '語氣貼近機迷，強調遊戲亮點、平台及特價資訊。', 4),
  ('ch_entertainment', '影視台', 'entertainment', '🎬', '#ec4899', '電影上映、劇集討論、串流平台新片與本地演出', '影視娛樂', 'style_casual_chat', '強調看點與話題性，避免劇透，引導大家留言講觀後感。', 5),
  ('ch_finance', '財經台', 'finance', '💰', '#0ea5e9', '加拿大利率、樓市、匯率、理財信用卡與經濟新聞', '加拿大財經', 'style_breaking_alert', '保持客觀資訊性，不構成投資建議，重點整理數據與對生活開支的影響。', 6);

INSERT OR IGNORE INTO data_sources (
  id, name, type, url, fallback_url, channel_id, frequency_minutes, enabled, config_json
) VALUES
  (
    'src_604now',
    '604 Now (Vancouver News & Events)',
    'rss',
    'https://604now.com/feed/',
    NULL,
    'ch_lifestyle',
    60,
    1,
    '{"maxItems": 15}'
  ),
  (
    'src_translink',
    'TransLink The Buzzer Blog',
    'rss',
    'https://buzzer.translink.ca/feed/',
    'https://www.translink.ca/news',
    'ch_lifestyle',
    60,
    1,
    '{"maxItems": 12}'
  ),
  (
    'src_redflagdeals',
    'RedFlagDeals Hot Deals',
    'rss',
    'https://forums.redflagdeals.com/feed/forum/9',
    'https://forums.redflagdeals.com/hot-deals-f9/',
    'ch_shopping',
    60,
    1,
    '{"maxItems": 20}'
  ),
  (
    'src_city_vancouver',
    'City of Vancouver News',
    'rss',
    'https://vancouver.ca/news-calendar/vancouver-news.rss',
    'https://vancouver.ca/news-calendar/news.aspx',
    'ch_lifestyle',
    360,
    1,
    '{"maxItems": 15}'
  ),
  (
    'src_amazon_deals_ca',
    'Amazon.ca 精選優惠 (Creators API)',
    'amazon',
    'https://www.amazon.ca',
    NULL,
    'ch_shopping',
    360,
    0,
    '{"keywords": "deals", "searchIndex": "All", "minSavingPercent": 20, "maxItems": 10, "marketplace": "www.amazon.ca"}'
  ),
  (
    'src_cbc_bc',
    'CBC British Columbia News',
    'rss',
    'https://www.cbc.ca/webfeed/rss/rss-canada-britishcolumbia',
    NULL,
    'ch_lifestyle',
    60,
    1,
    '{"maxItems": 15}'
  );

INSERT OR IGNORE INTO system_settings (key, value) VALUES
  ('crawler_enabled', 'true'),
  ('log_retention_days', '14'),
  ('gemini_model', 'gemini-2.5-flash'),
  ('amazon_marketplace', 'www.amazon.ca'),
  ('amazon_credential_version', '3.1'),
  ('amazon_partner_tag', ''),
  ('auto_refresh_threads_token', 'true'),
  ('max_sources_per_cron', '6');
