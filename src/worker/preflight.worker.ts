/// <reference lib="webworker" />

import {
  DEFAULT_RENDER_DPI,
  PreflightError,
  inspectDocument,
  renderDocumentPage,
} from '../engine/preflightEngine';
import { WorkerRequest, WorkerResponse } from './protocol';

let cachedBytes: Uint8Array | null = null;

function postResponse(message: WorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(message, transfer);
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
    code: 'UNKNOWN_ERROR',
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
          message: `ページ ${req.pageIndex + 1} をレンダリングしています...`,
          percent: 88,
        },
      });

      const rendered = await renderDocumentPage(bytes, req.pageIndex, {
        targetDpi: req.targetDpi ?? DEFAULT_RENDER_DPI,
      });

      postResponse(
        {
          id: req.id,
          type: 'inspected',
          result,
          rendered,
        },
        [rendered.rgba.buffer],
      );
      return;
    }

    if (req.type === 'render-page') {
      if (!cachedBytes) {
        throw new PreflightError(
          'FILE_EMPTY',
          '現在読み込まれているドキュメントがありません。',
          'PDF または PDF 互換 .ai ファイルを再度アップロードしてください。',
        );
      }

      postResponse({
        id: req.id,
        type: 'progress',
        progress: {
          stage: 'rendering',
          message: `ページ ${req.pageIndex + 1} をレンダリングしています...`,
          percent: 50,
        },
      });

      const rendered = await renderDocumentPage(cachedBytes, req.pageIndex, {
        targetDpi: req.targetDpi ?? DEFAULT_RENDER_DPI,
      });

      postResponse(
        {
          id: req.id,
          type: 'rendered',
          rendered,
        },
        [rendered.rgba.buffer],
      );
    }
  } catch (err) {
    if (req.type === 'inspect-and-render') {
      cachedBytes = null;
    }
    postResponse(serializeError(req.id, err));
  }
};
