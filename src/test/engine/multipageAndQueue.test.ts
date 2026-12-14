import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FileQueueBar } from '../../components/FileQueueBar';
import { HistoryModal } from '../../components/HistoryModal';
import { PageThumbnailList } from '../../components/PageThumbnailList';
import { RightInspector } from '../../components/RightInspector';
import {
  BUILT_IN_PROFILES,
  inspectDocument,
  renderDocumentPage,
  renderDocumentThumbnails,
  renderPageSeparations,
} from '../../engine/preflightEngine';
import { createHistoryEntryFromResult, sortHistoryDesc } from '../../storage/historyStore';
import {
  AUTO_PURGE_TTL_MS,
  buildPageBadgeSummaries,
  createFileQueueItem,
  findExpiredQueueItemIds,
  purgeQueueItems,
  releaseQueueItemReferences,
} from '../../storage/sessionQueue';
import { createMultipageMixedStatusPdf } from '../fixtures/multipageFixtures';
import { createCleanThickLinesPdf } from '../fixtures/hairlineFixtures';

describe('チケット 09: 多ページサムネイル・複数ファイルキュー・軽量履歴・自動/即時破棄・UI 統合', () => {
  it('3 ページ異常混在 PDF を全ページ自動検査し、ページ別 NG/警告/OK バッジ・サムネイル・連続ページ切替レンダリングが正常動作する', async () => {
    const bytes = createMultipageMixedStatusPdf();
    const offset = BUILT_IN_PROFILES.find((p) => p.printMethod === 'offset')!;
    const result = await inspectDocument({
      fileName: 'multipage-3p.pdf',
      bytes,
      ruleConfig: offset.rules,
    });

    expect(result.pageCount).toBe(3);

    const badges = buildPageBadgeSummaries(result);
    expect(badges).toHaveLength(3);
    expect(badges[0].status).toBe('ok');
    expect(badges[1].status).toBe('ng');
    expect(badges[2].status).toBe('warning');

    const thumbs = await renderDocumentThumbnails(bytes, 120);
    expect(thumbs).toHaveLength(3);
    for (let i = 0; i < 3; i += 1) {
      expect(thumbs[i].pageIndex).toBe(i);
      expect(thumbs[i].pageNumber).toBe(i + 1);
      expect(Math.max(thumbs[i].width, thumbs[i].height)).toBeLessThanOrEqual(120);
      expect(thumbs[i].rgba.length).toBe(thumbs[i].width * thumbs[i].height * 4);

      // ページ切替レンダリングと分版レンダリングが全ページで連続成功すること
      const rendered = await renderDocumentPage(bytes, i, { targetDpi: 150 });
      const seps = await renderPageSeparations(bytes, i, result.plates, { targetDpi: 150 });
      expect(rendered.width).toBeGreaterThan(0);
      expect(seps.width).toBe(rendered.width);
    }

    // UI 統合検証: PageThumbnailList に全ページ番号と NG / 警告 / OK バッジが描画されること
    const thumbHtml = renderToStaticMarkup(
      createElement(PageThumbnailList, {
        document: result,
        thumbnails: thumbs,
        activePageIndex: 1,
        isLoading: false,
        onChangePage: () => {},
      }),
    );
    expect(thumbHtml).toContain('ページ一覧 (3)');
    expect(thumbHtml).toContain('P.1');
    expect(thumbHtml).toContain('P.2');
    expect(thumbHtml).toContain('P.3');
    expect(thumbHtml).toContain('NG ');
    expect(thumbHtml).toContain('警告 ');
    expect(thumbHtml).toContain('OK');

    // UI 統合検証: RightInspector で currentPageOnly=true にすると P.2 の指摘のみ表示されること
    const inspectorP2Html = renderToStaticMarkup(
      createElement(RightInspector, {
        document: result,
        activePageIndex: 1,
        selectedIssueId: null,
        selectedBarcodeId: null,
        textUnitMode: 'pt',
        currentPageOnly: true,
        onChangeCurrentPageOnly: () => {},
        onSelectIssue: () => {},
        onSelectBarcode: () => {},
      }),
    );
    expect(inspectorP2Html).toContain('P.2 のみ');
    expect(inspectorP2Html).toContain('RGB');
  });

  it('複数 PDF ファイルの連続検査・キュー切替表示・軽量履歴サマリー（元データ非含有）が正しく機能する', async () => {
    const bytesA = createMultipageMixedStatusPdf();
    const bytesB = createCleanThickLinesPdf();
    const offset = BUILT_IN_PROFILES.find((p) => p.printMethod === 'offset')!;

    const resultA = await inspectDocument({
      fileName: 'sku-a.pdf',
      bytes: bytesA,
      ruleConfig: offset.rules,
    });
    const resultB = await inspectDocument({
      fileName: 'sku-b.pdf',
      bytes: bytesB,
      ruleConfig: offset.rules,
    });

    const itemA = createFileQueueItem(new File([new Uint8Array(bytesA)], 'sku-a.pdf'));
    itemA.status = 'done';
    itemA.result = resultA;
    const itemB = createFileQueueItem(new File([new Uint8Array(bytesB)], 'sku-b.pdf'));
    itemB.status = 'done';
    itemB.result = resultB;

    // UI 統合検証: FileQueueBar に複数ファイルと各判定バッジが描画されること
    const queueHtml = renderToStaticMarkup(
      createElement(FileQueueBar, {
        items: [itemA, itemB],
        activeQueueId: itemA.id,
        isBusy: false,
        onSelectQueueItem: () => {},
        onRemoveQueueItem: () => {},
      }),
    );
    expect(queueHtml).toContain('キュー (2/2)');
    expect(queueHtml).toContain('sku-a.pdf');
    expect(queueHtml).toContain('sku-b.pdf');
    expect(queueHtml).toContain('NG ');
    expect(queueHtml).toContain('OK');

    // 履歴サマリー生成と降順ソート、元データ・画像が一切含まれないこと
    const histA = createHistoryEntryFromResult(resultA, offset, '2026-12-14T10:00:00.000Z');
    const histB = createHistoryEntryFromResult(resultB, offset, '2026-12-14T11:00:00.000Z');
    const sorted = sortHistoryDesc([histA, histB]);
    expect(sorted[0].fileName).toBe('sku-b.pdf');
    expect(sorted[1].fileName).toBe('sku-a.pdf');

    const serialized = JSON.stringify(histA);
    expect(serialized.length).toBeLessThan(600);
    expect('bytes' in histA).toBe(false);
    expect('rgba' in histA).toBe(false);
    expect('thumbnails' in histA).toBe(false);

    // UI 統合検証: HistoryModal がダイアログ属性・機密保護案内・履歴項目を描画すること
    const historyHtml = renderToStaticMarkup(
      createElement(HistoryModal, {
        entries: sorted,
        onClose: () => {},
        onDeleteEntry: async () => {},
        onClearAll: async () => {},
      }),
    );
    expect(historyHtml).toContain('role="dialog"');
    expect(historyHtml).toContain('aria-modal="true"');
    expect(historyHtml).toContain('元ファイルデータ・プレビュー画像・分版データは永続保存されません');
    expect(historyHtml).toContain('sku-a.pdf');
    expect(historyHtml).toContain('sku-b.pdf');
  });

  it('24 時間自動破棄（実行中除外）と手動即時削除で不変配列から除外され、参照解放後に元データとサムネイルが空になる', () => {
    const baseMs = Date.parse('2026-12-14T00:00:00.000Z');
    const fileA = new File([new Uint8Array([1, 2, 3])], 'sku-a.pdf', { type: 'application/pdf' });
    const fileB = new File([new Uint8Array([4, 5, 6])], 'sku-b.pdf', { type: 'application/pdf' });
    const fileC = new File([new Uint8Array([7, 8, 9])], 'sku-c.pdf', { type: 'application/pdf' });

    const itemA = createFileQueueItem(fileA, baseMs);
    itemA.status = 'done';
    itemA.thumbnails = [
      { pageIndex: 0, pageNumber: 1, width: 10, height: 10, rgba: new Uint8ClampedArray(400) },
    ];

    const itemB = createFileQueueItem(fileB, baseMs + 12 * 60 * 60 * 1000);
    itemB.status = 'done';
    itemB.thumbnails = [
      { pageIndex: 0, pageNumber: 1, width: 10, height: 10, rgba: new Uint8ClampedArray(400) },
    ];

    // 25 時間経過していても実行中（inspecting）の項目は自動破棄対象から除外されること
    const itemC = createFileQueueItem(fileC, baseMs);
    itemC.status = 'inspecting';

    const queue = [itemA, itemB, itemC];

    const expiredIds = findExpiredQueueItemIds(
      queue,
      baseMs + AUTO_PURGE_TTL_MS + 60 * 60 * 1000,
    );
    expect(expiredIds).toEqual([itemA.id]);

    const afterAutoPurge = purgeQueueItems(queue, new Set(expiredIds));
    expect(afterAutoPurge).toHaveLength(2);
    // 不変フィルタなので releaseQueueItemReferences を呼ぶまで元オブジェクトは破壊されない
    expect(itemA.file).not.toBeNull();
    releaseQueueItemReferences([itemA]);
    expect(itemA.file).toBeNull();
    expect(itemA.thumbnails).toBeUndefined();

    // 手動「データ即時削除」: 全件破棄されキャッシュが空になる
    const afterManualPurge = purgeQueueItems(afterAutoPurge);
    releaseQueueItemReferences(afterAutoPurge);
    expect(afterManualPurge).toHaveLength(0);
    expect(itemB.file).toBeNull();
    expect(itemB.thumbnails).toBeUndefined();
    expect(itemC.file).toBeNull();
  });
});
