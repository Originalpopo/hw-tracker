import { db } from "./firebase";
import { 
  collection, 
  doc, 
  getDocs, 
  getDoc, 
  addDoc, 
  updateDoc, 
  deleteDoc, 
  query, 
  where,
  setDoc,
  writeBatch,
  runTransaction,
  serverTimestamp,
  Timestamp
} from "firebase/firestore";

// --- Types ---

export type TaskStatus = 'Todo' | 'In Progress' | 'Done' | 'Submitted' | 'Verified' | 'Rework';

export interface TaskRevisionEvent {
  revision: number;
  action: 'created' | 'submitted' | 'parent_reviewed' | 'rework_requested' | 'teacher_linked' | 'verified';
  note?: string;
  timestamp: number; // Unix timestamp in milliseconds
}

export interface ChildTask {
  id?: string;
  subject: string;
  task_name: string;
  original_personal_name?: string; // Original personal draft name (e.g. 'a') before linking with teacher master ('A')
  status: TaskStatus;
  created_at: Timestamp | Date;
  updated_at: Timestamp | Date;
  teacher_column_id?: string | null;
  student_name: string; // The child's name for filtering
  date?: string; // Legacy Date of the task (e.g., YYYY-MM-DD)
  assigned_date?: string; // วันที่มอบหมาย (e.g., YYYY-MM-DD)
  due_date?: string; // กำหนดส่งงาน (e.g., YYYY-MM-DD)
  note?: string; // Additional details for the task
  task_type?: 'official' | 'personal'; // Type of task: official from Google Sheet or personal note
  tags?: string[]; // Custom tags e.g. ['งานในคาบ', 'การบ้าน']
  revision_count?: number; // Revision / Rework iteration counter (1 for draft, 2 for first rework, etc.)
  revision_history?: TaskRevisionEvent[]; // Timeline history logs of revisions and actions
}

export interface TeacherColumn {
  id: string; // Usually a combination of subject + column_name
  subject: string;
  column_name: string;
  is_checked: boolean; // ครูติ๊กเรียบร้อย (ติ๊กสีส้ม = ยังไม่เรียบร้อย -> false และ needs_fix = true)
  needs_fix?: boolean; // ครูติ๊กเป็นสีอื่นที่ไม่ใช่ดำ: ทำแล้วแต่ต้องไปหาครูและแก้ไข
  last_synced: Timestamp | Date;
  student_name: string; // The child's name for filtering
  sequence?: number; // Order index from Google Sheet
  first_seen_at?: number; // Timestamp of when the task was first seen
}

/**
 * "งานของฉัน" - งานรายวันที่บันทึกเอง แยกขาดจากงานในชีตครู (คนละ collection)
 * การดึงข้อมูลจากชีตครูไม่แตะ collection นี้เลย
 */
export type MyTaskKind = 'in_class' | 'homework';
export interface MyTask {
  id?: string;
  student_name: string;
  subject: string;
  kind: MyTaskKind; // งานในคาบ / การบ้าน
  detail: string; // รายละเอียดงาน
  assigned_date: string; // วันที่สั่ง YYYY-MM-DD
  due_date?: string; // กำหนดส่ง YYYY-MM-DD (ไม่บังคับ)
  status: 'todo' | 'done';
  done_at?: number | null; // ms - กด "ทำเสร็จแล้ว" ครั้งล่าสุด (ใช้เรียงคอลัมน์ทำเสร็จแล้ว)
  rework_count?: number; // ครูให้แก้ไขกี่ครั้ง
  created_at?: number; // ms
  updated_at?: number; // ms
}

// --- Collections ---
const CHILD_TASKS_COLLECTION = "hw_child_tasks";
const TEACHER_COLUMNS_COLLECTION = "hw_teacher_columns";
const MY_TASKS_COLLECTION = "hw_my_tasks";

export async function getMyTasks(studentName: string): Promise<MyTask[]> {
  if (!studentName) return [];
  const snap = await getDocs(query(collection(db, MY_TASKS_COLLECTION), where("student_name", "==", studentName)));
  return snap.docs.map(d => ({ ...(d.data() as MyTask), id: d.id }));
}

export async function addMyTask(task: Omit<MyTask, 'id' | 'created_at' | 'updated_at'>): Promise<string> {
  const now = Date.now();
  // Firestore ไม่รับค่า undefined - ตัดทิ้งก่อนบันทึก
  const clean = Object.fromEntries(Object.entries(task).filter(([, v]) => v !== undefined));
  const ref = await addDoc(collection(db, MY_TASKS_COLLECTION), { ...clean, created_at: now, updated_at: now });
  return ref.id;
}

export async function updateMyTask(id: string, data: Partial<MyTask>) {
  const clean = Object.fromEntries(Object.entries(data).filter(([k, v]) => v !== undefined && k !== 'id'));
  await updateDoc(doc(db, MY_TASKS_COLLECTION, id), { ...clean, updated_at: Date.now() });
}

