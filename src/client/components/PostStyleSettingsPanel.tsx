import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Edit3,
  Globe,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  MAX_POST_STYLE_PROFILES,
  MAX_STYLE_RULES_PER_SECTION,
  POST_STYLE_TARGET_OPTIONS,
  getPostStyleTargetLabel,
  type GlobalPostStyleConfig,
  type PostStyleProfile,
  type PostStyleTargetType,
} from "../../shared/types";
import { api } from "../api";

interface PostStyleSettingsPanelProps {
  initialGlobalStyle: GlobalPostStyleConfig;
  initialProfiles: PostStyleProfile[];
  onStylesSaved: (
    nextGlobal: GlobalPostStyleConfig,
    nextProfiles: PostStyleProfile[]
  ) => void;
  markAutoSave: (state: "idle" | "saving" | "saved") => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function PostStyleSettingsPanel({
  initialGlobalStyle,
  initialProfiles,
  onStylesSaved,
  markAutoSave,
  notify,
}: PostStyleSettingsPanelProps) {
  const [globalStyle, setGlobalStyle] = useState<GlobalPostStyleConfig>(initialGlobalStyle);
  const [profiles, setProfiles] = useState<PostStyleProfile[]>(initialProfiles);
  const [selectedId, setSelectedId] = useState<string>(() => initialProfiles[0]?.id ?? "");

  const debounceRef = useRef<number | null>(null);
  const latestRef = useRef({ globalStyle, profiles });
  latestRef.current = { globalStyle, profiles };
  const dirtyRef = useRef(false);

  useEffect(() => {
    setGlobalStyle(initialGlobalStyle);
  }, [initialGlobalStyle]);

  useEffect(() => {
    setProfiles(initialProfiles);
    setSelectedId((prev) =>
      initialProfiles.some((p) => p.id === prev) ? prev : (initialProfiles[0]?.id ?? "")
    );
  }, [initialProfiles]);

  const persist = useCallback(
    async (nextGlobal: GlobalPostStyleConfig, nextProfiles: PostStyleProfile[]) => {
      dirtyRef.current = false;
      const cleanedGlobal: GlobalPostStyleConfig = {
        tone: nextGlobal.tone.trim().slice(0, 500),
        rules: nextGlobal.rules
          .map((r) => r.trim().slice(0, 300))
          .filter(Boolean)
          .slice(0, MAX_STYLE_RULES_PER_SECTION),
      };
      const cleanedProfiles: PostStyleProfile[] = nextProfiles
        .slice(0, MAX_POST_STYLE_PROFILES)
        .map((p, idx) => ({
          id: p.id,
          name: p.name.trim().slice(0, 80) || `未命名風格 ${idx + 1}`,
          format: p.format.slice(0, 3000),
          sample: p.sample.slice(0, 4000),
          applicableTypes: [...p.applicableTypes],
          rules: p.rules
            .map((r) => r.trim().slice(0, 300))
            .filter(Boolean)
            .slice(0, MAX_STYLE_RULES_PER_SECTION),
        }));

      markAutoSave("saving");
      try {
        await api.updateSettings({
          globalPostStyle: cleanedGlobal,
          postStyleProfiles: cleanedProfiles,
        });
        onStylesSaved(cleanedGlobal, cleanedProfiles);
        markAutoSave("saved");
      } catch (err) {
        markAutoSave("idle");
        notify("error", err instanceof Error ? err.message : "自動儲存帖文風格設定失敗");
      }
    },
    [markAutoSave, notify, onStylesSaved]
  );

  // Flush pending debounced edits when leaving the sub-tab or unmounting
  useEffect(() => {
    return () => {
      if (debounceRef.current) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      if (dirtyRef.current) {
        void persist(latestRef.current.globalStyle, latestRef.current.profiles);
      }
    };
  }, [persist]);

  function scheduleSave(
    nextGlobal: GlobalPostStyleConfig,
    nextProfiles: PostStyleProfile[],
    immediate = false
  ) {
    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    if (immediate) {
      dirtyRef.current = false;
      void persist(nextGlobal, nextProfiles);
      return;
    }
    dirtyRef.current = true;
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      void persist(latestRef.current.globalStyle, latestRef.current.profiles);
    }, 550);
  }

  function flushIfDirty() {
    if (!dirtyRef.current) return;
    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    void persist(latestRef.current.globalStyle, latestRef.current.profiles);
  }

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === selectedId) ?? profiles[0] ?? null,
    [profiles, selectedId]
  );

  // Map each target type to the profile currently claiming it
  const ownerByTarget = useMemo(() => {
    const map = new Map<PostStyleTargetType, PostStyleProfile>();
    for (const p of profiles) {
      for (const t of p.applicableTypes) {
        if (!map.has(t)) map.set(t, p);
      }
    }
    return map;
  }, [profiles]);

  function updateGlobal(patch: Partial<GlobalPostStyleConfig>, immediate = false) {
    const nextGlobal = { ...globalStyle, ...patch };
    setGlobalStyle(nextGlobal);
    scheduleSave(nextGlobal, profiles, immediate);
  }

  function updateActiveProfile(patch: Partial<PostStyleProfile>, immediate = false) {
    if (!activeProfile) return;
    const nextProfiles = profiles.map((p) =>
      p.id === activeProfile.id ? { ...p, ...patch } : p
    );
    setProfiles(nextProfiles);
    scheduleSave(globalStyle, nextProfiles, immediate);
  }

  function handleToggleApplicableType(target: PostStyleTargetType) {
    if (!activeProfile) return;
    const alreadyHas = activeProfile.applicableTypes.includes(target);
    const prevOwner = ownerByTarget.get(target);

    const nextProfiles = profiles.map((p) => {
      if (p.id === activeProfile.id) {
        return {
          ...p,
          applicableTypes: alreadyHas
            ? p.applicableTypes.filter((t) => t !== target)
            : [...p.applicableTypes, target],
        };
      }
      // Keep each target type cleanly mapped to a single active style profile
      if (!alreadyHas && p.applicableTypes.includes(target)) {
        return {
          ...p,
          applicableTypes: p.applicableTypes.filter((t) => t !== target),
        };
      }
      return p;
    });

    setProfiles(nextProfiles);
    scheduleSave(globalStyle, nextProfiles, true);

    if (!alreadyHas && prevOwner && prevOwner.id !== activeProfile.id) {
      notify(
        "info",
        `已將「${getPostStyleTargetLabel(target)}」由「${prevOwner.name}」切換至此風格`
      );
    }
  }

  function handleAddProfile() {
    if (profiles.length >= MAX_POST_STYLE_PROFILES) {
      notify("error", `最多可建立 ${MAX_POST_STYLE_PROFILES} 組帖文風格`);
      return;
    }
    const newProfile: PostStyleProfile = {
      id: `style_${crypto.randomUUID().slice(0, 8)}`,
      name: `自訂風格 ${profiles.length + 1}`,
      format: "【{分台}】{帖文主文}\n\n{連結網址}",
      sample: "",
      applicableTypes: [],
      rules: [],
    };
    const nextProfiles = [...profiles, newProfile];
    setProfiles(nextProfiles);
    setSelectedId(newProfile.id);
    scheduleSave(globalStyle, nextProfiles, true);
  }

  function handleDuplicateProfile(profile: PostStyleProfile) {
    if (profiles.length >= MAX_POST_STYLE_PROFILES) {
      notify("error", `最多可建立 ${MAX_POST_STYLE_PROFILES} 組帖文風格`);
      return;
    }
    const copy: PostStyleProfile = {
      id: `style_${crypto.randomUUID().slice(0, 8)}`,
      name: `${profile.name}（副本）`.slice(0, 80),
      format: profile.format,
      sample: profile.sample,
      applicableTypes: [],
      rules: [...profile.rules],
    };
    const idx = profiles.findIndex((p) => p.id === profile.id);
    const nextProfiles = [...profiles];
    nextProfiles.splice(idx + 1, 0, copy);
    setProfiles(nextProfiles);
    setSelectedId(copy.id);
    scheduleSave(globalStyle, nextProfiles, true);
    notify("success", `已複製風格「${copy.name}」`);
  }

  function handleDeleteProfile(profile: PostStyleProfile) {
    if (profiles.length <= 1) {
      notify("error", "請至少保留一組帖文風格");
      return;
    }
    if (!confirm(`確定刪除風格「${profile.name}」？`)) return;
    const idx = profiles.findIndex((p) => p.id === profile.id);
    const nextProfiles = profiles.filter((p) => p.id !== profile.id);
    const nextSelected =
      nextProfiles[Math.min(idx, nextProfiles.length - 1)]?.id ?? "";
    setProfiles(nextProfiles);
    setSelectedId(nextSelected);
    scheduleSave(globalStyle, nextProfiles, true);
    notify("info", `已刪除風格「${profile.name}」`);
  }

  return (
    <div className="space-y-4">
      {/* Section 1: 整體風格（所有帖文適用） */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="rounded-lg bg-indigo-50 p-1.5 text-indigo-600 shrink-0">
              <Globe className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-semibold text-slate-900">整體風格</h2>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
              全部帖文適用
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
          <div className="min-w-0 space-y-1.5 lg:col-span-4">
            <label className="block text-xs font-semibold text-slate-800">語調風格</label>
            <textarea
              rows={4}
              value={globalStyle.tone}
              onChange={(e) => updateGlobal({ tone: e.target.value }, false)}
              onBlur={flushIfDirty}
              placeholder="例如：中文書面語"
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base sm:text-xs leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="min-w-0 lg:col-span-8">
            <StyleRulesEditor
              label={`整體生成風格清單 (${globalStyle.rules.length})`}
              rules={globalStyle.rules}
              placeholder="新增適用於所有帖文的規則..."
              emptyText="尚未加入整體風格規則"
              maxHeightClass="max-h-44"
              onChange={(nextRules) => updateGlobal({ rules: nextRules }, true)}
            />
          </div>
        </div>
      </section>

      {/* Section 2: 獨立類型帖文風格 */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="rounded-lg bg-amber-50 p-1.5 text-amber-600 shrink-0">
              <Sparkles className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-semibold text-slate-900">
              獨立類型帖文風格 ({profiles.length})
            </h2>
          </div>

          <button
            type="button"
            onClick={handleAddProfile}
            disabled={profiles.length >= MAX_POST_STYLE_PROFILES}
            title="新增帖文風格"
            aria-label="新增帖文風格"
            className="inline-flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 active:scale-95 transition disabled:opacity-40"
          >
            <Plus className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
          </button>
        </div>

        {/* Mobile Profile Selector Pills (< lg) */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:hidden">
          {profiles.map((p) => {
            const active = activeProfile?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  flushIfDirty();
                  setSelectedId(p.id);
                }}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-slate-50/70 text-slate-700 hover:bg-slate-100"
                }`}
              >
                <span>{p.name}</span>
                {p.applicableTypes.length > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.2 text-[10px] font-medium ${
                      active ? "bg-white/20 text-white" : "bg-white text-slate-500"
                    }`}
                  >
                    {p.applicableTypes.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
          {/* Desktop Left Sidebar: Style Profiles List */}
          <div className="hidden lg:block lg:col-span-4 space-y-1.5">
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-slate-50/40 overflow-hidden">
              {profiles.map((p) => {
                const active = activeProfile?.id === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      flushIfDirty();
                      setSelectedId(p.id);
                    }}
                    className={`w-full text-left px-3 py-2.5 transition ${
                      active
                        ? "bg-slate-900 text-white"
                        : "bg-white text-slate-800 hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold">{p.name}</span>
                      <span
                        className={`shrink-0 font-mono text-[10px] ${
                          active ? "text-slate-300" : "text-slate-400"
                        }`}
                      >
                        {p.rules.length} 條規則
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {p.applicableTypes.length > 0 ? (
                        p.applicableTypes.map((t) => (
                          <span
                            key={t}
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                              active
                                ? "bg-white/15 text-white"
                                : "bg-slate-100 text-slate-600"
                            }`}
                          >
                            {getPostStyleTargetLabel(t, true)}
                          </span>
                        ))
                      ) : (
                        <span
                          className={`text-[10px] ${
                            active ? "text-slate-400" : "text-slate-400"
                          }`}
                        >
                          手動選擇
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Editor: Active Style Profile Details */}
          {activeProfile && (
            <div className="min-w-0 lg:col-span-8 space-y-3.5 rounded-xl border border-slate-200 bg-slate-50/40 p-3.5">
              {/* 1. 風格名稱 + Actions */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-800">風格名稱</label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={activeProfile.name}
                    onChange={(e) => updateActiveProfile({ name: e.target.value }, false)}
                    onBlur={flushIfDirty}
                    placeholder="輸入風格名稱..."
                    className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-base sm:text-xs font-semibold text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => handleDuplicateProfile(activeProfile)}
                    disabled={profiles.length >= MAX_POST_STYLE_PROFILES}
                    title="複製此風格"
                    aria-label="複製此風格"
                    className="inline-flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteProfile(activeProfile)}
                    disabled={profiles.length <= 1}
                    title="刪除此風格"
                    aria-label="刪除此風格"
                    className="inline-flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-35"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* 2. 應用帖文類型 */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-800">應用帖文類型</label>
                <div className="flex flex-wrap gap-1.5">
                  {POST_STYLE_TARGET_OPTIONS.map((opt) => {
                    const selected = activeProfile.applicableTypes.includes(opt.value);
                    const owner = ownerByTarget.get(opt.value);
                    const ownedByOther = Boolean(owner && owner.id !== activeProfile.id);
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => handleToggleApplicableType(opt.value)}
                        title={
                          selected
                            ? `取消套用於「${opt.label}」`
                            : ownedByOther
                              ? `目前套用於「${owner?.name}」，點擊切換至此風格`
                              : `套用於「${opt.label}」`
                        }
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition active:scale-[0.98] ${
                          selected
                            ? "border-slate-900 bg-slate-900 text-white shadow-2xs"
                            : ownedByOther
                              ? "border-slate-200 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-800"
                              : "border-slate-300 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50"
                        }`}
                      >
                        {selected && <Check className="h-3 w-3 shrink-0" />}
                        <span>{opt.label}</span>
                        {ownedByOther && (
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 3. 格式 + 4. 樣本 (2-column on tablet/desktop) */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="min-w-0 space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-800">格式</label>
                  <textarea
                    rows={9}
                    value={activeProfile.format}
                    onChange={(e) => updateActiveProfile({ format: e.target.value }, false)}
                    onBlur={flushIfDirty}
                    placeholder="輸入帖文結構與佔位格式..."
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base sm:text-xs leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-800">樣本</label>
                  <textarea
                    rows={9}
                    value={activeProfile.sample}
                    onChange={(e) => updateActiveProfile({ sample: e.target.value }, false)}
                    onBlur={flushIfDirty}
                    placeholder="貼上實際帖文範例..."
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base sm:text-xs leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              {/* 5. 生成風格清單 */}
              <StyleRulesEditor
                key={activeProfile.id}
                label={`生成風格清單 (${activeProfile.rules.length})`}
                rules={activeProfile.rules}
                placeholder="新增此類型的生成風格規則..."
                emptyText="尚未加入風格規則"
                maxHeightClass="max-h-52"
                onChange={(nextRules) => updateActiveProfile({ rules: nextRules }, true)}
              />
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

function StyleRulesEditor({
  label,
  rules,
  placeholder,
  emptyText,
  maxHeightClass = "max-h-60",
  onChange,
}: {
  label: string;
  rules: string[];
  placeholder: string;
  emptyText: string;
  maxHeightClass?: string;
  onChange: (nextRules: string[]) => void;
}) {
  const [newRuleText, setNewRuleText] = useState("");
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [editingRuleText, setEditingRuleText] = useState("");
  const listRef = useRef<HTMLDivElement | null>(null);

  function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const text = newRuleText.trim();
    if (!text) return;
    const nextRules = [...rules, text].slice(0, MAX_STYLE_RULES_PER_SECTION);
    setNewRuleText("");
    onChange(nextRules);
    requestAnimationFrame(() => {
      const el = listRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    });
  }

  function handleSaveEdit(index: number) {
    const text = editingRuleText.trim();
    const nextRules = !text
      ? rules.filter((_, i) => i !== index)
      : rules.map((r, i) => (i === index ? text : r));
    setEditingRuleIdx(null);
    onChange(nextRules);
  }

  function handleDelete(index: number) {
    const nextRules = rules.filter((_, i) => i !== index);
    if (editingRuleIdx === index) {
      setEditingRuleIdx(null);
    } else if (editingRuleIdx !== null && editingRuleIdx > index) {
      setEditingRuleIdx(editingRuleIdx - 1);
    }
    onChange(nextRules);
  }

  return (
    <div className="min-w-0 space-y-2">
      <label className="block text-xs font-semibold text-slate-800">{label}</label>

      <form onSubmit={handleAdd} className="flex items-center gap-1.5">
        <input
          type="text"
          value={newRuleText}
          onChange={(e) => setNewRuleText(e.target.value)}
          placeholder={placeholder}
          className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
        />
        <button
          type="submit"
          disabled={!newRuleText.trim()}
          title="新增規則"
          aria-label="新增規則"
          className="inline-flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </form>

      <div
        ref={listRef}
        className={`${maxHeightClass} divide-y divide-slate-100 overflow-y-auto overflow-x-hidden overscroll-contain rounded-xl border border-slate-200 bg-white`}
      >
        {rules.length === 0 ? (
          <div className="py-5 text-center text-[11px] text-slate-400">{emptyText}</div>
        ) : (
          rules.map((rule, idx) => {
            const isEditing = editingRuleIdx === idx;
            return (
              <div
                key={idx}
                className="flex items-start justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50/70"
              >
                {isEditing ? (
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <input
                      type="text"
                      autoFocus
                      value={editingRuleText}
                      onChange={(e) => setEditingRuleText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleSaveEdit(idx);
                        } else if (e.key === "Escape") {
                          setEditingRuleIdx(null);
                        }
                      }}
                      className="min-w-0 flex-1 rounded-lg border border-slate-400 px-2 py-1 text-base sm:text-xs focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleSaveEdit(idx)}
                      title="確定"
                      aria-label="確定"
                      className="inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-md bg-slate-900 text-white"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingRuleIdx(null)}
                      title="取消"
                      aria-label="取消"
                      className="inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-md border border-slate-300 text-slate-600"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 leading-relaxed text-slate-800 break-words [overflow-wrap:anywhere]">
                      {rule}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingRuleIdx(idx);
                          setEditingRuleText(rule);
                        }}
                        title="編輯規則"
                        aria-label="編輯規則"
                        className="inline-flex h-7 w-7 sm:h-6 sm:w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(idx)}
                        title="刪除規則"
                        aria-label="刪除規則"
                        className="inline-flex h-7 w-7 sm:h-6 sm:w-6 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
