import {
  DocumentInspectionResult,
  InspectionProgress,
  PreflightErrorCode,
  RenderedPageImage,
} from '../engine/types';

export type WorkerRequest =
  | {
      id: number;
      type: 'inspect-and-render';
      fileName: string;
      buffer: ArrayBuffer;
      declaredSizeBytes: number;
      pageIndex: number;
      targetDpi?: number;
    }
  | {
      id: number;
      type: 'render-page';
      pageIndex: number;
      targetDpi?: number;
    }
  | {
      id: number;
      type: 'clear-document';
    };

export type WorkerResponse =
  | {
      id: number;
      type: 'progress';
      progress: InspectionProgress;
    }
  | {
      id: number;
      type: 'inspected';
      result: DocumentInspectionResult;
      rendered: RenderedPageImage;
    }
  | {
      id: number;
      type: 'rendered';
      rendered: RenderedPageImage;
    }
  | {
      id: number;
      type: 'cleared';
    }
  | {
      id: number;
      type: 'error';
      code: PreflightErrorCode | 'UNKNOWN_ERROR';
      message: string;
      recommendation: string;
    };