export async function deleteMyTask(id: string) {
  await deleteDoc(doc(db, MY_TASKS_COLLECTION, id));
}

// --- Utility Functions ---

/**
 * Fetch all tasks for a specific child
 */
export async function getChildTasks(studentName: string): Promise<ChildTask[]> {
  return hideDuplicateTasks(await getAllChildTasks(studentName));
}

/** เหมือน getChildTasks แต่รวมชิ้นที่ซ้ำ (ซ่อนอยู่) ด้วย - ใช้ตอนดึงข้อมูลจากครูเท่านั้น */
export async function getAllChildTasks(studentName: string): Promise<ChildTask[]> {
  if (!studentName) return [];
  const q = query(
    collection(db, CHILD_TASKS_COLLECTION),
    where("student_name", "==", studentName)
  );
  const querySnapshot = await getDocs(q);
  return querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as ChildTask));
}

/**
 * งานในชีตครู 1 ช่อง ต้องมีงานฝั่งเด็กแค่ 1 ชิ้น - ถ้ามีซ้ำ (เคยเกิดตอนดึงข้อมูลซ้อนกัน) ใช้ชิ้นเดียว
 * เลือกชิ้นที่เด็กทำไปแล้วมากสุด (มีประวัติมากสุด แล้วค่อยดูที่แก้ล่าสุด) ชิ้นที่เหลือแค่ไม่แสดง ไม่ได้ลบ
 */
export function hideDuplicateTasks(tasks: ChildTask[]): ChildTask[] {
  const millis = (t: ChildTask) => (t.updated_at as Timestamp | undefined)?.toMillis?.() || 0;
  const isBetter = (a: ChildTask, b: ChildTask) => {
    const history = (a.revision_history?.length || 0) - (b.revision_history?.length || 0);
    if (history !== 0) return history > 0;
    if (millis(a) !== millis(b)) return millis(a) > millis(b);
    return (a.id || '') < (b.id || '');
  };
  const best = new Map<string, ChildTask>();
  for (const t of tasks) {
    if (!t.teacher_column_id) continue;
    const current = best.get(t.teacher_column_id);
    if (!current || isBetter(t, current)) best.set(t.teacher_column_id, t);
  }
  return tasks.filter(t => !t.teacher_column_id || best.get(t.teacher_column_id) === t);
}

/**
 * Add a new task for a child
 */
export async function addChildTask(task: Omit<ChildTask, "id" | "created_at" | "updated_at">) {
  const docRef = await addDoc(collection(db, CHILD_TASKS_COLLECTION), {
    ...task,
    created_at: serverTimestamp(),
    updated_at: serverTimestamp()
  });
  return docRef.id;
}

/**
 * สร้างงานด้วยรหัสที่กำหนดเอง ถ้ามีรหัสนี้อยู่แล้วจะไม่ทำอะไร (ไม่ทับของเดิม)
 * ใช้ตอนดึงข้อมูลจากครู: ดึงซ้อนกันกี่รอบก็ได้งานชิ้นเดียว
 */
export async function createChildTaskOnce(taskId: string, task: Omit<ChildTask, "id" | "created_at" | "updated_at">) {
  const docRef = doc(db, CHILD_TASKS_COLLECTION, taskId);
  await runTransaction(db, async (tx) => {
    const existing = await tx.get(docRef);
    if (existing.exists()) return;
    tx.set(docRef, { ...task, created_at: serverTimestamp(), updated_at: serverTimestamp() });
  });
}

/**
 * Update a child's task status
 */
export async function updateChildTaskStatus(taskId: string, status: TaskStatus) {
  const docRef = doc(db, CHILD_TASKS_COLLECTION, taskId);
  await updateDoc(docRef, {
    status,
    updated_at: serverTimestamp()
  });
}

/**
 * Update a child's task (generic)
 */
export async function updateChildTask(taskId: string, data: Partial<ChildTask>) {
  const docRef = doc(db, CHILD_TASKS_COLLECTION, taskId);
  await updateDoc(docRef, {
    ...data,
    updated_at: serverTimestamp()
  });
}

/**
 * Delete a child's task
 */
export async function deleteChildTask(taskId: string) {
  const docRef = doc(db, CHILD_TASKS_COLLECTION, taskId);
  await deleteDoc(docRef);
}

/**
 * Clear ALL tasks for a specific child (Danger zone)
 */
