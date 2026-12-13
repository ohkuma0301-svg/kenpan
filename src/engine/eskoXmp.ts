import { PDFDocument } from 'mupdf';

export interface EskoInkEntry {
  name: string;
  type: string;
  book?: string;
  rgb?: [number, number, number];
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractTagValue(block: string, localName: string): string | undefined {
  const elemRe = new RegExp(`<[a-zA-Z0-9_-]+:${localName}[^>]*>([\\s\\S]*?)</[a-zA-Z0-9_-]+:${localName}>`, 'i');
  const elemMatch = elemRe.exec(block);
  if (elemMatch) {
    return decodeXmlEntities(elemMatch[1].trim());
  }
  const attrRe = new RegExp(`[a-zA-Z0-9_-]+:${localName}\\s*=\\s*"([^"]*)"`, 'i');
  const attrMatch = attrRe.exec(block);
  if (attrMatch) {
    return decodeXmlEntities(attrMatch[1].trim());
  }
  return undefined;
}

/**
 * XMP XML 文字列から Esko PackEdge の `egInk:` インキ定義一覧を抽出する。
 */
export function parseEskoInksFromXmp(xmpXml: string): EskoInkEntry[] {
  if (!xmpXml || !/egInk/i.test(xmpXml)) {
    return [];
  }

  const inks: EskoInkEntry[] = [];
  const inksSectionMatch = /<egInk\d*:inks[^>]*>([\s\S]*?)<\/egInk\d*:inks>/i.exec(xmpXml);
  const scope = inksSectionMatch ? inksSectionMatch[1] : xmpXml;

  const liRegex = /<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>|<rdf:li\b([^>]*)\/>/gi;
  let match: RegExpExecArray | null;
  while ((match = liRegex.exec(scope)) !== null) {
    const block = match[1] ?? match[2] ?? '';
    const name = extractTagValue(block, 'name');
    if (!name) continue;

    const type = (extractTagValue(block, 'type') ?? 'normal').toLowerCase();
    const book = extractTagValue(block, 'book');

    const rRaw = extractTagValue(block, 'r');
    const gRaw = extractTagValue(block, 'g');
    const bRaw = extractTagValue(block, 'b');
    let rgb: [number, number, number] | undefined;
    if (rRaw !== undefined && gRaw !== undefined && bRaw !== undefined) {
      const r = Number(rRaw);
      const g = Number(gRaw);
      const b = Number(bRaw);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        const scale = r <= 1 && g <= 1 && b <= 1 ? 255 : 1;
        rgb = [
          Math.max(0, Math.min(255, Math.round(r * scale))),
          Math.max(0, Math.min(255, Math.round(g * scale))),
          Math.max(0, Math.min(255, Math.round(b * scale))),
        ];
      }
    }

    inks.push({ name, type, book, rgb });
  }

  return inks;
}

/**
 * PDFDocument の Catalog /Metadata ストリームから Esko XMP インキ定義を抽出する。
 */
export function extractEskoInksFromDocument(pdfDoc: PDFDocument): EskoInkEntry[] {
  try {
    const root = pdfDoc.getTrailer().get('Root');
    if (root.isNull()) return [];
    const metadata = root.get('Metadata');
    if (metadata.isNull() || !metadata.isStream()) return [];
    const buf = metadata.readStream();
    try {
      const xml = buf.asString();
      return parseEskoInksFromXmp(xml);
    } finally {
      buf.destroy();
    }
  } catch {
    return [];
  }
}
