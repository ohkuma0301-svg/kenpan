import {
  DocumentInspectionResult,
  InspectionProgress,
  PageSeparationData,
  PlateInfo,
  PlateRoleOverrides,
  PreflightErrorCode,
  PreflightRuleConfig,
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
      ruleConfig: PreflightRuleConfig;
    }
  | {
      id: number;
      type: 're-inspect';
      pageIndex: number;
      ruleConfig: PreflightRuleConfig;
      plateRoleOverrides: PlateRoleOverrides;
    }
  | {
      id: number;
      type: 'render-page';
      pageIndex: number;
      plates: PlateInfo[];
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
    }
  | {
      id: number;
      type: 'rendered';
      rendered: RenderedPageImage;
      separations: PageSeparationData;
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
