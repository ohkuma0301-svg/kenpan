import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_PROFILES,
  inspectDocument,
  renderDocumentThumbnails,
} from '../../engine/preflightEngine';
import { createHistoryEntryFromResult } from '../../storage/historyStore';
import {
  AUTO_PURGE_TTL_MS,
  buildPageBadgeSummaries,
  createFileQueueItem,
  findExpiredQueueItemIds,
  purgeQueueItems,
} from '../../storage/sessionQueue';
import { createMultipageMixedStatusPdf } from '../fixtures/multipageFixtures';

describe('チケット 09: 多ページサムネイル・複数ファイルキュー・軽量履歴・自動/即時破棄', () => {
  it('3 ページ異常混在 PDF を全ページ自動検査し、ページ別 NG/警告/OK バッジと軽量サムネイルを生成する', async () => {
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
    // P.1: OK
    expect(badges[0].status).toBe('ok');
    expect(badges[0].errorCount).toBe(0);
    // P.2: RGB 混在で NG
    expect(badges[1].status).toBe('ng');
    expect(badges[1].errorCount).toBeGreaterThanOrEqual(1);
    // P.3: BleedBox 未設定で警告
    expect(badges[2].status).toBe('warning');
    expect(badges[2].warningCount).toBeGreaterThanOrEqual(1);

    const thumbs = await renderDocumentThumbnails(bytes, 120);
    expect(thumbs).toHaveLength(3);
    for (let i = 0; i < 3; i += 1) {
      expect(thumbs[i].pageIndex).toBe(i);
      expect(thumbs[i].pageNumber).toBe(i + 1);
      expect(Math.max(thumbs[i].width, thumbs[i].height)).toBeLessThanOrEqual(120);
      expect(thumbs[i].rgba.length).toBe(thumbs[i].width * thumbs[i].height * 4);
    }
  });

  it('履歴サマリーには軽量メタデータのみ含まれ、元ファイルバイト列・画像・分版データが一切含まれない', async () => {
    const bytes = createMultipageMixedStatusPdf();
    const offset = BUILT_IN_PROFILES.find((p) => p.printMethod === 'offset')!;
    const result = await inspectDocument({
      fileName: 'secret-sku.pdf',
      bytes,
      ruleConfig: offset.rules,
    });

    const entry = createHistoryEntryFromResult(result, offset, '2026-12-14T10:00:00.000Z');
    const serialized = JSON.stringify(entry);
    expect(serialized.length).toBeLessThan(600);
    expect(entry.fileName).toBe('secret-sku.pdf');
    expect(entry.profileName).toBe(offset.name);
    expect(entry.pageCount).toBe(3);
    expect(entry.errorCount).toBe(result.summary.errorCount);
    expect(entry.warningCount).toBe(result.summary.warningCount);
    expect(entry.status).toBe('ng');
    expect('bytes' in entry).toBe(false);
    expect('rgba' in entry).toBe(false);
    expect('thumbnails' in entry).toBe(false);
  });

  it('複数ファイルキューの 24 時間経過自動破棄と手動即時削除で元ファイル参照・サムネイルが完全に空になる', () => {
    const baseMs = Date.parse('2026-12-14T00:00:00.000Z');
    const fileA = new File([new Uint8Array([1, 2, 3])], 'sku-a.pdf', { type: 'application/pdf' });
    const fileB = new File([new Uint8Array([4, 5, 6])], 'sku-b.pdf', { type: 'application/pdf' });

    const itemA = createFileQueueItem(fileA, baseMs);
    const itemB = createFileQueueItem(fileB, baseMs + 12 * 60 * 60 * 1000);
    itemA.thumbnails = [
      { pageIndex: 0, pageNumber: 1, width: 10, height: 10, rgba: new Uint8ClampedArray(400) },
    ];
    itemB.thumbnails = [
      { pageIndex: 0, pageNumber: 1, width: 10, height: 10, rgba: new Uint8ClampedArray(400) },
    ];

    const queue = [itemA, itemB];

    // 25 時間経過後: itemA のみ期限切れ
    const expiredIds = findExpiredQueueItemIds(
      queue,
      baseMs + AUTO_PURGE_TTL_MS + 60 * 60 * 1000,
    );
    expect(expiredIds).toEqual([itemA.id]);

    const afterAutoPurge = purgeQueueItems(queue, new Set(expiredIds));
    expect(afterAutoPurge).toHaveLength(1);
    expect(afterAutoPurge[0].id).toBe(itemB.id);
    expect(itemA.file).toBeNull();
    expect(itemA.thumbnails).toBeUndefined();

    // 手動「データ即時削除」: 全件破棄されキャッシュが空になる
    const afterManualPurge = purgeQueueItems(afterAutoPurge);
    expect(afterManualPurge).toHaveLength(0);
    expect(itemB.file).toBeNull();
    expect(itemB.thumbnails).toBeUndefined();
  });
});
