import type { Post } from "../shared/types";
import { formatVancouverTime } from "./utils";

export type PostExportScope = "all" | "filtered";
export type PostExportSort = "newest" | "oldest" | "views" | "likes" | "engagement";

export const POST_EXPORT_SORT_LABELS: Record<PostExportSort, string> = {
  newest: "最新發佈（由新到舊）",
  oldest: "最舊發佈（由舊到新）",
  views: "瀏覽量高至低",
  likes: "讚好數高至低",
  engagement: "互動數高至低",
};

export interface BuildPostsPdfHtmlOptions {
  username: string;
  posts: Post[];
  scope: PostExportScope;
  sort: PostExportSort;
  filterSummary: string[];
  totalViews: number;
  totalLikes: number;
  totalEngagement: number;
  includeMetrics: boolean;
  includePermalink: boolean;
  includeImages: boolean;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeColor(color: string | null | undefined): string {
  if (!color) return "#4f46e5";
  return /^#[0-9a-fA-F]{3,8}$/.test(color.trim()) ? color.trim() : "#4f46e5";
}

function sanitizeHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

export function buildPostsPdfDocumentHtml(opts: BuildPostsPdfHtmlOptions): string {
  const handle = opts.username.startsWith("@") ? opts.username : `@${opts.username}`;
  const exportedAt = formatVancouverTime(new Date().toISOString());
  const dateStamp = new Date().toISOString().slice(0, 10);
  const docTitle = `${handle.replace(/^@/, "")}_threads_posts_${dateStamp}`;

  const scopeLabel =
    opts.scope === "all"
      ? "全部已發佈帖文"
      : opts.filterSummary.length > 0
        ? `篩選條件：${opts.filterSummary.join(" · ")}`
        : "自訂篩選（全部符合）";

  const cardsHtml = opts.posts
    .map((post, idx) => {
      const ts = formatVancouverTime(post.published_at || post.created_at);
      const channelBadge = post.channel_name
        ? `<span class="badge-channel" style="background:${sanitizeColor(post.channel_color)}">${escapeHtml(post.channel_name)}</span>`
        : "";
      const topicBadge = post.topic_tag
        ? `<span class="badge-topic">${escapeHtml(post.topic_tag)}</span>`
        : "";
      const mediaBadge =
        post.media_type === "IMAGE" ? `<span class="badge-media">附圖片</span>` : "";

      const safeImg = opts.includeImages ? sanitizeHttpUrl(post.image_url) : null;
      const imageHtml = safeImg
        ? `<div class="post-thumb-wrap"><img src="${escapeHtml(safeImg)}" alt="" class="post-thumb" loading="eager" onerror="this.parentElement.style.display='none'" /></div>`
        : "";

      const engagement = (post.likes ?? 0) + (post.replies ?? 0) + (post.reposts ?? 0) + (post.quotes ?? 0);
      const metricsHtml = opts.includeMetrics
        ? `<div class="post-metrics">
            <span>瀏覽 <strong>${(post.views ?? 0).toLocaleString()}</strong></span>
            <span>讚好 <strong>${(post.likes ?? 0).toLocaleString()}</strong></span>
            <span>回覆 <strong>${(post.replies ?? 0).toLocaleString()}</strong></span>
            <span>轉發／引用 <strong>${((post.reposts ?? 0) + (post.quotes ?? 0)).toLocaleString()}</strong></span>
            <span>總互動 <strong>${engagement.toLocaleString()}</strong></span>
          </div>`
        : "";

      const safePermalink = opts.includePermalink ? sanitizeHttpUrl(post.threads_permalink) : null;
      const permalinkHtml = safePermalink
        ? `<div class="post-link"><a href="${escapeHtml(safePermalink)}" target="_blank" rel="noreferrer">${escapeHtml(safePermalink)}</a></div>`
        : "";

      return `<article class="post-card">
        <div class="post-head">
          <div class="post-badges">
            <span class="post-num">#${idx + 1}</span>
            ${channelBadge}
            ${topicBadge}
            ${mediaBadge}
          </div>
          <span class="post-date">${escapeHtml(ts)}</span>
        </div>
        <div class="post-body-row">
          <div class="post-content">${escapeHtml(post.content || "")}</div>
          ${imageHtml}
        </div>
        ${metricsHtml}
        ${permalinkHtml}
      </article>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(docTitle)}</title>
  <style>
    @page {
      size: A4;
      margin: 14mm 12mm;
    }
    * {
      box-sizing: border-box;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #f8fafc;
      color: #0f172a;
      font-family: "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", "Heiti TC", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 13px;
      line-height: 1.6;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .toolbar {
      position: sticky;
      top: 0;
      z-index: 20;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 16px;
      background: #0f172a;
      color: #fff;
      box-shadow: 0 2px 10px rgba(15, 23, 42, 0.18);
    }
    .toolbar-info {
      font-size: 12px;
      color: #cbd5e1;
    }
    .toolbar-info strong {
      color: #fff;
    }
    .toolbar-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .btn {
      border: 0;
      border-radius: 8px;
      padding: 7px 14px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-primary {
      background: #4f46e5;
      color: #fff;
    }
    .btn-primary:hover {
      background: #4338ca;
    }
    .btn-ghost {
      background: rgba(255, 255, 255, 0.14);
      color: #fff;
    }
    .btn-ghost:hover {
      background: rgba(255, 255, 255, 0.24);
    }
    .page-wrap {
      max-width: 820px;
      margin: 18px auto 36px;
      padding: 0 14px;
    }
    .cover {
      background: #fff;
      border: 1px solid #e2e8f0;
      border-radius: 14px;
      padding: 18px 20px;
      margin-bottom: 16px;
    }
    .cover-top {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 10px;
      margin-bottom: 12px;
    }
    .cover h1 {
      margin: 0;
      font-size: 19px;
      font-weight: 800;
      letter-spacing: -0.02em;
      color: #0f172a;
    }
    .cover-time {
      font-size: 11px;
      color: #64748b;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .cover-meta {
      font-size: 12px;
      color: #334155;
      margin-bottom: 12px;
      line-height: 1.7;
    }
    .cover-meta span.label {
      color: #64748b;
      margin-right: 4px;
    }
    .stats-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    .stat-box {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 8px 10px;
    }
    .stat-label {
      font-size: 10px;
      color: #64748b;
      margin-bottom: 2px;
    }
    .stat-value {
      font-size: 15px;
      font-weight: 700;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: #0f172a;
    }
    .post-card {
      background: #fff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 12px 14px;
      margin-bottom: 10px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .post-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 8px;
    }
    .post-badges {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 5px;
    }
    .post-num {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      font-weight: 700;
      color: #475569;
      background: #f1f5f9;
      padding: 1px 6px;
      border-radius: 6px;
    }
    .badge-channel {
      color: #fff;
      font-size: 10px;
      font-weight: 600;
      padding: 1px 7px;
      border-radius: 999px;
    }
    .badge-topic {
      background: #eef2ff;
      color: #4338ca;
      font-size: 10px;
      font-weight: 500;
      padding: 1px 6px;
      border-radius: 6px;
    }
    .badge-media {
      background: #ecfdf5;
      color: #047857;
      font-size: 10px;
      font-weight: 500;
      padding: 1px 6px;
      border-radius: 6px;
    }
    .post-date {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      color: #64748b;
    }
    .post-body-row {
      display: flex;
      align-items: flex-start;
      gap: 12px;
    }
    .post-content {
      flex: 1;
      min-width: 0;
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 13px;
      line-height: 1.65;
      color: #1e293b;
    }
    .post-thumb-wrap {
      flex-shrink: 0;
      width: 78px;
      height: 78px;
      border-radius: 8px;
      overflow: hidden;
      border: 1px solid #e2e8f0;
      background: #f8fafc;
    }
    .post-thumb {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .post-metrics {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      margin-top: 8px;
      padding-top: 7px;
      border-top: 1px solid #f1f5f9;
      font-size: 11px;
      color: #64748b;
    }
    .post-metrics strong {
      color: #0f172a;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .post-link {
      margin-top: 5px;
      font-size: 10px;
      word-break: break-all;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .post-link a {
      color: #0284c7;
      text-decoration: none;
    }
    @media (max-width: 600px) {
      .stats-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    @media print {
      html, body {
        background: #fff;
      }
      .no-print {
        display: none !important;
      }
      .page-wrap {
        max-width: none;
        margin: 0;
        padding: 0;
      }
      .cover, .post-card {
        box-shadow: none;
      }
    }
  </style>
</head>
<body>
  <div class="toolbar no-print">
    <div class="toolbar-info">
      <strong>${escapeHtml(handle)}</strong> · 共 ${opts.posts.length.toLocaleString()} 篇帖文已排版完成（請在列印視窗選擇「儲存為 PDF」）
    </div>
    <div class="toolbar-actions">
      <button type="button" class="btn btn-primary" onclick="window.print()">儲存為單一 PDF</button>
      <button type="button" class="btn btn-ghost" onclick="window.close()">關閉</button>
    </div>
  </div>
  <main class="page-wrap">
    <header class="cover">
      <div class="cover-top">
        <h1>${escapeHtml(handle)} Threads 帖文彙整</h1>
        <span class="cover-time">匯出時間（溫哥華）：${escapeHtml(exportedAt)}</span>
      </div>
      <div class="cover-meta">
        <div><span class="label">匯出範圍：</span>${escapeHtml(scopeLabel)}</div>
        <div><span class="label">排序方式：</span>${escapeHtml(POST_EXPORT_SORT_LABELS[opts.sort])}</div>
      </div>
      <div class="stats-grid">
        <div class="stat-box">
          <div class="stat-label">總帖文數</div>
          <div class="stat-value">${opts.posts.length.toLocaleString()}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">累計瀏覽量</div>
          <div class="stat-value">${opts.totalViews.toLocaleString()}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">累計讚好數</div>
          <div class="stat-value">${opts.totalLikes.toLocaleString()}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">累計總互動</div>
          <div class="stat-value">${opts.totalEngagement.toLocaleString()}</div>
        </div>
      </div>
    </header>
    <section>${cardsHtml}</section>
  </main>
</body>
</html>`;
}

export function openExportLoadingWindow(): Window | null {
  try {
    const win = window.open("", "_blank");
    if (!win) return null;
    win.document.open();
    win.document.write(`<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>正在準備 PDF 匯出...</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #f8fafc;
      color: #334155;
      font-family: "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", -apple-system, sans-serif;
      font-size: 14px;
    }
    .box {
      background: #fff;
      border: 1px solid #e2e8f0;
      border-radius: 14px;
      padding: 20px 28px;
      box-shadow: 0 8px 30px rgba(15, 23, 42, 0.08);
      text-align: center;
    }
  </style>
</head>
<body>
  <div class="box">正在同步與整理 Threads 帖文並排版 PDF，請稍候...</div>
</body>
</html>`);
    win.document.close();
    return win;
  } catch {
    return null;
  }
}

export function deliverPdfPrintDocument(html: string, preopenedWindow: Window | null): void {
  if (preopenedWindow && !preopenedWindow.closed) {
    preopenedWindow.document.open();
    preopenedWindow.document.write(html);
    preopenedWindow.document.close();
    preopenedWindow.focus();
    window.setTimeout(() => {
      if (!preopenedWindow.closed) {
        preopenedWindow.print();
      }
    }, 350);
    return;
  }

  // Fallback for strict popup blockers: print via hidden iframe
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    document.body.removeChild(iframe);
    throw new Error("瀏覽器封鎖了列印視窗，請允許彈出視窗後再試");
  }

  doc.open();
  doc.write(html);
  doc.close();

  const cleanup = () => {
    window.setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1000);
  };

  window.setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      cleanup();
    }
  }, 400);
}