export async function clearAllChildTasks(studentName: string, subject?: string) {
  if (!studentName) return;
  
  const q = (subject && subject !== 'All') 
    ? query(
        collection(db, CHILD_TASKS_COLLECTION),
        where("student_name", "==", studentName),
        where("subject", "==", subject)
      )
    : query(
        collection(db, CHILD_TASKS_COLLECTION),
        where("student_name", "==", studentName)
      );

  const querySnapshot = await getDocs(q);
  const deletePromises = querySnapshot.docs.map(d => deleteDoc(d.ref));
  await Promise.all(deletePromises);
}

/**
 * Fetch teacher columns for a specific student
 */
export async function getTeacherColumns(studentName: string): Promise<TeacherColumn[]> {
  if (!studentName) return [];
  const q = query(
    collection(db, TEACHER_COLUMNS_COLLECTION),
    where("student_name", "==", studentName)
  );
  const querySnapshot = await getDocs(q);
  return querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as TeacherColumn));
}

/**
 * Clear all teacher columns for a specific student (used before sync)
 */
export async function clearTeacherColumnsForStudent(studentName: string) {
  if (!studentName) return;
  const q = query(
    collection(db, TEACHER_COLUMNS_COLLECTION),
    where("student_name", "==", studentName)
  );
  const querySnapshot = await getDocs(q);
  const deletePromises = querySnapshot.docs.map(d => deleteDoc(d.ref));
  await Promise.all(deletePromises);
}

/**
 * แทนที่คอลัมน์งานครูทั้งหมดของนักเรียนคนนี้ด้วยชุดใหม่ ในการบันทึกครั้งเดียว (batch)
 * ผลเหมือน "ลบทั้งหมดแล้วบันทึกใหม่ทีละอัน" แต่เร็วกว่ามาก และไม่มีช่วงที่งานหายไปชั่วคราวระหว่างบันทึก
 * (Firestore รับได้ 500 คำสั่งต่อ batch - แบ่งเป็นหลาย batch ถ้าเกิน)
 */
export async function replaceTeacherColumnsForStudent(studentName: string, columns: TeacherColumn[]) {
  if (!studentName) return;
  const snap = await getDocs(query(collection(db, TEACHER_COLUMNS_COLLECTION), where("student_name", "==", studentName)));
  const keepIds = new Set(columns.map(c => c.id));
  const ops: ((b: ReturnType<typeof writeBatch>) => void)[] = [
    ...snap.docs.filter(d => !keepIds.has(d.id)).map(d => (b: ReturnType<typeof writeBatch>) => { b.delete(d.ref); }),
    ...columns.map(c => (b: ReturnType<typeof writeBatch>) => { b.set(doc(db, TEACHER_COLUMNS_COLLECTION, c.id), c); }),
  ];
  for (let i = 0; i < ops.length; i += 450) {
    const batch = writeBatch(db);
    ops.slice(i, i + 450).forEach(op => op(batch));
    await batch.commit();
  }
}

/**
 * Sync teacher columns (Upsert: Add or Update)
 */
export async function syncTeacherColumn(column: TeacherColumn) {
  // Use a custom ID so we don't duplicate columns
  // ID format: safe string of `${studentName}_${subject}_${columnName}`
  const docRef = doc(db, TEACHER_COLUMNS_COLLECTION, column.id);
  await setDoc(docRef, column, { merge: true });
}

// --- Global Settings ---

const SETTINGS_COLLECTION = "app_settings";
const GLOBAL_SETTINGS_DOC = "global_settings";

export interface AppSettings {
  student_name: string;
  student_roll_number?: string; // เลขที่ของนักเรียนในห้อง ใช้ตรวจสอบคู่กับชื่อตอนซิงค์จาก Google Sheet
  sheet_urls: string;
  app_pin?: string;
  app_pin_hint?: string;
  /** ชื่อวิชาของทุกแท็บในชีตครู (รวมวิชาที่ยังไม่มีงาน) - บันทึกตอนดึงข้อมูลจากครู ใช้เป็นตัวเลือกวิชาในงานของฉัน */
  sheet_subjects?: string[];
}

/** บันทึกเฉพาะรายชื่อวิชา (ไม่แตะการตั้งค่าอื่น) */
export async function saveSheetSubjects(subjects: string[]) {
  await setDoc(doc(db, SETTINGS_COLLECTION, GLOBAL_SETTINGS_DOC), { sheet_subjects: subjects }, { merge: true });
}

export async function getGlobalSettings(): Promise<AppSettings | null> {
  try {
    const docRef = doc(db, SETTINGS_COLLECTION, GLOBAL_SETTINGS_DOC);
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      return docSnap.data() as AppSettings;
    }
  } catch (error) {
    console.error("Error getting global settings", error);
  }
  return null;
}

export async function saveGlobalSettings(settings: AppSettings) {
  try {
    const docRef = doc(db, SETTINGS_COLLECTION, GLOBAL_SETTINGS_DOC);
    await setDoc(docRef, settings, { merge: true });
  } catch (error) {
    console.error("Error saving global settings", error);
  }
}
