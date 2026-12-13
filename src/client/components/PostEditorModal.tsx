import { useState } from "react";
import {
  AlertTriangle,
  ExternalLink,
  Image as ImageIcon,
  Link2,
  Loader2,
  Send,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import {
  DEFAULT_TOPIC_TAG,
  POST_TONE_OPTIONS,
  type Channel,
  type PostComposeDraft,
  type PostTone,
} from "../../shared/types";
import { api } from "../api";
import { buildPreviewContent } from "../utils";

interface PostEditorModalProps {
  draft: PostComposeDraft | null; // null = compose manual new Threads post
  channels: Channel[];
  defaultTone: PostTone;
  username: string | null;
  onClose: () => void;
  onPublished: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function PostEditorModal({
  draft,
  channels,
  defaultTone,
  username,
  onClose,
  onPublished,
  notify,
}: PostEditorModalProps) {
  const [content, setContent] = useState(draft?.content ?? "");
  const [channelId, setChannelId] = useState<string>(draft?.channel_id ?? channels[0]?.id ?? "");
  const [tone, setTone] = useState<PostTone>(draft?.tone ?? defaultTone);
  const [topicTag, setTopicTag] = useState(draft?.topic_tag || DEFAULT_TOPIC_TAG);
  const [mediaType, setMediaType] = useState<"TEXT" | "IMAGE">(draft?.media_type ?? "TEXT");
  const [imageUrl, setImageUrl] = useState(draft?.image_url ?? "");
  const [sourceUrl] = useState(draft?.source_url ?? "");
  const [includeSourceUrl, setIncludeSourceUrl] = useState<boolean>(
    draft?.include_source_url ?? false
  );
  const [customInstruction, setCustomInstruction] = useState("");
  const [pastPostsUsed, setPastPostsUsed] = useState(draft?.pastPostsUsed ?? 0);
  const [imgDimensions, setImgDimensions] = useState<{ w: number; h: number } | null>(null);

  const [regenerating, setRegenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const selectedChannel = channels.find((c) => c.id === channelId) ?? null;

  // Live preview automatically prepends 【XX台】 and optionally appends source URL at the end
  const finalPreviewText = buildPreviewContent({
    body: content,
    channelName: selectedChannel?.name ?? null,
    includeSourceUrl,
    sourceUrl: sourceUrl || null,
  });

  const charCount = finalPreviewText.length;
  const isOverLimit = charCount > 500;

  async function handleRegenerate() {
    if (!draft?.feed_item_id) return;
    setRegenerating(true);
    try {
      const res = await api.generatePostFromFeed(draft.feed_item_id, {
        channelId: channelId || null,
        tone,
        includeSourceUrl,
        customInstruction: customInstruction.trim() || undefined,
      });
      setContent(res.draft.content);
      setPastPostsUsed(res.pastPostsUsed);
      notify(
        "success",
        `已以 Gemini 重新生成${res.pastPostsUsed > 0 ? `（參考 ${res.pastPostsUsed} 篇過往帖文）` : ""}`
      );
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setRegenerating(false);
    }
  }

  async function handlePublish() {
    if (!content.trim()) {
      notify("error", "請輸入帖文內容");
      return;
    }
    if (isOverLimit) {
      notify("error", `最終帖文長度 ${charCount} 字元，不可超過 500 字元`);
      return;
    }

    setPublishing(true);
    try {
      await api.publishDirectPost({
        content,
        channel_id: channelId || null,
        feed_item_id: draft?.feed_item_id ?? null,
        media_type: mediaType === "IMAGE" && imageUrl.trim() ? "IMAGE" : "TEXT",
        image_url: mediaType === "IMAGE" ? imageUrl.trim() || null : null,
        topic_tag: topicTag.trim() || DEFAULT_TOPIC_TAG,
        source_url: sourceUrl || null,
        include_source_url: includeSourceUrl,
      });
      notify("success", "已發佈至 Threads！");
      onPublished();
      onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "發佈至 Threads 失敗");
    } finally {
      setPublishing(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-2 sm:p-6">
      <div className="flex max-h-[95vh] sm:max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-4 sm:px-5 py-3">
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-semibold text-slate-900">
              {draft?.feed_item_id ? "編輯並發佈 Threads 帖文" : "撰寫 Threads 帖文"}
            </h2>
            {pastPostsUsed > 0 && (
              <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                已參考 {pastPostsUsed} 篇過往風格
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            title="關閉"
            aria-label="關閉"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="grid flex-1 grid-cols-1 gap-4 sm:gap-5 overflow-y-auto p-4 sm:p-5 lg:grid-cols-12">
          {/* Left: Editor */}
          <div className="space-y-3.5 lg:col-span-7">
            {draft?.feed_title && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                <span className="truncate font-medium text-slate-800">{draft.feed_title}</span>
                {sourceUrl && (
                  <a
                    href={sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    title="開啟原文連結"
                    className="shrink-0 text-indigo-600 hover:text-indigo-800"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">分台</label>
                <select
                  value={channelId}
                  onChange={(e) => setChannelId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs focus:border-slate-900 focus:outline-none"
                >
                  <option value="">不指定分台</option>
                  {channels.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">語氣</label>
                <select
                  value={tone}
                  onChange={(e) => setTone(e.target.value as PostTone)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs focus:border-slate-900 focus:outline-none"
                >
                  {POST_TONE_OPTIONS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Extra instruction bar for Gemini regeneration */}
            {draft?.feed_item_id && (
              <div className="flex gap-2 rounded-xl border border-indigo-100 bg-indigo-50/60 p-2.5">
                <input
                  type="text"
                  value={customInstruction}
                  onChange={(e) => setCustomInstruction(e.target.value)}
                  placeholder="額外指令（例：更嚴肅客觀、精簡為 3 點、強調地點）"
                  className="min-w-0 flex-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={regenerating}
                  onClick={() => void handleRegenerate()}
                  title="依額外指令重新生成"
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {regenerating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  重新生成
                </button>
              </div>
            )}

            {/* Main Body Textarea */}
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-medium text-slate-600">
                  帖文內容（預覽與發佈時自動於起首加入{" "}
                  {selectedChannel ? `【${selectedChannel.name}】` : "分台前綴"}）
                </label>
                <span
                  className={`text-xs font-mono ${
                    isOverLimit
                      ? "font-semibold text-rose-600"
                      : charCount > 450
                        ? "text-amber-600"
                        : "text-slate-400"
                  }`}
                >
                  {charCount} / 500
                </span>
              </div>
              <textarea
                rows={7}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="輸入或由 Gemini 生成 Threads 帖文內容..."
                className={`w-full rounded-xl border px-3.5 py-2.5 text-sm leading-relaxed focus:outline-none ${
                  isOverLimit
                    ? "border-rose-400 focus:border-rose-600"
                    : "border-slate-300 focus:border-slate-900"
                }`}
              />
            </div>

            {/* Source URL append toggle */}
            {sourceUrl && (
              <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 cursor-pointer select-none min-w-0">
                <input
                  type="checkbox"
                  checked={includeSourceUrl}
                  onChange={(e) => setIncludeSourceUrl(e.target.checked)}
                  className="rounded border-slate-300 text-slate-900 shrink-0"
                />
                <Link2 className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                <span className="font-medium shrink-0">於帖文最後附上原文連結</span>
                <span className="ml-auto hidden sm:inline max-w-[200px] truncate font-mono text-[11px] text-slate-400">
                  {sourceUrl}
                </span>
              </label>
            )}

            {/* Topic Tag & Media Type */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-600">
                  <Tag className="h-3.5 w-3.5" /> Threads 主題標籤
                </label>
                <input
                  type="text"
                  value={topicTag}
                  onChange={(e) => setTopicTag(e.target.value)}
                  placeholder={DEFAULT_TOPIC_TAG}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-600">
                  <ImageIcon className="h-3.5 w-3.5" /> 帖文類型
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setMediaType("TEXT")}
                    className={`flex-1 rounded-xl border py-2 text-xs font-medium transition ${
                      mediaType === "TEXT"
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    純文字
                  </button>
                  <button
                    type="button"
                    onClick={() => setMediaType("IMAGE")}
                    className={`flex-1 rounded-xl border py-2 text-xs font-medium transition ${
                      mediaType === "IMAGE"
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    附圖片
                  </button>
                </div>
              </div>
            </div>

            {mediaType === "IMAGE" && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  公開圖片網址 (HTTPS)
                </label>
                <input
                  type="url"
                  value={imageUrl}
                  onChange={(e) => {
                    setImageUrl(e.target.value);
                    setImgDimensions(null);
                  }}
                  placeholder="https://..."
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-slate-900 focus:outline-none"
                />
              </div>
            )}
          </div>

          {/* Right: Live Threads Preview */}
          <div className="lg:col-span-5">
            <div className="sticky top-0 rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div className="mb-3 flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Threads 即時預覽</span>
                {selectedChannel && (
                  <span
                    className="rounded-full px-2 py-0.5 text-[11px] font-medium text-white"
                    style={{ backgroundColor: selectedChannel.color }}
                  >
                    {selectedChannel.name}
                  </span>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
                    YVR
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-900">
                        {username ? `@${username}` : "yvrjournalca"}
                      </span>
                      {topicTag.trim() && (
                        <span className="truncate rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                          {topicTag.trim()}
                        </span>
                      )}
                      <span className="ml-auto text-[11px] text-slate-400">剛剛</span>
                    </div>

                    <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">
                      {finalPreviewText || (
                        <span className="text-slate-400">帖文內容將即時顯示於此...</span>
                      )}
                    </p>

                    {mediaType === "IMAGE" && imageUrl.trim() && (
                      <div className="mt-3 space-y-1">
                        <div className="flex items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                          <img
                            src={imageUrl}
                            alt="預覽圖片"
                            className="max-h-60 w-auto max-w-full object-contain"
                            onLoad={(e) => {
                              const img = e.currentTarget;
                              setImgDimensions({
                                w: img.naturalWidth,
                                h: img.naturalHeight,
                              });
                            }}
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).style.display = "none";
                              setImgDimensions(null);
                            }}
                          />
                        </div>
                        {imgDimensions && (
                          <div className="flex items-center justify-between text-[10px] text-slate-500">
                            <span className="font-mono">
                              原圖尺寸：{imgDimensions.w} × {imgDimensions.h} px
                            </span>
                            {imgDimensions.w < 600 && (
                              <span className="inline-flex items-center gap-0.5 font-medium text-amber-700">
                                <AlertTriangle className="h-3 w-3" /> 來源縮圖偏小
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="mt-3 flex items-center gap-4 text-xs text-slate-400">
                      <span>♡ 0</span>
                      <span>💬 0</span>
                      <span>🔁 0</span>
                      <span>↗</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions — Direct Publish Only (No Approval Step) */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            取消
          </button>
          <button
            type="button"
            disabled={publishing || isOverLimit || !content.trim()}
            onClick={() => void handlePublish()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {publishing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            發佈至 Threads
          </button>
        </div>
      </div>
    </div>
  );
}
