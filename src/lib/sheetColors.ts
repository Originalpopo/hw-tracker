// อ่าน "สีของเครื่องหมายติ๊ก" จากชีตครู
// ไฟล์ CSV ที่ใช้ดึงงานไม่มีข้อมูลสี จึงโหลดชีตทั้งไฟล์แบบ .xlsx (ครั้งเดียวได้ทุกวิชา) มาดูสีเพิ่ม
//   ติ๊กสีดำ = งานเรียบร้อย / ติ๊กสีอื่น (ครูใช้สีส้ม) = ทำแล้วแต่ต้องไปหาครูและแก้ไข
import { inflateRawSync } from 'zlib';

const FETCH_TIMEOUT_MS = 10_000;

interface Cell { value: string; isBoolean: boolean; style: number }
interface SheetFile { name: string; xml: string }
export interface ColorBook { sheets: SheetFile[]; strings: string[]; colored: boolean[] }

const cleanText = (s: string | undefined) => (s || '').trim().replace(/\s+/g, ' ');
// ชื่อแท็บในไฟล์ .xlsx ถูกตัดอักขระพิเศษและยาวได้ไม่เกิน 31 ตัว
const cleanTabName = (s: string) => cleanText(s.replace(/[[\]:*?/\\]/g, '')).slice(0, 31);

function decodeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

const attr = (attrs: string, name: string) => attrs.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1];

/** แตกไฟล์ .xlsx (เป็นไฟล์ zip) -> ฟังก์ชันอ่านไฟล์ข้างในตามชื่อ */
function openZip(buf: Buffer): (path: string) => string | null {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('ไฟล์ .xlsx ไม่ถูกต้อง');
  const entries = new Map<string, { method: number; size: number; offset: number }>();
  let p = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    const nameLen = buf.readUInt16LE(p + 28);
    entries.set(buf.toString('utf8', p + 46, p + 46 + nameLen), {
      method: buf.readUInt16LE(p + 10), size: buf.readUInt32LE(p + 20), offset: buf.readUInt32LE(p + 42),
    });
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return (path) => {
    const e = entries.get(path);
    if (!e) return null;
    const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
    const raw = buf.subarray(start, start + e.size);
    return (e.method === 0 ? raw : inflateRawSync(raw)).toString('utf8');
  };
}

/** สีตัวอักษรที่ "ไม่ใช่ดำ/เทา/ขาว" (ช่องติ๊กใช้สีตัวอักษรของช่อง) */
function isColoredFont(fontXml: string): boolean {
  const color = fontXml.match(/<color\s([^>]*?)\/?>/)?.[1];
  if (!color) return false;
  const rgb = attr(color, 'rgb');
  if (rgb) {
    const [r, g, b] = [0, 2, 4].map(i => parseInt(rgb.slice(-6).slice(i, i + 2), 16));
    return Math.max(r, g, b) - Math.min(r, g, b) > 60;
  }
  // สีจากธีม: 0-3 = ดำ/ขาว, 4 ขึ้นไป = สีเน้น
  return Number(attr(color, 'theme') ?? 0) >= 4;
}

export function parseColorBook(buf: Buffer): ColorBook {
  const read = openZip(buf);
  const styles = read('xl/styles.xml') || '';
  const fonts = (styles.match(/<fonts[\s\S]*?<\/fonts>/)?.[0].match(/<font>[\s\S]*?<\/font>|<font\s*\/>/g) || []).map(isColoredFont);
  const xfs = styles.match(/<cellXfs[\s\S]*?<\/cellXfs>/)?.[0].match(/<xf\s[^>]*>/g) || [];
  const colored = xfs.map(xf => fonts[Number(xf.match(/\sfontId="(\d+)"/)?.[1] ?? 0)] || false);
  if (colored.length === 0) throw new Error('อ่านข้อมูลสีในชีตไม่ได้');

  const strings = ((read('xl/sharedStrings.xml') || '').match(/<si>[\s\S]*?<\/si>|<si\s*\/>/g) || [])
    .map(si => decodeXml([...si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => m[1]).join('')));

  const targets = new Map([...(read('xl/_rels/workbook.xml.rels') || '').matchAll(/<Relationship\s([^>]*?)\/?>/g)]
    .map(m => [attr(m[1], 'Id'), attr(m[1], 'Target')]));
  const sheets: SheetFile[] = [];
  for (const m of (read('xl/workbook.xml') || '').matchAll(/<sheet\s([^>]*?)\/?>/g)) {
    const target = targets.get(attr(m[1], 'r:id'));
    const xml = target && read(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    if (xml) sheets.push({ name: decodeXml(attr(m[1], 'name') || ''), xml });
  }
  return { sheets, strings, colored };
}

export async function fetchColorBook(docId: string): Promise<ColorBook> {
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${docId}/export?format=xlsx`, {
    cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseColorBook(Buffer.from(await res.arrayBuffer()));
}

const columnIndex = (ref: string) =>
  [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

function readRow(book: ColorBook, sheet: SheetFile, rowNumber: number): Map<number, Cell> {
  const cells = new Map<number, Cell>();
  const row = sheet.xml.match(new RegExp(`<row(?=[^>]*\\sr="${rowNumber}")[^>]*?(?:/>|>([\\s\\S]*?)</row>)`))?.[1] || '';
  for (const m of row.matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const raw = m[2]?.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '';
    const type = attr(m[1], 't');
    cells.set(columnIndex(attr(m[1], 'r') || ''), {
      value: type === 's' ? book.strings[Number(raw)] ?? '' : decodeXml(raw),
      isBoolean: type === 'b',
      style: Number(attr(m[1], 's') ?? 0),
    });
  }
  return cells;
}

/**
 * ดูสีติ๊กในแถวของนักเรียน คืนค่า Map: เลขคอลัมน์ (A = 0) -> true = ติ๊กสี (ต้องแก้ไข), false = ติ๊กดำ
 * ช่องที่ตรวจไม่ได้ (หาแท็บไม่เจอ / ชีตเพิ่งถูกแก้ระหว่างดึง) จะไม่อยู่ใน Map - ห้ามเดา
 */
export function readTickColors(book: ColorBook, tabName: string, csv: string[][], rowIndex: number): Map<number, boolean> {
  const result = new Map<number, boolean>();
  const studentName = cleanText(csv[rowIndex]?.[1]);
  if (!studentName) return result;

  // ไฟล์ .xlsx ไม่บอก gid ของแท็บ จึงจับคู่ด้วยชื่อแท็บ หรือไม่ก็ชื่องานในแถวที่ 1 ที่ตรงกันมากที่สุด
  const candidates = book.sheets
    .map(sheet => ({ sheet, row: readRow(book, sheet, rowIndex + 1) }))
    .filter(c => cleanText(c.row.get(1)?.value) === studentName)
    .map(c => {
      const header = readRow(book, c.sheet, 1);
      const sameHeaders = csv[0].filter((h, i) => cleanText(h) && cleanText(h) === cleanText(header.get(i)?.value)).length;
      return { ...c, header, score: sameHeaders + (cleanTabName(c.sheet.name) === cleanTabName(tabName) ? 1000 : 0) };
    })
    .sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best || best.score === 0 || candidates[1]?.score === best.score) return result;

  for (const [col, cell] of best.row) {
    if (!cell.isBoolean || cell.value !== '1') continue;
    if (cleanText(best.header.get(col)?.value) !== cleanText(csv[0][col])) continue;
    result.set(col, book.colored[cell.style] || false);
  }
  return result;
}
