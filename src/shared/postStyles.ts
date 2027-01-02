export type PostStyleTargetType =
  | "amazon"
  | "walmart"
  | "flight"
  | "flyer"
  | "event"
  | "feed_food"
  | "feed_general"
  | "feed_casual"
  | "manual";

export const VALID_POST_STYLE_TARGETS: readonly PostStyleTargetType[] = [
  "amazon",
  "walmart",
  "flight",
  "flyer",
  "event",
  "feed_food",
  "feed_general",
  "feed_casual",
  "manual",
] as const;

export const POST_STYLE_TARGET_OPTIONS: ReadonlyArray<{
  value: PostStyleTargetType;
  label: string;
  shortLabel: string;
  group: "commerce" | "content";
}> = [
  { value: "amazon", label: "Amazon 產品", shortLabel: "Amazon", group: "commerce" },
  { value: "walmart", label: "Walmart 產品", shortLabel: "Walmart", group: "commerce" },
  { value: "flight", label: "優惠機票", shortLabel: "航班", group: "commerce" },
  { value: "flyer", label: "Flyers 傳單", shortLabel: "Flyers", group: "commerce" },
  { value: "event", label: "活動", shortLabel: "活動", group: "content" },
  { value: "feed_food", label: "資訊（餐廳/商店）", shortLabel: "餐廳/商店", group: "content" },
  { value: "feed_general", label: "資訊（一般）", shortLabel: "一般資訊", group: "content" },
  { value: "feed_casual", label: "資訊（輕鬆）", shortLabel: "輕鬆資訊", group: "content" },
  { value: "manual", label: "手動新增帖文", shortLabel: "手動帖文", group: "content" },
];

export interface GlobalPostStyleConfig {
  rules: string[];
}

export interface PostStyleProfile {
  id: string;
  name: string;
  format: string;
  sample: string;
  applicableTypes: PostStyleTargetType[];
  rules: string[];
}

export const MAX_POST_STYLE_PROFILES = 20;
export const MAX_STYLE_RULES_PER_SECTION = 30;

export const DEFAULT_GLOBAL_POST_STYLE: GlobalPostStyleConfig = {
  rules: [
    "所有帖文必須使用流暢自然的繁體中文書面語撰寫，切勿使用廣東話口語字詞（如：係、嘅、唔、咁、啲、喺、咗、咩）",
  ],
};

