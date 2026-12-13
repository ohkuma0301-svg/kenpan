import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HeaderBar } from './components/HeaderBar';
import { LeftSidebar } from './components/LeftSidebar';
import { PreviewCanvas } from './components/PreviewCanvas';
import { RightInspector, TextUnitMode } from './components/RightInspector';
import { reapplyPlateRoles } from './engine/plateEvaluation';
import {
  DocumentInspectionResult,
  InspectionProgress,
  PageSeparationData,
  PlateRole,
  PreflightError,
  PreflightIssue,
  RenderedPageImage,
  WhiteDisplayMode,
} from './engine/types';
import { PreflightWorkerClient } from './worker/preflightClient';

export function App() {
  const clientRef = useRef<PreflightWorkerClient | null>(null);

  const [documentResult, setDocumentResult] = useState<DocumentInspectionResult | null>(null);
  const [activePageIndex, setActivePageIndex] = useState(0);
  const [renderedPage, setRenderedPage] = useState<RenderedPageImage | null>(null);
  const [separations, setSeparations] = useState<PageSeparationData | null>(null);
  const [visiblePlateIds, setVisiblePlateIds] = useState<Set<string>>(new Set());
  const [whiteDisplayMode, setWhiteDisplayMode] = useState<WhiteDisplayMode>('normal');
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [focusRequestSeq, setFocusRequestSeq] = useState(0);
  const [textUnitMode, setTextUnitMode] = useState<TextUnitMode>('pt');
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState<InspectionProgress | null>(null);
  const [error, setError] = useState<PreflightError | null>(null);

  useEffect(() => {
    const client = new PreflightWorkerClient();
    clientRef.current = client;
    return () => {
      client.dispose();
      clientRef.current = null;
    };
  }, []);

  const handleSelectFile = useCallback(async (file: File) => {
    const client = clientRef.current;
    if (!client) return;

    setIsLoading(true);
    setError(null);
    setSelectedIssueId(null);
    setProgress({
      stage: 'validating',
      message: `${file.name} を読み込んでいます...`,
      percent: 5,
    });

    try {
      const { result, rendered, separations: sepData } = await client.inspectAndRender(
        file,
        (p) => setProgress(p),
      );
      setDocumentResult(result);
      setActivePageIndex(0);
      setRenderedPage(rendered);
      setSeparations(sepData);
      setVisiblePlateIds(new Set(result.plates.map((p) => p.id)));
      setWhiteDisplayMode('normal');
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
  }, []);

  const handleChangePage = useCallback(
    async (pageIndex: number) => {
      const client = clientRef.current;
      if (!client || !documentResult) return;

      setIsLoading(true);
      setError(null);
      try {
        const { rendered, separations: sepData } = await client.renderPage(
          pageIndex,
          documentResult.plates,
          (p) => setProgress(p),
        );
        setActivePageIndex(pageIndex);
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

  const handleClearDocument = useCallback(async () => {
    const client = clientRef.current;
    if (client) {
      await client.clearDocument();
    }
    setDocumentResult(null);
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
    async (plateId: string, role: PlateRole) => {
      if (!documentResult) return;
      const updated = reapplyPlateRoles(documentResult, { [plateId]: role });
      setDocumentResult(updated);

      // 白版が 0 枚になった場合は白版強調モードを通常へ戻す
      if (!updated.plates.some((p) => p.role === 'white')) {
        setWhiteDisplayMode('normal');
      }

      // ノックアウト有無が役割変更で変わるため、Worker で分版チャンネルを再生成して整合性を保つ
      const client = clientRef.current;
      if (!client) return;
      try {
        const { rendered, separations: sepData } = await client.renderPage(
          activePageIndex,
          updated.plates,
        );
        setRenderedPage(rendered);
        setSeparations(sepData);
      } catch {
        // 既存の分版データで表示を維持
      }
    },
    [documentResult, activePageIndex],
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
        isLoading={isLoading}
        textUnitMode={textUnitMode}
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
          onChangePage={handleChangePage}
          onTogglePlate={handleTogglePlate}
          onSetAllVisible={handleSetAllVisible}
          onSetArtworkOnly={handleSetArtworkOnly}
          onChangePlateRole={handleChangePlateRole}
          onChangeWhiteDisplayMode={setWhiteDisplayMode}
        />
        <PreviewCanvas
          pageGeometry={activePageGeometry}
          renderedPage={renderedPage}
          separations={separations}
          plates={documentResult?.plates ?? []}
          visiblePlateIds={visiblePlateIds}
          whiteDisplayMode={whiteDisplayMode}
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
    </div>
  );
}
export default App;
