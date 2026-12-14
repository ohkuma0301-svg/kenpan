import { PROCESS_PLATES, isPrintablePlateRole } from './plateClassifier';
import { resolveRuleSeverity } from './profiles';
import {
  DocumentInspectionResult,
  InspectionSummary,
  IssueCategory,
  PassedCheckItem,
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

/**
 * ページ単位で使用されている印刷対象版（抜き型・対象外を除く）を集計し、上限超過ページごとに指摘を生成する。
 */
export function buildPlateCountIssues(
  plates: PlateInfo[],
  pageCount: number,
  ruleConfig: PreflightRuleConfig,
): PreflightIssue[] {
  const severity = resolveRuleSeverity(ruleConfig, 'plateCountExceeded');
  if (!severity) return [];

  const issues: PreflightIssue[] = [];
  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const pagePrintablePlates = plates.filter(
      (p) => isPrintablePlateRole(p.role) && p.usedOnPages.includes(pageNumber),
    );
    if (pagePrintablePlates.length > ruleConfig.maxPlateCount) {
      const names = pagePrintablePlates.map((p) => p.name).join(', ');
      issues.push({
        id: `p${pageNumber}-plate-count-exceeded`,
        ruleId: 'plate-count-exceeded',
        pageNumber,
        severity,
        category: 'plate',
        title: `使用版数が上限を超えています（${pagePrintablePlates.length} 版）`,
        detail: `ページ ${pageNumber} の印刷対象版が合計 ${pagePrintablePlates.length} 版あります（上限 ${ruleConfig.maxPlateCount} 版）: ${names}`,
        measuredValue: `${pagePrintablePlates.length} 版`,
        thresholdValue: `${ruleConfig.maxPlateCount} 版以下`,
        recommendation:
          '不要な特色の統合、CMYK プロセスへの変換、または抜き型・印刷対象外版の役割設定を見直してください。',
      });
    }
  }
  return issues;
}

const CHECK_CATEGORY_OK_META: Array<{
  category: IssueCategory;
  title: string;
  detail: string;
}> = [
  {
    category: 'geometry',
    title: '仕上がり・塗り足し基準 OK',
    detail: 'すべてのページで塗り足し（BleedBox）が基準幅を満たしています。',
  },
  {
    category: 'font',
    title: 'フォント・文字サイズ OK',
    detail: '未アウトライン文字・極小文字の問題は検出されませんでした。',
  },
  {
    category: 'image',
    title: '画像実効解像度 OK',
    detail: 'すべての配置画像が基準解像度（dpi）以上を満たしています。',
  },
  {
    category: 'color',
    title: 'カラー空間 OK',
    detail: 'RGB / Lab の混在は検出されませんでした（CMYK・特色・グレースケールのみ）。',
  },
  {
    category: 'plate',
    title: '使用版数 OK',
    detail: 'すべてのページで印刷対象版数が上限以内に収まっています。',
  },
  {
    category: 'overprint',
    title: '抜き型・白版・オーバープリント OK',
    detail: '抜き型・白版・スミ 100%・リッチブラックに関する設定不備は検出されませんでした。',
  },
  {
    category: 'hairline',
    title: '最小線幅・アウトライン細線 OK',
    detail: '基準未満のヘアラインや潰れリスクのある極細パスは検出されませんでした。',
  },
  {
    category: 'tac',
    title: '総インキ量（TAC）OK',
    detail: '検査エリア内の絵柄版合算インキ量は上限以内に収まっています。',
  },
  {
    category: 'halftone',
    title: '網点（ハイライト・0% 落ち・シャドウ）OK',
    detail: 'ハイライト飛び・0% 落ちハードエッジ・シャドウ潰れは検出されませんでした。',
  },
  {
    category: 'barcode',
    title: 'バーコード印刷適性 OK',
    detail: '検出されたバーコードにチェックディジット・単色版・倍率・余白の問題はありませんでした。',
  },
];

export function buildInspectionSummary(
  issues: PreflightIssue[],
  plates: PlateInfo[],
): InspectionSummary {
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  const printablePlateCount = plates.filter((p) => isPrintablePlateRole(p.role)).length;

  const failedCategories = new Set(
    issues.filter((i) => i.severity === 'error' || i.severity === 'warning').map((i) => i.category),
  );
  const passedChecks: PassedCheckItem[] = CHECK_CATEGORY_OK_META.filter(
    (meta) => !failedCategories.has(meta.category),
  );

  const status: InspectionSummary['status'] =
    errorCount > 0 ? 'ng' : warningCount > 0 ? 'warning' : 'ok';

  return {
    errorCount,
    warningCount,
    okCount: passedChecks.length,
    printablePlateCount,
    status,
    passedChecks,
  };
}

/**
 * 既存の検査結果に対して版の役割手動変更を適用し、ページ単位の版数判定とサマリーを即時再計算する。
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
  const plateIssues = buildPlateCountIssues(
    updatedPlates,
    result.pageCount,
    result.appliedRuleConfig,
  );
  const issues = [...baseIssues, ...plateIssues];
  const summary = buildInspectionSummary(issues, updatedPlates);

  return {
    ...result,
    plates: updatedPlates,
    issues,
    summary,
  };
}
