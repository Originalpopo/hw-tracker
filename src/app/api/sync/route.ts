import { NextResponse } from 'next/server';
import { fetchGoogleSheetData, extractTeacherTasksForStudent, getSheetKey, teacherColumnIdPrefix } from '@/lib/googleSheets';
import { replaceTeacherColumnsForStudent, saveSheetSubjects, getAllChildTasks, hideDuplicateTasks, updateChildTask, createChildTaskOnce, getTeacherColumns, getGlobalSettings } from '@/lib/db';
import { matchColumns, sheetOfColumnId } from '@/lib/matchColumns';
import { fetchColorBook, readTickColors, type ColorBook } from '@/lib/sheetColors';
import type { TeacherColumn } from '@/lib/db';

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    let { studentName, sheetUrls, rollNumber } = body;

    const globalSettings = await getGlobalSettings();
    if (globalSettings) {
      if (!studentName) studentName = globalSettings.student_name;
      if (!rollNumber) rollNumber = globalSettings.student_roll_number;
      const globalUrls = (globalSettings.sheet_urls || '').split('\n').map((u: string) => u.trim()).filter(Boolean);
      if (!sheetUrls || !Array.isArray(sheetUrls) || sheetUrls.length < globalUrls.length) {
        sheetUrls = globalUrls;
      }
    }

    if (!studentName || !sheetUrls || !Array.isArray(sheetUrls) || sheetUrls.length === 0) {
      return NextResponse.json({ error: 'studentName and sheetUrls array are required' }, { status: 400 });
    }

    // ใส่ลิงก์แท็บเดียวกันไว้ซ้ำ -> ดึงแค่ครั้งเดียว (ไม่งั้นงานในแท็บนั้นจะซ้ำ)
    const seenSheets = new Set<string>();
    sheetUrls = sheetUrls.filter((url: string) => {
      const key = `${url.match(/\/d\/([a-zA-Z0-9-_]+)/)?.[1] || url}|${getSheetKey(url)}`;
      if (seenSheets.has(key)) return false;
      seenSheets.add(key);
      return true;
    });

    let allTeacherCols: any[] = [];

    // Phase 1: Fetch all sheets and collect A1 cell data
    const fetchedSheets: { data: string[][], tabName: string, a1: string, url: string }[] = [];
    const a1Counts: Record<string, number> = {};
    const failedSheets: { url: string; error: string }[] = [];
    // ชีทที่ดึงงานไม่สำเร็จรอบนี้ -> เก็บงานเดิมของชีทนั้นไว้ (ไม่ลบทิ้ง) งานจะได้ไม่หายจากหน้างานค้าง
    const keepOldSheetUrls = new Set<string>();

    // ดึงทุกชีทพร้อมกัน (แต่ละชีทใช้เวลารอ Google ~1 วินาที - ดึงทีละชีทต่อกัน 15 วิชาเคยใช้ ~17 วินาที)
    // ระหว่างนั้นอ่านคอลัมน์เดิมจาก Firestore ไปพร้อมกันด้วย
    const existingColumnsPromise = getTeacherColumns(studentName);
    // โหลดข้อมูลสีของชีต (ไฟล์ละครั้ง) ไปพร้อมกัน - อ่านไม่ได้ก็ยังดึงงานต่อได้
    const docIdOf = (url: string) => url.match(/\/d\/([a-zA-Z0-9-_]+)/)?.[1] || '';
    const docIds: string[] = [...new Set<string>(sheetUrls.map(docIdOf).filter(Boolean))];
    const colorBooksPromise = Promise.all(docIds.map(async (id): Promise<[string, ColorBook | null]> => {
      try { return [id, await fetchColorBook(id)]; }
      catch (e) { console.error('Error reading tick colors:', e); return [id, null]; }
    }));
    const fetchResults = await Promise.allSettled(sheetUrls.map((url: string) => fetchGoogleSheetData(url)));

    // ไล่ผลตามลำดับชีทในการตั้งค่า (ลำดับเดิม)
    for (let i = 0; i < sheetUrls.length; i++) {
      const url: string = sheetUrls[i];
      const settled = fetchResults[i];
      try {
        if (settled.status === 'rejected') throw settled.reason;
        const result = settled.value;
        if (result && result.data && result.data.length > 0) {
          const a1 = (result.data[0][0] || '').trim();
          fetchedSheets.push({ data: result.data, tabName: result.sheetName, a1, url });
          if (a1) {
            a1Counts[a1] = (a1Counts[a1] || 0) + 1;
          }
        } else {
          keepOldSheetUrls.add(url);
          failedSheets.push({ url, error: 'ไม่พบข้อมูลในชีทนี้ (ชีทว่างเปล่า)' });
        }
      } catch (e: any) {
        console.error('Error fetching sheet:', url, e);
        keepOldSheetUrls.add(url);
        failedSheets.push({ url, error: e?.message || 'เกิดข้อผิดพลาดไม่ทราบสาเหตุ' });
      }
    }

    // Phase 2: Extract columns using the determined subject
    const colorBooks = new Map(await colorBooksPromise);
    // id คอลัมน์ที่ครูติ๊ก -> true = ติ๊กสี (ต้องแก้ไข), false = ติ๊กดำ, undefined = อ่านสีไม่ได้
    const tickColors = new Map<string, boolean | undefined>();
    for (const [id, book] of colorBooks) {
      if (book) continue;
      failedSheets.push({ url: sheetUrls.find((u: string) => docIdOf(u) === id) || id, error: 'อ่านสีติ๊กในชีตไม่ได้รอบนี้ - งานที่ "ต้องแก้ไข" ใช้ข้อมูลเดิมไว้ก่อน ลองกดอัปเดตอีกครั้ง' });
    }
    const sheetSubjects: string[] = [];
    for (const sheet of fetchedSheets) {
      let finalSubject = sheet.tabName;
      // If A1 is not empty and is unique across all synced tabs, use A1 as the subject
      if (sheet.a1 && a1Counts[sheet.a1] === 1) {
        finalSubject = sheet.a1;
      }
      sheetSubjects.push(finalSubject.trim());
      const { tasks: cols, match, reason } = extractTeacherTasksForStudent(sheet.data, studentName, finalSubject, rollNumber, getSheetKey(sheet.url));
      allTeacherCols.push(...cols);
      const ticked = cols.filter(c => c.is_checked);
      if (ticked.length > 0 && match.row) {
        const book = colorBooks.get(docIdOf(sheet.url));
        const colors = book ? readTickColors(book, sheet.tabName, sheet.data, sheet.data.indexOf(match.row)) : null;
        ticked.forEach(c => tickColors.set(c.id, colors?.get(c.sequence! + 1)));
        const unread = ticked.filter(c => tickColors.get(c.id) === undefined).length;
        if (book && unread > 0) failedSheets.push({ url: sheet.url, error: `ชีทวิชา "${finalSubject}" อ่านสีติ๊กไม่ได้ ${unread} งาน - ใช้สถานะ "ต้องแก้ไข" เดิมไว้ก่อน ลองกดอัปเดตอีกครั้ง` });
      }
      if (reason !== 'ok') keepOldSheetUrls.add(sheet.url);

      if (reason === 'no_roster') {
        failedSheets.push({ url: sheet.url, error: `ชีทวิชา "${finalSubject}" ไม่พบรายชื่อนักเรียนเลย (หาแถวที่คอลัมน์ A เป็นเลขที่และ B เป็นชื่อไม่เจอ) - รูปแบบชีทอาจต่างจากที่ระบบรองรับ` });
      } else if (reason === 'no_task_header') {
        failedSheets.push({ url: sheet.url, error: `ชีทวิชา "${finalSubject}" มีรายชื่อนักเรียนแล้ว แต่ครูยังไม่ได้ลงชื่อภาระงานในแถวที่ 1 (คอลัมน์ C เป็นต้นไป) - ยังดึงงานไม่ได้จนกว่าครูจะเริ่มลงงาน` });
      } else if (reason === 'student_not_found') {
        failedSheets.push({ url: sheet.url, error: `ไม่พบชื่อ "${studentName}"${rollNumber ? ` (เลขที่ ${rollNumber})` : ''} ในรายชื่อของชีทวิชา "${finalSubject}" - ตรวจสอบว่าครูสะกดชื่อ/ลงเลขที่ถูกต้อง หรือคีย์ชื่อไว้ในชีทนี้แล้วหรือยัง` });
      } else if (match.rollMismatch) {
        failedSheets.push({ url: sheet.url, error: `ชีทวิชา "${finalSubject}" จับคู่ชื่อ "${match.matchedName}" ได้ แต่เลขที่ในชีท (${match.matchedRoll}) ไม่ตรงกับเลขที่ที่ตั้งไว้ (${rollNumber}) - ควรตรวจสอบว่าเป็นนักเรียนคนเดียวกันจริงหรือไม่` });
      } else if (match.isFuzzy) {
        failedSheets.push({ url: sheet.url, error: `ชีทวิชา "${finalSubject}" มีชื่อสะกดต่างจากที่ตั้งไว้เล็กน้อย: ครูเขียนว่า "${match.matchedName}" (ระบบจับคู่ให้อัตโนมัติ) - ควรแจ้งครูให้แก้ให้ตรงกับ "${studentName}"` });
      }
    }

    // จำชื่อวิชาของทุกแท็บ (รวมวิชาที่ครูยังไม่สั่งงาน) ไว้เป็นตัวเลือกวิชาในหน้างานของฉัน
    // แท็บไหนดึงไม่สำเร็จ ไม่รู้ชื่อ -> เก็บรายชื่อเดิมไว้รวมด้วย จะได้ไม่หายไป
    try {
      const names = new Set(sheetSubjects.filter(Boolean));
      if (keepOldSheetUrls.size > 0 && Array.isArray(globalSettings?.sheet_subjects)) {
        globalSettings!.sheet_subjects!.forEach(n => names.add(n));
      }
      if (names.size > 0) await saveSheetSubjects(Array.from(names).sort((a, b) => a.localeCompare(b, 'th')));
    } catch (e) {
      console.error('Error saving sheet subjects:', e);
    }

    // Fetch existing columns to preserve first_seen_at
    const existingColumns = await existingColumnsPromise;
    const currentSyncTime = Date.now();

    // เก็บวันที่เห็นงานครั้งแรกไว้ตามชื่องาน (ครูแทรก/ย้ายคอลัมน์แล้ว งานเดิมต้องไม่กลายเป็น "งานใหม่")
    const seenBefore = matchColumns(allTeacherCols, existingColumns.map(c => ({ colId: c.id, subject: c.subject, name: c.column_name, col: c })));
    for (const col of allTeacherCols) {
      const before = seenBefore.get(col.id)?.col;
      col.first_seen_at = before?.first_seen_at || currentSyncTime;
      // ติ๊กสีส้ม = ยังไม่จบงาน -> นับเป็น "ครูยังไม่ติ๊ก" ทุกหน้า และมีป้ายต้องแก้ไข
      col.needs_fix = col.is_checked && (tickColors.get(col.id) ?? !!before?.needs_fix);
      if (col.needs_fix) col.is_checked = false;
    }

    // งานเดิมของชีทที่ดึงไม่สำเร็จรอบนี้ - เก็บไว้ตามเดิม (ไม่นับซ้ำกับงานที่เพิ่งดึงได้)
    const newColIds = new Set(allTeacherCols.map(c => c.id));
    const keptOldCols: TeacherColumn[] = [];
    for (const url of keepOldSheetUrls) {
      const prefix = teacherColumnIdPrefix(studentName, getSheetKey(url));
      const kept = existingColumns.filter(c => c.id && c.id.startsWith(prefix) && !newColIds.has(c.id));
      if (kept.length > 0) {
        keptOldCols.push(...kept);
        kept.forEach(c => newColIds.add(c.id));
        failedSheets.push({ url, error: `ใช้ข้อมูลงานเดิมของชีทนี้ไว้ก่อน (${kept.length} งาน) จนกว่าจะดึงได้สำเร็จ` });
      }
    }

    // แทนที่คอลัมน์เดิมทั้งหมด (กันซ้ำเวลาครูเปลี่ยนชื่อวิชา/ชื่องาน) ด้วย
    // งานที่ดึงได้รอบนี้ + งานเดิมของชีทที่ดึงไม่สำเร็จ - บันทึกครั้งเดียว
    await replaceTeacherColumnsForStudent(studentName, [...allTeacherCols, ...keptOldCols]);

    // Auto-Sync and Auto-Create ChildTasks based on synced columns
    try {
      const allTasks = await getAllChildTasks(studentName);
      // ชิ้นที่แสดงอยู่มาก่อน ชิ้นซ้ำที่ซ่อนไว้/ปลดออกจากช่องแล้วต่อท้าย -> ชิ้นที่เด็กใช้จริงได้คู่ก่อนเสมอ
      const shown = new Set(hideDuplicateTasks(allTasks).filter(t => t.teacher_column_id));
      const childTasks = [...allTasks.filter(t => shown.has(t)), ...allTasks.filter(t => !shown.has(t))];
      const taskByCol = matchColumns(allTeacherCols, childTasks.map(t => ({ colId: t.teacher_column_id, subject: t.subject, name: t.task_name, task: t })));
      const matchedTaskIds = new Set<string>();
      const usedTaskIds = new Set(childTasks.map(t => t.id!));
      // ตัดสินใจจับคู่ทีละงาน (ในหน่วยความจำ) แต่ส่งคำสั่งเขียนทั้งหมดพร้อมกันตอนท้าย
      const writes: Promise<unknown>[] = [];

      for (const col of allTeacherCols) {
        const linkedTask = taskByCol.get(col.id)?.task;

        if (linkedTask && linkedTask.id) {
          matchedTaskIds.add(linkedTask.id);
          const updates: any = {};
          let needsUpdate = false;

          if (linkedTask.task_type !== 'official') {
            updates.task_type = 'official';
            needsUpdate = true;
          }

          if (linkedTask.teacher_column_id !== col.id) {
            updates.teacher_column_id = col.id;
            needsUpdate = true;
          }

          if (linkedTask.subject !== col.subject) {
            updates.subject = col.subject;
            needsUpdate = true;
          }

          if (linkedTask.task_name !== col.column_name) {
            updates.task_name = col.column_name;
            needsUpdate = true;
          }

          // If teacher checked it, update status to Verified
          if (col.is_checked && linkedTask.status !== 'Verified') {
            updates.status = 'Verified';
            needsUpdate = true;
          }
          // ครูเพิ่งติ๊กเป็นสีส้ม -> ต้องแก้ไข (ถ้าส้มอยู่ก่อนแล้ว ไม่ทับที่เด็กกด "แก้ไขเสร็จแล้ว")
          else if (col.needs_fix && !seenBefore.get(col.id)?.col.needs_fix && linkedTask.status !== 'Rework') {
            const revision = (linkedTask.revision_count || 1) + 1;
            updates.status = 'Rework';
            updates.revision_count = revision;
            updates.revision_history = [...(linkedTask.revision_history || []), {
              revision, action: 'rework_requested', note: `ครูติ๊กสีส้ม ให้แก้ไข (เข้าสู่รอบที่ ${revision})`, timestamp: currentSyncTime,
            }];
            needsUpdate = true;
          }
          // ครูเอาติ๊กออก -> กลับไปเป็นยังไม่ทำ (ต้องแก้ไข = เฉพาะติ๊กสีส้ม หรือกด "ครูให้แก้ไข" เอง)
          else if (!col.is_checked && linkedTask.status === 'Verified') {
            updates.status = 'Todo';
            needsUpdate = true;
          }

          if (needsUpdate) {
            writes.push(updateChildTask(linkedTask.id, updates));
          }
        } else {
          // Task does not exist yet -> Auto-create official ChildTask directly from teacher column!
          // รหัสงานมาจากช่องในชีต (ไม่สุ่ม) -> ดึงซ้อนกัน 2 รอบก็ได้รหัสเดียวกัน ไม่เกิดงานซ้ำ
          // ถ้ารหัสนี้เป็นของงานอื่นอยู่แล้ว (ครูแทรกคอลัมน์ งานเดิมย้ายช่อง) เติมเลขต่อท้าย
          let newTaskId: string = col.id;
          for (let n = 2; usedTaskIds.has(newTaskId); n++) newTaskId = `${col.id}_${n}`;
          usedTaskIds.add(newTaskId);
          writes.push(createChildTaskOnce(newTaskId, {
            student_name: studentName,
            subject: col.subject,
            task_name: col.column_name,
            teacher_column_id: col.id,
            task_type: 'official',
            status: col.is_checked ? 'Verified' : col.needs_fix ? 'Rework' : 'Todo',
            date: new Date().toISOString().split('T')[0],
            note: ''
          }));
        }
      }

      // งานเดิมที่ไม่มีคู่ในชีตแล้ว (ครูลบช่อง หรือเป็นชิ้นซ้ำ) -> ปลดออกจากช่อง ไม่ลบ
      // ไม่งั้นงานใหม่ที่ครูใส่ในช่องนั้นทีหลังจะได้สถานะของงานเก่าไป (ชื่องานเดิมกลับมา = จับคู่ได้เหมือนเดิม)
      const syncedSheets = new Set(allTeacherCols.map(c => sheetOfColumnId(c.id)));
      for (const t of childTasks) {
        if (matchedTaskIds.has(t.id!) || !t.teacher_column_id) continue;
        if (syncedSheets.has(sheetOfColumnId(t.teacher_column_id))) writes.push(updateChildTask(t.id!, { teacher_column_id: null }));
      }
      await Promise.all(writes);
    } catch (e) {
      console.error('Error updating child tasks statuses:', e);
    }

    return NextResponse.json({ success: true, count: allTeacherCols.length, columns: allTeacherCols, failedSheets });
  } catch (error) {
    console.error('Sync error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
