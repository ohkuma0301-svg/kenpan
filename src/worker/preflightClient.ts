import {
  DocumentInspectionResult,
  InspectionProgress,
  MAX_FILE_SIZE_BYTES,
  PreflightError,
  PreflightErrorCode,
  RenderedPageImage,
} from '../engine/types';
import { WorkerRequest, WorkerResponse } from './protocol';

interface PendingRequest<T> {
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
  onProgress?: (progress: InspectionProgress) => void;
}

export interface InspectAndRenderOutput {
  result: DocumentInspectionResult;
  rendered: RenderedPageImage;
}

export class PreflightWorkerClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, PendingRequest<unknown>>();

  constructor() {
    this.worker = new Worker(new URL('./preflight.worker.ts', import.meta.url), {
      type: 'module',
    });

    this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;

      if (msg.type === 'progress') {
        entry.onProgress?.(msg.progress);
        return;
      }

      this.pending.delete(msg.id);

      if (msg.type === 'error') {
        if (msg.code !== 'UNKNOWN_ERROR') {
          entry.reject(
            new PreflightError(msg.code as PreflightErrorCode, msg.message, msg.recommendation),
          );
        } else {
          entry.reject(new PreflightError('CORRUPTED_PDF', msg.message, msg.recommendation));
        }
        return;
      }

      if (msg.type === 'inspected') {
        entry.resolve({ result: msg.result, rendered: msg.rendered });
        return;
      }

      if (msg.type === 'rendered') {
        entry.resolve(msg.rendered);
        return;
      }

      if (msg.type === 'cleared') {
        entry.resolve(undefined);
      }
    };

    this.worker.onerror = (err) => {
      const failure = new PreflightError(
        'CORRUPTED_PDF',
        `検版エンジンのワーカーでエラーが発生しました: ${err.message}`,
        'ページを再読み込みしてもう一度お試しください。',
      );
      for (const entry of this.pending.values()) {
        entry.reject(failure);
      }
      this.pending.clear();
    };
  }

  inspectAndRender(
    file: File,
    onProgress?: (progress: InspectionProgress) => void,
    targetDpi?: number,
  ): Promise<InspectAndRenderOutput> {
    if (file.size === 0) {
      return Promise.reject(
        new PreflightError(
          'FILE_EMPTY',
          'ファイルが空（0 バイト）のため読み込めません。',
          '正しく書き出された PDF または PDF 互換 .ai ファイルを選択してください。',
        ),
      );
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      return Promise.reject(
        new PreflightError(
          'FILE_TOO_LARGE',
          `ファイルサイズ（${sizeMb} MB）が上限の 300 MB を超えています。`,
          '300 MB 以下に分割・軽量化（不要なアートボード外オブジェクト削除やページ分割）してから再度投入してください。',
        ),
      );
    }

    return file.arrayBuffer().then((buffer) => {
      const id = this.nextId++;
      const request: WorkerRequest = {
        id,
        type: 'inspect-and-render',
        fileName: file.name,
        buffer,
        declaredSizeBytes: file.size,
        pageIndex: 0,
        targetDpi,
      };
      return new Promise<InspectAndRenderOutput>((resolve, reject) => {
        this.pending.set(id, {
          resolve: resolve as (value: unknown) => void,
          reject,
          onProgress,
        });
        this.worker.postMessage(request, [buffer]);
      });
    });
  }

  renderPage(
    pageIndex: number,
    onProgress?: (progress: InspectionProgress) => void,
    targetDpi?: number,
  ): Promise<RenderedPageImage> {
    const id = this.nextId++;
    const request: WorkerRequest = {
      id,
      type: 'render-page',
      pageIndex,
      targetDpi,
    };
    return new Promise<RenderedPageImage>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        onProgress,
      });
      this.worker.postMessage(request);
    });
  }

  clearDocument(): Promise<void> {
    const id = this.nextId++;
    const request: WorkerRequest = {
      id,
      type: 'clear-document',
    };
    return new Promise<void>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      this.worker.postMessage(request);
    });
  }

  dispose(): void {
    this.worker.terminate();
    this.pending.clear();
  }
}
