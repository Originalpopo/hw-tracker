'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { getTeacherColumns, getGlobalSettings, TeacherColumn, getChildTasks, ChildTask, MyTask, getMyTasks } from '@/lib/db';
import {
  CheckSquare,
  AlertCircle,
  RefreshCcw,
  CheckCircle2,
  BookOpen,
  X,
  ListTodo,
  Columns3,
  ChevronRight,
  Rows3,
  Clock,
  Flame,
  Calendar,
  Tag,
  History,
  GraduationCap,
  PenLine, Wrench,
  type LucideIcon
} from 'lucide-react';
import Link from 'next/link';
import NameLoading from '@/components/NameLoading';
import { isHomeworkDemoUrl, getHomeworkDemo, getMyTasksDemo } from '@/lib/homeworkDemo';
import { daysUntilDue, thaiShortDate } from '@/lib/dueDate';
import { isWaitingForTeacher, isNeedsFix, progressOf } from '@/lib/homeworkRules';
import { clsx } from 'clsx';

// Safe timestamp extractor helper
const getTimestamp = (val: any): number => {
  if (!val) return 0;
  if (typeof val.toMillis === 'function') return val.toMillis();
  if (val.seconds) return val.seconds * 1000;
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'number') return val;
  const parsed = new Date(val).getTime();
  return isNaN(parsed) ? 0 : parsed;
};

// Local date string in YYYY-MM-DD format (Thailand / Local Time)
const getTodayDateString = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

type FilterKey = 'all' | 'checked' | 'waiting' | 'fix' | 'todo';