export const DEFAULT_POST_STYLE_PROFILES: readonly PostStyleProfile[] = [
  {
    id: "preset_product",
    name: "產品帖文",
    applicableTypes: ["amazon", "walmart"],
    format: [
      "【購物台】{品牌 (英文)} {產品名稱 (中文或包括少量英文)}（{原價} {折扣百分比}）",
      "*切勿包括折後現價在帖文中",
      "{其他優惠資訊}",
      "",
      "{產品特點}",
      "",
      "{產品連結}",
    ].join("\n"),
    sample: [
      "【購物台】CHIVALZ H13 雙入 HEPA 空氣清淨機（原價 $86.99, 13% OFF）",
      "結帳時輸入優惠碼 WG2D3FKH 額外 49% OFF",
      "優惠活動已被搶購 30%",
      "",
      "🌱 採用三層高效過濾系統，包含前置濾網、H13 真 HEPA 濾網及活性碳濾網，能有效捕捉 99.97% 的微小懸浮微粒與異味",
      "💨 具備 360 度進氣設計與三段風速調節，運作音量低至 24 分貝，並附帶香薰棉與定時功能，打造清新舒適的居家空間",
      "🎁 隨附兩台輕巧主機，適合放置於臥室、客廳或辦公室等不同空間",
      "",
      "https://link.amazon/B067caYNB",
    ].join("\n"),
    rules: [
      "帖文【購物台】右方的標題除了品牌名稱保留英文，產品名稱請翻譯成繁體中文（可包括少量英文）",
      "切勿在帖文中顯示折後現價或最終實付金額",
      "如果價格小數點前多於 4 位數，不需要每 3 個數位加上 \",\"",
    ],
  },
  {
    id: "preset_restaurant",
    name: "餐廳/商店帖文",
    applicableTypes: ["feed_food"],
    format: [
      "【飲食台】{主文}",
      "",
      "📍 {餐廳/商店名稱}（{詳細地址}）",
      "",
      "{連結網址}",
    ].join("\n"),
    sample: [
      "【飲食台】源自溫哥華東區 Renfrew 一帶的人氣韓式烘焙咖啡店，最近正式進駐本拿比開設第二間分店。新店選址於交通便利的 Kingsway 街段，內部空間劃分為適合小團體與家庭的木桌區，以及適合雙人或獨處的靠牆長凳座位區，並貼心設有充電插座方便顧客停留。",
      "",
      "店內中央的長桌陳列著各式招牌鹽麵包與精緻糕點，口味涵蓋地瓜慕斯、牛奶奶油、杜拜巧克力、巧克力麻糬以及香辣火雞麵等豐富選擇。飲品部分則主打多款特色拿鐵，如蜂蜜 Biscoff 拿鐵、蜂蜜開心果拿鐵及維也納咖啡，另有與 Timbertrain Coffee 合作聯名推出的咖啡豆。",
      "",
      "為了慶祝新店開幕，官方將於 1 月 1 日至 3 日舉辦盛大試營運優惠活動。活動期間由 10:00 開始，顧客凡於店內消費即免費贈送原味鹽麵包一個，每日限量 100 名，每人限領一個，送完即止。",
      "",
      "📍 Cafe Episode（6360 Kingsway, Burnaby, BC）",
      "",
      "https://nomsmagazine.com/new-cafe-episode-kingsway-burnaby-open",
    ].join("\n"),
    rules: [
      "分段介紹餐廳／商店背景、招牌餐點或商品與開幕／優惠活動",
      "正文末端加上「📍 餐廳/商店名稱（詳細地址）」，原文未提供詳細地址則僅寫名稱或區域",
    ],
  },
  {
    id: "preset_event",
    name: "活動帖文",
    applicableTypes: ["event"],
    format: [
      "【活動台】{活動名稱} {帖文主文}",
      "",
      "📅 {活動日期}",
      "🕗 {活動時間}",
      "📍 {活動地點} {(詳細地址)}",
      "🎟️ {票務或其他資訊}",
      "",
      "{連結網址}",
    ].join("\n"),
    sample: [
      "【活動台】Jack and the Beanstalk 載譽歸來，Royal Canadian Theatre Company 帶來充滿歡樂的節日音樂劇，結合流行歌曲、搞笑橋段與互動環節，講述 Jack Trott 一家拯救農場免於破產的精彩故事，適合全家大小一同歡度佳節。",
      "",
      "📅 2027-01-02 至 2027-01-03",
      "🕗 14:30",
      "📍 Massey Theatre（735 Eighth Ave, New Westminster, BC V3M 2R2）",
      "🎟️ $33.75 – $38.75",
      "",
      "https://www.masseytheatre.com/event/jack-and-the-beanstalk/",
    ].join("\n"),
    rules: [
      "必須清楚列出活動日期（yyyy-MM-dd 或 yyyy-MM-dd 至 yyyy-MM-dd）、時間、地點（含詳細地址）及票務資訊",
      "原文未註明具體時間或票價者切勿捏造",
    ],
  },
  {
    id: "preset_general",
    name: "一般帖文",
    applicableTypes: ["feed_general", "manual"],
    format: [
      "【{分台}】{帖文主文}",
      "*分段落 & 無Emoji",
      "",
      "{連結網址}",
    ].join("\n"),
    sample: [
      "【時事台】三名休閒漁民在卑詩省因非法採捕貝類遭到定罪，總計被判處罰款 7,500 元。漁業部門表示，漁業官員在例行巡邏時，發現三人於 Surrey 的 1001 Steps 步道海濱進行非法採捕，該處水域因受污染已禁止採捕貝類超過 50 年，且岸邊設有清晰的警示標誌。",
      "",
      "執法人員當場查獲 64 隻生蠔、35 隻馬尼拉蛤、5 隻螺及 14 隻渦螺，已全數放回海洋。涉案人員中，Fromencio Simon 因非法採捕及向漁業官員提供虛假資訊被罰款 4,000 元，另外兩人則分別被罰款 2,500 元及 1,000 元。當局強調，煮熟並不能消滅受污染貝類中的所有毒素，採捕禁令旨在保護公眾健康，民眾在採捕前務必先查詢官方地圖或聯繫辦公室確認安全開放區域",
      "",
      "https://www.ctvnews.ca/vancouver/article/three-fishers-fined-7500-for-illegal-shellfish-harvest-in-metro-vancouver",
    ].join("\n"),
    rules: [
      "分段落撰寫，全文不使用 Emoji",
      "保留原文核心事實、數據、時間與地點，客觀精準",
    ],
  },
  {
    id: "preset_general_casual",
    name: "一般帖文（輕鬆風格）",
    applicableTypes: ["feed_casual"],
    format: [
      "【{分台}】{帖文主文}",
      "*分段落/重點列點 & 有Emoji",
      "",
      "{連結網址}",
    ].join("\n"),
    sample: [
      "【活動台】Grouse Mountain 2026/27 雪季預購季票優惠今日最後一天，想趁冬季隨時上山滑雪或體驗雪地活動的朋友，記得把握最後機會到官網購買優惠票！",
      "",
      "🎿 提供全時段暢玩的 Unlimited Pass，以及適用於週一至週五的 Weekday Pass",
      "❄️ 兩款季票均享山上餐飲及零售購物折扣，更可免費暢玩多項冬季山頂設施，包括雪鞋健行步道、山頂滑冰池、燈光步道及聖誕山頂活動",
      "👨‍👩‍👧‍👦 以家庭套票形式購買更可享額外 10% OFF",
      "",
      "https://www.grousemountain.com/early-bird",
    ].join("\n"),
    rules: [
      "採分段落搭配重點列點，每點開頭加上貼合內容的 Emoji",
      "語氣輕鬆自然，突出優惠期限與實用重點",
    ],
  },
  {
    id: "preset_flyer",
    name: "Flyers 傳單帖文",
    applicableTypes: ["flyer"],
    format: [
      "【購物台】{商店名稱} {yyyy-MM-dd 至 yyyy-MM-dd} 優惠清單",
      "",
      "{Emoji} {精簡商品名稱} {特價或折扣}",
      "{Emoji} {精簡商品名稱} {特價或折扣}",
      "",
      "{連結網址}",
    ].join("\n"),
    sample: [
      "【購物台】Michaels 2026-12-18 至 2026-12-24 優惠清單",
      "",
      "🎁 Studio Decor 聖誕相框系列 50% OFF",
      "🍪 Makery 等聖誕烘焙用品 50% OFF",
      "✨ Cricut EasyPress SE 加墊組特價 $109.99",
      "",
      "https://flipp.com/flyers",
    ].join("\n"),
    rules: [
      "每行開頭加上 1 個貼合商品類型的 Emoji 與 1 個空格，直接寫精簡繁體中文品名與確切價格或折扣",
      "切勿加上問候語、開場白、編號或結語",
    ],
  },
];

