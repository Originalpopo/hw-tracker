// กติกากลางของงานจากครู - ใช้ร่วมกันทุกหน้า (งานค้างจากครู / งานทั้งหมด / ภาพรวม)
//
// ขั้นตอนงาน:
//   ครูสั่งงาน (มีเด็กอย่างน้อย 1 คนถูกติ๊กในชีต) -> เด็ก "ยังไม่ทำ"
//   -> เด็กกด "ทำเสร็จแล้ว" = รอครูติ๊ก (เราตรวจไม่ได้ว่าส่งจริงไหม รู้ได้จากติ๊กครูเท่านั้น)
//   -> ครูติ๊ก (สีดำ) ในชีต = จบงาน
//   -> ครูติ๊กสีส้ม = "ต้องแก้ไข" -> เด็กกด "แก้ไขเสร็จแล้ว" = รอครูเปลี่ยนเป็นติ๊กดำ
// ไม่นับ/ไม่แสดงว่าค้างหรือรอมากี่วัน (ผู้ใช้ขอเอาออกทั้งเว็บ 2026-12-26)
import { ChildTask, TeacherColumn } from './db';

/** เด็กกด "ทำเสร็จแล้ว" แล้ว และกำลังรอครูติ๊ก ('Done' คือสถานะจากระบบเดิมที่แยกจังหวะ "รอส่ง" ไว้ - นับรวมด้วย) */
export function isWaitingForTeacher(task: ChildTask | undefined | null): boolean {
  return !!task && (task.status === 'Submitted' || task.status === 'Done');
}

/**
 * งานที่ต้องแก้ไข: ครูติ๊กเป็นสีส้ม หรือกด "ครูให้แก้ไข" เอง (รอบที่ 2 ขึ้นไป)
 * Rework ที่ไม่มีเลขรอบ = ของเดิมตอนครูเอาติ๊กออก -> เป็นแค่งานยังไม่ทำ
 * และเด็กยังไม่ได้กด "แก้ไขเสร็จแล้ว"
 */
export function isNeedsFix(col: TeacherColumn | undefined | null, task: ChildTask | undefined | null): boolean {
  if (!col || col.is_checked || isWaitingForTeacher(task)) return false;
  return !!col.needs_fix || (task?.status === 'Rework' && (task.revision_count || 1) > 1);
}

function toMillis(v: unknown): number {
  if (!v) return 0;
  if (v instanceof Date) return v.getTime();
  const t = v as { toMillis?: () => number; seconds?: number };
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  return 0;
}

/**
 * เวลาที่เด็กกด "ทำเสร็จแล้ว" ครั้งล่าสุด (ms)
 * ดูจากประวัติ (submitted / parent_reviewed) ก่อน ถ้าไม่มีประวัติใช้ updated_at แทน
 */
export function waitingSince(task: ChildTask): number {
  const history = task.revision_history || [];
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (h.action === 'submitted' || h.action === 'parent_reviewed') return h.timestamp;
  }
  return toMillis(task.updated_at) || toMillis(task.created_at);
}

/**
 * % ความคืบหน้าที่แสดง = งานที่ครูติ๊กแล้ว + งานที่ทำเสร็จแล้วรออัปเดต (เป็นกำลังใจให้ลูก)
 * ขึ้น 100% เฉพาะเมื่อครบจริง ไม่ปัดเศษขึ้น
 */
export function progressOf(done: number, total: number): number {
  if (total === 0) return 0;
  return done >= total ? 100 : Math.min(99, Math.round((done / total) * 100));
}
