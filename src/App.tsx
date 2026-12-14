import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HeaderBar } from './components/HeaderBar';
import { LeftSidebar } from './components/LeftSidebar';
import { PreviewCanvas } from './components/PreviewCanvas';
import { ProfileManagerModal } from './components/ProfileManagerModal';
import { RightInspector, TextUnitMode } from './components/RightInspector';
import { BUILT_IN_PROFILES } from './engine/profiles';
import {
  CheckProfile,
  DisplayOverlayMode,
  DocumentInspectionResult,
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
  deleteCustomProfile,
  loadCustomProfiles,
  loadSavedActiveProfileId,
  saveActiveProfileId,
  saveCustomProfile,
} from './storage/profileStore';
import { PreflightWorkerClient } from './worker/preflightClient';

export function App() {
  const clientRef = useRef<PreflightWorkerClient | null>(null);

  const [customProfiles, setCustomProfiles] = useState<CheckProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>(
    () => loadSavedActiveProfileId() ?? BUILT_IN_PROFILES[0].id,
  );
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);

  const [documentResult, setDocumentResult] = useState<DocumentInspectionResult | null>(null);
  const [plateRoleOverrides, setPlateRoleOverrides] = useState<PlateRoleOverrides>({});
  const [activePageIndex, setActivePageIndex] = useState(0);
  const [renderedPage, setRenderedPage] = useState<RenderedPageImage | null>(null);
  const [separations, setSeparations] = useState<PageSeparationData | null>(null);
  const [visiblePlateIds, setVisiblePlateIds] = useState<Set<string>>(new Set());
  const [whiteDisplayMode, setWhiteDisplayMode] = useState<WhiteDisplayMode>('normal');
  const [displayMode, setDisplayMode] = useState<DisplayOverlayMode>('normal');
  const [halftonePlateFilter, setHalftonePlateFilter] = useState<string | null>(null);
  const [renderDpi, setRenderDpi] = useState<RenderResolutionDpi>(150);
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [focusRequestSeq, setFocusRequestSeq] = useState(0);
  const [textUnitMode, setTextUnitMode] = useState<TextUnitMode>('pt');
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState<InspectionProgress | null>(null);
  const [error, setError] = useState<PreflightError | null>(null);

  const allProfiles = useMemo(
    () => [...BUILT_IN_PROFILES, ...customProfiles],
    [customProfiles],
  );

  const activeProfile = useMemo(
    () => allProfiles.find((p) => p.id === activeProfileId) ?? BUILT_IN_PROFILES[0],
    [allProfiles, activeProfileId],
  );

  useEffect(() => {
    const client = new PreflightWorkerClient();
    clientRef.current = client;
    return () => {
      client.dispose();
      clientRef.current = null;
    };
  }, []);

  useEffect(() => {
    void loadCustomProfiles().then((loaded) => {
      setCustomProfiles(loaded);
      const savedId = loadSavedActiveProfileId();
      if (savedId && [...BUILT_IN_PROFILES, ...loaded].some((p) => p.id === savedId)) {
        setActiveProfileId(savedId);
      }
    });
  }, []);

  const runReInspect = useCallback(
    async (
      profile: CheckProfile,
      overrides: PlateRoleOverrides,
      pageIndex: number,
      targetDpi: RenderResolutionDpi = renderDpi,
    ) => {
      const client = clientRef.current;
      if (!client) return;

      setIsLoading(true);
      setError(null);
      try {
        const { result, rendered, separations: sepData } = await client.reInspect(
          pageIndex,
          profile.rules,
          overrides,
          (p) => setProgress(p),
          targetDpi,
        );
        setDocumentResult(result);
        setRenderedPage(rendered);
        setSeparations(sepData);
        // 既存の表示選択を極力保ちつつ新出の版も ON にする
        setVisiblePlateIds((prev) => {
          if (prev.size === 0) return new Set(result.plates.map((p) => p.id));
          const validIds = new Set(result.plates.map((p) => p.id));
          const next = new Set<string>();
          for (const id of prev) {
            if (validIds.has(id)) next.add(id);
          }
          if (next.size === 0) {
            return validIds;
          }
          return next;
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
    [renderDpi],
  );

  const handleSelectFile = useCallback(
    async (file: File) => {
      const client = clientRef.current;
      if (!client) return;

      setIsLoading(true);
      setError(null);
      setSelectedIssueId(null);
      setPlateRoleOverrides({});
      setProgress({
        stage: 'validating',
        message: `${file.name} を読み込んでいます...`,
        percent: 5,
      });

      try {
        const { result, rendered, separations: sepData } = await client.inspectAndRender(
          file,
          activeProfile.rules,
          (p) => setProgress(p),
          150,
        );
        setDocumentResult(result);
        setActivePageIndex(0);
        setRenderedPage(rendered);
        setSeparations(sepData);
        setVisiblePlateIds(new Set(result.plates.map((p) => p.id)));
        setWhiteDisplayMode('normal');
        setDisplayMode('normal');
        setHalftonePlateFilter(null);
        setRenderDpi(150);
      } catch (err) {
        await client.clearDocument().catch(() => {});
        setDocumentResult(null);
        setRenderedPage(null);
        setSeparations(null);
        setVisiblePlateIds(new Set());
        setActivePageIndex(0);
        if (err instanceof PreflightError) {
          setError(err);
        } else {
          setError(
            new PreflightError(
              'WORKER_ERROR',
              'ファイルの読み込み中に予期しないエラーが発生しました。',
              'ファイル形式とサイズをご確認のうえ、もう一度お試しください。',
            ),
          );
        }
      } finally {
        setIsLoading(false);
        setProgress(null);
      }
    },
    [activeProfile],
  );

  const handleSelectProfile = useCallback(
    (profileId: string) => {
      const target = allProfiles.find((p) => p.id === profileId);
      if (!target) return;
      setActiveProfileId(profileId);
      saveActiveProfileId(profileId);
      setSelectedIssueId(null);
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
      if (!client || !documentResult) return;

      setIsLoading(true);
      setError(null);
      try {
        // ページ切替時はメモリ保護のため標準 150 DPI へ戻す（300 DPI は表示中ページのみ適用）
        const { rendered, separations: sepData } = await client.renderPage(
          pageIndex,
          documentResult.plates,
          (p) => setProgress(p),
          150,
        );
        setActivePageIndex(pageIndex);
        setRenderDpi(150);
        setRenderedPage(rendered);
        setSeparations(sepData);
      } catch (err) {
        if (err instanceof PreflightError) {
          setError(err);
        }
      } finally {
        setIsLoading(false);
        setProgress(null);
      }
    },
    [documentResult],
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

  const handleClearDocument = useCallback(async () => {
    const client = clientRef.current;
    if (client) {
      await client.clearDocument();
    }
    setDocumentResult(null);
    setPlateRoleOverrides({});
    setRenderedPage(null);
    setSeparations(null);
    setVisiblePlateIds(new Set());
    setSelectedIssueId(null);
    setActivePageIndex(0);
    setError(null);
    setProgress(null);
  }, []);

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
      setPlateRoleOverrides(nextOverrides);
      void runReInspect(activeProfile, nextOverrides, activePageIndex);
    },
    [documentResult, plateRoleOverrides, activeProfile, activePageIndex, runReInspect],
  );

  const handleSelectIssue = useCallback(
    async (issue: PreflightIssue) => {
      setSelectedIssueId(issue.id);
      const targetIndex = issue.pageNumber - 1;
      if (documentResult && targetIndex !== activePageIndex && targetIndex >= 0) {
        await handleChangePage(targetIndex);
      }
      setFocusRequestSeq((seq) => seq + 1);
    },
    [documentResult, activePageIndex, handleChangePage],
  );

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

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      <HeaderBar
        document={documentResult}
        profiles={allProfiles}
        activeProfileId={activeProfile.id}
        isLoading={isLoading}
        textUnitMode={textUnitMode}
        onSelectProfile={handleSelectProfile}
        onOpenProfileManager={() => setIsProfileModalOpen(true)}
        onToggleTextUnitMode={() => setTextUnitMode((m) => (m === 'pt' ? 'pt-q' : 'pt'))}
        onSelectFile={handleSelectFile}
        onClearDocument={handleClearDocument}
      />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <LeftSidebar
          document={documentResult}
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
          focusRequestSeq={focusRequestSeq}
          isLoading={isLoading}
          progress={progress}
          error={error}
          onDropFile={handleSelectFile}
        />
        <RightInspector
          document={documentResult}
          activePageIndex={activePageIndex}
          selectedIssueId={selectedIssueId}
          textUnitMode={textUnitMode}
          onSelectIssue={handleSelectIssue}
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
    </div>
  );
}
export default App;
