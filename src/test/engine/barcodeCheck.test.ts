import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_PROFILES,
  inspectDocument,
  verifyBarcodeCheckDigit,
} from '../../engine/preflightEngine';
import {
  createBarcodeIssuesPdf,
  createCleanBarcodesPdf,
  createMultiFormatAndSpotBarcodePdf,
} from '../fixtures/barcodeFixtures';

describe('チケット 08: バーコード印刷適性チェック（JAN/EAN・ITF・Code128・QR）', () => {
  it('正常単色 JAN-13（白版全面下引き付き）と正常サイズ QR コードをデコードし、誤検知ゼロで合格判定になる', async () => {
    const bytes = await createCleanBarcodesPdf();
    const gravure = BUILT_IN_PROFILES.find((p) => p.printMethod === 'gravure')!;
    const result = await inspectDocument({
      fileName: 'clean-barcodes.pdf',
      bytes,
      ruleConfig: gravure.rules,
    });

    expect(result.barcodes.length).toBeGreaterThanOrEqual(2);

    const jan = result.barcodes.find((b) => b.format === 'EAN-13');
    expect(jan).toBeDefined();
    expect(jan?.text).toBe('4901234567894');
    expect(jan?.checkDigitValid).toBe(true);
    expect(jan?.magnification).toBeGreaterThan(0.9);
    // 白版全面下引きがあっても絵柄版は Black 単色（1 版）として判定されること
    expect(jan?.usedArtworkPlates.length).toBe(1);
    expect(jan?.usedArtworkPlates[0].plateName).toBe('Black');

    const qr = result.barcodes.find((b) => b.format === 'QRCode');
    expect(qr).toBeDefined();
    expect(qr?.text).toBe('https://kenpan.example/ok');

    const barcodeIssues = result.issues.filter((i) => i.category === 'barcode');
    expect(barcodeIssues).toHaveLength(0);
  });

  it('4 色掛け合わせ・縮小倍率不足・クワイエットゾーン不足・極小 QR・ITF チェックディジット不正をすべて座標付きで検出する', async () => {
    const bytes = await createBarcodeIssuesPdf();
    const gravure = BUILT_IN_PROFILES.find((p) => p.printMethod === 'gravure')!;
    const result = await inspectDocument({
      fileName: 'barcode-issues.pdf',
      bytes,
      ruleConfig: gravure.rules,
    });

    // 1. 4 色掛け合わせ JAN-13（4901234567894）+ barcodeId 紐付け
    const multiPlate = result.issues.find(
      (i) => i.ruleId === 'barcode-multi-plate' && i.detail.includes('4901234567894'),
    );
    expect(multiPlate).toBeDefined();
    expect(multiPlate?.bboxPt).toBeDefined();
    expect(multiPlate?.barcodeId).toBeDefined();
    expect(multiPlate?.detail).toContain('Cyan');
    expect(multiPlate?.detail).toContain('Black');

    // 2. 縮小倍率不足 JAN-13（4901234567801、約 0.65 倍 < 0.80 倍）
    const smallJan = result.issues.find(
      (i) => i.ruleId === 'barcode-size-too-small' && i.detail.includes('4901234567801'),
    );
    expect(smallJan).toBeDefined();
    expect(smallJan?.bboxPt).toBeDefined();

    // 3. クワイエットゾーン不足 JAN-13（4901234567818）
    const quietZone = result.issues.find(
      (i) => i.ruleId === 'barcode-quiet-zone-insufficient' && i.detail.includes('4901234567818'),
    );
    expect(quietZone).toBeDefined();
    expect(quietZone?.bboxPt).toBeDefined();

    // 4. 極小 QR コード（7×7mm < 10mm）
    const smallQr = result.issues.find(
      (i) => i.ruleId === 'barcode-size-too-small' && i.detail.includes('QRCode'),
    );
    expect(smallQr).toBeDefined();
    expect(smallQr?.bboxPt).toBeDefined();

    // 5. ITF-14 チェックディジット不正（14901234567899）
    const badCheckDigit = result.issues.find(
      (i) => i.ruleId === 'barcode-check-digit-invalid' && i.detail.includes('14901234567899'),
    );
    expect(badCheckDigit).toBeDefined();
    expect(badCheckDigit?.severity).toBe('error');
    expect(badCheckDigit?.bboxPt).toBeDefined();
  });

  it('JAN/EAN-13・JAN/EAN-8・ITF-14 のモジュラス 10 ウェイト 3:1 チェックディジット検証関数が正確に判定する', () => {
    expect(verifyBarcodeCheckDigit('EAN-13', '4901234567894', true)).toBe(true);
    expect(verifyBarcodeCheckDigit('EAN-13', '4901234567890', true)).toBe(false);
    expect(verifyBarcodeCheckDigit('EAN-8', '49123456', true)).toBe(true);
    expect(verifyBarcodeCheckDigit('EAN-8', '49123459', true)).toBe(false);
    expect(verifyBarcodeCheckDigit('ITF', '14901234567891', true)).toBe(true);
    expect(verifyBarcodeCheckDigit('ITF', '14901234567899', true)).toBe(false);
    // 14/16/18 桁以外の任意偶数桁 ITF は固定チェックディジット対象外（null）
    expect(verifyBarcodeCheckDigit('ITF', '1234567890', true)).toBeNull();
    expect(verifyBarcodeCheckDigit('Code128', 'KENPAN-128', true)).toBeNull();
  });

  it('JAN/EAN-8・Code128・明るい黄色系単一特色バーコードを検出し、バー直近の細い罫線枠もクワイエットゾーン不足として検出する', async () => {
    const bytes = await createMultiFormatAndSpotBarcodePdf();
    const gravure = BUILT_IN_PROFILES.find((p) => p.printMethod === 'gravure')!;
    const result = await inspectDocument({
      fileName: 'multi-format-spot-barcodes.pdf',
      bytes,
      ruleConfig: gravure.rules,
    });

    // 1. EAN-8 検出
    const ean8 = result.barcodes.find((b) => b.format === 'EAN-8');
    expect(ean8?.text).toBe('49123456');
    expect(ean8?.checkDigitValid).toBe(true);

    // 2. Code128 検出
    const code128 = result.barcodes.find((b) => b.format === 'Code128' && b.text === 'KENPAN-128');
    expect(code128).toBeDefined();
    expect(code128?.checkDigitValid).toBeNull();

    // 3. 明るい黄色系単一特色（PANTONE 109 C）JAN-13 が検出され、1 版単色として複数版誤検知しないこと
    const spotJan = result.barcodes.find(
      (b) => b.format === 'EAN-13' && b.text === '4901234567894',
    );
    expect(spotJan).toBeDefined();
    expect(spotJan?.usedArtworkPlates).toHaveLength(1);
    expect(spotJan?.usedArtworkPlates[0].plateName).toBe('PANTONE 109 C');
    expect(
      result.issues.some((i) => i.ruleId === 'barcode-multi-plate' && i.barcodeId === spotJan?.id),
    ).toBe(false);

    // 4. バー直近 1.5mm の細い罫線枠（幅 0.35mm）を飛び越さず右側クワイエットゾーン不足として検出すること
    const thinQz = result.issues.find(
      (i) => i.ruleId === 'barcode-quiet-zone-insufficient' && i.detail.includes('4901234567825'),
    );
    expect(thinQz).toBeDefined();
    expect(thinQz?.title).toContain('右');
  });
});
