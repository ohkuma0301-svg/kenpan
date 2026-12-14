import {
  CheckProfile,
  DocumentInspectionResult,
  InspectionProgress,
  PageSeparationData,
  PageThumbnail,
  PlateInfo,
  PlateRoleOverrides,
  PreflightError,
  PreflightRuleConfig,
  RenderResolutionDpi,
  RenderedPageImage,
} from '../engine/types';
import { validateFileSize } from '../engine/validation';
import { WorkerRequest, WorkerResponse } from './protocol';

interface PendingRequest<T> {
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
  onProgress?: (progress: InspectionProgress) => void;
}

export interface InspectAndRenderOutput {
  result: DocumentInspectionResult;
  rendered: RenderedPageImage;
  separations: PageSeparationData;
  thumbnails?: PageThumbnail[];
}

export interface RenderPageOutput {
  rendered: RenderedPageImage;
  separations: PageSeparationData;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export class PreflightWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest<unknown>>();

  constructor() {
    this.ensureWorker();
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;

    const worker = new Worker(new URL('./preflight.worker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;

      if (msg.type === 'progress') {
        entry.onProgress?.(msg.progress);
        return;
      }

      this.pending.delete(msg.id);

      if (msg.type === 'error') {
        entry.reject(new PreflightError(msg.code, msg.message, msg.recommendation));
        return;
      }

      if (msg.type === 'inspected') {
        entry.resolve({
          result: msg.result,
          rendered: msg.rendered,
          separations: msg.separations,
          thumbnails: msg.thumbnails,
        });
        return;
      }

      if (msg.type === 'rendered') {
        entry.resolve({
          rendered: msg.rendered,
          separations: msg.separations,
        });
        return;
      }

      if (msg.type === 'pdf-report') {
        entry.resolve(new Uint8Array(msg.pdfBuffer));
        return;
      }

      if (msg.type === 'cleared') {
        entry.resolve(undefined);
      }
    };

    worker.onerror = (err) => {
      const failure = new PreflightError(
        'WORKER_ERROR',
        `検版エンジンのワーカーでエラーが発生しました: ${err.message}`,
        'ページを再読み込みしてもう一度お試しください。',
      );
      for (const entry of this.pending.values()) {
        entry.reject(failure);
      }
      this.pending.clear();
    };

    this.worker = worker;
    return worker;
  }

  private sendRequest<T>(
    payload: DistributiveOmit<WorkerRequest, 'id'>,
    transfer: Transferable[] = [],
    onProgress?: (progress: InspectionProgress) => void,
  ): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    const request = { ...payload, id } as WorkerRequest;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        onProgress,
      });
      worker.postMessage(request, transfer);
    });
  }

  async inspectAndRender(
    documentId: string,
    file: File,
    ruleConfig: PreflightRuleConfig,
    onProgress?: (progress: InspectionProgress) => void,
    targetDpi?: RenderResolutionDpi,
  ): Promise<InspectAndRenderOutput> {
    validateFileSize(file.size);
    const buffer = await file.arrayBuffer();
    return this.sendRequest<InspectAndRenderOutput>(
      {
        type: 'inspect-and-render',
        documentId,
        fileName: file.name,
        buffer,
        declaredSizeBytes: file.size,
        pageIndex: 0,
        ruleConfig,
        targetDpi,
      },
      [buffer],
      onProgress,
    );
  }

  async reInspect(
    documentId: string,
    pageIndex: number,
    ruleConfig: PreflightRuleConfig,
    plateRoleOverrides: PlateRoleOverrides,
    onProgress?: (progress: InspectionProgress) => void,
    targetDpi?: RenderResolutionDpi,
    fileIfReloadNeeded?: File,
  ): Promise<InspectAndRenderOutput> {
    let buffer: ArrayBuffer | undefined;
    const transfer: Transferable[] = [];
    if (fileIfReloadNeeded) {
      validateFileSize(fileIfReloadNeeded.size);
      buffer = await fileIfReloadNeeded.arrayBuffer();
      transfer.push(buffer);
    }

    return this.sendRequest<InspectAndRenderOutput>(
      {
        type: 're-inspect',
        documentId,
        fileName: fileIfReloadNeeded?.name,
        buffer,
        declaredSizeBytes: fileIfReloadNeeded?.size,
        pageIndex,
        ruleConfig,
        plateRoleOverrides,
        targetDpi,
      },
      transfer,
      onProgress,
    );
  }

  async loadAndRender(
    documentId: string,
    file: File,
    pageIndex: number,
    plates: PlateInfo[],
    onProgress?: (progress: InspectionProgress) => void,
    targetDpi?: RenderResolutionDpi,
  ): Promise<RenderPageOutput> {
    validateFileSize(file.size);
    const buffer = await file.arrayBuffer();
    return this.sendRequest<RenderPageOutput>(
      {
        type: 'load-and-render',
        documentId,
        fileName: file.name,
        buffer,
        declaredSizeBytes: file.size,
        pageIndex,
        plates,
        targetDpi,
      },
      [buffer],
      onProgress,
    );
  }

  renderPage(
    documentId: string,
    pageIndex: number,
    plates: PlateInfo[],
    onProgress?: (progress: InspectionProgress) => void,
    targetDpi?: RenderResolutionDpi,
  ): Promise<RenderPageOutput> {
    return this.sendRequest<RenderPageOutput>(
      {
        type: 'render-page',
        documentId,
        pageIndex,
        plates,
        targetDpi,
      },
      [],
      onProgress,
    );
  }

  async generatePdfReport(
    documentId: string,
    result: DocumentInspectionResult,
    profile: CheckProfile,
    onProgress?: (progress: InspectionProgress) => void,
    fileIfReloadNeeded?: File,
    generatedAt?: string,
  ): Promise<Uint8Array> {
    let buffer: ArrayBuffer | undefined;
    const transfer: Transferable[] = [];
    if (fileIfReloadNeeded) {
      validateFileSize(fileIfReloadNeeded.size);
      buffer = await fileIfReloadNeeded.arrayBuffer();
      transfer.push(buffer);
    }

    return this.sendRequest<Uint8Array>(
      {
        type: 'generate-pdf-report',
        documentId,
        fileName: fileIfReloadNeeded?.name,
        buffer,
        declaredSizeBytes: fileIfReloadNeeded?.size,
        result,
        profile,
        generatedAt,
      },
      transfer,
      onProgress,
    );
  }

  clearDocument(): Promise<void> {
    if (!this.worker) return Promise.resolve();
    return this.sendRequest<void>({ type: 'clear-document' });
  }

  dispose(): void {
    const cancelError = new PreflightError(
      'WORKER_ERROR',
      '検版ワーカーが終了したため処理を中断しました。',
      '必要に応じて再度実行してください。',
    );
    for (const entry of this.pending.values()) {
      entry.reject(cancelError);
    }
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
