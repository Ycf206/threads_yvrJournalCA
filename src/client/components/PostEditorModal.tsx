import { useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Save,
  Send,
  Sparkles,
  Tag,
  X,
  XCircle,
} from "lucide-react";
import type { Channel, Post, PostStyle } from "../../shared/types";
import { api } from "../api";
import { POST_STATUS_META } from "../utils";

interface PostEditorModalProps {
  post: Post | null; // null = create new manual post
  channels: Channel[];
  styles: PostStyle[];
  username: string | null;
  onClose: () => void;
  onSaved: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function PostEditorModal({
  post,
  channels,
  styles,
  username,
  onClose,
  onSaved,
  notify,
}: PostEditorModalProps) {
  const isNew = !post;
  const isPublished = post?.status === "published";

  const [content, setContent] = useState(post?.content ?? "");
  const [channelId, setChannelId] = useState<string>(post?.channel_id ?? channels[0]?.id ?? "");
  const [styleId, setStyleId] = useState<string>(post?.style_id ?? styles[0]?.id ?? "");
  const [topicTag, setTopicTag] = useState(post?.topic_tag ?? "");
  const [mediaType, setMediaType] = useState<"TEXT" | "IMAGE">(post?.media_type ?? "TEXT");
  const [imageUrl, setImageUrl] = useState(post?.image_url ?? "");
  const [customInstruction, setCustomInstruction] = useState("");
  const [approvalNote, setApprovalNote] = useState(post?.approval_note ?? "");

  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const charCount = content.length;
  const isOverLimit = charCount > 500;
  const selectedChannel = channels.find((c) => c.id === channelId);

  async function handleSave(targetStatus: "draft" | "pending_approval"): Promise<Post | null> {
    if (!content.trim()) {
      notify("error", "請輸入帖文內容");
      return null;
    }
    if (isOverLimit) {
      notify("error", "Threads 帖文長度不可超過 500 字元");
      return null;
    }

    setSaving(true);
    try {
      const payload = {
        content,
        channel_id: channelId || null,
        style_id: styleId || null,
        media_type: mediaType === "IMAGE" && imageUrl.trim() ? "IMAGE" : "TEXT",
        image_url: mediaType === "IMAGE" ? imageUrl.trim() || null : null,
        topic_tag: topicTag.trim() || null,
        status: targetStatus,
      };
      const res = isNew
        ? await api.createPost(payload)
        : await api.updatePost(post.id, payload);
      notify(
        "success",
        targetStatus === "pending_approval" ? "已儲存並提交發佈審批" : "已儲存草稿"
      );
      onSaved();
      return res.post;
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "儲存失敗");
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handleApproveAndPublish(publishNow: boolean) {
    setPublishing(true);
    try {
      const saved = await handleSave("pending_approval");
      const targetId = saved?.id ?? post?.id;
      if (!targetId) return;

      const res = await api.approvePost(targetId, {
        publishNow,
        note: approvalNote,
      });

      if (publishNow) {
        notify("success", "已審批並成功發佈至 Threads！");
      } else {
        notify("success", "已通過審批（標記為已審批）");
      }
      onSaved();
      if (res.ok) onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "審批或發佈失敗");
    } finally {
      setPublishing(false);
    }
  }

  async function handleReject() {
    if (!post) return;
    setSaving(true);
    try {
      await api.rejectPost(post.id, approvalNote || "退回修改");
      notify("info", "已退回此帖文");
      onSaved();
      onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "操作失敗");
    } finally {
      setSaving(false);
    }
  }

