// จับคู่ "งานในชีตครูรอบนี้" กับ "ของเดิมที่บันทึกไว้"
// ยึดชื่องานก่อนตำแหน่งช่อง เพราะครูแทรก/ลบ/ย้ายคอลัมน์ได้ (ตำแหน่งเลื่อน แต่ชื่องานเดิม)

interface SheetColumn { id: string; subject: string; column_name: string }
interface SavedItem { colId?: string | null; subject: string; name: string }

const cleanName = (s: string | undefined) => (s || '').trim().replace(/\s+/g, ' ');

/** ส่วนที่บอกว่าเป็นชีตไหน (id คอลัมน์ตัดเลขช่องท้ายออก) */
export const sheetOfColumnId = (colId: string) => colId.replace(/_col\d+$/, '');

/**
 * คืนค่า Map: id คอลัมน์ -> ของเดิมที่คู่กัน (ไม่มีคู่ = งานใหม่)
 * ถ้าของเดิมซ้ำกัน ตัวที่อยู่ก่อนใน saved ได้คู่ก่อน
 */
export function matchColumns<T extends SavedItem>(cols: SheetColumn[], saved: T[]): Map<string, T> {
  const result = new Map<string, T>();
  const used = new Set<T>();
  const sameName = (c: SheetColumn, s: T) => cleanName(c.column_name) === cleanName(s.name);
  const sameSheet = (c: SheetColumn, s: T) => !!s.colId && sheetOfColumnId(s.colId) === sheetOfColumnId(c.id);

  const pass = (test: (c: SheetColumn, s: T) => boolean) => {
    for (const c of cols) {
      if (result.has(c.id)) continue;
      const found = saved.find(s => !used.has(s) && test(c, s));
      if (found) { result.set(c.id, found); used.add(found); }
    }
  };

  // 1. ช่องเดิม ชื่อเดิม
  pass((c, s) => s.colId === c.id && sameName(c, s));
  // 2. ชื่อเดิม แต่ย้ายช่อง
  pass((c, s) => sameName(c, s) && (sameSheet(c, s) || s.subject === c.subject));
  // 3. ช่องเดิม แต่ครูแก้ชื่องาน (เฉพาะเมื่อชื่อเก่าไม่มีในชีตนั้นแล้ว ไม่งั้นคืองานคนละชิ้น)
  pass((c, s) => s.colId === c.id && !cols.some(o => sameSheet(o, s) && sameName(o, s)));

  return result;
}
