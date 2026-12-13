import { useCallback, useEffect, useRef, useState } from 'react';
import { HeaderBar } from './components/HeaderBar';
import { LeftSidebar } from './components/LeftSidebar';
import { PreviewCanvas } from './components/PreviewCanvas';
import { RightInspector } from './components/RightInspector';
import {
  DocumentInspectionResult,
  InspectionProgress,
  PreflightError,
  RenderedPageImage,
} from './engine/types';
import { PreflightWorkerClient } from './worker/preflightClient';

export function App() {
  const clientRef = useRef<PreflightWorkerClient | null>(null);

  const [documentResult, setDocumentResult] = useState<DocumentInspectionResult | null>(null);
  const [activePageIndex, setActivePageIndex] = useState(0);
  const [renderedPage, setRenderedPage] = useState<RenderedPageImage | null>(null);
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
    setProgress({
      stage: 'validating',
      message: `${file.name} を読み込んでいます...`,
      percent: 5,
    });

    try {
      const { result, rendered } = await client.inspectAndRender(file, (p) => {
        setProgress(p);
      });
      setDocumentResult(result);
      setActivePageIndex(0);
      setRenderedPage(rendered);
    } catch (err) {
      await client.clearDocument().catch(() => {});
      setDocumentResult(null);
      setRenderedPage(null);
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

  const handleChangePage = useCallback(async (pageIndex: number) => {
    const client = clientRef.current;
    if (!client) return;

    setIsLoading(true);
    setError(null);
    try {
      const rendered = await client.renderPage(pageIndex, (p) => setProgress(p));
      setActivePageIndex(pageIndex);
      setRenderedPage(rendered);
    } catch (err) {
      if (err instanceof PreflightError) {
        setError(err);
      }
    } finally {
      setIsLoading(false);
      setProgress(null);
    }
  }, []);

  const handleClearDocument = useCallback(async () => {
    const client = clientRef.current;
    if (client) {
      await client.clearDocument();
    }
    setDocumentResult(null);
    setRenderedPage(null);
    setActivePageIndex(0);
    setError(null);
    setProgress(null);
  }, []);

  const activePageGeometry = documentResult?.pages[activePageIndex] ?? null;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      <HeaderBar
        document={documentResult}
        isLoading={isLoading}
        onSelectFile={handleSelectFile}
        onClearDocument={handleClearDocument}
      />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <LeftSidebar
          document={documentResult}
          activePageIndex={activePageIndex}
          renderedPage={renderedPage}
          isLoading={isLoading}
          onChangePage={handleChangePage}
        />
        <PreviewCanvas
          pageGeometry={activePageGeometry}
          renderedPage={renderedPage}
          isLoading={isLoading}
          progress={progress}
          error={error}
          onDropFile={handleSelectFile}
        />
        <RightInspector document={documentResult} activePageIndex={activePageIndex} />
      </div>
    </div>
  );
}
export default App;
