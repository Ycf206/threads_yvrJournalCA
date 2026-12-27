import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api";
import {
  MAX_THREADS_CAROUSEL_IMAGES,
  prepareImageForThreads,
  type ComposerImageItem,
} from "../../imageUpload";

export function cleanupTempUploadKeys(keys: Array<string | null | undefined>): void {
  for (const key of keys) {
    if (!key) continue;
    void api.deleteUploadedImage({ key }).catch(() => undefined);
  }
}

/**
 * Tracks Tailwind `lg` breakpoint (>= 1024px) so mobile "edit" mode can skip mounting
 * hidden preview DOM nodes entirely for smoother typing performance.
 */
export function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return true;
    }
    return window.matchMedia("(min-width: 1024px)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(mq.matches);
    update();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", update);
      return () => mq.removeEventListener("change", update);
    }
    mq.addListener(update);
    return () => mq.removeListener(update);
  }, []);

  return isDesktop;
}

/**
 * Tracks up to `maxVersions` AI-generated or edited content snapshots so users can
 * step backward/forward across Gemini regenerations without losing previous drafts.
 */
export function useContentHistory(initialContent: string, maxVersions = 5) {
  const [versions, setVersions] = useState<string[]>(() =>
    initialContent.trim() ? [initialContent] : []
  );
  const [index, setIndex] = useState<number>(() => (initialContent.trim() ? 0 : -1));

  const recordVersion = useCallback(
    (previousContent: string, nextContent: string) => {
      const cleanNext = nextContent;
      if (!cleanNext.trim()) return;
      setVersions((prev) => {
        const base =
          prev.length === 0 && previousContent.trim()
            ? [previousContent]
            : index >= 0 && index < prev.length - 1
              ? prev.slice(0, index + 1)
              : [...prev];
        if (
          previousContent.trim() &&
          base.length > 0 &&
          base[base.length - 1] !== previousContent
        ) {
          base[base.length - 1] = previousContent;
        }
        if (base[base.length - 1] === cleanNext) {
          setIndex(base.length - 1);
          return base;
        }
        const merged = [...base, cleanNext].slice(-maxVersions);
        setIndex(merged.length - 1);
        return merged;
      });
    },
    [index, maxVersions]
  );

  const stepPrev = useCallback((): string | null => {
    if (index <= 0 || versions.length < 2) return null;
    const nextIdx = index - 1;
    setIndex(nextIdx);
    return versions[nextIdx] ?? null;
  }, [index, versions]);

  const stepNext = useCallback((): string | null => {
    if (index < 0 || index >= versions.length - 1) return null;
    const nextIdx = index + 1;
    setIndex(nextIdx);
    return versions[nextIdx] ?? null;
  }, [index, versions]);

  const resetHistory = useCallback((initial = "") => {
    if (initial.trim()) {
      setVersions([initial]);
      setIndex(0);
    } else {
      setVersions([]);
      setIndex(-1);
    }
  }, []);

  return {
    versionCount: versions.length,
    versionIndex: index,
    canStepPrev: index > 0 && versions.length > 1,
    canStepNext: index >= 0 && index < versions.length - 1,
    recordVersion,
    stepPrev,
    stepNext,
    resetHistory,
  };
}

