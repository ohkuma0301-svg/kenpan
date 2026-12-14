/// <reference lib="webworker" />

import {
  DEFAULT_RENDER_DPI,
  PageSeparationData,
  PageThumbnail,
  PlateInfo,
  PreflightError,
  RenderedPageImage,
  generateVisualPdfReport,
  inspectDocument,
  renderDocumentPage,
  renderDocumentThumbnails,
  renderPageSeparations,
} from '../engine/preflightEngine';
import type { PlateRoleOverrides, PreflightRuleConfig } from '../engine/types';
import { WorkerRequest, WorkerResponse } from './protocol';

interface CachedDocument {
  documentId: string;
  bytes: Uint8Array;
  fileName: string;
  declaredSize: number;
}

let cachedDoc: CachedDocument | null = null;
/**
 * 非同期メッセージの同時割り込み（await 中の cachedDoc 上書き等）を防ぐ直列実行チェーン。
 */
let requestChain: Promise<void> = Promise.resolve();

function requireCachedDocument(expectedDocumentId: string): CachedDocument {
  if (!cachedDoc || cachedDoc.documentId !== expectedDocumentId) {
    throw new PreflightError(
      'NO_DOCUMENT_LOADED',
      '対象ドキュメントがワーカーのメモリに読み込まれていません。',
      'ファイルを再選択して再度お試しください。',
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

function collectThumbnailTransfers(thumbnails?: PageThumbnail[]): Transferable[] {
  if (!thumbnails) return [];
  const buffers: Transferable[] = [];
  for (const thumb of thumbnails) {
    if (thumb.rgba.buffer instanceof ArrayBuffer) {
      buffers.push(thumb.rgba.buffer);
    }
  }
  return buffers;
}

async function runInspectionWithCapturedSeparation(
  id: number,
  input: {
    fileName: string;
    bytes: Uint8Array;
    declaredSizeBytes: number;
    ruleConfig: PreflightRuleConfig;
    plateRoleOverrides?: PlateRoleOverrides;
  },
  pageIndex: number,
  dpi: number,
  includeThumbnails: boolean,
) {
  let capturedSep: PageSeparationData | null = null;
  const result = await inspectDocument(input, {
    highResPageIndex: pageIndex,
    targetDpi: dpi,
    captureSeparationPageIndex: pageIndex,
    onCaptureSeparation: (sep) => {
      capturedSep = sep;
    },
    onProgress: (progress) => {
      postResponse({ id, type: 'progress', progress });
    },
  });
  const safePageIndex = Math.max(0, Math.min(pageIndex, result.pageCount - 1));
  const { rendered, separations, transfers } = await renderPageBundle(
    input.bytes,
    safePageIndex,
    result.plates,
    dpi,
    safePageIndex === pageIndex ? capturedSep : null,
  );
  const thumbnails = includeThumbnails ? await renderDocumentThumbnails(input.bytes) : undefined;
  postResponse(
    { id, type: 'inspected', result, rendered, separations, thumbnails },
    [...transfers, ...collectThumbnailTransfers(thumbnails)],
  );
}

async function handleRequest(req: WorkerRequest): Promise<void> {
  try {
    if (req.type === 'clear-document') {
      cachedDoc = null;
      postResponse({ id: req.id, type: 'cleared' });
      return;
    }

    if (req.type === 'inspect-and-render') {
      const bytes = new Uint8Array(req.buffer);
      const dpi = req.targetDpi ?? DEFAULT_RENDER_DPI;

      await runInspectionWithCapturedSeparation(
        req.id,
        {
          fileName: req.fileName,
          bytes,
          declaredSizeBytes: req.declaredSizeBytes,
          ruleConfig: req.ruleConfig,
        },
        req.pageIndex,
        dpi,
        true,
      );

      // 成功した後にのみキャッシュを確定する（失敗時に既存キャッシュや状態を汚さない）
      cachedDoc = {
        documentId: req.documentId,
        bytes,
        fileName: req.fileName,
        declaredSize: req.declaredSizeBytes,
      };
      return;
    }

    if (req.type === 're-inspect') {
      let targetDoc: CachedDocument;
      if (req.buffer && req.fileName !== undefined && req.declaredSizeBytes !== undefined) {
        targetDoc = {
          documentId: req.documentId,
          bytes: new Uint8Array(req.buffer),
          fileName: req.fileName,
          declaredSize: req.declaredSizeBytes,
        };
      } else {
        targetDoc = requireCachedDocument(req.documentId);
      }
      const dpi = req.targetDpi ?? DEFAULT_RENDER_DPI;

      await runInspectionWithCapturedSeparation(
        req.id,
        {
          fileName: targetDoc.fileName,
          bytes: targetDoc.bytes,
          declaredSizeBytes: targetDoc.declaredSize,
          ruleConfig: req.ruleConfig,
          plateRoleOverrides: req.plateRoleOverrides,
        },
        req.pageIndex,
        dpi,
        false,
      );

      cachedDoc = targetDoc;
      return;
    }

    if (req.type === 'load-and-render') {
      const bytes = new Uint8Array(req.buffer);
      const dpi = req.targetDpi ?? DEFAULT_RENDER_DPI;

      postResponse({
        id: req.id,
        type: 'progress',
        progress: {
          stage: 'rendering',
          message: `${req.fileName}（ページ ${req.pageIndex + 1}）を読み込んでいます...`,
          percent: 60,
        },
      });

      const { rendered, separations, transfers } = await renderPageBundle(
        bytes,
        req.pageIndex,
        req.plates,
        dpi,
      );

      cachedDoc = {
        documentId: req.documentId,
        bytes,
        fileName: req.fileName,
        declaredSize: req.declaredSizeBytes,
      };
      postResponse({ id: req.id, type: 'rendered', rendered, separations }, transfers);
      return;
    }

    if (req.type === 'render-page') {
      const doc = requireCachedDocument(req.documentId);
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
      return;
    }

    if (req.type === 'generate-pdf-report') {
      const pdfSourceBytes =
        req.buffer !== undefined
          ? new Uint8Array(req.buffer)
          : requireCachedDocument(req.documentId).bytes;

      postResponse({
        id: req.id,
        type: 'progress',
        progress: {
          stage: 'rendering',
          message: 'ビジュアル PDF レポートを生成しています...',
          percent: 65,
        },
      });

      const reportBytes = await generateVisualPdfReport({
        pdfBytes: pdfSourceBytes,
        result: req.result,
        profile: req.profile,
        generatedAt: req.generatedAt,
      });
      const pdfBuffer =
        reportBytes.buffer instanceof ArrayBuffer &&
        reportBytes.byteOffset === 0 &&
        reportBytes.byteLength === reportBytes.buffer.byteLength
          ? reportBytes.buffer
          : new Uint8Array(reportBytes).buffer;
      postResponse({ id: req.id, type: 'pdf-report', pdfBuffer }, [pdfBuffer]);
    }
  } catch (err) {
    if (req.type === 'inspect-and-render' || req.type === 'load-and-render') {
      cachedDoc = null;
    }
    postResponse(serializeError(req.id, err));
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  requestChain = requestChain.then(() => handleRequest(req));
};