export function cloneDefaultGlobalPostStyle(): GlobalPostStyleConfig {
  return {
    rules: [...DEFAULT_GLOBAL_POST_STYLE.rules],
  };
}

export function cloneDefaultPostStyleProfiles(): PostStyleProfile[] {
  return DEFAULT_POST_STYLE_PROFILES.map((p) => ({
    ...p,
    applicableTypes: [...p.applicableTypes],
    rules: [...p.rules],
  }));
}

export function sanitizeGlobalPostStyle(raw: unknown): GlobalPostStyleConfig {
  if (!raw || typeof raw !== "object") {
    return cloneDefaultGlobalPostStyle();
  }
  const obj = raw as Partial<GlobalPostStyleConfig> & { tone?: unknown };
  const rules = Array.isArray(obj.rules)
    ? obj.rules
        .map((r) => String(r ?? "").trim().slice(0, 300))
        .filter(Boolean)
        .slice(0, MAX_STYLE_RULES_PER_SECTION)
    : [...DEFAULT_GLOBAL_POST_STYLE.rules];

  // Backward-compat: if a previously saved DB record had a custom legacy `tone`
  // not already covered by `rules`, fold it into the rules list cleanly.
  const legacyTone = typeof obj.tone === "string" ? obj.tone.trim().slice(0, 300) : "";
  if (
    legacyTone &&
    !rules.some((r) => r.includes(legacyTone)) &&
    !(legacyTone === "中文書面語" && rules.some((r) => r.includes("書面語"))) &&
    rules.length < MAX_STYLE_RULES_PER_SECTION
  ) {
    rules.unshift(`語調風格：${legacyTone}`);
  }

  return { rules };
}

