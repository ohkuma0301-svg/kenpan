import {
  CheckProfile,
  DocumentInspectionResult,
  InspectionProgress,
  PageSeparationData,
  PageThumbnail,
  PlateInfo,
  PlateRoleOverrides,
  PreflightErrorCode,
  PreflightRuleConfig,
  RenderResolutionDpi,
  RenderedPageImage,
} from '../engine/types';

export type WorkerRequest =
  | {
      id: number;
      type: 'inspect-and-render';
      documentId: string;
      fileName: string;
      buffer: ArrayBuffer;
      declaredSizeBytes: number;
      pageIndex: number;
      ruleConfig: PreflightRuleConfig;
      targetDpi?: RenderResolutionDpi;
    }
  | {
      id: number;
      type: 're-inspect';
      documentId: string;
      /** Worker 内キャッシュが別ドキュメントだった場合に 1 パスで差し替える任意バッファ */
      fileName?: string;
      buffer?: ArrayBuffer;
      declaredSizeBytes?: number;
      pageIndex: number;
      ruleConfig: PreflightRuleConfig;
      plateRoleOverrides: PlateRoleOverrides;
      targetDpi?: RenderResolutionDpi;
    }
  | {
      id: number;
      type: 'load-and-render';
      documentId: string;
      fileName: string;
      buffer: ArrayBuffer;
      declaredSizeBytes: number;
      pageIndex: number;
      plates: PlateInfo[];
      targetDpi?: RenderResolutionDpi;
    }
  | {
      id: number;
      type: 'render-page';
      documentId: string;
      pageIndex: number;
      plates: PlateInfo[];
      targetDpi?: RenderResolutionDpi;
    }
  | {
      id: number;
      type: 'generate-pdf-report';
      documentId: string;
      fileName?: string;
      buffer?: ArrayBuffer;
      declaredSizeBytes?: number;
      result: DocumentInspectionResult;
      profile: CheckProfile;
      generatedAt?: string;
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
      separations: PageSeparationData;
      thumbnails?: PageThumbnail[];
    }
  | {
      id: number;
      type: 'rendered';
      rendered: RenderedPageImage;
      separations: PageSeparationData;
    }
  | {
      id: number;
      type: 'pdf-report';
      pdfBuffer: ArrayBuffer;
    }
  | {
      id: number;
      type: 'cleared';
    }
  | {
      id: number;
      type: 'error';
      code: PreflightErrorCode;
      message: string;
      recommendation: string;
    };
