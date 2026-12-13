import { describe, expect, it } from 'vitest';
import { classifyPlate } from '../../engine/plateClassifier';
import {
  DEFAULT_PLATE_KEYWORD_RULES,
  compositeSeparations,
  inspectDocument,
  reapplyPlateRoles,
  renderPageSeparations,
  sampleSeparationsAt,
} from '../../engine/preflightEngine';
import {
  createIllustratorKeywordSpotPdf,
  createPackEdgeXmpSpotPdf,
  createStructureIssuesPdf,
} from '../fixtures/preflightFixtures';

describe('チケット 03: 特殊版 3 段識別・分版レンダリング・白版擬似カラー・スポイト', () => {
  describe('特殊版の 3 段識別パイプライン', () => {
    it('PackEdge Esko XMP（egInk:）から白版・抜き型・ニス・特色・プロセスを自動識別する', async () => {
      const bytes = createPackEdgeXmpSpotPdf();
      const result = await inspectDocument({ fileName: 'packedge-sample.pdf', bytes });

      const byName = new Map(result.plates.map((p) => [p.name, p]));

      expect(byName.get('OpaqueWhite')).toMatchObject({
        role: 'white',
        classificationSource: 'esko-xmp',
      });
      expect(byName.get('CAD_Cut')).toMatchObject({
        role: 'dieline',
        classificationSource: 'esko-xmp',
      });
      expect(byName.get('MatteLacquer')).toMatchObject({
        role: 'varnish',
        classificationSource: 'esko-xmp',
      });
      expect(byName.get('PANTONE 485 C')).toMatchObject({
        role: 'spot',
        classificationSource: 'esko-xmp',
      });
      expect(byName.get('Cyan')?.role).toBe('process');
      expect(byName.get('Magenta')?.role).toBe('process');

      // 抜き型（CAD_Cut）は印刷対象版数から除外される（C, M, P485, White, Varnish = 5 版）
      expect(result.summary.printablePlateCount).toBe(5);
    });

    it('Esko XMP がない Illustrator 相当 PDF でも特色名キーワードで白版・抜き型・ニスを自動分類する', async () => {
      const bytes = createIllustratorKeywordSpotPdf();
      const result = await inspectDocument({ fileName: 'illustrator-spots.ai', bytes });

      const byName = new Map(result.plates.map((p) => [p.name, p]));

      expect(byName.get('白版_W')).toMatchObject({
        role: 'white',
        classificationSource: 'keyword-rule',
      });
      expect(byName.get('抜き型_Dieline')).toMatchObject({
        role: 'dieline',
        classificationSource: 'keyword-rule',
      });
      expect(byName.get('OPニス')).toMatchObject({
        role: 'varnish',
        classificationSource: 'keyword-rule',
      });
      expect(byName.get('DIC 120')).toMatchObject({
        role: 'spot',
        classificationSource: 'spot-default',
      });
    });

    it('英語キーワードは単語境界で判定し Biscuit 等を抜き型へ誤分類しない・レイヤー名からも分類できる', () => {
      const biscuit = classifyPlate(
        { name: 'PANTONE Biscuit', kind: 'spot', layerNames: [], usedOnPages: [1] },
        new Map(),
        DEFAULT_PLATE_KEYWORD_RULES,
      );
      expect(biscuit.role).toBe('spot');

      const fromLayer = classifyPlate(
        { name: 'CustomSpot01', kind: 'spot', layerNames: ['抜型レイヤー'], usedOnPages: [1] },
        new Map(),
        DEFAULT_PLATE_KEYWORD_RULES,
      );
      expect(fromLayer.role).toBe('dieline');
      expect(fromLayer.classificationSource).toBe('keyword-rule');
    });

    it('手動で版の役割を「抜き型（印刷対象外）」へ変更すると版数超過判定が即座に再評価される', async () => {
      // 初期状態は 9 版（上限 8 版超過）
      const bytes = createStructureIssuesPdf();
      const initial = await inspectDocument({ fileName: 'issues-sample.pdf', bytes });
      expect(initial.issues.some((i) => i.ruleId === 'plate-count-exceeded')).toBe(true);

      const spotPlate = initial.plates.find((p) => p.name === 'DIC 156');
      expect(spotPlate).toBeDefined();

      const updated = reapplyPlateRoles(initial, { [spotPlate!.id]: 'dieline' });
      const updatedSpot = updated.plates.find((p) => p.id === spotPlate!.id);
      expect(updatedSpot?.role).toBe('dieline');
      expect(updatedSpot?.classificationSource).toBe('manual');
      expect(updated.summary.printablePlateCount).toBe(8);
      expect(updated.issues.some((i) => i.ruleId === 'plate-count-exceeded')).toBe(false);
    });
  });

  describe('分版レンダリング・白版擬似カラー合成・リアルタイムスポイト', () => {
    it('CMYK と特色を個別の分版チャンネルへ分離し、スポイトで正確な網点％と白版除外 TAC を算出する', async () => {
      const bytes = createPackEdgeXmpSpotPdf();
      const inspection = await inspectDocument({ fileName: 'packedge-sample.pdf', bytes });

      const sepData = await renderPageSeparations(bytes, 0, inspection.plates, { targetDpi: 72 });
      expect(sepData.channels.length).toBe(inspection.plates.length);

      // PDF 座標 (60, 120) -> MuPDF 左上原点 y = 283.46 - 120 ≈ 163 (CMYK C=50%, M=30% の矩形中央)
      const cmykSample = sampleSeparationsAt(sepData, inspection.plates, 60, 163);
      const cyanVal = cmykSample.plates.find((p) => p.name === 'Cyan')?.percent ?? 0;
      const magentaVal = cmykSample.plates.find((p) => p.name === 'Magenta')?.percent ?? 0;
      const p485Val = cmykSample.plates.find((p) => p.name === 'PANTONE 485 C')?.percent ?? 0;

      expect(cyanVal).toBeGreaterThan(45);
      expect(cyanVal).toBeLessThan(55);
      expect(magentaVal).toBeGreaterThan(25);
      expect(magentaVal).toBeLessThan(35);
      expect(p485Val).toBe(0);
      // TAC は絵柄版合算（C 50% + M 30% ≈ 80%）。白版は除外される
      expect(cmykSample.tacPercent).toBeGreaterThan(75);
      expect(cmykSample.tacPercent).toBeLessThan(85);

      // PDF 座標 (170, 120) -> MuPDF 左上原点 y ≈ 163 (PANTONE 485 C = 80% の矩形中央)
      const spotSample = sampleSeparationsAt(sepData, inspection.plates, 170, 163);
      const spotP485 = spotSample.plates.find((p) => p.name === 'PANTONE 485 C')?.percent ?? 0;
      const spotCyan = spotSample.plates.find((p) => p.name === 'Cyan')?.percent ?? 0;
      expect(spotP485).toBeGreaterThan(75);
      expect(spotP485).toBeLessThan(85);
      expect(spotCyan).toBe(0);
      expect(spotSample.tacPercent).toBeGreaterThan(75);
      expect(spotSample.tacPercent).toBeLessThan(85);
    });

    it('分版 ON/OFF と白版擬似カラー表示（マゼンタ・チェッカー）が合成ピクセルに反映される', async () => {
      const bytes = createPackEdgeXmpSpotPdf();
      const inspection = await inspectDocument({ fileName: 'packedge-sample.pdf', bytes });
      const sepData = await renderPageSeparations(bytes, 0, inspection.plates, { targetDpi: 72 });

      const p485Plate = inspection.plates.find((p) => p.name === 'PANTONE 485 C')!;
      const whitePlate = inspection.plates.find((p) => p.name === 'OpaqueWhite')!;

      // 全版 ON で PANTONE 485 C (赤系 C1=[0,1,1,0]) 領域は赤くなる
      const allOn = compositeSeparations(sepData, inspection.plates, {
        visiblePlateIds: new Set(inspection.plates.map((p) => p.id)),
        whiteDisplayMode: 'normal',
      });
      const spotOffset = (163 * sepData.width + 170) * 4;
      expect(allOn[spotOffset]).toBeGreaterThan(180); // R 高い
      expect(allOn[spotOffset + 1]).toBeLessThan(100); // G 低い

      // PANTONE 485 C を OFF にすると該当領域は白（白版のみ）になる
      const withoutSpot = compositeSeparations(sepData, inspection.plates, {
        visiblePlateIds: new Set(
          inspection.plates.filter((p) => p.id !== p485Plate.id).map((p) => p.id),
        ),
        whiteDisplayMode: 'normal',
      });
      expect(withoutSpot[spotOffset]).toBeGreaterThan(240);
      expect(withoutSpot[spotOffset + 1]).toBeGreaterThan(240);
      expect(withoutSpot[spotOffset + 2]).toBeGreaterThan(240);

      // 白版のみ ON + マゼンタ擬似カラー表示で白版領域（右上余白など絵柄なし白版エリア: x=250, y=163）がマゼンタ着色される
      const whiteMagenta = compositeSeparations(sepData, inspection.plates, {
        visiblePlateIds: new Set([whitePlate.id]),
        whiteDisplayMode: 'magenta',
      });
      const whiteOnlyOffset = (163 * sepData.width + 250) * 4;
      expect(whiteMagenta[whiteOnlyOffset]).toBeGreaterThan(180); // R
      expect(whiteMagenta[whiteOnlyOffset + 1]).toBeLessThan(160); // G 下がる（マゼンタ）
      expect(whiteMagenta[whiteOnlyOffset + 2]).toBeGreaterThan(150); // B
    });
  });
});