// สีป้ายกรอง: idle = ยังไม่เลือก, active = กำลังเลือก
const CHIP = {
  gray: { idle: 'bg-[#f4f7fa] border-[#e2e8f0] text-[#57627a] hover:bg-[#e2e8f0]', active: 'bg-[#57627a] border-[#57627a] text-white shadow-xs' },
  green: { idle: 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100', active: 'bg-emerald-600 border-emerald-600 text-white shadow-xs' },
  blue: { idle: 'bg-blue-50 border-blue-200 text-blue-700 hover:bg-blue-100', active: 'bg-blue-600 border-blue-600 text-white shadow-xs' },
  orange: { idle: 'bg-orange-50 border-orange-300 text-orange-700 hover:bg-orange-100', active: 'bg-orange-600 border-orange-600 text-white shadow-xs' },
  red: { idle: 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100', active: 'bg-rose-600 border-rose-600 text-white shadow-xs' },
};

export default function AllTasksV2Page() {
  const [studentName, setStudentName] = useState<string | null>(null);
  // true = รู้แล้วว่ามีชื่อนักเรียนหรือไม่ (ก่อนหน้านั้นแสดง "กำลังโหลด" ไม่ใช่หน้าตั้งค่า)
  const [nameReady, setNameReady] = useState(false);
  const [teacherCols, setTeacherCols] = useState<TeacherColumn[]>([]);
  const [childTasks, setChildTasks] = useState<ChildTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [sheetUrls, setSheetUrls] = useState<string[]>([]);
  const [syncWarnings, setSyncWarnings] = useState<{ url: string; error: string }[]>([]);

  // Filter & Layout View Options
  const [layoutMode, setLayoutMode] = useState<'vertical' | 'horizontal'>('vertical');
  // ป้ายสรุปด้านบนกดเพื่อกรองงานได้ (กดซ้ำ = กลับไปงานทั้งหมด)
  const [filter, setFilter] = useState<FilterKey>('all');
  // แสดงงานจากไหน: ชีตครู หรือ งานของฉัน (บันทึกเอง แยกกันคนละชุด ไม่ปนกัน)
  const [source, setSource] = useState<'official' | 'mine'>('official');
  const [myTasks, setMyTasks] = useState<MyTask[]>([]);

  // Floating Tooltip State (bypasses overflow clipping)
  const [hoveredTask, setHoveredTask] = useState<{
    x: number;
    y: number;
    isBottom: boolean;
    subject: string;
    seq: number;
    name: string;
    statusText: string;
  } | null>(null);

  // Modal Details State
  const [selectedTaskModal, setSelectedTaskModal] = useState<{
    subject: string;
    seq: number;
    taskType: 'official' | 'mine';
    taskName: string;
    revisionCount?: number;
    revisionHistory?: any[];
    assignedDate?: string;
    dueDate?: string;
    date?: string;
    note?: string;
    tags?: string[];
    status: 'Checked' | 'NeedsFix' | 'WaitingTeacher' | 'Todo';
    colId: string;
    statusText: string;
  } | null>(null);

  useEffect(() => {
    const init = async () => {
      let savedName = localStorage.getItem('hw_student_name');
      let savedUrlsStr = localStorage.getItem('hw_sheet_urls');
      const savedLayout = localStorage.getItem('hw_all_tasks_layout_mode') as 'vertical' | 'horizontal' | null;
      if (savedLayout === 'vertical' || savedLayout === 'horizontal') {
        setLayoutMode(savedLayout);
      }
      if (localStorage.getItem('hw_all_tasks_source') === 'mine') setSource('mine');


      // มีชื่อจำไว้ในเครื่องแล้ว = แสดงหน้าได้ทันที แล้วค่อยเช็คกับ Firestore ตามหลัง
      if (savedName) { setStudentName(savedName); setNameReady(true); }

      const globalSettings = await getGlobalSettings();
      if (globalSettings) {
        savedName = globalSettings.student_name || savedName;
        savedUrlsStr = globalSettings.sheet_urls || savedUrlsStr;
        if (savedName) localStorage.setItem('hw_student_name', savedName);
        if (savedUrlsStr) localStorage.setItem('hw_sheet_urls', savedUrlsStr);
      }

      setStudentName(savedName || null);
      setNameReady(true);

      let urls: string[] = [];
      if (savedUrlsStr) {
        urls = savedUrlsStr.split('\n').map(u => u.trim()).filter(Boolean);
      }
      setSheetUrls(urls);

      if (savedName) {
        loadData(savedName);
      } else {
        setLoading(false);
      }
    };
    init();
  }, []);

  const handleSourceChange = (v: 'official' | 'mine') => {
    setSource(v);
    setFilter('all');
    try { localStorage.setItem('hw_all_tasks_source', v); } catch { /* ไม่จำก็ได้ */ }
  };

  const handleLayoutChange = (mode: 'vertical' | 'horizontal') => {
    setLayoutMode(mode);
    localStorage.setItem('hw_all_tasks_layout_mode', mode);
  };

  const loadData = async (name: string) => {
    setLoading(true);
    // ?demo=1 (เฉพาะตอน dev) = ข้อมูลสมมติ ไม่อ่าน/เขียน Firestore
    if (isHomeworkDemoUrl()) {
      const d = getHomeworkDemo(name);
      setTeacherCols(d.cols);
      setChildTasks(d.tasks);
      setMyTasks(getMyTasksDemo(name));
      setLoading(false);
      return;
    }
    try {
      const [cols, tasks, mine] = await Promise.all([
        getTeacherColumns(name),
        getChildTasks(name),
        getMyTasks(name)
      ]);
      setTeacherCols(cols);
      setChildTasks(tasks);
      setMyTasks(mine);
    } catch (error) {
      console.error('Error loading data:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleSync = async () => {
    if (isHomeworkDemoUrl()) return;
    if (!studentName || sheetUrls.length === 0) {
      alert("กรุณาตั้งค่าลิงก์ Google Sheet ในหน้า Settings ก่อนครับ");
      return;
    }
    setSyncing(true);
    setSyncWarnings([]);
    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentName, sheetUrls })
      });
      const data = await res.json().catch(() => null);
      if (res.ok) {
        await loadData(studentName);
        if (data?.failedSheets?.length > 0) {
          setSyncWarnings(data.failedSheets);
        }
      } else {
        alert(data?.error || 'เกิดข้อผิดพลาดในการซิงค์ข้อมูล');
      }
    } catch (error) {
      console.error('Sync error:', error);
      alert('เกิดข้อผิดพลาดในการเชื่อมต่อกับเซิร์ฟเวอร์');
    } finally {
      setSyncing(false);
    }
  };

  // งานฝั่งเด็กของแต่ละช่องในชีตครู
  const taskByCol = useMemo(() => {
    const map = new Map<string, ChildTask>();
    childTasks.forEach(task => {
      if (task.teacher_column_id) {
        map.set(task.teacher_column_id, task);
      }
    });
    return map;
  }, [childTasks]);

  // Dynamic progress text color helper matching Dashboard
  const getProgressColorClass = (percent: number) => {
    if (percent === 100) return 'text-emerald-600 font-extrabold';
    if (percent >= 75) return 'text-lime-600 font-bold';
    if (percent >= 50) return 'text-amber-500 font-bold';
    if (percent >= 25) return 'text-orange-500 font-bold';
    return 'text-rose-500 font-bold';
  };

  // -------------------------------------------------------------
  // 1. DATA PROCESSING FOR OFFICIAL (TEACHER SHEET) TASKS
  // -------------------------------------------------------------
  const officialStats = useMemo(() => {
    let checkedCount = 0;
    let waitingCount = 0;
    let todoCount = 0;
    let totalCount = 0;
    let fixCount = 0;

    teacherCols.forEach(col => {
      if (col.sequence) {
        totalCount++;
        const isSubmittedOrDone = isWaitingForTeacher(taskByCol.get(col.id));

        if (col.is_checked) {
          checkedCount++;
        } else if (isSubmittedOrDone) {
          waitingCount++;
        } else if (isNeedsFix(col, taskByCol.get(col.id))) {
          fixCount++;
        } else {
          todoCount++;
        }
      }
    });

    return { checkedCount, waitingCount, todoCount, totalCount, fixCount };
  }, [teacherCols, taskByCol]);

  const officialSubjectStacks = useMemo(() => {
    const sMap = new Map<string, TeacherColumn[]>();

    teacherCols.forEach(col => {
      if (col.sequence) {
        if (!sMap.has(col.subject)) {
          sMap.set(col.subject, []);
        }
        sMap.get(col.subject)!.push(col);
      }
    });

    const result: {
      subject: string;
      tasks: TeacherColumn[];
      total: number;
      checked: number;
      pending: number;
      waiting: number;
      progress: number;
    }[] = [];

    Array.from(sMap.keys()).sort((a, b) => a.localeCompare(b)).forEach(subject => {
      const list = [...sMap.get(subject)!];
      list.sort((a, b) => (b.sequence || 0) - (a.sequence || 0));

      let checked = 0;
      let waiting = 0;

      list.forEach(col => {
        const isSubmittedOrDone = isWaitingForTeacher(taskByCol.get(col.id));

        if (col.is_checked) {
          checked++;
        } else if (isSubmittedOrDone) {
          waiting++;
        }
      });

      const total = list.length;
      const progress = progressOf(checked + waiting, total);

      result.push({
        subject,
        tasks: list,
        total,
        checked,
        pending: total - checked - waiting,
        waiting,
        progress
      });
    });

    return result;
  }, [teacherCols, taskByCol]);

  // -------------------------------------------------------------
  // 2. งานของฉัน: จัดกลุ่มตามวิชา เรียงตามวันที่สั่ง (เลขลำดับ 1 = สั่งก่อนสุด, แสดงล่าสุดไว้บน เหมือนชีตครู)
  // -------------------------------------------------------------
  const myStacks = useMemo(() => {
    const sMap = new Map<string, MyTask[]>();
    myTasks.forEach(t => {
      const sub = (t.subject || '').trim();
      if (!sub) return;
      if (!sMap.has(sub)) sMap.set(sub, []);
      sMap.get(sub)!.push(t);
    });
    return Array.from(sMap.keys()).sort((a, b) => a.localeCompare(b, 'th')).map(subject => {
      const asc = [...sMap.get(subject)!].sort((a, b) =>
        (a.assigned_date || '').localeCompare(b.assigned_date || '') || (a.created_at || 0) - (b.created_at || 0));
      const items = asc.map((task, i) => ({ task, seq: i + 1 })).reverse();
      const done = asc.filter(t => t.status === 'done').length;
      const total = asc.length;
      return { subject, items, total, checked: done, pending: total - done, progress: progressOf(done, total) };
    });
  }, [myTasks]);

  const myStats = useMemo(() => {
    const done = myTasks.filter(t => t.status === 'done').length;
    return { total: myTasks.length, done, todo: myTasks.length - done };
  }, [myTasks]);

  // แบบแนวตั้ง: บอกให้รู้ว่ายังมีวิชาซ่อนอยู่ทางขวา (จอแคบ เช่น มือถือ)
  const verticalScrollRef = useRef<HTMLDivElement>(null);
  const [hiddenRight, setHiddenRight] = useState(false);
  useEffect(() => {
    const el = verticalScrollRef.current;
    if (!el) { setHiddenRight(false); return; }
    const check = () => setHiddenRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 8);
    check();
    el.addEventListener('scroll', check, { passive: true });
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => { el.removeEventListener('scroll', check); ro.disconnect(); };
  }, [layoutMode, officialSubjectStacks, loading, source, myStacks, filter]);

  // Counts for toggle buttons
  const countOfficialPending = officialStats.totalCount - officialStats.checkedCount - officialStats.waitingCount;

  if (!studentName && !nameReady) return <NameLoading />;
  if (!studentName) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-center px-4 animate-in fade-in duration-700">
        <div className="w-24 h-24 bg-[#eef3fc] rounded-full flex items-center justify-center mb-6 shadow-inner">
          <AlertCircle className="w-12 h-12 text-[#597ecf]" />
        </div>
        <h2 className="text-3xl font-bold text-gray-900 mb-4">ยินดีต้อนรับสู่ระบบติดตามงาน</h2>
        <p className="text-gray-500 max-w-md mb-8 text-lg">กรุณาตั้งค่าชื่อนักเรียนก่อนเริ่มใช้งาน</p>
        <Link href="/settings" className="bg-[#597ecf] text-white px-8 py-3 rounded-full font-medium hover:bg-[#486cb8] hover:shadow-lg transition-all transform hover:-translate-y-1">
          ไปหน้าตั้งค่า
        </Link>
      </div>
    );
  }

  // -------------------------------------------------------------
  // RENDER TILE HELPERS
  // -------------------------------------------------------------
  const renderOfficialTaskTile = (col: TeacherColumn, stackSubject: string) => {
    const seq = col.sequence || 0;
    const associatedTask = taskByCol.get(col.id);
    const isSubmittedOrDone = isWaitingForTeacher(associatedTask);

    // 4 สี: เขียว = ตรวจแล้ว, แดง = ยังไม่ทำ (ทั้งงานใหม่และงานเก่า), ฟ้า = ทำเสร็จ รออัปเดต, ส้ม = ต้องแก้ไข
    let cardBg = "bg-rose-200 hover:bg-rose-300 text-rose-950 border-rose-500 shadow-xs";
    let statusKey: 'Checked' | 'NeedsFix' | 'WaitingTeacher' | 'Todo' = 'Todo';
    let statusText = "ยังไม่ทำ";
    let iconNode = <Flame className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-rose-700 shrink-0" />;

    if (col.is_checked) {
      cardBg = "bg-emerald-50/40 hover:bg-emerald-200 text-emerald-950 border-emerald-400 shadow-2xs";
      iconNode = <CheckCircle2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-emerald-700 shrink-0" />;
      statusKey = 'Checked';
      statusText = "ครูตรวจแล้วเรียบร้อย";
    } else if (isSubmittedOrDone) {
      cardBg = "bg-blue-200 hover:bg-blue-300 text-blue-950 border-blue-500 shadow-xs";
      iconNode = <Clock className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-blue-700 shrink-0" />;
      statusKey = 'WaitingTeacher';
      statusText = 'รออัปเดต';
    } else if (isNeedsFix(col, associatedTask)) {
      cardBg = "bg-orange-200 hover:bg-orange-300 text-orange-950 border-orange-500 shadow-xs";
      iconNode = <Wrench className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-orange-700 shrink-0" />;
      statusKey = 'NeedsFix';
      statusText = 'ต้องแก้ไข';
    }

    return (
      <div
        key={col.id}
        onClick={() => {
          setHoveredTask(null);
          setSelectedTaskModal({
            subject: stackSubject,
            seq,
            taskType: 'official',
            taskName: col.column_name,
            revisionCount: associatedTask?.revision_count,
            revisionHistory: associatedTask?.revision_history,
            assignedDate: associatedTask?.assigned_date || associatedTask?.date,
            dueDate: associatedTask?.due_date,
            date: associatedTask?.date,
            note: associatedTask?.note,
            tags: associatedTask?.tags,
            status: statusKey,
            colId: col.id,
            statusText
          });
        }}
        onMouseEnter={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const showBelow = rect.top < 130;
          setHoveredTask({
            x: rect.left + rect.width / 2,
            y: showBelow ? rect.bottom + 8 : rect.top - 8,
            isBottom: showBelow,
            subject: stackSubject,
            seq,
            name: col.column_name,
            statusText
          });
        }}
        onMouseLeave={() => setHoveredTask(null)}
        className={clsx(
          "relative rounded-xl h-[44px] sm:h-[48px] w-[44px] sm:w-[48px] shrink-0 border transition-all cursor-pointer select-none flex flex-col items-center justify-center p-1 hover:scale-105 active:scale-95 shadow-2xs",
          cardBg
        )}
      >
        <span className="text-[10px] sm:text-[11px] font-black font-mono leading-none">
          {seq}
        </span>
        <div className="mt-1 flex items-center justify-center">
          {iconNode}
        </div>
      </div>
    );
  };

  // กล่องงานของฉัน: สี = สถานะ (เขียว ทำเสร็จ / แดง ยังไม่ทำ)
  // ไอคอนหมวกเล็กๆ = งานในคาบ, ไม่มีไอคอน = การบ้าน
  const renderMyTaskTile = (task: MyTask, seq: number, stackSubject: string) => {
    const due = daysUntilDue(task.due_date);
    const isDone = task.status === 'done';
    const status: 'Checked' | 'Todo' = isDone ? 'Checked' : 'Todo';
    const kindLabel = task.kind === 'in_class' ? 'งานในคาบ' : 'การบ้าน';
    const statusText = isDone
      ? 'ทำเสร็จแล้ว'
      : due === 0 ? 'ส่งวันนี้ (ยังไม่ทำ)'
      : due === 1 ? 'ส่งพรุ่งนี้ (ยังไม่ทำ)'
      : 'ยังไม่ทำ';
    const cardBg = isDone
      ? "bg-emerald-50/40 hover:bg-emerald-200 text-emerald-950 border-emerald-400 shadow-2xs"
      : "bg-rose-200 hover:bg-rose-300 text-rose-950 border-rose-500 shadow-xs";
    return (
      <button
        type="button"
        key={task.id}
        aria-label={`${stackSubject} ชิ้นที่ ${seq}: ${task.detail} (${kindLabel}, ${statusText})`}
        onClick={() => {
          setHoveredTask(null);
          setSelectedTaskModal({
            subject: stackSubject,
            seq,
            taskType: 'mine',
            taskName: task.detail,
            revisionCount: task.rework_count ? task.rework_count + 1 : undefined,
            assignedDate: task.assigned_date ? thaiShortDate(task.assigned_date) : undefined,
            dueDate: task.due_date ? thaiShortDate(task.due_date) : undefined,
            tags: [kindLabel],
            status,
            colId: task.id || '',
            statusText
          });
        }}
        onMouseEnter={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const showBelow = rect.top < 130;
          setHoveredTask({
            x: rect.left + rect.width / 2,
            y: showBelow ? rect.bottom + 8 : rect.top - 8,
            isBottom: showBelow,
            subject: stackSubject,
            seq,
            name: `${task.detail} (${kindLabel})`,
            statusText
          });
        }}
        onMouseLeave={() => setHoveredTask(null)}
        className={clsx(
          "relative rounded-xl h-[44px] sm:h-[48px] w-[44px] sm:w-[48px] shrink-0 border transition-all cursor-pointer select-none flex flex-col items-center justify-center p-1 hover:scale-105 active:scale-95 shadow-2xs",
          cardBg
        )}
      >
        <span className="text-[10px] sm:text-[11px] font-black font-mono leading-none">{seq}</span>
        {task.kind === 'in_class' && (
          <span className="mt-1 flex items-center justify-center" aria-hidden="true">
            <GraduationCap className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
          </span>
        )}
      </button>
    );
  };

  // ชุดข้อมูลที่แสดงตามปุ่มสลับ (หน้าตาตารางเหมือนกันทั้งสองแบบ)
  type Tile = { key: string; tags: FilterKey[]; render: () => React.ReactNode };
  type Stack = { subject: string; items: Tile[]; total: number; pending: number; waiting: number; progress: number };
  const officialTag = (col: TeacherColumn): FilterKey => {
    const task = taskByCol.get(col.id);
    if (col.is_checked) return 'checked';
    if (isWaitingForTeacher(task)) return 'waiting';
    return isNeedsFix(col, task) ? 'fix' : 'todo';
  };
  const myTags = (task: MyTask): FilterKey[] => {
    return [task.status === 'done' ? 'checked' : 'todo'];
  };
  const allStacks: Stack[] = source === 'official'
    ? officialSubjectStacks.map(st => ({
        subject: st.subject, total: st.total, pending: st.pending, waiting: st.waiting, progress: st.progress,
        items: st.tasks.map(col => ({ key: col.id, tags: [officialTag(col)], render: () => renderOfficialTaskTile(col, st.subject) })),
      }))
    : myStacks.map(st => ({
        subject: st.subject, total: st.total, pending: st.pending, waiting: 0, progress: st.progress,
        items: st.items.map(({ task, seq }) => ({ key: task.id || String(seq), tags: myTags(task), render: () => renderMyTaskTile(task, seq, st.subject) })),
      }));

  const chips: { key: FilterKey; label: string; Icon: LucideIcon; count: number; idle: string; active: string }[] = source === 'official'
    ? [
        { key: 'all', label: 'งานทั้งหมด', Icon: ListTodo, count: officialStats.totalCount, ...CHIP.gray },
        { key: 'checked', label: 'ตรวจแล้ว', Icon: CheckCircle2, count: officialStats.checkedCount, ...CHIP.green },
        { key: 'waiting', label: 'รออัปเดต', Icon: Clock, count: officialStats.waitingCount, ...CHIP.blue },
        { key: 'fix', label: 'ต้องแก้ไข', Icon: Wrench, count: officialStats.fixCount, ...CHIP.orange },
        { key: 'todo', label: 'ยังไม่ทำ', Icon: Flame, count: officialStats.todoCount, ...CHIP.red },
      ]
    : [
        { key: 'all', label: 'งานทั้งหมด', Icon: ListTodo, count: myStats.total, ...CHIP.gray },
        { key: 'checked', label: 'ทำเสร็จแล้ว', Icon: CheckCircle2, count: myStats.done, ...CHIP.green },
        { key: 'todo', label: 'ยังไม่ทำ', Icon: Flame, count: myStats.todo, ...CHIP.red },
      ];
  // กลุ่มที่เลือกไว้ไม่เหลืองานแล้ว (เช่น หลังอัปเดต) = กลับไปแสดงทั้งหมด
  const activeFilter: FilterKey = chips.some(c => c.key === filter && c.count > 0) ? filter : 'all';
  // กรองแล้ว: แสดงเฉพาะงานที่ตรง และซ่อนวิชาที่ไม่มีงานตรง (ตัวเลข/แถบ % ของวิชายังคิดจากงานทั้งหมด)
  const stacks = activeFilter === 'all'
    ? allStacks
    : allStacks
        .map(st => ({ ...st, items: st.items.filter(t => t.tags.includes(activeFilter)) }))
        .filter(st => st.items.length > 0);

  // แถบ % ของวิชา (สีเดียวกับหน้าภาพรวม): เขียว = ครูติ๊กแล้ว, ฟ้าอ่อน = ทำเสร็จ รอครูติ๊ก (นับรวมในตัวเลข %)
  const renderProgressBar = (stack: Stack, className: string) => (
    <div className={clsx("relative w-full bg-[#f4f7fa] rounded-full overflow-hidden", className)}>
      {stack.waiting > 0 && (
        <div
          title={`ทำเสร็จ รออัปเดต ${stack.waiting} งาน`}
          className="absolute inset-y-0 left-0 rounded-full bg-sky-300 transition-all duration-700"
          style={{ width: `${((stack.total - stack.pending) / stack.total) * 100}%` }}
        />
      )}
      <div
        className="relative h-full rounded-full bg-gradient-to-r from-emerald-200 to-emerald-600 transition-all duration-700"
        style={{ width: `${((stack.total - stack.pending - stack.waiting) / stack.total) * 100}%` }}
      />
    </div>
  );

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">

      {/* Header section adhering to AGENTS.md standard */}
      <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center bg-white p-6 sm:p-7 rounded-3xl border border-[#e2e8f0] shadow-sm gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-gray-900 flex items-center">
            <CheckSquare className="w-6 h-6 text-[#597ecf] mr-2 shrink-0" />
            งานทั้งหมด (All Tasks)
          </h1>
          <p className="text-gray-500 mt-1 text-sm sm:text-base">
            {source === 'official' ? 'ตารางแสดงสถานะงานจากชีตครูทุกวิชา' : 'ตารางแสดงงานของฉันทุกวิชา เรียงตามวันที่สั่ง (หมวกเล็กๆ = งานในคาบ)'}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap items-center gap-3 w-full xl:w-auto">
          {/* Layout Mode Switcher (Vertical vs Horizontal) */}
          <div className="flex items-center bg-[#f4f7fa] p-1 rounded-xl border border-[#e2e8f0] shadow-2xs w-full sm:w-auto justify-center shrink-0">
            <button
              onClick={() => handleLayoutChange('vertical')}
              className={clsx(
                "px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap",
                layoutMode === 'vertical'
                  ? "bg-[#597ecf] text-white shadow-xs font-bold"
                  : "text-gray-600 hover:text-gray-900"
              )}
              title="แสดงแบบตารางแนวตั้ง (แต่ละวิชาเป็นคอลัมน์)"
            >
              <Columns3 className="w-4 h-4" />
              <span>แนวตั้ง</span>
            </button>
            <button
              onClick={() => handleLayoutChange('horizontal')}
              className={clsx(
                "px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap",
                layoutMode === 'horizontal'
                  ? "bg-[#597ecf] text-white shadow-xs font-bold"
                  : "text-gray-600 hover:text-gray-900"
              )}
              title="แสดงแบบตารางแนวนอน (แต่ละวิชาเป็นแถวเรียงไปทางขวา)"
            >
              <Rows3 className="w-4 h-4" />
              <span>แนวนอน</span>
            </button>
          </div>

          {/* Sync Button */}
          <button
            onClick={handleSync}
            disabled={syncing}
            className="h-[42px] px-4 rounded-xl text-sm font-semibold bg-[#597ecf] text-white hover:bg-[#486cb8] flex items-center justify-center shadow-xs hover:shadow-md active:scale-95 transition-all disabled:opacity-50 w-full sm:w-auto cursor-pointer whitespace-nowrap shrink-0"
            title="อัปเดตข้อมูลการบ้านทั้งหมดจาก Google Sheet ของครู"
          >
            <RefreshCcw className={clsx("w-4 h-4 mr-2", syncing && "animate-spin")} />
            {syncing ? 'กำลังดึงข้อมูล...' : 'อัปเดตข้อมูลจากครู'}
          </button>
        </div>
      </div>

      {/* Sync Warnings: sheets that failed to fetch during last sync */}
      {syncWarnings.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 sm:p-5 flex items-start gap-3 animate-in fade-in slide-in-from-top-2">
          <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-amber-800">
              พบปัญหาระหว่างซิงค์ {syncWarnings.length} รายการ (วิชาที่เกี่ยวข้องอาจหายไปหรือไม่อัปเดต)
            </p>
            <ul className="mt-2 space-y-1 text-xs text-amber-700">
              {syncWarnings.map((w, i) => (
                <li key={i} className="break-all">
                  <span className="font-semibold">{w.error}</span>
                  <span className="text-amber-500"> — {w.url}</span>
                </li>
              ))}
            </ul>
          </div>
          <button
            onClick={() => setSyncWarnings([])}
            className="text-amber-400 hover:text-amber-700 shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Summary Stats Toolbar */}
      <div className="bg-white p-4 rounded-3xl shadow-sm border border-[#e2e8f0] flex flex-col xl:flex-row items-start xl:items-center justify-between gap-4">
        {/* Left Side: หัวข้องานตามชีตครู */}
        <div role="tablist" aria-label="เลือกชุดงาน" className="grid grid-cols-2 gap-1 p-1 bg-[#f4f7fa] rounded-2xl border border-[#e2e8f0] w-full sm:w-auto">
          {([
            ['official', 'งานตามชีตครู', CheckSquare, countOfficialPending],
            ['mine', 'งานของฉัน', PenLine, myStats.todo],
          ] as const).map(([v, label, Icon, n]) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={source === v}
              onClick={() => handleSourceChange(v)}
              className={clsx(
                "h-11 px-3 sm:px-4 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 whitespace-nowrap transition-all cursor-pointer",
                source === v ? "bg-[#597ecf] text-white shadow-xs" : "text-[#57627a] hover:bg-white"
              )}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
              <span className={clsx("px-2 py-0.5 rounded-full text-xs font-extrabold", source === v ? "bg-white/20 text-white" : "bg-white text-[#57627a]")}>{n}</span>
            </button>
          ))}
        </div>

        {/* Right Side: ป้ายสรุป กดเพื่อกรอง */}
        <div role="group" aria-label="กรองงาน" className="flex items-center gap-2 flex-wrap justify-start xl:justify-end w-full xl:w-auto">
          {chips.filter(c => c.key !== 'fix' || c.count > 0).map(({ key, label, Icon, count, idle, active }) => (
            <button
              key={key}
              type="button"
              aria-pressed={activeFilter === key}
              disabled={count === 0}
              onClick={() => setFilter(activeFilter === key ? 'all' : key)}
              className={clsx(
                "h-10 px-3 rounded-xl border text-xs font-bold flex items-center gap-1.5 whitespace-nowrap transition-all cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-default disabled:active:scale-100",
                activeFilter === key ? active : idle
              )}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{label}</span>
              <span className="font-extrabold">{count}</span>
            </button>
          ))}
          {source === 'mine' && (
            <span className="flex items-center gap-1.5 px-1 text-xs font-medium text-gray-600 whitespace-nowrap">
              <GraduationCap className="w-3.5 h-3.5 shrink-0" /> งานในคาบ
            </span>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      {loading ? (
        <div className="flex justify-center py-16">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-[#597ecf]"></div>
        </div>
      ) : source === 'mine' && stacks.length === 0 ? (
        <div className="bg-white border border-[#e2e8f0] rounded-3xl p-12 text-center shadow-xs">
          <div className="bg-[#eef3fc] w-16 h-16 rounded-3xl flex items-center justify-center mx-auto mb-4 shadow-2xs">
            <PenLine className="w-8 h-8 text-[#597ecf]" />
          </div>
          <h3 className="text-xl font-bold text-gray-900 mb-2">ยังไม่มีงานของฉัน</h3>
          <p className="text-gray-500 mb-6 text-sm max-w-md mx-auto">บันทึกงานรายวันได้ที่หน้างานของฉัน</p>
          <Link href="/homework?view=mine" className="inline-flex items-center bg-[#597ecf] hover:bg-[#486cb8] text-white px-6 py-2.5 rounded-xl text-sm font-bold transition-all shadow-xs active:scale-95">
            <PenLine className="w-4 h-4 mr-2" /> ไปหน้างานของฉัน
          </Link>
        </div>
      ) : stacks.length === 0 ? (
        <div className="bg-white border border-[#e2e8f0] rounded-3xl p-12 text-center shadow-xs">
          <div className="bg-[#eef3fc] w-16 h-16 rounded-3xl flex items-center justify-center mx-auto mb-4 shadow-2xs">
            <CheckCircle2 className="w-8 h-8 text-[#597ecf]" />
          </div>
          <h3 className="text-xl font-bold text-gray-900 mb-2">ไม่มีข้อมูลงานตามชีตครู</h3>
          <p className="text-gray-500 mb-6 text-sm max-w-md mx-auto">
            กดปุ่มด้านล่างเพื่อดึงข้อมูลการบ้านจาก Google Sheet ของคุณครู
          </p>
          <button
            onClick={handleSync}
            disabled={syncing}
            className="inline-flex items-center bg-[#597ecf] hover:bg-[#486cb8] text-white px-6 py-2.5 rounded-xl text-sm font-bold transition-all shadow-xs active:scale-95 cursor-pointer"
          >
            <RefreshCcw className={clsx("w-4 h-4 mr-2", syncing && "animate-spin")} />
            {syncing ? 'กำลังดึงข้อมูล...' : 'อัปเดตข้อมูลจากครู'}
          </button>
        </div>
      ) : (
        <div className="bg-white rounded-3xl p-6 shadow-sm border border-[#e2e8f0]">
          {/* ======================================================== */}
          {/* MODE 1: VERTICAL LAYOUT (Subjects as Vertical Columns)   */}
          {/* ======================================================== */}
          {layoutMode === 'vertical' && (
            <div className="relative">
            <div ref={verticalScrollRef} className="overflow-x-auto pb-4 scrollbar-hover">
              <div className="flex gap-2.5 sm:gap-3.5 min-w-max items-start justify-start">

                {/* 1. Official Mode Vertical Columns */}
                {stacks.map((stack) => {

                  return (
                    <div
                      key={`official-col-${stack.subject}`}
                      className="w-[66px] sm:w-[76px] flex flex-col bg-[#f8fafc] border border-[#e2e8f0] rounded-2xl p-1.5 shadow-2xs relative"
                    >
                      {/* Vertical Rotated Subject Header */}
                      <div className="bg-white rounded-xl py-2.5 px-1 border border-[#e2e8f0] shadow-2xs mb-2.5 text-center flex flex-col items-center justify-between h-[205px] sm:h-[225px] relative overflow-hidden">
                        <div className="z-10">
                          <span className={clsx(
                            "text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-md leading-none inline-block shadow-2xs",
                            stack.pending > 0 ? "bg-rose-50 text-rose-600 border border-rose-200" : "bg-emerald-50 text-emerald-600 border border-emerald-200"
                          )}>
                            {stack.pending > 0 ? `-${stack.pending}` : '✓'}
                          </span>
                        </div>

                        <div className="flex-1 flex flex-col justify-end items-center my-1 w-full max-h-[150px] sm:max-h-[170px] overflow-hidden px-0.5 pb-0.5">
                          <span
                            className="text-xs sm:text-sm font-black text-gray-800 select-none tracking-tight leading-tight [writing-mode:vertical-rl] rotate-180 max-h-[142px] sm:max-h-[160px] inline-block text-left overflow-hidden text-ellipsis whitespace-nowrap"
                            title={stack.subject}
                          >
                            {stack.subject}
                          </span>
                        </div>

                        <div className="w-full flex flex-col items-center pt-1.5 border-t border-[#e2e8f0] z-10">
                          <div className="flex items-center justify-between w-full px-0.5 text-[9px] sm:text-[10px]">
                            <span className="font-bold text-gray-500 font-mono leading-none">
                              {stack.total}
                            </span>
                            <span className={clsx("font-mono leading-none", getProgressColorClass(stack.progress))}>
                              {stack.progress}%
                            </span>
                          </div>
                          {renderProgressBar(stack, "h-1.5 mt-1")}
                        </div>
                      </div>

                      {/* Compact Task Tiles */}
                      <div className="flex flex-col gap-1.5">
                        {stack.items.map((it) => <React.Fragment key={it.key}>{it.render()}</React.Fragment>)}
                      </div>
                    </div>
                  );
                })}


              </div>
            </div>
            {hiddenRight && (
              <div className="pointer-events-none absolute top-0 right-0 bottom-4 w-14 bg-gradient-to-l from-white via-white/80 to-transparent flex items-start justify-end pt-16">
                <span className="flex items-center gap-0.5 bg-[#597ecf] text-white text-[11px] font-bold pl-2 pr-1 py-1 rounded-l-full shadow-sm">
                  ปัด<ChevronRight className="w-3.5 h-3.5" />
                </span>
              </div>
            )}
            </div>
          )}

          {/* ======================================================== */}
          {/* MODE 2: HORIZONTAL LAYOUT (Subjects as Horizontal Rows)  */}
          {/* ======================================================== */}
          {layoutMode === 'horizontal' && (
            <div className="flex flex-col gap-3 w-full">

              {/* 1. Official Mode Horizontal Rows */}
              {stacks.map((stack) => {

                return (
                  <div
                    key={`official-row-${stack.subject}`}
                    className="group/row flex flex-col md:flex-row items-stretch md:items-center bg-[#f8fafc] border border-[#e2e8f0] rounded-2xl p-2.5 sm:p-3 shadow-2xs gap-3 relative"
                  >
                    {/* Horizontal Subject Info Card (Left) */}
                    <div className="w-full md:w-[220px] shrink-0 bg-white rounded-xl p-3 border border-[#e2e8f0] shadow-2xs flex flex-col justify-between items-start gap-2">
                      <div className="flex items-center justify-between w-full">
                        <span className="text-sm font-black text-gray-900 tracking-tight line-clamp-2 min-w-0" title={stack.subject}>
                          {stack.subject}
                        </span>
                        <span className={clsx(
                          "text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-md leading-none shrink-0 shadow-2xs ml-2",
                          stack.pending > 0 ? "bg-rose-50 text-rose-600 border border-rose-200" : "bg-emerald-50 text-emerald-600 border border-emerald-200"
                        )}>
                          {stack.pending > 0 ? `-${stack.pending}` : '✓ ครบ'}
                        </span>
                      </div>

                      <div className="w-full flex items-center justify-between text-xs text-gray-500 pt-1 border-t border-[#e2e8f0] md:border-t-0 md:pt-0">
                        <span className="text-[11px] font-medium text-gray-500">
                          ทั้งหมด: <strong className="text-gray-800">{stack.total}</strong> ชิ้น
                        </span>
                        <span className={clsx("text-xs font-mono font-black", getProgressColorClass(stack.progress))}>
                          {stack.progress}%
                        </span>
                      </div>

                      {renderProgressBar(stack, "h-2 shadow-inner")}
                    </div>

                    {/* Task Tiles Strip */}
                    <div className="flex-1 flex items-center gap-2 overflow-x-auto py-1.5 px-1 min-w-0 scrollbar-hover">
                      {stack.items.map((it) => <React.Fragment key={it.key}>{it.render()}</React.Fragment>)}
                    </div>
                  </div>
                );
              })}


            </div>
          )}

        </div>
      )}

      {/* Floating Tooltip Portal (Never clipped by overflow or table borders) */}
      {hoveredTask && (
        <div
          className="fixed z-[99999] pointer-events-none transition-opacity duration-150 shadow-[0_10px_25px_-5px_rgba(0,0,0,0.5)] border border-gray-700 ring-1 ring-white/10 bg-gray-950 text-white text-xs p-3 rounded-2xl w-max max-w-[260px] animate-in fade-in zoom-in-95 duration-100"
          style={{
            left: `${hoveredTask.x}px`,
            top: `${hoveredTask.y}px`,
            transform: hoveredTask.isBottom ? 'translate(-50%, 0)' : 'translate(-50%, -100%)'
          }}
        >
          <p className="font-extrabold text-amber-300 text-[11px] mb-1 flex items-center gap-1">
            <span>{hoveredTask.subject}</span>
            <span>•</span>
            <span>#{hoveredTask.seq}</span>
          </p>
          <p className="font-semibold text-gray-100 leading-snug mb-1.5 text-xs">{hoveredTask.name}</p>
          <div className="pt-1 border-t border-gray-800 text-[10px] text-gray-400 font-medium">
            {hoveredTask.statusText}
          </div>
          <div className={clsx(
            "absolute left-1/2 -translate-x-1/2 border-6 border-transparent",
            hoveredTask.isBottom
              ? "bottom-full border-b-gray-950"
              : "top-full border-t-gray-950"
          )} />
        </div>
      )}

      {/* Task Details Pop-up Modal */}
      {selectedTaskModal && (
        <div
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-200"
          onClick={() => setSelectedTaskModal(null)}
        >
          <div
            className="bg-white rounded-3xl p-6 sm:p-7 max-w-md w-full shadow-2xl border border-[#e2e8f0] relative animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Close button */}
            <button
              onClick={() => setSelectedTaskModal(null)}
              className="absolute top-5 right-5 p-2 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 transition-colors cursor-pointer"
              title="ปิด"
            >
              <X className="w-5 h-5" />
            </button>

            {/* Header */}
            <div className="flex items-center space-x-3 mb-4">
              <div className={clsx(
                "w-12 h-12 rounded-2xl flex items-center justify-center text-2xl shadow-inner",
                selectedTaskModal.status === 'Checked' && "bg-emerald-100 text-emerald-700",
                selectedTaskModal.status === 'WaitingTeacher' && "bg-[#eef3fc] text-[#597ecf]",
                selectedTaskModal.status === 'NeedsFix' && "bg-orange-100 text-orange-700",
                selectedTaskModal.status === 'Todo' && "bg-rose-100 text-rose-700",
              )}>
                {selectedTaskModal.status === 'Checked' ? (
                  <CheckCircle2 className="w-6 h-6 text-emerald-600" />
                ) : selectedTaskModal.status === 'WaitingTeacher' ? (
                  <Clock className="w-6 h-6 text-[#597ecf]" />
                ) : selectedTaskModal.status === 'NeedsFix' ? (
                  <Wrench className="w-6 h-6 text-orange-600" />
                ) : (
                  <Flame className="w-6 h-6 text-rose-600" />
                )}
              </div>
              <div>
                <span className={clsx(
                  "text-xs font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-md border",
                  "text-[#597ecf] bg-[#eef3fc] border-[#597ecf]/30"
                )}>
                  {selectedTaskModal.subject} • ชิ้นที่ #{selectedTaskModal.seq}
                </span>
                <h3 className="text-lg font-extrabold text-gray-900 mt-1">รายละเอียดงาน</h3>
              </div>
            </div>

            {/* Task Info Content */}
            <div className="bg-[#f4f7fa] rounded-2xl p-4 space-y-3 border border-[#e2e8f0] mb-5">
              <div>
                <p className="text-xs text-gray-400 font-semibold mb-0.5">
                  {selectedTaskModal.taskType === 'mine' ? 'รายละเอียดงาน (งานของฉัน)' : 'ชื่องานที่ครูสั่ง'}
                </p>
                <p className="text-sm font-bold text-gray-900">{selectedTaskModal.taskName}</p>
              </div>

              {selectedTaskModal.revisionCount && selectedTaskModal.revisionCount > 1 && (
                <div>
                  <p className="text-xs text-gray-400 font-semibold mb-0.5 flex items-center gap-1">
                    <History className="w-3.5 h-3.5 text-gray-500" /> {selectedTaskModal.taskType === 'mine' ? 'ครูให้แก้ไข' : 'รอบการทำ / แก้ไข'}
                  </p>
                  <span className="text-xs font-bold text-amber-800 bg-amber-50 px-2.5 py-0.5 rounded-md border border-amber-200 inline-block">
                    รอบที่ {selectedTaskModal.revisionCount}
                  </span>
                </div>
              )}

              {selectedTaskModal.assignedDate && (
                <div>
                  <p className="text-xs text-gray-400 font-semibold mb-0.5 flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5 text-gray-500" /> {selectedTaskModal.taskType === 'mine' ? 'วันที่สั่ง' : 'วันที่มอบหมาย'}
                  </p>
                  <p className="text-xs font-bold text-gray-800">{selectedTaskModal.assignedDate}</p>
                </div>
              )}

              {selectedTaskModal.dueDate && (
                <div>
                  <p className="text-xs text-gray-400 font-semibold mb-0.5 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-gray-500" /> กำหนดส่งงาน
                  </p>
                  <p className="text-xs font-bold text-gray-800">{selectedTaskModal.dueDate}</p>
                </div>
              )}

              {!selectedTaskModal.assignedDate && !selectedTaskModal.dueDate && selectedTaskModal.date && (
                <div>
                  <p className="text-xs text-gray-400 font-semibold mb-0.5 flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5 text-gray-500" /> วันที่
                  </p>
                  <p className="text-xs font-bold text-gray-800">{selectedTaskModal.date}</p>
                </div>
              )}

              {selectedTaskModal.tags && selectedTaskModal.tags.length > 0 && (
                <div>
                  <p className="text-xs text-gray-400 font-semibold mb-1 flex items-center gap-1">
                    <Tag className="w-3.5 h-3.5 text-gray-500" /> ประเภทงาน
                  </p>
                  <div className="flex gap-1.5 flex-wrap">
                    {selectedTaskModal.tags.map((tag) => (
                      <span key={tag} className="text-[11px] font-bold px-2 py-0.5 bg-white border border-[#e2e8f0] text-gray-700 rounded-md">
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {selectedTaskModal.note && (
                <div>
                  <p className="text-xs text-gray-400 font-semibold mb-0.5">Note บันทึกเพิ่มเติม</p>
                  <p className="text-xs font-medium text-gray-700 bg-white p-2 rounded-xl border border-[#e2e8f0]">
                    {selectedTaskModal.note}
                  </p>
                </div>
              )}

              {selectedTaskModal.revisionHistory && selectedTaskModal.revisionHistory.length > 0 && (
                <div>
                  <p className="text-xs text-gray-400 font-semibold mb-1 flex items-center gap-1">
                    <History className="w-3.5 h-3.5 text-gray-500" /> ประวัติการทำงาน (Timeline)
                  </p>
                  <div className="bg-white rounded-xl p-2.5 border border-[#e2e8f0] space-y-1.5 max-h-36 overflow-y-auto">
                    {selectedTaskModal.revisionHistory.map((item, idx) => (
                      <div key={idx} className="text-[11px] flex items-start justify-between gap-2 border-b border-gray-50 pb-1 last:border-0 last:pb-0">
                        <span className="text-gray-700 font-medium">{item.note || item.action}</span>
                        <span className="text-[10px] text-gray-400 shrink-0 font-mono">
                          {new Date(item.timestamp).toLocaleDateString('th-TH', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <p className="text-xs text-gray-400 font-semibold mb-0.5">สถานะปัจจุบัน</p>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <span className={clsx(
                    "text-xs font-bold px-2.5 py-1 rounded-full",
                    selectedTaskModal.status === 'Checked' && "bg-emerald-100 text-emerald-800",
                    selectedTaskModal.status === 'WaitingTeacher' && "bg-[#eef3fc] text-[#597ecf]",
                    selectedTaskModal.status === 'NeedsFix' && "bg-orange-100 text-orange-800",
                    selectedTaskModal.status === 'Todo' && "bg-rose-100 text-rose-800",
                  )}>
                    {selectedTaskModal.statusText}
                  </span>
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex items-center gap-3">
              {selectedTaskModal.taskType === 'mine' ? (
                <Link
                  href={`/homework?view=mine&subject=${encodeURIComponent(selectedTaskModal.subject)}`}
                  className="flex-1 bg-[#597ecf] hover:bg-[#486cb8] text-white font-bold py-3 px-4 rounded-xl text-center text-sm flex items-center justify-center gap-2 shadow-xs transition-all active:scale-95 cursor-pointer"
                >
                  <PenLine className="w-4 h-4" /> ไปที่หน้างานของฉัน
                </Link>
              ) : selectedTaskModal.status !== 'Checked' && (
                <Link
                  href={`/homework?subject=${encodeURIComponent(selectedTaskModal.subject)}&task=${encodeURIComponent(selectedTaskModal.colId)}`}
                  className="flex-1 bg-[#597ecf] hover:bg-[#486cb8] text-white font-bold py-3 px-4 rounded-xl text-center text-sm flex items-center justify-center gap-2 shadow-xs transition-all active:scale-95 cursor-pointer"
                >
                  <BookOpen className="w-4 h-4" /> ไปที่งานนี้ในหน้างานค้าง
                </Link>
              )}
              <button
                onClick={() => setSelectedTaskModal(null)}
                className="px-4 py-3 bg-white hover:bg-gray-50 border border-[#e2e8f0] text-gray-700 font-semibold rounded-xl text-sm transition-colors cursor-pointer"
              >
                ปิด
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
