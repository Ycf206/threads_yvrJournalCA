import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  Calendar,
  Eye,
  Heart,
  Loader2,
  MessageCircle,
  RefreshCw,
  Repeat2,
  TrendingUp,
  Users,
} from "lucide-react";
import type { AnalyticsSummary } from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime } from "../utils";

function getVancouverDateOffset(daysBack: number): string {
  const todayStr = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Vancouver",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [y, m, d] = todayStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - daysBack, 12, 0, 0)).toISOString().slice(0, 10);
}

interface AnalyticsTabProps {
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function AnalyticsTab({ notify }: AnalyticsTabProps) {
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncWarnings, setSyncWarnings] = useState<string[]>([]);

  // Custom date range (default: last 30 days)
  const [fromDate, setFromDate] = useState<string>(() => getVancouverDateOffset(29));
  const [toDate, setToDate] = useState<string>(() => getVancouverDateOffset(0));
  const [activePreset, setActivePreset] = useState<number | null>(30);

  // Daily views line chart hover state
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const fetchSeqRef = useRef(0);

  const loadAnalytics = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    setLoadingAnalytics(true);
    try {
      const res = await api.getAnalytics({ from: fromDate, to: toDate });
      if (seq !== fetchSeqRef.current) return;
      setAnalytics(res);
      setSyncWarnings(res.errors ?? []);
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      notify("error", err instanceof Error ? err.message : "載入帳號數據失敗");
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoadingAnalytics(false);
      }
    }
  }, [fromDate, toDate, notify]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  function applyPresetDays(days: number) {
    setActivePreset(days);
    setHoveredIdx(null);
    setFromDate(getVancouverDateOffset(days - 1));
    setToDate(getVancouverDateOffset(0));
  }

  async function handleSyncAnalytics() {
    setSyncing(true);
    setSyncWarnings([]);
    try {
      const res = await api.syncAnalytics({ from: fromDate, to: toDate });
      if (res.cooldown) {
        notify(
          "info",
          `剛剛已同步，請於 ${res.cooldownRemainingSeconds ?? 10} 秒後再試`
        );
        return;
      }
      if (res.errors.length > 0) {
        setSyncWarnings(res.errors);
        notify("info", `同步完成（更新 ${res.syncedPosts} 篇帖文數據），但有 API 提醒`);
      } else {
        notify("success", `已同步最新帳號數據與 ${res.syncedPosts} 篇帖文統計`);
      }
      // Reads directly from the freshly populated D1 cache (0 extra Threads API calls)
      await loadAnalytics();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "同步 Threads 帳號數據失敗");
    } finally {
      setSyncing(false);
    }
  }

  const acct = analytics?.account;
  const todayStr = getVancouverDateOffset(0);
  const snapshots = (analytics?.snapshots ?? []).filter((s) => s.snapshot_date < todayStr);
  const byChannel = analytics?.byChannel ?? [];
  const maxChannelViews = Math.max(
    1,
    ...byChannel.map((c) => c.views || c.post_count)
  );

  return (
    <div className="space-y-4 sm:space-y-5">
      <div className="rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 shadow-xs space-y-4">
        {/* Top Row: Title + Date Range Controls + Sync Button */}
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="rounded-xl bg-indigo-50 p-2 text-indigo-600 shrink-0">
                <BarChart3 className="h-4 w-4" />
              </div>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
                <h2 className="text-sm sm:text-base font-semibold text-slate-900">
                  Threads 帳號數據分析
                </h2>
                {acct?.syncedAt && (
                  <span className="text-[11px] text-slate-400 whitespace-nowrap">
                    {analytics?.range.fromCache ? "快取於" : "更新於"}{" "}
                    {formatVancouverTime(acct.syncedAt)}
                  </span>
                )}
              </div>
            </div>

            {/* Mobile Sync Button aligned with title */}
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncAnalytics()}
              title="手動同步最新帳號與帖文數據"
              aria-label="同步 Threads 數據"
              className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
            </button>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            {/* Quick Range Presets */}
            <div className="grid grid-cols-4 sm:inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
              {[
                { days: 7, label: "7 天" },
                { days: 14, label: "14 天" },
                { days: 30, label: "30 天" },
                { days: 365, label: "1 年" },
              ].map((preset) => (
                <button
                  key={preset.days}
                  type="button"
                  onClick={() => applyPresetDays(preset.days)}
                  className={`rounded-lg px-2 py-1.5 sm:py-1 text-center font-medium transition ${
                    activePreset === preset.days
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {/* Custom Date Range Inputs */}
            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] sm:inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 sm:px-2 py-1.5 sm:py-1 text-xs">
              <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <input
                type="date"
                aria-label="起始日期"
                value={fromDate}
                max={toDate}
                onChange={(e) => {
                  if (e.target.value) {
                    setActivePreset(null);
                    setFromDate(e.target.value);
                  }
                }}
                className="w-full min-w-0 bg-transparent text-[11px] text-slate-700 focus:outline-none"
              />
              <span className="text-center text-slate-400">–</span>
              <input
                type="date"
                aria-label="結束日期"
                value={toDate}
                min={fromDate}
                max={getVancouverDateOffset(0)}
                onChange={(e) => {
                  if (e.target.value) {
                    setActivePreset(null);
                    setToDate(e.target.value);
                  }
                }}
                className="w-full min-w-0 bg-transparent text-[11px] text-slate-700 focus:outline-none"
              />
            </div>

            {/* Desktop Sync Icon Button */}
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncAnalytics()}
              title="手動同步最新帳號與帖文數據"
              aria-label="同步 Threads 數據"
              className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Sync warnings */}
        {syncWarnings.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
            <p className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
              Threads Insights API 提醒：
            </p>
            {syncWarnings.slice(0, 3).map((w, i) => (
              <p key={i} className="text-[11px] text-amber-800 break-words">
                • {w}
              </p>
            ))}
          </div>
        )}

        {/* Account-Level Insights KPIs for Selected Date Range */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
            <span className="font-semibold text-slate-700">
              帳號數據（{fromDate} 至 {toDate} · {analytics?.range.days ?? 30} 天）
              {loadingAnalytics && (
                <Loader2 className="ml-1.5 inline h-3 w-3 animate-spin text-slate-400" />
              )}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            <KpiCard
              icon={<Users className="h-4 w-4 text-amber-600" />}
              label="追蹤人數"
              value={(acct?.followersCount ?? 0).toLocaleString()}
            />
            <KpiCard
              icon={<Eye className="h-4 w-4 text-indigo-600" />}
              label="區間瀏覽量"
              value={(acct?.views ?? 0).toLocaleString()}
            />
            <KpiCard
              icon={<Heart className="h-4 w-4 text-rose-500" />}
              label="區間讚好"
              value={(acct?.likes ?? 0).toLocaleString()}
            />
            <KpiCard
              icon={<MessageCircle className="h-4 w-4 text-sky-600" />}
              label="區間回覆"
              value={(acct?.replies ?? 0).toLocaleString()}
            />
            <KpiCard
              icon={<Repeat2 className="h-4 w-4 text-violet-600" />}
              label="轉發與引用"
              value={((acct?.reposts ?? 0) + (acct?.quotes ?? 0)).toLocaleString()}
            />
            <KpiCard
              icon={<TrendingUp className="h-4 w-4 text-emerald-600" />}
              label="互動率"
              value={`${acct?.engagementRate ?? 0}%`}
            />
          </div>
        </div>

        {/* Channel Breakdown (Left, 4 cols) + Daily Views Line Chart (Right, 8 cols) */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* Channel Breakdown (Left) */}
          <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 lg:col-span-4">
            <h3 className="text-xs font-semibold text-slate-700">各分台表現</h3>
            {byChannel.length === 0 ? (
              <p className="mt-3 text-xs text-slate-400">尚未有已分類帖文數據</p>
            ) : (
              <div className="mt-2.5 space-y-2.5">
                {byChannel.map((row) => {
                  const metric = row.views > 0 ? row.views : row.post_count;
                  const widthPct = Math.max(6, Math.round((metric / maxChannelViews) * 100));
                  return (
                    <div key={row.channel_id ?? "none"} className="space-y-1">
                      <div className="flex items-center justify-between text-xs gap-2">
                        <span className="truncate font-medium text-slate-800">
                          {row.channel_name}
                          <span className="ml-1 text-[11px] text-slate-400">
                            ({row.post_count})
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-slate-600">
                          👁 {row.views.toLocaleString()} · ❤️ {row.likes}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${widthPct}%`, backgroundColor: row.channel_color }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Daily Views Line Chart (Right) */}
          <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 lg:col-span-8 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-700">每日瀏覽量趨勢（折線圖）</h3>
              {snapshots.length > 0 && (
                <span className="font-mono text-[11px] text-slate-500">
                  日均{" "}
                  {Math.round(
                    snapshots.reduce((sum, s) => sum + s.views, 0) / snapshots.length
                  ).toLocaleString()}{" "}
                  次
                </span>
              )}
            </div>

            {snapshots.length === 0 ? (
              <div className="flex h-44 items-center justify-center text-xs text-slate-400">
                點擊右上角同步按鈕以載入每日瀏覽量趨勢
              </div>
            ) : (
              <ViewsLineChart
                snapshots={snapshots}
                hoveredIdx={hoveredIdx}
                onHoverIdx={setHoveredIdx}
              />
            )}
          </div>
        </div>

        {/* Best Posting Hours (America/Vancouver timezone) */}
        <BestPostingHoursCard byHour={analytics?.byHour ?? []} />
      </div>
    </div>
  );
}

