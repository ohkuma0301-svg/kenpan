import {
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

      if (msg.type === 'cleared') {
        entry.resolve(undefined);
      }
    };

    this.worker.onerror = (err) => {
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
  }

  private sendRequest<T>(
    payload: DistributiveOmit<WorkerRequest, 'id'>,
    transfer: Transferable[] = [],
    onProgress?: (progress: InspectionProgress) => void,
  ): Promise<T> {
    const id = this.nextId++;
    const request = { ...payload, id } as WorkerRequest;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        onProgress,
      });
      this.worker.postMessage(request, transfer);
    });
  }

  async inspectAndRender(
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

  reInspect(
    pageIndex: number,
    ruleConfig: PreflightRuleConfig,
    plateRoleOverrides: PlateRoleOverrides,
    onProgress?: (progress: InspectionProgress) => void,
    targetDpi?: RenderResolutionDpi,
  ): Promise<InspectAndRenderOutput> {
    return this.sendRequest<InspectAndRenderOutput>(
      {
        type: 're-inspect',
        pageIndex,
        ruleConfig,
        plateRoleOverrides,
        targetDpi,
      },
      [],
      onProgress,
    );
  }

  async loadAndRender(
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
    pageIndex: number,
    plates: PlateInfo[],
    onProgress?: (progress: InspectionProgress) => void,
    targetDpi?: RenderResolutionDpi,
  ): Promise<RenderPageOutput> {
    return this.sendRequest<RenderPageOutput>(
      {
        type: 'render-page',
        pageIndex,
        plates,
        targetDpi,
      },
      [],
      onProgress,
    );
  }

  clearDocument(): Promise<void> {
    return this.sendRequest<void>({ type: 'clear-document' });
  }

  dispose(): void {
    this.worker.terminate();
    this.pending.clear();
  }
}
