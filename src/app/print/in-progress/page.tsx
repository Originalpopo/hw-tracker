'use client';

import { useState, useEffect, useMemo } from 'react';
import { getChildTasks, ChildTask, getGlobalSettings, getTeacherColumns } from '@/lib/db';
import Link from 'next/link';
import NameLoading from '@/components/NameLoading';
import { isHomeworkDemoUrl, getHomeworkDemo } from '@/lib/homeworkDemo';
import { isWaitingForTeacher, isNeedsFix } from '@/lib/homeworkRules';
import { ArrowLeft, Printer, Filter, CheckSquare, FileText, Layers } from 'lucide-react';
import clsx from 'clsx';

export default function PrintInProgressPage() {
  const [tasks, setTasks] = useState<ChildTask[]>([]);
  const [fixIds, setFixIds] = useState<Set<string>>(new Set());
  const [studentName, setStudentName] = useState<string | null>(null);
  // true = รู้แล้วว่ามีชื่อนักเรียนหรือไม่ (ก่อนหน้านั้นแสดง "กำลังโหลด" ไม่ใช่หน้าตั้งค่า)
  const [nameReady, setNameReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [filterSubject, setFilterSubject] = useState<string>('All');

  useEffect(() => {
    const init = async () => {
      let name = localStorage.getItem('hw_student_name');
      if (!name) {
        const globalSettings = await getGlobalSettings();
        if (globalSettings) {
          name = globalSettings.student_name;
          localStorage.setItem('hw_student_name', name);
          localStorage.setItem('hw_sheet_urls', globalSettings.sheet_urls);
        }
      }
      setNameReady(true);
      if (name) {
        setStudentName(name);
        loadData(name);
      } else {
        setLoading(false);
      }
    };
    init();
  }, []);

  const loadData = async (name: string) => {
    try {
      // ?demo=1 (เฉพาะตอน dev) = ข้อมูลสมมติ ไม่อ่าน/เขียน Firestore
      const [allTasks, cols] = isHomeworkDemoUrl()
        ? (() => { const d = getHomeworkDemo(name); return [d.tasks, d.cols] as const; })()
        : await Promise.all([getChildTasks(name), getTeacherColumns(name)]);
      // งานที่ยังไม่ทำ = ช่องในชีตครูที่ครูยังไม่ติ๊ก และเด็กยังไม่ได้กด "ทำเสร็จแล้ว" (เหมือนหน้างานค้างจากครู)
      const uncheckedColIds = new Set(cols.filter(c => !c.is_checked).map(c => c.id));
      const filteredTasks = allTasks.filter(t => !!t.teacher_column_id && uncheckedColIds.has(t.teacher_column_id) && !isWaitingForTeacher(t));
      setTasks(filteredTasks);
      const colById = new Map(cols.map(c => [c.id, c]));
      setFixIds(new Set(filteredTasks.filter(t => isNeedsFix(colById.get(t.teacher_column_id!), t)).map(t => t.id!)));
    } catch (error) {
      console.error('Error loading data:', error);
    } finally {
      setLoading(false);
    }
  };

  const uniqueSubjects = useMemo(() => {
    const subs = new Set<string>();
    tasks.forEach(t => { if (t.teacher_column_id && t.subject?.trim()) subs.add(t.subject.trim()); });
    return Array.from(subs).sort();
  }, [tasks]);

  const displayedTasks = useMemo(() => {
    return tasks.filter(task => {
      if (filterSubject !== 'All' && task.subject !== filterSubject) return false;
      // เฉพาะงานจากชีตครู (ไม่มีระบบงานส่วนตัวแล้ว)
      if (!task.teacher_column_id) return false;
      return true;
    });
  }, [tasks, filterSubject]);

  // Group by subject directly
  const groupedTasks: Record<string, ChildTask[]> = useMemo(() => {
    const groups: Record<string, ChildTask[]> = {};
    displayedTasks.forEach(task => {
      if (!groups[task.subject]) {
        groups[task.subject] = [];
      }
      groups[task.subject].push(task);
    });
    return groups;
  }, [displayedTasks]);

  if (loading) {
    return <div className="p-8 text-center text-gray-500 font-medium">กำลังเตรียมข้อมูลสำหรับพิมพ์...</div>;
  }

  if (!studentName && !nameReady) return <NameLoading />;
  if (!studentName) {
    return <div className="p-8 text-center text-gray-500 font-medium">กรุณาตั้งค่าชื่อนักเรียนก่อน</div>;
  }

  return (
    <>
      <style dangerouslySetInnerHTML={{__html: `
        @media print {
          * {
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          @page {
            size: A4 portrait;
            margin: 12mm 15mm;
          }
          body {
            background-color: white !important;
          }
          main {
            padding: 0 !important;
            min-height: auto !important;
          }
        }
      `}} />

      {/* Non-print controls toolbar */}
      <div className="mb-6 print:hidden bg-white p-4 sm:p-5 rounded-2xl border border-[#e2e8f0] shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <Link href="/print" className="flex items-center text-gray-700 hover:text-gray-900 font-semibold bg-[#f8fafc] hover:bg-gray-100 px-4 py-2 rounded-xl shadow-2xs border border-[#e2e8f0] active:scale-95 transition-all text-xs sm:text-sm">
            <ArrowLeft className="w-4 h-4 mr-1.5" />
            กลับหน้าพิมพ์
          </Link>

          <div className="flex items-center gap-3 w-full sm:w-auto justify-end">
            <div className="text-gray-500 text-xs hidden lg:block">
              💡 กดปุ่มพิมพ์ หรือกด <kbd className="bg-gray-100 px-1.5 py-0.5 rounded border border-gray-300 font-mono text-[10px]">Ctrl</kbd> + <kbd className="bg-gray-100 px-1.5 py-0.5 rounded border border-gray-300 font-mono text-[10px]">P</kbd>
            </div>
            <button
              onClick={() => window.print()}
              className="flex items-center justify-center bg-[#597ecf] hover:bg-[#486cb8] text-white px-5 py-2.5 rounded-xl font-bold text-xs sm:text-sm shadow-xs cursor-pointer active:scale-95 transition-all w-full sm:w-auto"
            >
              <Printer className="w-4 h-4 mr-1.5" />
              พิมพ์งานที่ยังไม่ทำ
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#e2e8f0]">
          {/* Subject Filter */}
          <div className="flex items-center bg-[#f4f7fa] border border-[#e2e8f0] rounded-xl px-3 h-[42px]">
            <Filter className="w-3.5 h-3.5 text-gray-400 mr-1.5 shrink-0" />
            <select
              value={filterSubject}
              onChange={(e) => setFilterSubject(e.target.value)}
              className="h-full text-sm border-none outline-none focus:ring-0 bg-transparent text-gray-700 font-semibold cursor-pointer"
            >
              <option value="All">ทุกวิชา</option>
              {uniqueSubjects.map(sub => (
                <option key={sub} value={sub}>{sub}</option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Print Layout (A4 Sheet) */}
      <div className="w-full max-w-[210mm] mx-auto bg-white text-black print:p-0">
        <div className="border-b-2 border-black pb-3 mb-5 text-center">
          <h1 className="text-2xl font-bold tracking-tight">
            งานที่ยังไม่ทำ
          </h1>
          <div className="flex justify-between items-center text-xs text-gray-700 mt-1 font-medium px-1">
            <span>นักเรียน: <strong>{studentName}</strong></span>
            <span>หมวด: <strong>งานตามชีตครู</strong></span>
            <span>วันที่พิมพ์: {new Date().toLocaleDateString('th-TH', { year: 'numeric', month: 'short', day: 'numeric' })}</span>
          </div>
        </div>

        {Object.keys(groupedTasks).length === 0 ? (
          <div className="text-center py-12 border border-dashed border-gray-400 rounded-xl text-gray-600 font-medium">
            ไม่มีงานที่ค้างอยู่ในหมวดนี้ ยอดเยี่ยมมาก! 🎉
          </div>
        ) : (
          <div className="space-y-5">
            {Object.entries(groupedTasks).map(([subject, subjectTasks]) => (
              <table key={subject} className="w-full border-collapse border border-black text-sm">
                <thead>
                  <tr>
                    <th className="bg-gray-100 border border-black py-1.5 px-3 text-left font-bold text-base" colSpan={2}>
                      <div className="flex justify-between items-center">
                        <span>วิชา {subject}</span>
                        <span className="text-xs font-normal">{subjectTasks.length} รายการ</span>
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {subjectTasks.map((task) => (
                    <tr key={task.id} className="border-b border-black">
                      {/* Checkbox for kid to tick when done */}
                      <td className="border-r border-black w-10 text-center align-middle p-2 shrink-0">
                        <div className="w-5 h-5 border-2 border-black mx-auto rounded-sm"></div>
                      </td>

                      {/* Task Content */}
                      <td className="py-2 px-3 align-middle leading-snug w-full">
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                          {/* Left: Task Name + [งานในคาบ] / [การบ้าน] */}
                          <div className="font-semibold text-gray-950 text-sm flex-1 min-w-[55%]">
                            <span>{task.task_name}</span>

                            {/* Tags: งานในคาบ before การบ้าน */}
                            {['งานในคาบ', 'การบ้าน'].filter(t => task.tags?.includes(t)).map(t => (
                              <span key={t} className="inline-block border border-gray-400 text-gray-700 text-[10px] font-bold px-1.5 py-0.2 rounded ml-1.5 align-middle">
                                {t}
                              </span>
                            ))}

                          </div>

                          {fixIds.has(task.id!) && (
                            <span className="inline-block border-2 border-black bg-gray-200 font-black text-[11px] px-2 py-0.5 rounded shrink-0">
                              ! ต้องแก้ไข
                            </span>
                          )}

                          {/* Right: Due date if present */}
                          {task.due_date && (
                            <span className="text-xs font-medium text-gray-700 shrink-0">
                              กำหนดส่ง: {task.due_date}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