export function sanitizePostStyleProfiles(raw: unknown): PostStyleProfile[] {
  if (!Array.isArray(raw)) {
    return cloneDefaultPostStyleProfiles();
  }
  const validTargetSet = new Set<string>(VALID_POST_STYLE_TARGETS);
  const seenIds = new Set<string>();
  const out: PostStyleProfile[] = [];

  for (let i = 0; i < raw.length && out.length < MAX_POST_STYLE_PROFILES; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Partial<PostStyleProfile>;
    let id = typeof obj.id === "string" ? obj.id.trim().slice(0, 64) : "";
    if (!id || seenIds.has(id)) {
      id = `style_${i + 1}_${Math.random().toString(36).slice(2, 8)}`;
    }
    seenIds.add(id);

    const name =
      typeof obj.name === "string" && obj.name.trim()
        ? obj.name.trim().slice(0, 80)
        : `未命名風格 ${out.length + 1}`;
    const format = typeof obj.format === "string" ? obj.format.slice(0, 3000) : "";
    const sample = typeof obj.sample === "string" ? obj.sample.slice(0, 4000) : "";
    const applicableTypes: PostStyleTargetType[] = [];
    const seenTypes = new Set<string>();
    if (Array.isArray(obj.applicableTypes)) {
      for (const t of obj.applicableTypes) {
        const key = String(t ?? "").trim();
        if (validTargetSet.has(key) && !seenTypes.has(key)) {
          seenTypes.add(key);
          applicableTypes.push(key as PostStyleTargetType);
        }
      }
    }
    const rules = Array.isArray(obj.rules)
      ? obj.rules
          .map((r) => String(r ?? "").trim().slice(0, 300))
          .filter(Boolean)
          .slice(0, MAX_STYLE_RULES_PER_SECTION)
      : [];

    out.push({ id, name, format, sample, applicableTypes, rules });
  }

  return out;
}

/**
 * Infers the best post style target type for a Feed or Manual post based on channel & source metadata.
 */
export function inferFeedStyleTargetType(params: {
  isEvent?: boolean;
  isManual?: boolean;
  channelName?: string | null;
  channelSlug?: string | null;
  sourceCategory?: string | null;
}): PostStyleTargetType {
  if (params.isEvent) return "event";

  const slug = (params.channelSlug ?? "").toLowerCase();
  const chName = (params.channelName ?? "").trim();
  const srcCat = (params.sourceCategory ?? "").trim();

  if (
    slug === "food" ||
    /飲食|美食|餐廳|咖啡/.test(chName) ||
    srcCat === "餐飲"
  ) {
    return "feed_food";
  }

  if (slug === "events" || /活動/.test(chName)) {
    return "event";
  }

  if (params.isManual) {
    return "manual";
  }

  if (
    ["shopping", "lifestyle", "gaming", "entertainment", "travel"].includes(slug) ||
    /購物|優惠|生活|遊戲|影視|娛樂|旅遊/.test(chName) ||
    ["購物", "旅遊", "影視", "遊戲"].includes(srcCat)
  ) {
    return "feed_casual";
  }

  return "feed_general";
}

/**
 * Resolves the active PostStyleProfile by explicit ID first, then by targetType (with graceful fallbacks).
 */
export function resolvePostStyleProfile(
  profiles: readonly PostStyleProfile[],
  targetType: PostStyleTargetType,
  explicitStyleId?: string | null
): PostStyleProfile | null {
  const cleanId = explicitStyleId?.trim();
  if (cleanId) {
    const exact = profiles.find((p) => p.id === cleanId);
    if (exact) return exact;
  }

  const direct = profiles.find((p) => p.applicableTypes.includes(targetType));
  if (direct) return direct;

  // Sensible fallback chain for feed / manual variants
  if (targetType === "manual" || targetType === "feed_casual" || targetType === "feed_food") {
    const general = profiles.find((p) => p.applicableTypes.includes("feed_general"));
    if (general) return general;
  }
  if (targetType === "walmart") {
    const amazon = profiles.find((p) => p.applicableTypes.includes("amazon"));
    if (amazon) return amazon;
  }
  if (targetType === "amazon") {
    const walmart = profiles.find((p) => p.applicableTypes.includes("walmart"));
    if (walmart) return walmart;
  }

  return null;
}

export function getPostStyleTargetLabel(type: PostStyleTargetType, short = false): string {
  const opt = POST_STYLE_TARGET_OPTIONS.find((o) => o.value === type);
  if (!opt) return type;
  return short ? opt.shortLabel : opt.label;
}