interface UseComposerMediaOptions {
  initialImageUrl?: string | null;
  initialImageUrls?: string[] | null;
  r2UploadsConfigured: boolean;
  onImagesAdded?: (addedCount: number) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function useComposerMedia({
  initialImageUrl,
  initialImageUrls,
  r2UploadsConfigured,
  onImagesAdded,
  notify,
}: UseComposerMediaOptions) {
  const [images, setImages] = useState<ComposerImageItem[]>(() => {
    const rawList =
      Array.isArray(initialImageUrls) && initialImageUrls.length > 0
        ? initialImageUrls
        : initialImageUrl?.trim()
          ? [initialImageUrl.trim()]
          : [];
    const unique = [...new Set(rawList.map((u) => u.trim()).filter(Boolean))].slice(
      0,
      MAX_THREADS_CAROUSEL_IMAGES
    );
    return unique.map((url) => ({
      id: crypto.randomUUID(),
      url,
      r2Key: null,
      sizeKb: null,
    }));
  });
  const [uploadingCount, setUploadingCount] = useState(0);
  const [failedImageIds, setFailedImageIds] = useState<Record<string, boolean>>({});
  const [imgDimensions, setImgDimensions] = useState<{ w: number; h: number } | null>(null);

  const imagesRef = useRef<ComposerImageItem[]>(images);
  const committedRef = useRef(false);
  imagesRef.current = images;

  useEffect(() => {
    return () => {
      if (committedRef.current) return;
      cleanupTempUploadKeys(imagesRef.current.map((img) => img.r2Key));
    };
  }, []);

  const markCommitted = useCallback(() => {
    committedRef.current = true;
  }, []);

  const handleImageFilesSelected = useCallback(
    async (fileList: FileList | File[] | null | undefined) => {
      if (!fileList || fileList.length === 0) return;
      const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
      if (files.length === 0) {
        notify("error", "請選擇圖片檔案（JPG、PNG、WebP 等）");
        return;
      }
      if (!r2UploadsConfigured) {
        notify("error", "尚未偵測到 R2_PUBLIC_BASE_URL，請確認環境變數已同步部署");
        return;
      }

      const remainingSlots = MAX_THREADS_CAROUSEL_IMAGES - imagesRef.current.length;
      if (remainingSlots <= 0) {
        notify("error", `單則 Threads 帖文最多可附帶 ${MAX_THREADS_CAROUSEL_IMAGES} 張圖片`);
        return;
      }

      const toUpload = files.slice(0, remainingSlots);
      if (files.length > remainingSlots) {
        notify(
          "info",
          `已達 ${MAX_THREADS_CAROUSEL_IMAGES} 張上限，本次僅上傳前 ${toUpload.length} 張`
        );
      }

      setUploadingCount((c) => c + toUpload.length);
      const added: ComposerImageItem[] = [];
      let failedCount = 0;

      for (const file of toUpload) {
        try {
          const { blob, filename } = await prepareImageForThreads(file);
          const uploaded = await api.uploadImage(blob, filename);
          added.push({
            id: crypto.randomUUID(),
            url: uploaded.url,
            r2Key: uploaded.key,
            sizeKb: Math.max(1, Math.round(uploaded.sizeBytes / 1024)),
          });
        } catch (err) {
          failedCount++;
          notify("error", err instanceof Error ? err.message : "部分圖片上傳失敗");
        } finally {
          setUploadingCount((c) => Math.max(0, c - 1));
        }
      }

      if (added.length > 0) {
        setImages((prev) => [...prev, ...added].slice(0, MAX_THREADS_CAROUSEL_IMAGES));
        setImgDimensions(null);
        onImagesAdded?.(added.length);
        const totalKb = added.reduce((s, a) => s + (a.sizeKb ?? 0), 0);
        notify(
          "success",
          added.length === 1
            ? `已新增 1 張圖片至 R2（${totalKb} KB）`
            : `已新增 ${added.length} 張圖片至 R2（共 ${totalKb} KB）${failedCount > 0 ? `，${failedCount} 張失敗` : ""}`
        );
      }
    },
    [notify, onImagesAdded, r2UploadsConfigured]
  );

  const handleAddImageUrl = useCallback(
    (rawUrl: string): boolean => {
      const trimmed = rawUrl.trim();
      if (!trimmed) return false;
      if (!/^https?:\/\//i.test(trimmed)) {
        notify("error", "請輸入有效的 http:// 或 https:// 圖片網址");
        return false;
      }
      if (imagesRef.current.length >= MAX_THREADS_CAROUSEL_IMAGES) {
        notify("error", `單則 Threads 帖文最多可附帶 ${MAX_THREADS_CAROUSEL_IMAGES} 張圖片`);
        return false;
      }
      setImages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), url: trimmed, r2Key: null, sizeKb: null },
      ]);
      setImgDimensions(null);
      onImagesAdded?.(1);
      return true;
    },
    [notify, onImagesAdded]
  );

  const handleRemoveImage = useCallback((id: string) => {
    const target = imagesRef.current.find((img) => img.id === id);
    if (target?.r2Key) {
      cleanupTempUploadKeys([target.r2Key]);
    }
    setImages((prev) => prev.filter((img) => img.id !== id));
    setFailedImageIds((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setImgDimensions(null);
  }, []);

  const handleMoveImage = useCallback((index: number, delta: -1 | 1) => {
    setImages((prev) => {
      const targetIdx = index + delta;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(targetIdx, 0, item);
      return copy;
    });
  }, []);

  const handleClearAllImages = useCallback(() => {
    cleanupTempUploadKeys(imagesRef.current.map((img) => img.r2Key));
    setImages([]);
    setFailedImageIds({});
    setImgDimensions(null);
  }, []);

  const handlePasteImages = useCallback(
    (e: React.ClipboardEvent): boolean => {
      const items = e.clipboardData?.items;
      if (!items) return false;
      const pastedFiles: File[] = [];
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const pastedFile = item.getAsFile();
          if (pastedFile) pastedFiles.push(pastedFile);
        }
      }
      if (pastedFiles.length > 0) {
        e.preventDefault();
        void handleImageFilesSelected(pastedFiles);
        return true;
      }
      return false;
    },
    [handleImageFilesSelected]
  );

  const markImageFailed = useCallback((id: string) => {
    setFailedImageIds((prev) => ({ ...prev, [id]: true }));
  }, []);

  return {
    images,
    setImages,
    imagesRef,
    uploadingCount,
    uploadingImage: uploadingCount > 0,
    failedImageIds,
    imgDimensions,
    setImgDimensions,
    markImageFailed,
    markCommitted,
    handleImageFilesSelected,
    handleAddImageUrl,
    handleRemoveImage,
    handleMoveImage,
    handleClearAllImages,
    handlePasteImages,
  };
}
