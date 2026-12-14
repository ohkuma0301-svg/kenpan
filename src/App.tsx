import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileQueueBar } from './components/FileQueueBar';
import { HeaderBar } from './components/HeaderBar';
import { HistoryModal } from './components/HistoryModal';
import { LeftSidebar } from './components/LeftSidebar';
import { PreviewCanvas } from './components/PreviewCanvas';
import { ProfileManagerModal } from './components/ProfileManagerModal';
import { RightInspector, TextUnitMode } from './components/RightInspector';
import { BUILT_IN_PROFILES } from './engine/profiles';
import {
  buildReportFileName,
  generateCsvReport,
  generateJsonReport,
} from './engine/reportGenerator';
import {
  CheckProfile,
  DetectedBarcode,
  DisplayOverlayMode,
  InspectionHistoryEntry,
  InspectionProgress,
  PageSeparationData,
  PlateRole,
  PlateRoleOverrides,
  PreflightError,
  PreflightIssue,
  RenderResolutionDpi,
  RenderedPageImage,
  WhiteDisplayMode,
} from './engine/types';
import {
  clearInspectionHistory,
  createHistoryEntryFromResult,
  deleteInspectionHistoryEntry,
  loadInspectionHistory,
  saveInspectionHistoryEntry,
} from './storage/historyStore';
import {
  deleteCustomProfile,
  loadCustomProfiles,
  loadSavedActiveProfileId,
  saveActiveProfileId,
  saveCustomProfile,
} from './storage/profileStore';
import {
  AUTO_PURGE_TTL_MS,
  FileQueueItem,
  createFileQueueItem,
  findExpiredQueueItemIds,
  purgeQueueItems,
  releaseQueueItemReferences,
} from './storage/sessionQueue';
import { PreflightWorkerClient } from './worker/preflightClient';

const AUTO_PURGE_CHECK_INTERVAL_MS = 60_000;