function BestPostingHoursCard({
  byHour,
}: {
  byHour: NonNullable<AnalyticsSummary["byHour"]>;
}) {
  const [selectedHour, setSelectedHour] = useState<number | null>(null);
  const activeHours = byHour.filter((h) => h.post_count > 0);
  if (activeHours.length === 0) return null;

  const maxAvgViews = Math.max(1, ...byHour.map((h) => h.avg_views));
  const topHours = [...activeHours]
    .sort((a, b) => b.avg_views - a.avg_views || b.engagement_rate - a.engagement_rate)
    .slice(0, 3);
  const topHourSet = new Set(topHours.map((h) => h.hour));
  const inspected =
    (selectedHour !== null ? byHour.find((h) => h.hour === selectedHour) : null) ?? topHours[0];

  return (
    <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-slate-700">
            溫哥華最佳發文時段（24 小時平均瀏覽與互動率）
          </h3>
          <p className="text-[11px] text-slate-500">
            點擊或懸停任一時段長條可查看該小時表現，協助安排排程發佈黃金時段
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
          {topHours.map((h, idx) => (
            <button
              key={h.hour}
              type="button"
              onClick={() => setSelectedHour(h.hour)}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition ${
                inspected?.hour === h.hour
                  ? "border-indigo-500 bg-indigo-600 text-white"
                  : "border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100"
              }`}
            >
              <span>#{idx + 1}</span>
              <span>{String(h.hour).padStart(2, "0")}:00</span>
              <span
                className={`font-mono text-[10px] ${
                  inspected?.hour === h.hour ? "text-indigo-100" : "text-indigo-600"
                }`}
              >
                均 {h.avg_views.toLocaleString()} · {h.engagement_rate}%
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-12 sm:grid-cols-[repeat(24,minmax(0,1fr))] gap-1 items-end pt-1">
        {byHour.map((h) => {
          const heightPct =
            h.post_count > 0 ? Math.max(10, Math.round((h.avg_views / maxAvgViews) * 100)) : 4;
          const isTop = topHourSet.has(h.hour);
          const isSelected = inspected?.hour === h.hour;
          return (
            <button
              key={h.hour}
              type="button"
              onClick={() => setSelectedHour(h.hour)}
              onMouseEnter={() => setSelectedHour(h.hour)}
              title={`${String(h.hour).padStart(2, "0")}:00–${String(h.hour).padStart(2, "0")}:59（溫哥華）\n帖文數：${h.post_count} 則\n平均瀏覽：${h.avg_views.toLocaleString()}\n互動率：${h.engagement_rate}%`}
              aria-label={`${String(h.hour).padStart(2, "0")} 時平均瀏覽 ${h.avg_views}`}
              className="group flex flex-col items-center gap-1 rounded-md py-0.5 focus:outline-none"
            >
              <div className="flex h-24 w-full items-end justify-center">
                <div
                  className={`w-full max-w-[16px] rounded-t-md transition-all ${
                    isSelected
                      ? "bg-slate-900 ring-2 ring-slate-900/20"
                      : h.post_count === 0
                        ? "bg-slate-200/70"
                        : isTop
                          ? "bg-indigo-600 group-hover:bg-indigo-700"
                          : "bg-slate-400/80 group-hover:bg-slate-600"
                  }`}
                  style={{ height: `${heightPct}%` }}
                />
              </div>
              <span
                className={`font-mono text-[9px] leading-none tabular-nums ${
                  isSelected
                    ? "font-bold text-slate-950"
                    : isTop
                      ? "font-bold text-indigo-700"
                      : "text-slate-400"
                }`}
              >
                {String(h.hour).padStart(2, "0")}
              </span>
            </button>
          );
        })}
      </div>

      {inspected && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white px-3 py-2 text-[11px] text-slate-700 tabular-nums">
          <span className="font-semibold text-slate-900">
            溫哥華 {String(inspected.hour).padStart(2, "0")}:00 –{" "}
            {String(inspected.hour).padStart(2, "0")}:59
          </span>
          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
            <span>帖文 {inspected.post_count} 則</span>
            <span>平均瀏覽 {inspected.avg_views.toLocaleString()}</span>
            <span>平均互動 {inspected.avg_engagements}</span>
            <span className="font-semibold text-indigo-700">
              互動率 {inspected.engagement_rate}%
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function ViewsLineChart({
  snapshots,
  hoveredIdx,
  onHoverIdx,
}: {
  snapshots: AnalyticsSummary["snapshots"];
  hoveredIdx: number | null;
  onHoverIdx: (idx: number | null) => void;
}) {
  const width = 640;
  const height = 190;
  const padL = 54;
  const padR = 22;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxViews = Math.max(1, ...snapshots.map((s) => s.views));
  const xAt = (idx: number) =>
    snapshots.length <= 1
      ? padL + plotW / 2
      : padL + (idx / (snapshots.length - 1)) * plotW;

  const yAt = (val: number) =>
    padT + plotH - (Math.min(val, maxViews) / maxViews) * plotH;

  const focusIdx = hoveredIdx !== null && snapshots[hoveredIdx] ? hoveredIdx : snapshots.length - 1;
  const focusSnap = snapshots[focusIdx];
  const labelStep = Math.max(1, Math.ceil(snapshots.length / 6));

  const linePoints = snapshots
    .map((s, idx) => `${xAt(idx).toFixed(1)},${yAt(s.views).toFixed(1)}`)
    .join(" ");

  const areaPoints =
    snapshots.length > 1
      ? `${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} ${linePoints} ${xAt(snapshots.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)}`
      : "";

  return (
    <div className="space-y-2">
      {/* Exact numeric readout bar for hovered / latest day */}
      {focusSnap && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 text-[11px] border border-slate-200/80">
          <div className="flex items-center gap-2.5">
            <span className="font-mono font-semibold text-slate-700">{focusSnap.snapshot_date}</span>
            <span className="inline-flex items-center gap-1 font-mono text-slate-700">
              <span className="h-2 w-2 rounded-full bg-indigo-600" />
              <span className="text-slate-500">瀏覽量</span>
              <strong>{focusSnap.views.toLocaleString()}</strong>
            </span>
          </div>
          <span className="font-mono text-[10px] text-slate-400">
            峰值 {maxViews.toLocaleString()}
          </span>
        </div>
      )}

      <div className="relative w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-44 sm:h-56 w-full select-none"
          onMouseLeave={() => onHoverIdx(null)}
        >
          <defs>
            <linearGradient id="viewsAreaFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#4f46e5" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#4f46e5" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Horizontal gridlines with exact view counts */}
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
            const y = padT + plotH * (1 - ratio);
            const labelText = Math.round(maxViews * ratio).toLocaleString();
            return (
              <g key={ratio}>
                <line
                  x1={padL}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke="#e2e8f0"
                  strokeDasharray="3 3"
                  strokeWidth="1"
                />
                <text
                  x={padL - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="9"
                  fill="#94a3b8"
                  fontFamily="ui-monospace, monospace"
                >
                  {labelText}
                </text>
              </g>
            );
          })}

          {/* Vertical hover guide */}
          {focusSnap && (
            <line
              x1={xAt(focusIdx)}
              y1={padT}
              x2={xAt(focusIdx)}
              y2={padT + plotH}
              stroke="#cbd5e1"
              strokeWidth="1"
            />
          )}

          {/* Subtle area fill + views polyline */}
          {snapshots.length > 1 && (
            <>
              <polygon fill="url(#viewsAreaFill)" points={areaPoints} />
              <polyline
                fill="none"
                stroke="#4f46e5"
                strokeWidth="2.2"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={linePoints}
              />
            </>
          )}

          {/* Data points (hide dense non-focused dots on >45d ranges so 1-year line stays crisp) */}
          {snapshots.map((s, idx) => {
            const cx = xAt(idx);
            const cy = yAt(s.views);
            const isFocus = idx === focusIdx;
            if (!isFocus && snapshots.length > 45) return null;
            return (
              <circle
                key={s.snapshot_date}
                cx={cx}
                cy={cy}
                r={isFocus ? 4 : snapshots.length <= 14 ? 2.5 : 1.7}
                fill={isFocus ? "#4f46e5" : "#ffffff"}
                stroke="#4f46e5"
                strokeWidth="2"
              />
            );
          })}

          {/* X-axis date labels */}
          {snapshots.map((s, idx) => {
            if (idx % labelStep !== 0 && idx !== snapshots.length - 1) return null;
            return (
              <text
                key={s.snapshot_date}
                x={xAt(idx)}
                y={height - 6}
                textAnchor="middle"
                fontSize="9"
                fill="#94a3b8"
                fontFamily="ui-monospace, monospace"
              >
                {snapshots.length > 90 ? s.snapshot_date.slice(2, 7) : s.snapshot_date.slice(5)}
              </text>
            );
          })}

          {/* Interactive hit zones for hover & mobile tap */}
          {snapshots.map((s, idx) => {
            const bandW = snapshots.length <= 1 ? plotW : plotW / snapshots.length;
            const xStart = Math.max(padL, xAt(idx) - bandW / 2);
            return (
              <rect
                key={`hit-${s.snapshot_date}`}
                x={xStart}
                y={padT}
                width={bandW}
                height={plotH}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => onHoverIdx(idx)}
                onClick={() => onHoverIdx(idx)}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function KpiCard({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string | number;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-slate-500">{label}</span>
        {icon}
      </div>
      <p className="mt-1.5 text-lg font-bold tracking-tight text-slate-900">{value}</p>
    </div>
  );
}
