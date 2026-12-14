/// <reference lib="webworker" />

import {
  DEFAULT_RENDER_DPI,
  PageSeparationData,
  PlateInfo,
  PreflightError,
  RenderedPageImage,
  inspectDocument,
  renderDocumentPage,
  renderPageSeparations,
} from '../engine/preflightEngine';
import { WorkerRequest, WorkerResponse } from './protocol';

interface CachedDocument {
  bytes: Uint8Array;
  fileName: string;
  declaredSize: number;
}

let cachedDoc: CachedDocument | null = null;

function requireCachedDocument(): CachedDocument {
  if (!cachedDoc) {
    throw new PreflightError(
      'NO_DOCUMENT_LOADED',
      '現在読み込まれているドキュメントがありません。',
      'PDF または PDF 互換 .ai ファイルを再度アップロードしてください。',
    );
  }
  return cachedDoc;
}

function postResponse(message: WorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(message, transfer);
}

function collectSeparationTransfers(separations: PageSeparationData): Transferable[] {
  const buffers = new Set<ArrayBuffer>();
  for (const ch of separations.channels) {
    if (ch.data.buffer instanceof ArrayBuffer) {
      buffers.add(ch.data.buffer);
    }
  }
  return Array.from(buffers);
}

async function renderPageBundle(
  bytes: Uint8Array,
  pageIndex: number,
  plates: PlateInfo[],
  targetDpi: number,
  precomputedSeparations?: PageSeparationData | null,
): Promise<{
  rendered: RenderedPageImage;
  separations: PageSeparationData;
  transfers: Transferable[];
}> {
  const rendered = await renderDocumentPage(bytes, pageIndex, { targetDpi });
  const separations =
    precomputedSeparations ?? (await renderPageSeparations(bytes, pageIndex, plates, { targetDpi }));
  const transfers: Transferable[] = [
    rendered.rgba.buffer,
    ...collectSeparationTransfers(separations),
  ];
  return { rendered, separations, transfers };
}

function serializeError(id: number, err: unknown): WorkerResponse {
  if (err instanceof PreflightError) {
    return {
      id,
      type: 'error',
      code: err.code,
      message: err.message,
      recommendation: err.recommendation,
    };
  }
  const detail = err instanceof Error ? err.message : String(err);
  return {
    id,
    type: 'error',
    code: 'WORKER_ERROR',
    message: `予期しないエラーが発生しました: ${detail}`,
    recommendation: 'ページを再読み込みするか、ファイルサイズ・形式を確認して再度お試しください。',
  };
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;

  try {
    if (req.type === 'clear-document') {
      cachedDoc = null;
      postResponse({ id: req.id, type: 'cleared' });
      return;
    }

    if (req.type === 'inspect-and-render') {
      const bytes = new Uint8Array(req.buffer);
      const dpi = req.targetDpi ?? DEFAULT_RENDER_DPI;
      cachedDoc = { bytes, fileName: req.fileName, declaredSize: req.declaredSizeBytes };

      let capturedSep: PageSeparationData | null = null;
      const result = await inspectDocument(
        {
          fileName: req.fileName,
          bytes,
          declaredSizeBytes: req.declaredSizeBytes,
          ruleConfig: req.ruleConfig,
        },
        {
          targetDpi: dpi,
          captureSeparationPageIndex: req.pageIndex,
          onCaptureSeparation: (sep) => {
            capturedSep = sep;
          },
          onProgress: (progress) => {
            postResponse({ id: req.id, type: 'progress', progress });
          },
        },
      );

      postResponse({
        id: req.id,
        type: 'progress',
        progress: {
          stage: 'rendering',
          message: `ページ ${req.pageIndex + 1} のプレビュー画像を生成しています...`,
          percent: 92,
        },
      });

      const { rendered, separations, transfers } = await renderPageBundle(
        bytes,
        req.pageIndex,
        result.plates,
        dpi,
        capturedSep,
      );

      postResponse({ id: req.id, type: 'inspected', result, rendered, separations }, transfers);
      return;
    }

    if (req.type === 're-inspect') {
      const doc = requireCachedDocument();
      const dpi = req.targetDpi ?? DEFAULT_RENDER_DPI;

      let capturedSep: PageSeparationData | null = null;
      const result = await inspectDocument(
        {
          fileName: doc.fileName,
          bytes: doc.bytes,
          declaredSizeBytes: doc.declaredSize,
          ruleConfig: req.ruleConfig,
          plateRoleOverrides: req.plateRoleOverrides,
        },
        {
          targetDpi: dpi,
          captureSeparationPageIndex: req.pageIndex,
          onCaptureSeparation: (sep) => {
            capturedSep = sep;
          },
          onProgress: (progress) => {
            postResponse({ id: req.id, type: 'progress', progress });
          },
        },
      );

      const safePageIndex = Math.max(0, Math.min(req.pageIndex, result.pageCount - 1));
      const { rendered, separations, transfers } = await renderPageBundle(
        doc.bytes,
        safePageIndex,
        result.plates,
        dpi,
        safePageIndex === req.pageIndex ? capturedSep : null,
      );

      postResponse({ id: req.id, type: 'inspected', result, rendered, separations }, transfers);
      return;
    }

    if (req.type === 'render-page') {
      const doc = requireCachedDocument();
      const dpi = req.targetDpi ?? DEFAULT_RENDER_DPI;

      postResponse({
        id: req.id,
        type: 'progress',
        progress: {
          stage: 'rendering',
          message: `ページ ${req.pageIndex + 1} を ${dpi} DPI でレンダリングしています...`,
          percent: 55,
        },
      });

      const { rendered, separations, transfers } = await renderPageBundle(
        doc.bytes,
        req.pageIndex,
        req.plates,
        dpi,
      );

      postResponse({ id: req.id, type: 'rendered', rendered, separations }, transfers);
    }
  } catch (err) {
    if (req.type === 'inspect-and-render') {
      cachedDoc = null;
    }
    postResponse(serializeError(req.id, err));
  }
};
