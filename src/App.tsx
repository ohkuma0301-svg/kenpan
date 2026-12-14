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
} from './storage/sessionQueue';
import { PreflightWorkerClient } from './worker/preflightClient';

const AUTO_PURGE_CHECK_INTERVAL_MS = 60_000;

export function App() {
  const clientRef = useRef<PreflightWorkerClient | null>(null);
  const queueItemsRef = useRef<FileQueueItem[]>([]);
  const activeQueueIdRef = useRef<string | null>(null);
  const workerLoadedQueueIdRef = useRef<string | null>(null);
  const isQueueProcessingRef = useRef(false);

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
  const [focusRequestSeq, setFocusRequestSeq] = useState(0);
  const [textUnitMode, setTextUnitMode] = useState<TextUnitMode>('pt');
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState<InspectionProgress | null>(null);
  const [error, setError] = useState<PreflightError | null>(null);
  const [purgeNotice, setPurgeNotice] = useState<string | null>(null);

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
    setActivePageIndex(0);
  }, []);

  // Worker 初期化＆タブ終了時の確実なメモリ破棄
  useEffect(() => {
    const client = new PreflightWorkerClient();
    clientRef.current = client;

    const handlePageExit = () => {
      purgeQueueItems(queueItemsRef.current);
      queueItemsRef.current = [];
      workerLoadedQueueIdRef.current = null;
      client.dispose();
    };

    window.addEventListener('beforeunload', handlePageExit);
    window.addEventListener('pagehide', handlePageExit);

    return () => {
      window.removeEventListener('beforeunload', handlePageExit);
      window.removeEventListener('pagehide', handlePageExit);
      handlePageExit();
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
      const remaining = purgeQueueItems(queueItemsRef.current, expiredSet);
      setQueueItems(remaining);

      if (activeQueueIdRef.current && expiredSet.has(activeQueueIdRef.current)) {
        const nextActive = remaining[0]?.id ?? null;
        setActiveQueueId(nextActive);
        resetPreviewDisplayState();
        workerLoadedQueueIdRef.current = null;
        void clientRef.current?.clearDocument().catch(() => {});
      }

      setPurgeNotice(
        `機密保護のため、最終操作から 24 時間経過した ${expiredIds.length} 件の元データとプレビュー画像をメモリから自動破棄しました。`,
      );
    }, AUTO_PURGE_CHECK_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [resetPreviewDisplayState]);

  const ensureWorkerDocumentLoaded = useCallback(
    async (
      item: FileQueueItem,
      pageIndex: number,
      targetDpi: RenderResolutionDpi = 150,
    ): Promise<boolean> => {
      const client = clientRef.current;
      if (!client || !item.file || !item.result) return false;
      if (workerLoadedQueueIdRef.current === item.id) return true;

      const { rendered, separations: sepData } = await client.loadAndRender(
        item.file,
        pageIndex,
        item.result.plates,
        (p) => setProgress(p),
        targetDpi,
      );
      workerLoadedQueueIdRef.current = item.id;
      setRenderedPage(rendered);
      setSeparations(sepData);
      return true;
    },
    [],
  );

  // キュー直列自動処理（WASM メモリ保護のため 1 件ずつ順次解析）
  useEffect(() => {
    const nextQueued = queueItems.find((item) => item.status === 'queued');
    if (!nextQueued || isQueueProcessingRef.current) return;

    const client = clientRef.current;
    if (!client || !nextQueued.file) return;

    isQueueProcessingRef.current = true;
    const itemId = nextQueued.id;
    const file = nextQueued.file;
    const profileSnapshot = activeProfileRef.current;

    const processOne = async () => {
      setQueueItems((prev) =>
        prev.map((q) => (q.id === itemId ? { ...q, status: 'inspecting', error: undefined } : q)),
      );

      const isActiveTarget = activeQueueIdRef.current === itemId;
      if (isActiveTarget) {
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
        const { result, rendered, separations: sepData, thumbnails } =
          await client.inspectAndRender(
            file,
            profileSnapshot.rules,
            (p) => {
              if (activeQueueIdRef.current === itemId) {
                setProgress(p);
              }
            },
            150,
          );

        workerLoadedQueueIdRef.current = itemId;

        setQueueItems((prev) =>
          prev.map((q) =>
            q.id === itemId
              ? {
                  ...q,
                  status: 'done',
                  result,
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
        const pfErr =
          err instanceof PreflightError
            ? err
            : new PreflightError(
                'WORKER_ERROR',
                'ファイルの読み込み中に予期しないエラーが発生しました。',
                'ファイル形式とサイズをご確認のうえ、もう一度お試しください。',
              );

        setQueueItems((prev) =>
          prev.map((q) => (q.id === itemId ? { ...q, status: 'error', error: pfErr } : q)),
        );

        if (activeQueueIdRef.current === itemId) {
          resetPreviewDisplayState();
          setError(pfErr);
        }
      } finally {
        if (activeQueueIdRef.current === itemId) {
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

  const handleSelectQueueItem = useCallback(
    async (id: string) => {
      const target = queueItemsRef.current.find((q) => q.id === id);
      if (!target) return;

      setActiveQueueId(id);
      setSelectedIssueId(null);
      setSelectedBarcodeId(null);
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
        setError(target.error ?? null);
        return;
      }

      if (target.status !== 'done' || !target.result || !target.file) {
        setError(null);
        return;
      }

      setError(null);
      setVisiblePlateIds(new Set(target.result.plates.map((p) => p.id)));

      const client = clientRef.current;
      if (!client) return;

      setIsLoading(true);
      try {
        const { rendered, separations: sepData } = await client.loadAndRender(
          target.file,
          0,
          target.result.plates,
          (p) => setProgress(p),
          150,
        );
        workerLoadedQueueIdRef.current = target.id;
        setRenderedPage(rendered);
        setSeparations(sepData);
      } catch (err) {
        if (err instanceof PreflightError) setError(err);
      } finally {
        setIsLoading(false);
        setProgress(null);
      }
    },
    [],
  );

  const handleRemoveQueueItem = useCallback(
    async (id: string) => {
      const remaining = purgeQueueItems(queueItemsRef.current, new Set([id]));
      setQueueItems(remaining);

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
    const client = clientRef.current;
    if (client) {
      await client.clearDocument().catch(() => {});
    }
    purgeQueueItems(queueItemsRef.current);
    setQueueItems([]);
    setActiveQueueId(null);
    workerLoadedQueueIdRef.current = null;
    resetPreviewDisplayState();
    setError(null);
    setProgress(null);
    setPurgeNotice('元ファイルデータ・キュー・プレビュー画像をメモリから即時削除しました。');
  }, [resetPreviewDisplayState]);

  const runReInspect = useCallback(
    async (
      profile: CheckProfile,
      overrides: PlateRoleOverrides,
      pageIndex: number,
      targetDpi: RenderResolutionDpi = renderDpi,
    ) => {
      const client = clientRef.current;
      const currentItem = queueItemsRef.current.find((q) => q.id === activeQueueIdRef.current);
      if (!client || !currentItem || currentItem.status !== 'done' || !currentItem.file) return;

      setIsLoading(true);
      setError(null);
      try {
        await ensureWorkerDocumentLoaded(currentItem, pageIndex, targetDpi);
        const { result, rendered, separations: sepData } = await client.reInspect(
          pageIndex,
          profile.rules,
          overrides,
          (p) => setProgress(p),
          targetDpi,
        );

        setQueueItems((prev) =>
          prev.map((q) =>
            q.id === currentItem.id
              ? {
                  ...q,
                  result,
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
      } catch (err) {
        if (err instanceof PreflightError) {
          setError(err);
        }
      } finally {
        setIsLoading(false);
        setProgress(null);
      }
    },
    [renderDpi, ensureWorkerDocumentLoaded],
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

  const handleChangePage = useCallback(
    async (pageIndex: number) => {
      const client = clientRef.current;
      const currentItem = queueItemsRef.current.find((q) => q.id === activeQueueIdRef.current);
      if (!client || !currentItem || !currentItem.result || !currentItem.file) return;

      setIsLoading(true);
      setError(null);
      try {
        // ページ切替時はメモリ保護のため標準 150 DPI へ戻す（300 DPI は表示中ページのみ適用）
        if (workerLoadedQueueIdRef.current !== currentItem.id) {
          await ensureWorkerDocumentLoaded(currentItem, pageIndex, 150);
        } else {
          const { rendered, separations: sepData } = await client.renderPage(
            pageIndex,
            currentItem.result.plates,
            (p) => setProgress(p),
            150,
          );
          setRenderedPage(rendered);
          setSeparations(sepData);
        }
        setActivePageIndex(pageIndex);
        setRenderDpi(150);
        setQueueItems((prev) =>
          prev.map((q) => (q.id === currentItem.id ? { ...q, lastAccessedAtMs: Date.now() } : q)),
        );
      } catch (err) {
        if (err instanceof PreflightError) {
          setError(err);
        }
      } finally {
        setIsLoading(false);
        setProgress(null);
      }
    },
    [ensureWorkerDocumentLoaded],
  );

  const handleChangeRenderDpi = useCallback(
    (nextDpi: RenderResolutionDpi) => {
      setRenderDpi(nextDpi);
      if (documentResult) {
        void runReInspect(activeProfile, plateRoleOverrides, activePageIndex, nextDpi);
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
        await handleChangePage(targetIndex);
      }
      setFocusRequestSeq((seq) => seq + 1);
    },
    [documentResult, activePageIndex, handleChangePage],
  );

  const handleSelectBarcode = useCallback(
    async (barcode: DetectedBarcode) => {
      setSelectedIssueId(null);
      setSelectedBarcodeId(barcode.id);
      const targetIndex = barcode.pageNumber - 1;
      if (documentResult && targetIndex !== activePageIndex && targetIndex >= 0) {
        await handleChangePage(targetIndex);
      }
      setFocusRequestSeq((seq) => seq + 1);
    },
    [documentResult, activePageIndex, handleChangePage],
  );

  const handleDeleteHistoryEntry = useCallback(async (id: string) => {
    await deleteInspectionHistoryEntry(id);
    setHistoryEntries((prev) => prev.filter((e) => e.id !== id));
  }, []);

  const handleClearAllHistory = useCallback(async () => {
    await clearInspectionHistory();
    setHistoryEntries([]);
  }, []);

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
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      <HeaderBar
        document={documentResult}
        profiles={allProfiles}
        activeProfileId={activeProfile.id}
        historyCount={historyEntries.length}
        hasSessionData={queueItems.length > 0}
        isLoading={isLoading}
        textUnitMode={textUnitMode}
        onSelectProfile={handleSelectProfile}
        onOpenProfileManager={() => setIsProfileModalOpen(true)}
        onOpenHistory={() => setIsHistoryModalOpen(true)}
        onToggleTextUnitMode={() => setTextUnitMode((m) => (m === 'pt' ? 'pt-q' : 'pt'))}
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
        isBusy={isLoading}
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
          onChangePage={handleChangePage}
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
          onDropFiles={handleSelectFiles}
        />
        <RightInspector
          document={documentResult}
          activePageIndex={activePageIndex}
          selectedIssueId={selectedIssueId}
          selectedBarcodeId={selectedBarcodeId}
          textUnitMode={textUnitMode}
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