  async function handleRegenerate() {
    if (!post?.feed_item_id) return;
    setRegenerating(true);
    try {
      const res = await api.generatePostFromFeed(post.feed_item_id, {
        styleId: styleId || undefined,
        channelId: channelId || null,
        customInstruction: customInstruction.trim() || undefined,
        includeImage: mediaType === "IMAGE",
      });
      setContent(res.post.content);
      if (res.post.topic_tag) setTopicTag(res.post.topic_tag);
      notify("success", `已使用 Gemini (${res.model}) 重新生成帖文！`);
      onSaved();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setRegenerating(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-3 sm:p-6">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl border border-slate-200">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-3">
            <h2 className="text-lg font-semibold text-slate-900">
              {isNew ? "新增 Threads 帖文" : isPublished ? "檢視已發佈帖文" : "編輯與審批帖文"}
            </h2>
            {post && (
              <span
                className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${POST_STATUS_META[post.status].className}`}
              >
                {POST_STATUS_META[post.status].label}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="grid flex-1 grid-cols-1 gap-6 overflow-y-auto p-5 lg:grid-cols-12">
          {/* Left: Editor */}
          <div className="space-y-4 lg:col-span-7">
            {post?.feed_title && (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600">
                <span className="font-medium text-slate-800">來源資訊：</span>
                {post.feed_title}
                {post.source_url && (
                  <a
                    href={post.source_url}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-2 inline-flex items-center gap-1 text-indigo-600 hover:underline"
                  >
                    原文/購買連結 <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">分台選擇</label>
                <select
                  disabled={isPublished}
                  value={channelId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setChannelId(nextId);
                    const ch = channels.find((c) => c.id === nextId);
                    if (ch?.default_topic_tag && !topicTag) {
                      setTopicTag(ch.default_topic_tag);
                    }
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-900 focus:outline-none disabled:bg-slate-100"
                >
                  <option value="">不指定分台</option>
                  {channels.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.icon} {ch.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">帖文風格</label>
                <select
                  disabled={isPublished}
                  value={styleId}
                  onChange={(e) => setStyleId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-900 focus:outline-none disabled:bg-slate-100"
                >
                  {styles.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {post?.feed_item_id && !isPublished && (
              <div className="flex flex-col sm:flex-row gap-2 rounded-xl border border-indigo-100 bg-indigo-50/60 p-3">
                <input
                  type="text"
                  value={customInstruction}
                  onChange={(e) => setCustomInstruction(e.target.value)}
                  placeholder="可選：補充 AI 修改指示（例如：語氣再搞笑一點、強調今日截止）"
                  className="flex-1 rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={regenerating}
                  onClick={handleRegenerate}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {regenerating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  Gemini 重新生成
                </button>
              </div>
            )}

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-medium text-slate-600">帖文正文</label>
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
                disabled={isPublished}
                rows={8}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="輸入或由 Gemini 生成 Threads 帖文內容..."
                className={`w-full rounded-xl border px-3.5 py-2.5 text-sm leading-relaxed focus:outline-none disabled:bg-slate-100 ${
                  isOverLimit
                    ? "border-rose-400 focus:border-rose-600"
                    : "border-slate-300 focus:border-slate-900"
                }`}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-600">
                  <Tag className="h-3.5 w-3.5" /> Threads 主題標籤 (topic_tag)
                </label>
                <input
                  disabled={isPublished}
                  type="text"
                  value={topicTag}
                  onChange={(e) => setTopicTag(e.target.value)}
                  placeholder="例：溫哥華生活（免輸入 #）"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-600">
                  <ImageIcon className="h-3.5 w-3.5" /> 帖文類型
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={isPublished}
                    onClick={() => setMediaType("TEXT")}
                    className={`flex-1 rounded-xl border py-2 text-xs font-medium transition ${
                      mediaType === "TEXT"
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    純文字 (TEXT)
                  </button>
                  <button
                    type="button"
                    disabled={isPublished}
                    onClick={() => setMediaType("IMAGE")}
                    className={`flex-1 rounded-xl border py-2 text-xs font-medium transition ${
                      mediaType === "IMAGE"
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    附圖片 (IMAGE)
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
                  disabled={isPublished}
                  type="url"
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none disabled:bg-slate-100"
                />
              </div>
            )}

            {!isPublished && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  審批備註（可選）
                </label>
                <input
                  type="text"
                  value={approvalNote}
                  onChange={(e) => setApprovalNote(e.target.value)}
                  placeholder="記錄審批意見或修改原因..."
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>
            )}

            {post?.error_message && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                <span className="font-semibold">上次發佈錯誤：</span>
                {post.error_message}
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
                    {selectedChannel.icon} {selectedChannel.name}
                  </span>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-bold text-white">
                    YVR
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold text-slate-900">
                        {username ? `@${username}` : "yvrjournalca"}
                      </span>
                      {topicTag.trim() && (
                        <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">
                          {topicTag.trim()}
                        </span>
                      )}
                      <span className="ml-auto text-xs text-slate-400">剛剛</span>
                    </div>

                    <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">
                      {content || (
                        <span className="text-slate-400">帖文內容將即時顯示於此...</span>
                      )}
                    </p>

                    {mediaType === "IMAGE" && imageUrl.trim() && (
                      <div className="mt-3 overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                        <img
                          src={imageUrl}
                          alt="預覽圖片"
                          className="max-h-56 w-full object-cover"
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display = "none";
                          }}
                        />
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

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="flex items-center gap-2">
            {post && !isPublished && (
              <button
                type="button"
                disabled={saving || publishing}
                onClick={handleReject}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3.5 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50"
              >
                <XCircle className="h-4 w-4" />
                退回
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isPublished ? (
              <>
                <button
                  type="button"
                  disabled={saving || publishing || isOverLimit}
                  onClick={() => handleSave("draft")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" />
                  儲存草稿
                </button>
                <button
                  type="button"
                  disabled={saving || publishing || isOverLimit}
                  onClick={() => handleSave("pending_approval")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  提交審批
                </button>
                <button
                  type="button"
                  disabled={saving || publishing || isOverLimit}
                  onClick={() => handleApproveAndPublish(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {publishing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  審批並發佈至 Threads
                </button>
              </>
            ) : (
              post.threads_permalink && (
                <a
                  href={post.threads_permalink}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  開啟 Threads 原帖 <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
