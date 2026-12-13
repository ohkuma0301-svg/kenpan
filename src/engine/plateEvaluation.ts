import { PROCESS_PLATES } from './plateClassifier';
import {
  DocumentInspectionResult,
  InspectionSummary,
  PlateInfo,
  PlateRoleOverrides,
  PreflightIssue,
  PreflightRuleConfig,
} from './types';

export function sortPlates(plates: PlateInfo[]): PlateInfo[] {
  const processOrder = new Map<string, number>(
    PROCESS_PLATES.map((name, idx) => [name, idx]),
  );
  const roleOrder: Record<PlateInfo['role'], number> = {
    process: 0,
    spot: 1,
    white: 2,
    varnish: 3,
    dieline: 4,
  };
  return [...plates].sort((a, b) => {
    const ra = roleOrder[a.role];
    const rb = roleOrder[b.role];
    if (ra !== rb) return ra - rb;
    if (a.kind === 'process' && b.kind === 'process') {
      return (processOrder.get(a.name) ?? 99) - (processOrder.get(b.name) ?? 99);
    }
    return a.name.localeCompare(b.name, 'ja');
  });
}

export function buildPlateCountIssues(
  plates: PlateInfo[],
  ruleConfig: PreflightRuleConfig,
): PreflightIssue[] {
  const printablePlates = plates.filter((p) => p.role !== 'dieline');
  if (printablePlates.length <= ruleConfig.maxPlateCount) {
    return [];
  }
  const names = printablePlates.map((p) => p.name).join(', ');
  return [
    {
      id: 'doc-plate-count-exceeded',
      ruleId: 'plate-count-exceeded',
      pageNumber: 1,
      severity: 'error',
      category: 'plate',
      title: `使用版数が上限を超えています（${printablePlates.length} 版）`,
      detail: `印刷対象版が合計 ${printablePlates.length} 版あります（上限 ${ruleConfig.maxPlateCount} 版）: ${names}`,
      measuredValue: `${printablePlates.length} 版`,
      thresholdValue: `${ruleConfig.maxPlateCount} 版以下`,
      recommendation:
        '不要な特色の統合、CMYK プロセスへの変換、または抜き型・印刷対象外版の役割設定を見直してください。',
    },
  ];
}

export function buildInspectionSummary(
  issues: PreflightIssue[],
  plates: PlateInfo[],
): InspectionSummary {
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  const infoCount = issues.filter((i) => i.severity === 'info').length;
  const printablePlateCount = plates.filter((p) => p.role !== 'dieline').length;
  const status: InspectionSummary['status'] =
    errorCount > 0 ? 'ng' : warningCount > 0 ? 'warning' : 'ok';
  return {
    errorCount,
    warningCount,
    infoCount,
    printablePlateCount,
    status,
  };
}

/**
 * 既存の検査結果に対して版の役割手動変更を適用し、版数判定とサマリーを即時再計算する。
 */
export function reapplyPlateRoles(
  result: DocumentInspectionResult,
  manualOverrides: PlateRoleOverrides,
): DocumentInspectionResult {
  const updatedPlates = sortPlates(
    result.plates.map((plate) => {
      const override = manualOverrides[plate.id] ?? manualOverrides[plate.name];
      if (!override) return plate;
      return {
        ...plate,
        role: override,
        classificationSource: 'manual',
      };
    }),
  );

  const baseIssues = result.issues.filter((i) => i.ruleId !== 'plate-count-exceeded');
  const plateIssues = buildPlateCountIssues(updatedPlates, result.appliedRuleConfig);
  const issues = [...baseIssues, ...plateIssues];
  const summary = buildInspectionSummary(issues, updatedPlates);

  return {
    ...result,
    plates: updatedPlates,
    issues,
    summary,
  };
}