function toPreflightError(err: unknown, fallbackMessage: string): PreflightError {
  if (err instanceof PreflightError) return err;
  const detail = err instanceof Error ? err.message : String(err);
  return new PreflightError(
    'WORKER_ERROR',
    `${fallbackMessage}${detail ? ` (${detail})` : ''}`,
    'ファイル形式や権限をご確認のうえ、もう一度お試しください。',
  );
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function App() {
  const clientRef = useRef<PreflightWorkerClient | null>(null);
  const queueItemsRef = useRef<FileQueueItem[]>([]);
  const activeQueueIdRef = useRef<string | null>(null);
  const workerLoadedQueueIdRef = useRef<string | null>(null);
  const isQueueProcessingRef = useRef(false);
  /** 即時削除のたびにインクリメントし、旧世代の進行中レスポンスを破棄する */
  const sessionGenRef = useRef(0);
  /** ファイル切替・ページ切替・再検査の競合で古い応答を破棄するための単調増加シーケンス */
  const viewRequestSeqRef = useRef(0);
  /** PDF レポート出力の最新要求シーケンス */
  const exportSeqRef = useRef(0);
  const rootDragCounterRef = useRef(0);

  const [customProfiles, setCustomProfiles] = useState<CheckProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>(
    () => loadSavedActiveProfileId() ?? BUILT_IN_PROFILES[0].id,
  );
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);

  const [historyEntries, setHistoryEntries] = useState<InspectionHistoryEntry[]>([]);
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);

  const [queueItems, setQueueItems] = useState<FileQueueItem[]>([]);
  const [activeQueueId, setActiveQueueId] = useState<string | null>(null);

  const [activePageIndex, setActivePageIndex] = useState(0);
  const [renderedPage, setRenderedPage] = useState<RenderedPageImage | null>(null);
  const [separations, setSeparations] = useState<PageSeparationData | null>(null);
  const [visiblePlateIds, setVisiblePlateIds] = useState<Set<string>>(new Set());
  const [whiteDisplayMode, setWhiteDisplayMode] = useState<WhiteDisplayMode>('normal');
  const [displayMode, setDisplayMode] = useState<DisplayOverlayMode>('normal');
  const [halftonePlateFilter, setHalftonePlateFilter] = useState<string | null>(null);
  const [renderDpi, setRenderDpi] = useState<RenderResolutionDpi>(150);
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [selectedBarcodeId, setSelectedBarcodeId] = useState<string | null>(null);
  const [currentPageOnly, setCurrentPageOnly] = useState(false);
  const [focusRequestSeq, setFocusRequestSeq] = useState(0);
  const [textUnitMode, setTextUnitMode] = useState<TextUnitMode>('pt');
  const [isLoading, setIsLoading] = useState(false);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [progress, setProgress] = useState<InspectionProgress | null>(null);
  const [error, setError] = useState<PreflightError | null>(null);
  const [purgeNotice, setPurgeNotice] = useState<string | null>(null);
  const [isRootDragOver, setIsRootDragOver] = useState(false);

  queueItemsRef.current = queueItems;
  activeQueueIdRef.current = activeQueueId;

  const allProfiles = useMemo(
    () => [...BUILT_IN_PROFILES, ...customProfiles],
    [customProfiles],
  );

  const activeProfile = useMemo(
    () => allProfiles.find((p) => p.id === activeProfileId) ?? BUILT_IN_PROFILES[0],
    [allProfiles, activeProfileId],
  );
  const activeProfileRef = useRef(activeProfile);
  activeProfileRef.current = activeProfile;

  const activeQueueItem = useMemo(
    () => queueItems.find((item) => item.id === activeQueueId) ?? null,
    [queueItems, activeQueueId],
  );

  const documentResult = activeQueueItem?.result ?? null;
  const activeThumbnails = activeQueueItem?.thumbnails ?? [];
  const plateRoleOverrides = activeQueueItem?.plateRoleOverrides ?? {};

  const resetPreviewDisplayState = useCallback(() => {
    setRenderedPage(null);
    setSeparations(null);
    setVisiblePlateIds(new Set());
    setWhiteDisplayMode('normal');
    setDisplayMode('normal');
    setHalftonePlateFilter(null);
    setRenderDpi(150);
    setSelectedIssueId(null);
    setSelectedBarcodeId(null);
    setCurrentPageOnly(false);
    setActivePageIndex(0);
  }, []);

  // Worker 初期化＆タブ終了時の確実なメモリ破棄（bfcache 保存時は終了しない）
  useEffect(() => {
    const client = new PreflightWorkerClient();
    clientRef.current = client;

    const handlePageHide = (event: PageTransitionEvent) => {
      if (event.persisted) return;
      releaseQueueItemReferences(queueItemsRef.current);
      queueItemsRef.current = [];
      workerLoadedQueueIdRef.current = null;
      client.dispose();
    };

    window.addEventListener('pagehide', handlePageHide);

    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      releaseQueueItemReferences(queueItemsRef.current);
      queueItemsRef.current = [];
      workerLoadedQueueIdRef.current = null;
      client.dispose();
      clientRef.current = null;
    };
  }, []);

  // カスタムプロファイルおよび軽量履歴サマリーの初期読み込み
  useEffect(() => {
    void loadCustomProfiles().then((loaded) => {
      setCustomProfiles(loaded);
      const savedId = loadSavedActiveProfileId();
      if (savedId && [...BUILT_IN_PROFILES, ...loaded].some((p) => p.id === savedId)) {
        setActiveProfileId(savedId);
      }
    });
    void loadInspectionHistory().then(setHistoryEntries);
  }, []);

  const handleSelectQueueItem = useCallback(
    async (id: string) => {
      const target = queueItemsRef.current.find((q) => q.id === id);
      if (!target) return;

      const reqSeq = ++viewRequestSeqRef.current;
      const gen = sessionGenRef.current;

      setActiveQueueId(id);
      setSelectedIssueId(null);
      setSelectedBarcodeId(null);
      setCurrentPageOnly(false);
      setActivePageIndex(0);
      setRenderDpi(150);
      setDisplayMode('normal');
      setHalftonePlateFilter(null);
      setWhiteDisplayMode('normal');

      setQueueItems((prev) =>
        prev.map((q) => (q.id === id ? { ...q, lastAccessedAtMs: Date.now() } : q)),
      );

      if (target.status === 'error') {
        setRenderedPage(null);
        setSeparations(null);
        setVisiblePlateIds(new Set());
        setIsLoading(false);
        setProgress(null);
        setError(target.error ?? null);
        return;
      }

      if (target.status === 'inspecting' || target.status === 'queued') {
        setRenderedPage(null);
        setSeparations(null);
        setVisiblePlateIds(new Set());
        setError(null);
        setIsLoading(target.status === 'inspecting');
        setProgress(
          target.status === 'inspecting'
            ? {
                stage: 'analyzing-pages',
                message: `${target.fileName} を解析しています...`,
                percent: 40,
              }
            : null,
        );
        return;
      }

      if (!target.result || !target.file) {
        setRenderedPage(null);
        setSeparations(null);
        setError(null);
        return;
      }

      setError(null);
      setVisiblePlateIds(new Set(target.result.plates.map((p) => p.id)));

      const client = clientRef.current;
      if (!client) return;

      setIsLoading(true);
      try {
        workerLoadedQueueIdRef.current = null;
        const { rendered, separations: sepData } = await client.loadAndRender(
          target.id,
          target.file,
          0,
          target.result.plates,
          (p) => {
            if (viewRequestSeqRef.current === reqSeq && sessionGenRef.current === gen) {
              setProgress(p);
            }
          },
          150,
        );
        if (sessionGenRef.current !== gen) return;
        workerLoadedQueueIdRef.current = target.id;
        if (viewRequestSeqRef.current !== reqSeq || activeQueueIdRef.current !== target.id) {
          return;
        }
        setRenderedPage(rendered);
        setSeparations(sepData);
      } catch (err) {
        workerLoadedQueueIdRef.current = null;
        if (viewRequestSeqRef.current === reqSeq && sessionGenRef.current === gen) {
          setError(toPreflightError(err, 'ファイルの表示切り替え中にエラーが発生しました'));
        }
      } finally {
        if (viewRequestSeqRef.current === reqSeq && sessionGenRef.current === gen) {
          setIsLoading(false);
          setProgress(null);
        }
      }
    },
    [],
  );

  // 24 時間経過したメモリ上データの自動破棄タイマー
  useEffect(() => {
    const timer = window.setInterval(() => {
      const expiredIds = findExpiredQueueItemIds(
        queueItemsRef.current,
        Date.now(),
        AUTO_PURGE_TTL_MS,
      );
      if (expiredIds.length === 0) return;

      const expiredSet = new Set(expiredIds);
      const expiredItems = queueItemsRef.current.filter((item) => expiredSet.has(item.id));
      const remaining = purgeQueueItems(queueItemsRef.current, expiredSet);
      setQueueItems(remaining);
      releaseQueueItemReferences(expiredItems);

      // Worker キャッシュに載っていたのが期限切れファイルなら非アクティブでも確実に解放する
      if (workerLoadedQueueIdRef.current && expiredSet.has(workerLoadedQueueIdRef.current)) {
        workerLoadedQueueIdRef.current = null;
        void clientRef.current?.clearDocument().catch(() => {});
      }

      if (activeQueueIdRef.current && expiredSet.has(activeQueueIdRef.current)) {
        if (remaining.length > 0) {
          void handleSelectQueueItem(remaining[0].id);
        } else {
          setActiveQueueId(null);
          resetPreviewDisplayState();
        }
      }

      setPurgeNotice(
        `機密保護のため、最終操作から 24 時間経過した ${expiredIds.length} 件の元データとプレビュー画像をメモリから自動破棄しました。`,
      );
    }, AUTO_PURGE_CHECK_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [handleSelectQueueItem, resetPreviewDisplayState]);

  // キュー直列自動処理（WASM メモリ保護のため 1 件ずつ順次解析）
  useEffect(() => {
    const nextQueued = queueItems.find((item) => item.status === 'queued' && item.file !== null);
    if (!nextQueued || isQueueProcessingRef.current) return;

    const client = clientRef.current;
    if (!client || !nextQueued.file) return;

    isQueueProcessingRef.current = true;
    const itemId = nextQueued.id;
    const file = nextQueued.file;
    const profileSnapshot = activeProfileRef.current;
    const startedGen = sessionGenRef.current;

    const processOne = async () => {
      setQueueItems((prev) =>
        prev.map((q) => (q.id === itemId ? { ...q, status: 'inspecting', error: undefined } : q)),
      );

      if (activeQueueIdRef.current === itemId) {
        setIsLoading(true);
        setError(null);
        setSelectedIssueId(null);
        setSelectedBarcodeId(null);
        setProgress({
          stage: 'validating',
          message: `${file.name} を読み込んでいます...`,
          percent: 5,
        });
      }

      try {
        // Worker 側の cachedDoc が上書きされる前に ID 同期を一旦解除
        workerLoadedQueueIdRef.current = null;

        const { result, rendered, separations: sepData, thumbnails } =
          await client.inspectAndRender(
            itemId,
            file,
            profileSnapshot.rules,
            (p) => {
              if (sessionGenRef.current === startedGen && activeQueueIdRef.current === itemId) {
                setProgress(p);
              }
            },
            150,
          );

        // 実行中に即時削除が押された場合は結果・履歴・キャッシュをすべて破棄する
        if (sessionGenRef.current !== startedGen) {
          workerLoadedQueueIdRef.current = null;
          await client.clearDocument().catch(() => {});
          return;
        }

        // キューから個別削除済みでないか確認
        if (!queueItemsRef.current.some((q) => q.id === itemId)) {
          workerLoadedQueueIdRef.current = null;
          await client.clearDocument().catch(() => {});
          return;
        }

        workerLoadedQueueIdRef.current = itemId;

        setQueueItems((prev) =>
          prev.map((q) =>
            q.id === itemId
              ? {
                  ...q,
                  status: 'done',
                  result,
                  appliedProfile: profileSnapshot,
                  thumbnails: thumbnails ?? [],
                  error: undefined,
                  lastAccessedAtMs: Date.now(),
                }
              : q,
          ),
        );

        const histEntry = createHistoryEntryFromResult(result, profileSnapshot);
        void saveInspectionHistoryEntry(histEntry).then(() =>
          loadInspectionHistory().then(setHistoryEntries),
        );

        if (activeQueueIdRef.current === itemId) {
          setActivePageIndex(0);
          setRenderedPage(rendered);
          setSeparations(sepData);
          setVisiblePlateIds(new Set(result.plates.map((p) => p.id)));
          setWhiteDisplayMode('normal');
          setDisplayMode('normal');
          setHalftonePlateFilter(null);
          setRenderDpi(150);
          setError(null);
        }
      } catch (err) {
        workerLoadedQueueIdRef.current = null;
        if (sessionGenRef.current !== startedGen) return;

        const pfErr = toPreflightError(err, 'ファイルの読み込み中に予期しないエラーが発生しました');

        setQueueItems((prev) =>
          prev.map((q) => (q.id === itemId ? { ...q, status: 'error', error: pfErr } : q)),
        );

        if (activeQueueIdRef.current === itemId) {
          resetPreviewDisplayState();
          setError(pfErr);
        }
      } finally {
        if (sessionGenRef.current === startedGen && activeQueueIdRef.current === itemId) {
          setIsLoading(false);
          setProgress(null);
        }
        isQueueProcessingRef.current = false;
      }
    };

    void processOne();
  }, [queueItems, resetPreviewDisplayState]);

  const handleSelectFiles = useCallback((files: File[]) => {
    if (files.length === 0) return;
    setPurgeNotice(null);
    const now = Date.now();
    const newItems = files.map((file) => createFileQueueItem(file, now));

    setQueueItems((prev) => [...prev, ...newItems]);
    if (!activeQueueIdRef.current) {
      setActiveQueueId(newItems[0].id);
    }
  }, []);

  const handleRemoveQueueItem = useCallback(
    async (id: string) => {
      const removed = queueItemsRef.current.filter((q) => q.id === id);
      const remaining = purgeQueueItems(queueItemsRef.current, new Set([id]));
      setQueueItems(remaining);
      releaseQueueItemReferences(removed);

      if (workerLoadedQueueIdRef.current === id) {
        workerLoadedQueueIdRef.current = null;
        await clientRef.current?.clearDocument().catch(() => {});
      }

      if (activeQueueIdRef.current === id) {
        if (remaining.length === 0) {
          setActiveQueueId(null);
          resetPreviewDisplayState();
          setError(null);
        } else {
          await handleSelectQueueItem(remaining[0].id);
        }
      }
    },
    [handleSelectQueueItem, resetPreviewDisplayState],
  );

  const handleClearAllData = useCallback(async () => {
    sessionGenRef.current += 1;
    viewRequestSeqRef.current += 1;
    exportSeqRef.current += 1;
    const prevItems = queueItemsRef.current;
    setQueueItems([]);
    setActiveQueueId(null);
    workerLoadedQueueIdRef.current = null;
    resetPreviewDisplayState();
    setError(null);
    setProgress(null);
    setIsLoading(false);
    setIsExportingPdf(false);
    releaseQueueItemReferences(prevItems);

    const client = clientRef.current;
    if (client) {
      await client.clearDocument().catch(() => {});
    }
    setPurgeNotice('元ファイルデータ・キュー・プレビュー画像をメモリから即時削除しました。');
  }, [resetPreviewDisplayState]);

  const runReInspect = useCallback(
    async (
      profile: CheckProfile,
      overrides: PlateRoleOverrides,
      pageIndex: number,
      targetDpi: RenderResolutionDpi = renderDpi,
    ): Promise<boolean> => {
      const client = clientRef.current;
      const currentItem = queueItemsRef.current.find((q) => q.id === activeQueueIdRef.current);
      if (!client || !currentItem || currentItem.status !== 'done' || !currentItem.file) {
        return false;
      }

      const reqSeq = ++viewRequestSeqRef.current;
      const gen = sessionGenRef.current;

      setIsLoading(true);
      setError(null);
      try {
        // Worker 内のドキュメントが別ファイルだった場合は buffer 同梱で 1 パス差し替え（2 重レンダリングなし）
        const fileIfReloadNeeded =
          workerLoadedQueueIdRef.current !== currentItem.id ? currentItem.file : undefined;
        if (fileIfReloadNeeded) {
          workerLoadedQueueIdRef.current = null;
        }

        const { result, rendered, separations: sepData } = await client.reInspect(
          currentItem.id,
          pageIndex,
          profile.rules,
          overrides,
          (p) => {
            if (viewRequestSeqRef.current === reqSeq && sessionGenRef.current === gen) {
              setProgress(p);
            }
          },
          targetDpi,
          fileIfReloadNeeded,
        );

        if (sessionGenRef.current !== gen) return false;
        workerLoadedQueueIdRef.current = currentItem.id;
        if (viewRequestSeqRef.current !== reqSeq || activeQueueIdRef.current !== currentItem.id) {
          return false;
        }

        setQueueItems((prev) =>
          prev.map((q) =>
            q.id === currentItem.id
              ? {
                  ...q,
                  result,
                  appliedProfile: profile,
                  plateRoleOverrides: overrides,
                  lastAccessedAtMs: Date.now(),
                }
              : q,
          ),
        );
        setRenderedPage(rendered);
        setSeparations(sepData);

        setVisiblePlateIds((prev) => {
          if (prev.size === 0) return new Set(result.plates.map((p) => p.id));
          const validIds = new Set(result.plates.map((p) => p.id));
          const next = new Set<string>();
          for (const id of prev) {
            if (validIds.has(id)) next.add(id);
          }
          return next.size === 0 ? validIds : next;
        });
        if (!result.plates.some((p) => p.role === 'white')) {
          setWhiteDisplayMode('normal');
        }
        return true;
      } catch (err) {
        if (viewRequestSeqRef.current === reqSeq && sessionGenRef.current === gen) {
          setError(toPreflightError(err, '再検査中にエラーが発生しました'));
        }
        return false;
      } finally {
        if (viewRequestSeqRef.current === reqSeq && sessionGenRef.current === gen) {
          setIsLoading(false);
          setProgress(null);
        }
      }
    },
    [renderDpi],
  );

  const handleSelectProfile = useCallback(
    (profileId: string) => {
      const target = allProfiles.find((p) => p.id === profileId);
      if (!target) return;
      setActiveProfileId(profileId);
      saveActiveProfileId(profileId);
      setSelectedIssueId(null);
      setSelectedBarcodeId(null);
      if (documentResult) {
        void runReInspect(target, plateRoleOverrides, activePageIndex);
      }
    },
    [allProfiles, documentResult, plateRoleOverrides, activePageIndex, runReInspect],
  );

  const handleSaveCustomProfile = useCallback(
    async (profile: CheckProfile, applyImmediately = false) => {
      await saveCustomProfile(profile);
      setCustomProfiles((prev) => {
        const exists = prev.some((p) => p.id === profile.id);
        return exists ? prev.map((p) => (p.id === profile.id ? profile : p)) : [...prev, profile];
      });
      if (applyImmediately) {
        setActiveProfileId(profile.id);
        saveActiveProfileId(profile.id);
        setSelectedIssueId(null);
        setSelectedBarcodeId(null);
      }
      if (documentResult && (applyImmediately || profile.id === activeProfileId)) {
        void runReInspect(profile, plateRoleOverrides, activePageIndex);
      }
    },
    [documentResult, activeProfileId, plateRoleOverrides, activePageIndex, runReInspect],
  );

  const handleDeleteCustomProfile = useCallback(
    async (profileId: string) => {
      await deleteCustomProfile(profileId);
      setCustomProfiles((prev) => prev.filter((p) => p.id !== profileId));
      if (activeProfileId === profileId) {
        const fallback = BUILT_IN_PROFILES[0];
        setActiveProfileId(fallback.id);
        saveActiveProfileId(fallback.id);
        if (documentResult) {
          void runReInspect(fallback, plateRoleOverrides, activePageIndex);
        }
      }
    },
    [activeProfileId, documentResult, plateRoleOverrides, activePageIndex, runReInspect],
  );

  const handleImportCustomProfiles = useCallback(async (imported: CheckProfile[]) => {
    for (const p of imported) {
      await saveCustomProfile(p);
    }
    setCustomProfiles((prev) => [...prev, ...imported]);
  }, []);

  const changePageInternal = useCallback(
    async (pageIndex: number, resetSelectionAndFilter: boolean) => {
      const client = clientRef.current;
      const currentItem = queueItemsRef.current.find((q) => q.id === activeQueueIdRef.current);
      if (!client || !currentItem || !currentItem.result || !currentItem.file) return;

      const reqSeq = ++viewRequestSeqRef.current;
      const gen = sessionGenRef.current;

      if (resetSelectionAndFilter) {
        setSelectedIssueId(null);
        setSelectedBarcodeId(null);
        if (currentItem.result.pageCount > 1) {
          setCurrentPageOnly(true);
        }
      }

      setIsLoading(true);
      setError(null);
      try {
        // ページ切替時はメモリ保護のため標準 150 DPI へ戻す（300 DPI は表示中ページのみ適用）
        let rendered: RenderedPageImage;
        let sepData: PageSeparationData;
        if (workerLoadedQueueIdRef.current !== currentItem.id) {
          workerLoadedQueueIdRef.current = null;
          const out = await client.loadAndRender(
            currentItem.id,
            currentItem.file,
            pageIndex,
            currentItem.result.plates,
            (p) => {
              if (viewRequestSeqRef.current === reqSeq && sessionGenRef.current === gen) {
                setProgress(p);
              }
            },
            150,
          );
          if (sessionGenRef.current !== gen) return;
          workerLoadedQueueIdRef.current = currentItem.id;
          rendered = out.rendered;
          sepData = out.separations;
        } else {
          const out = await client.renderPage(
            currentItem.id,
            pageIndex,
            currentItem.result.plates,
            (p) => {
              if (viewRequestSeqRef.current === reqSeq && sessionGenRef.current === gen) {
                setProgress(p);
              }
            },
            150,
          );
          rendered = out.rendered;
          sepData = out.separations;
        }

        if (
          sessionGenRef.current !== gen ||
          viewRequestSeqRef.current !== reqSeq ||
          activeQueueIdRef.current !== currentItem.id
        ) {
          return;
        }

        setRenderedPage(rendered);
        setSeparations(sepData);
        setActivePageIndex(pageIndex);
        setRenderDpi(150);
        setQueueItems((prev) =>
          prev.map((q) => (q.id === currentItem.id ? { ...q, lastAccessedAtMs: Date.now() } : q)),
        );
      } catch (err) {
        if (viewRequestSeqRef.current === reqSeq && sessionGenRef.current === gen) {
          setError(toPreflightError(err, 'ページの切り替え中にエラーが発生しました'));
        }
      } finally {
        if (viewRequestSeqRef.current === reqSeq && sessionGenRef.current === gen) {
          setIsLoading(false);
          setProgress(null);
        }
      }
    },
    [],
  );

  const handleChangePageFromSidebar = useCallback(
    (pageIndex: number) => {
      void changePageInternal(pageIndex, true);
    },
    [changePageInternal],
  );

  const handleChangeRenderDpi = useCallback(
    async (nextDpi: RenderResolutionDpi) => {
      if (!documentResult) {
        setRenderDpi(nextDpi);
        return;
      }
      const ok = await runReInspect(activeProfile, plateRoleOverrides, activePageIndex, nextDpi);
      if (ok) {
        setRenderDpi(nextDpi);
      }
    },
    [documentResult, activeProfile, plateRoleOverrides, activePageIndex, runReInspect],
  );

  const handleTogglePlate = useCallback((plateId: string) => {
    setVisiblePlateIds((prev) => {
      const next = new Set(prev);
      if (next.has(plateId)) {
        next.delete(plateId);
      } else {
        next.add(plateId);
      }
      return next;
    });
  }, []);

  const handleSetAllVisible = useCallback(() => {
    if (!documentResult) return;
    setVisiblePlateIds(new Set(documentResult.plates.map((p) => p.id)));
  }, [documentResult]);

  const handleSetArtworkOnly = useCallback(() => {
    if (!documentResult) return;
    setVisiblePlateIds(
      new Set(
        documentResult.plates
          .filter((p) => p.role !== 'dieline' && p.role !== 'varnish')
          .map((p) => p.id),
      ),
    );
  }, [documentResult]);

  const handleChangePlateRole = useCallback(
    (plateId: string, role: PlateRole) => {
      if (!documentResult) return;
      const nextOverrides: PlateRoleOverrides = {
        ...plateRoleOverrides,
        [plateId]: role,
      };
      void runReInspect(activeProfile, nextOverrides, activePageIndex);
    },
    [documentResult, plateRoleOverrides, activeProfile, activePageIndex, runReInspect],
  );

  const handleSelectIssue = useCallback(
    async (issue: PreflightIssue) => {
      setSelectedBarcodeId(null);
      setSelectedIssueId(issue.id);
      const targetIndex = issue.pageNumber - 1;
      if (documentResult && targetIndex !== activePageIndex && targetIndex >= 0) {
        await changePageInternal(targetIndex, false);
      }
      setFocusRequestSeq((seq) => seq + 1);
    },
    [documentResult, activePageIndex, changePageInternal],
  );

  const handleSelectBarcode = useCallback(
    async (barcode: DetectedBarcode) => {
      setSelectedIssueId(null);
      setSelectedBarcodeId(barcode.id);
      const targetIndex = barcode.pageNumber - 1;
      if (documentResult && targetIndex !== activePageIndex && targetIndex >= 0) {
        await changePageInternal(targetIndex, false);
      }
      setFocusRequestSeq((seq) => seq + 1);
    },
    [documentResult, activePageIndex, changePageInternal],
  );

  const handleDeleteHistoryEntry = useCallback(async (id: string) => {
    const ok = await deleteInspectionHistoryEntry(id);
    if (ok) {
      setHistoryEntries((prev) => prev.filter((e) => e.id !== id));
    }
  }, []);

  const handleClearAllHistory = useCallback(async () => {
    const ok = await clearInspectionHistory();
    if (ok) {
      setHistoryEntries([]);
    }
  }, []);

  const handleExportCsv = useCallback(() => {
    if (!documentResult) return;
    const reportProfile = activeQueueItem?.appliedProfile ?? activeProfile;
    const csv = generateCsvReport(documentResult, reportProfile);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    triggerBlobDownload(blob, buildReportFileName(documentResult.fileName, 'csv'));
  }, [documentResult, activeQueueItem, activeProfile]);

  const handleExportJson = useCallback(() => {
    if (!documentResult) return;
    const reportProfile = activeQueueItem?.appliedProfile ?? activeProfile;
    const json = generateJsonReport(documentResult, reportProfile);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    triggerBlobDownload(blob, buildReportFileName(documentResult.fileName, 'json'));
  }, [documentResult, activeQueueItem, activeProfile]);

  const handleExportPdf = useCallback(async () => {
    const client = clientRef.current;
    const currentItem = queueItemsRef.current.find((q) => q.id === activeQueueIdRef.current);
    if (!client || !currentItem || !currentItem.result || !currentItem.file) return;

    // 処理途中のキュー削除・切替・プロファイル変更に影響されないよう開始時にスナップショットする
    const targetItemId = currentItem.id;
    const targetResult = currentItem.result;
    const targetFile = currentItem.file;
    const targetProfile = currentItem.appliedProfile ?? activeProfile;
    const gen = sessionGenRef.current;
    const expSeq = ++exportSeqRef.current;

    setIsExportingPdf(true);
    setError(null);
    setProgress({
      stage: 'rendering',
      message: 'ビジュアル PDF レポートを生成しています...',
      percent: 25,
    });
    try {
      const fileIfReloadNeeded =
        workerLoadedQueueIdRef.current !== targetItemId ? targetFile : undefined;
      const pdfBytes = await client.generatePdfReport(
        targetItemId,
        targetResult,
        targetProfile,
        (p) => {
          if (sessionGenRef.current === gen && exportSeqRef.current === expSeq) {
            setProgress(p);
          }
        },
        fileIfReloadNeeded,
      );
      // 完了前に即時削除または個別削除されていた場合はダウンロードを抑止する
      if (
        sessionGenRef.current !== gen ||
        exportSeqRef.current !== expSeq ||
        !queueItemsRef.current.some((q) => q.id === targetItemId)
      ) {
        return;
      }
      const blob = new Blob([pdfBytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
      triggerBlobDownload(blob, buildReportFileName(targetResult.fileName, 'pdf'));
    } catch (err) {
      if (
        sessionGenRef.current === gen &&
        exportSeqRef.current === expSeq &&
        activeQueueIdRef.current === targetItemId
      ) {
        setError(toPreflightError(err, 'PDF レポートの生成中にエラーが発生しました'));
      }
    } finally {
      if (sessionGenRef.current === gen && exportSeqRef.current === expSeq) {
        setIsExportingPdf(false);
        setProgress(null);
      }
    }
  }, [activeProfile]);

  // 画面全体（ヘッダー・キューバー・サイドバー含む）でのファイル D&D 受け付け
  const handleRootDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    rootDragCounterRef.current += 1;
    setIsRootDragOver(true);
  };

  const handleRootDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
  };

  const handleRootDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    rootDragCounterRef.current = Math.max(0, rootDragCounterRef.current - 1);
    if (rootDragCounterRef.current === 0) {
      setIsRootDragOver(false);
    }
  };

  const handleRootDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    rootDragCounterRef.current = 0;
    setIsRootDragOver(false);
    const files = e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
    if (files.length > 0) {
      handleSelectFiles(files);
    }
  };

  const activePageGeometry = documentResult?.pages[activePageIndex] ?? null;

  const pageIssues = useMemo(() => {
    if (!documentResult) return [];
    const pageNum = activePageIndex + 1;
    return documentResult.issues.filter((i) => i.pageNumber === pageNum);
  }, [documentResult, activePageIndex]);

  const selectedIssue = useMemo(() => {
    if (!documentResult || !selectedIssueId) return null;
    return documentResult.issues.find((i) => i.id === selectedIssueId) ?? null;
  }, [documentResult, selectedIssueId]);

  const selectedBarcode = useMemo(() => {
    if (!documentResult || !selectedBarcodeId) return null;
    return documentResult.barcodes.find((b) => b.id === selectedBarcodeId) ?? null;
  }, [documentResult, selectedBarcodeId]);

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100"
      onDragEnter={handleRootDragEnter}
      onDragOver={handleRootDragOver}
      onDragLeave={handleRootDragLeave}
      onDrop={handleRootDrop}
    >
      <HeaderBar
        document={documentResult}
        profiles={allProfiles}
        activeProfileId={activeProfile.id}
        historyCount={historyEntries.length}
        hasSessionData={queueItems.length > 0}
        isLoading={isLoading}
        isExportingPdf={isExportingPdf}
        textUnitMode={textUnitMode}
        onSelectProfile={handleSelectProfile}
        onOpenProfileManager={() => setIsProfileModalOpen(true)}
        onOpenHistory={() => setIsHistoryModalOpen(true)}
        onToggleTextUnitMode={() => setTextUnitMode((m) => (m === 'pt' ? 'pt-q' : 'pt'))}
        onExportPdf={() => void handleExportPdf()}
        onExportCsv={handleExportCsv}
        onExportJson={handleExportJson}
        onSelectFiles={handleSelectFiles}
        onClearAllData={handleClearAllData}
      />

      {purgeNotice && (
        <div className="flex shrink-0 items-center justify-between border-b border-emerald-500/30 bg-emerald-950/50 px-4 py-1.5 text-xs text-emerald-200">
          <span>{purgeNotice}</span>
          <button
            type="button"
            onClick={() => setPurgeNotice(null)}
            className="cursor-pointer rounded px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-900/60"
          >
            閉じる
          </button>
        </div>
      )}

      <FileQueueBar
        items={queueItems}
        activeQueueId={activeQueueId}
        isBusy={isLoading || isExportingPdf}
        onSelectQueueItem={handleSelectQueueItem}
        onRemoveQueueItem={handleRemoveQueueItem}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <LeftSidebar
          document={documentResult}
          thumbnails={activeThumbnails}
          activePageIndex={activePageIndex}
          renderedPage={renderedPage}
          isLoading={isLoading}
          visiblePlateIds={visiblePlateIds}
          whiteDisplayMode={whiteDisplayMode}
          displayMode={displayMode}
          halftonePlateFilter={halftonePlateFilter}
          renderDpi={renderDpi}
          onChangePage={handleChangePageFromSidebar}
          onTogglePlate={handleTogglePlate}
          onSetAllVisible={handleSetAllVisible}
          onSetArtworkOnly={handleSetArtworkOnly}
          onChangePlateRole={handleChangePlateRole}
          onChangeWhiteDisplayMode={setWhiteDisplayMode}
          onChangeDisplayMode={setDisplayMode}
          onChangeHalftonePlateFilter={setHalftonePlateFilter}
          onChangeRenderDpi={handleChangeRenderDpi}
        />
        <PreviewCanvas
          pageGeometry={activePageGeometry}
          renderedPage={renderedPage}
          separations={separations}
          plates={documentResult?.plates ?? []}
          ruleConfig={documentResult?.appliedRuleConfig ?? activeProfile.rules}
          visiblePlateIds={visiblePlateIds}
          whiteDisplayMode={whiteDisplayMode}
          displayMode={displayMode}
          halftonePlateFilter={halftonePlateFilter}
          pageIssues={pageIssues}
          selectedIssue={selectedIssue}
          selectedBarcode={selectedBarcode}
          focusRequestSeq={focusRequestSeq}
          isLoading={isLoading}
          progress={progress}
          error={error}
          externalDragOver={isRootDragOver}
          onDropFiles={handleSelectFiles}
        />
        <RightInspector
          document={documentResult}
          activePageIndex={activePageIndex}
          selectedIssueId={selectedIssueId}
          selectedBarcodeId={selectedBarcodeId}
          textUnitMode={textUnitMode}
          currentPageOnly={currentPageOnly}
          onChangeCurrentPageOnly={setCurrentPageOnly}
          onSelectIssue={handleSelectIssue}
          onSelectBarcode={handleSelectBarcode}
        />
      </div>

      {isProfileModalOpen && (
        <ProfileManagerModal
          profiles={allProfiles}
          activeProfileId={activeProfile.id}
          onClose={() => setIsProfileModalOpen(false)}
          onSaveCustomProfile={handleSaveCustomProfile}
          onDeleteCustomProfile={handleDeleteCustomProfile}
          onImportCustomProfiles={handleImportCustomProfiles}
          onSelectActiveProfile={handleSelectProfile}
        />
      )}

      {isHistoryModalOpen && (
        <HistoryModal
          entries={historyEntries}
          onClose={() => setIsHistoryModalOpen(false)}
          onDeleteEntry={handleDeleteHistoryEntry}
          onClearAll={handleClearAllHistory}
        />
      )}
    </div>
  );
}
export default App;
