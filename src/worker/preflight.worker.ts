/// <reference lib="webworker" />

import {
  DEFAULT_RENDER_DPI,
  PageSeparationData,
  PreflightError,
  inspectDocument,
  renderDocumentPage,
  renderPageSeparations,
} from '../engine/preflightEngine';
import { WorkerRequest, WorkerResponse } from './protocol';

let cachedBytes: Uint8Array | null = null;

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
      cachedBytes = null;
      postResponse({ id: req.id, type: 'cleared' });
      return;
    }

    if (req.type === 'inspect-and-render') {
      const bytes = new Uint8Array(req.buffer);
      cachedBytes = bytes;

      const result = await inspectDocument(
        {
          fileName: req.fileName,
          bytes,
          declaredSizeBytes: req.declaredSizeBytes,
        },
        (progress) => {
          postResponse({ id: req.id, type: 'progress', progress });
        },
      );

      postResponse({
        id: req.id,
        type: 'progress',
        progress: {
          stage: 'rendering',
          message: `ページ ${req.pageIndex + 1} のプレビューと分版データを生成しています...`,
          percent: 85,
        },
      });

      const rendered = await renderDocumentPage(bytes, req.pageIndex, {
        targetDpi: DEFAULT_RENDER_DPI,
      });
      const separations = await renderPageSeparations(bytes, req.pageIndex, result.plates, {
        targetDpi: DEFAULT_RENDER_DPI,
      });

      const transfers: Transferable[] = [
        rendered.rgba.buffer,
        ...collectSeparationTransfers(separations),
      ];

      postResponse(
        {
          id: req.id,
          type: 'inspected',
          result,
          rendered,
          separations,
        },
        transfers,
      );
      return;
    }

    if (req.type === 'render-page') {
      if (!cachedBytes) {
        throw new PreflightError(
          'NO_DOCUMENT_LOADED',
          '現在読み込まれているドキュメントがありません。',
          'PDF または PDF 互換 .ai ファイルを再度アップロードしてください。',
        );
      }

      postResponse({
        id: req.id,
        type: 'progress',
        progress: {
          stage: 'rendering',
          message: `ページ ${req.pageIndex + 1} のプレビューと分版データを生成しています...`,
          percent: 55,
        },
      });

      const rendered = await renderDocumentPage(cachedBytes, req.pageIndex, {
        targetDpi: DEFAULT_RENDER_DPI,
      });
      const separations = await renderPageSeparations(cachedBytes, req.pageIndex, req.plates, {
        targetDpi: DEFAULT_RENDER_DPI,
      });

      const transfers: Transferable[] = [
        rendered.rgba.buffer,
        ...collectSeparationTransfers(separations),
      ];

      postResponse(
        {
          id: req.id,
          type: 'rendered',
          rendered,
          separations,
        },
        transfers,
      );
    }
  } catch (err) {
    if (req.type === 'inspect-and-render') {
      cachedBytes = null;
    }
    postResponse(serializeError(req.id, err));
  }
};
