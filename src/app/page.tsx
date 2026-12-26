'use client';

import { useState, useEffect } from 'react';
import { getChildTasks, ChildTask, getGlobalSettings, getTeacherColumns, TeacherColumn, MyTask, getMyTasks } from '@/lib/db';
import { isHomeworkDemoUrl, getHomeworkDemo, getMyTasksDemo } from '@/lib/homeworkDemo';
import { isWaitingForTeacher, isNeedsFix, progressOf } from '@/lib/homeworkRules';
import { Trophy, Star, Flame, Zap, BookOpen, ListTodo, CheckSquare, FileText, RefreshCcw, PenLine, Wrench } from 'lucide-react';
import { clsx } from 'clsx';
import Link from 'next/link';
import NameLoading from '@/components/NameLoading';
import confetti from 'canvas-confetti';

interface SubjectStatDetail {
  total: number;
  done: number;
  officialTotal: number;
  officialDone: number;
  /** วงกลมใต้แถบ: 1 วง = งานที่ครูยังไม่ติ๊ก 1 ชิ้น */
  dots: { kind: PendingDot; name: string }[];
  /** งานของฉัน (บันทึกเอง แยกจากชีตครู - ไม่นับรวมกับตัวเลขของชีตครู) */
  mine: { total: number; done: number; dots: { kind: 'todo'; name: string }[] };
}

// วงกลมงาน: สีชุดเดียวกับช่องงานในหน้างานทั้งหมด (แดง = ยังไม่ทำ, ฟ้า = รออัปเดต, ส้ม = ต้องแก้ไข)
type PendingDot = 'fix' | 'todo' | 'waiting';
const DOT_ORDER: Record<PendingDot, number> = { fix: 0, todo: 1, waiting: 2 };
const DOT_STYLE: Record<PendingDot, { cls: string; label: string }> = {
  fix: { cls: 'bg-orange-200 border-orange-500 text-orange-700', label: 'ต้องแก้ไข' },
  todo: { cls: 'bg-rose-200 border-rose-500', label: 'ยังไม่ทำ' },
  waiting: { cls: 'bg-blue-200 border-blue-500', label: 'รออัปเดต' },
};

export default function DashboardOverview() {
  const [tasks, setTasks] = useState<ChildTask[]>([]);
  const [teacherCols, setTeacherCols] = useState<TeacherColumn[]>([]);
  const [studentName, setStudentName] = useState<string | null>(null);
  // true = รู้แล้วว่ามีชื่อนักเรียนหรือไม่ (ก่อนหน้านั้นแสดง "กำลังโหลด" ไม่ใช่หน้าตั้งค่า)
  const [nameReady, setNameReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [animateBars, setAnimateBars] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [myTasks, setMyTasks] = useState<MyTask[]>([]);

  // ดึงข้อมูลจากชีตครู -> บันทึกลง Firestore (ทุกหน้าอ่านจากที่เดียวกัน) แล้วโหลดหน้านี้ใหม่
  // ไม่ส่งลิงก์ชีต: เซิร์ฟเวอร์ใช้ลิงก์จากหน้าตั้งค่าเอง
  const handleSyncFromTeacher = async () => {
    if (!studentName || isHomeworkDemoUrl()) return;
    setSyncing(true);
    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentName })
      });
      if (res.ok) {
        await loadData(studentName);
      } else {
        const data = await res.json().catch(() => null);
        alert(data?.error === 'studentName and sheetUrls array are required'
          ? 'กรุณาตั้งค่าลิงก์ Google Sheet ในหน้าตั้งค่าก่อนครับ'
          : 'เกิดข้อผิดพลาดในการดึงข้อมูลจาก Google Sheet');
      }
    } catch (error) {
      console.error('Sync error:', error);
      alert('เกิดข้อผิดพลาดในการเชื่อมต่อ');
    } finally {
      setSyncing(false);
    }
  };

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

    const t = setTimeout(() => setAnimateBars(true), 100);
    return () => clearTimeout(t);
  }, []);

  const loadData = async (name: string) => {
    // ?demo=1 (เฉพาะตอน dev) = ข้อมูลสมมติ ไม่อ่าน/เขียน Firestore
    if (isHomeworkDemoUrl()) {
      const d = getHomeworkDemo(name);
      setTasks(d.tasks);
      setTeacherCols(d.cols);
      setMyTasks(getMyTasksDemo(name));
      setLoading(false);
      return;
    }
    try {
      const [data, cols, mine] = await Promise.all([getChildTasks(name), getTeacherColumns(name), getMyTasks(name)]);
      setTasks(data);
      setTeacherCols(cols);
      setMyTasks(mine);
    } catch (error) {
      console.error('Error loading data:', error);
    } finally {
      setLoading(false);
    }
  };

  // Stats calculation: นับจากช่องในชีตครู - งานเสร็จ = ครูติ๊กแล้วเท่านั้น
  // (เด็กกด "ทำเสร็จแล้ว" ยังไม่นับว่าเสร็จ เพราะเราตรวจไม่ได้ว่าส่งจริง)
  const officialCols = teacherCols.filter(c => !!c.sequence);
  const taskByCol = new Map<string, ChildTask>();
  tasks.forEach(t => { if (t.teacher_column_id) taskByCol.set(t.teacher_column_id, t); });

  const totalTasks = officialCols.length;

  const completedTasks = officialCols.filter(c => c.is_checked).length;

  const uncheckedCols = officialCols.filter(c => !c.is_checked);
  const waitingCount = uncheckedCols.filter(c => isWaitingForTeacher(taskByCol.get(c.id))).length;
  // ต้องเคลียร์ = เด็กยังไม่ได้ทำ (ทำเสร็จแล้วรอครูติ๊ก นับแยกที่ waitingCount)
  const todoTasks = uncheckedCols.length - waitingCount;
  const fixCount = uncheckedCols.filter(c => isNeedsFix(c, taskByCol.get(c.id))).length;

  // % = ครูติ๊กแล้ว + ทำเสร็จรออัปเดต, ถ้วยรางวัล/พลุ = ครูติ๊กครบทุกงานเท่านั้น
  const progressPercent = progressOf(completedTasks + waitingCount, totalTasks);
  const checkedPercent = totalTasks === 0 ? 0 : (completedTasks / totalTasks) * 100;
  const allChecked = totalTasks > 0 && completedTasks === totalTasks;

  // ปลายช่วงฟ้าอ่อนในแถบ = ครูติ๊กแล้ว + ทำเสร็จรอครูติ๊ก (ตัวเลข % ยังนับเฉพาะครูติ๊ก)
  const withWaitingPercent = totalTasks === 0 ? 0 : ((completedTasks + waitingCount) / totalTasks) * 100;

  const getProgressColorClass = (percent: number) => {
    if (percent === 100) return 'text-emerald-600';
    if (percent >= 75) return 'text-emerald-500';
    if (percent >= 50) return 'text-amber-500';
    if (percent >= 25) return 'text-orange-400';
    return 'text-orange-300';
  };

  // Trigger confetti when hitting 100%
  useEffect(() => {
    if (allChecked) {
      const duration = 3000;
      const end = Date.now() + duration;

      const frame = () => {
        confetti({
          particleCount: 5,
          angle: 60,
          spread: 55,
          origin: { x: 0 },
          colors: ['#597ecf', '#f97316', '#059669', '#57627a', '#eab308']
        });
        confetti({
          particleCount: 5,
          angle: 120,
          spread: 55,
          origin: { x: 1 },
          colors: ['#597ecf', '#f97316', '#059669', '#57627a', '#eab308']
        });

        if (Date.now() < end) {
          requestAnimationFrame(frame);
        }
      };
      frame();
    }
  }, [allChecked]);

  if (!studentName && !nameReady) return <NameLoading />;
  if (!studentName) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-center px-4 animate-in fade-in duration-700">
        <div className="w-24 h-24 bg-blue-50 rounded-full flex items-center justify-center mb-6 shadow-inner">
          <Star className="w-12 h-12 text-blue-500" />
        </div>
        <h2 className="text-3xl font-bold text-gray-900 mb-4">ยินดีต้อนรับสู่ภารกิจ!</h2>
        <p className="text-gray-500 max-w-md mb-8 text-lg">มาเริ่มสร้างฮีโร่กันเถอะ กรุณาตั้งค่าชื่อนักเรียนเพื่อเริ่มสะสมพลัง</p>
        <Link href="/settings" className="bg-blue-600 text-white px-8 py-3 rounded-full font-medium hover:bg-blue-700 hover:shadow-lg transition-all transform hover:-translate-y-1">
          ไปหน้าตั้งค่า
        </Link>
      </div>
    );
  }

  // Subject progress calculation (ช่องในชีตครู - เสร็จ = ครูติ๊กแล้ว)
  const subjectStats: Record<string, SubjectStatDetail> = {};
  officialCols.forEach(c => {
    if (!c.subject) return;
    const sub = c.subject.trim();
    if (!subjectStats[sub]) {
      subjectStats[sub] = {
        total: 0,
        done: 0,
        officialTotal: 0,
        officialDone: 0,
        dots: [],
        mine: { total: 0, done: 0, dots: [] }
      };
    }
    const isDone = c.is_checked;
    subjectStats[sub].total += 1;
    if (isDone) subjectStats[sub].done += 1;
    if (!isDone) {
      const t = taskByCol.get(c.id);
      const kind: PendingDot = isWaitingForTeacher(t) ? 'waiting' : isNeedsFix(c, t) ? 'fix' : 'todo';
      subjectStats[sub].dots.push({ kind, name: t?.task_name || c.column_name });
    }

    subjectStats[sub].officialTotal += 1;
    if (isDone) subjectStats[sub].officialDone += 1;
  });

  // งานของฉัน: แถบ + วงกลมอีกชุดในการ์ดวิชาเดียวกัน
  myTasks.forEach(t => {
    const sub = (t.subject || '').trim();
    if (!sub) return;
    if (!subjectStats[sub]) {
      subjectStats[sub] = { total: 0, done: 0, officialTotal: 0, officialDone: 0, dots: [], mine: { total: 0, done: 0, dots: [] } };
    }
    const m = subjectStats[sub].mine;
    m.total += 1;
    if (t.status === 'done') { m.done += 1; return; }
    m.dots.push({ kind: 'todo', name: t.detail });
  });

  const subjects = Object.keys(subjectStats).sort((a, b) => a.localeCompare(b, 'th'));

  const getHeroPercentColorClass = (percent: number) => {
    if (percent === 100) return 'text-emerald-300';
    if (percent >= 75) return 'text-teal-300';
    if (percent >= 50) return 'text-sky-300';
    if (percent >= 25) return 'text-yellow-300';
    return 'text-amber-400';
  };

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
      {/* หัวหน้า: ชื่อเด็ก (ไม่มีกล่อง) + กล่องสีน้ำเงินเฉพาะแถบความคืบหน้ากับ % */}
      <div>
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-gray-900">
          Hi, {studentName}!
        </h1>
        <p className="text-gray-500 text-sm sm:text-base mt-1">
          พร้อมทำภารกิจประจำวันหรือยัง?
        </p>
      </div>

      <div className="bg-gradient-to-br from-[#597ecf] via-[#4a6fb8] to-[#434c60] rounded-3xl px-5 py-5 sm:px-8 sm:py-6 text-white shadow-xl relative overflow-hidden">
        <div className="absolute top-0 right-0 opacity-10 transform translate-x-4 -translate-y-6 animate-float pointer-events-none">
          <Trophy className="w-32 h-32" />
        </div>
        <div className="relative z-10 flex items-center gap-4 sm:gap-6">
          {/* Integrated Progress Bar */}
          <div className="flex-1 min-w-0 bg-black/20 backdrop-blur-xs rounded-full h-6 shadow-inner relative mr-3">
            {waitingCount > 0 && (
              <div
                title={`ทำเสร็จ รออัปเดต ${waitingCount} งาน`}
                className="absolute inset-y-0 left-0 rounded-full bg-sky-200/60 transition-all duration-1000 ease-out"
                style={{ width: animateBars ? `${withWaitingPercent}%` : '0%' }}
              />
            )}
            <div
              className={clsx(
                "h-full rounded-full transition-all duration-1000 ease-out relative",
                "bg-gradient-to-r from-emerald-200 to-emerald-600"
              )}
              style={{ width: animateBars ? `${checkedPercent}%` : '0%' }}
            />
            <div
              className="absolute inset-y-0 left-0 transition-all duration-1000 ease-out pointer-events-none"
              style={{ width: animateBars ? `${withWaitingPercent}%` : '0%' }}
            >
              {progressPercent > 0 && (
                <span className={clsx("absolute top-1/2 transform -translate-y-1/2 text-5xl sm:text-6xl drop-shadow-2xl z-10 pointer-events-none", allChecked ? "-right-5" : "left-[max(0px,calc(100%-3.5rem))] sm:left-[max(0px,calc(100%-4.4rem))]")}>
                  {allChecked ? '🏆' : <span className="inline-block rotate-45">🚀</span>}
                </span>
              )}
            </div>
          </div>
          <div className={clsx("text-3xl sm:text-4xl font-black drop-shadow-md transition-colors duration-500 shrink-0", getHeroPercentColorClass(progressPercent))}>
            {progressPercent}%
          </div>
        </div>
      </div>

      {/* 3 Stats Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 md:gap-6 divide-y divide-[#e2e8f0] md:divide-y-0">

        {/* 1. Total Tasks Card */}
        <div className="py-5 md:py-2 flex flex-col justify-between">
          {/* ซ้าย: หัวข้อ + ป้าย / ขวาของหัวข้อ (ไม่ชิดขอบ ตรงแนวกันทุกชุด): ตัวเลข
              มือถือและจอกว้าง = วางข้างกัน, จอย่อ/iPad (3 คอลัมน์แคบ) = เรียงลงมาจัดกลาง: หัวข้อ, ตัวเลข, ป้าย */}
          <div className="relative z-10 grid grid-cols-[13rem_auto] md:grid-cols-1 md:justify-items-center xl:grid-cols-[13rem_auto] xl:justify-items-start items-start gap-x-6 gap-y-3">
            <div className="min-w-0 md:contents xl:block">
              <div className="flex items-center">
                <div className="w-9 h-9 rounded-xl bg-[#eef3fc] text-[#597ecf] flex items-center justify-center mr-3 shrink-0 shadow-2xs">
                  <ListTodo className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">ภารกิจทั้งหมด</h3>
                  <p className="text-gray-500 text-xs mt-0.5">งานที่ได้รับมอบหมาย</p>
                </div>
              </div>
            </div>
            <div className="flex items-baseline shrink-0">
              <span className="text-4xl sm:text-5xl font-black text-[#597ecf]">{totalTasks}</span>
              <span className="ml-2 text-sm sm:text-base font-semibold text-gray-400">งาน</span>
            </div>
          </div>
        </div>

        {/* 2. Pending Tasks Card */}
        <div className="py-5 md:py-2 flex flex-col justify-between">
          {/* ซ้าย: หัวข้อ + ป้าย / ขวาของหัวข้อ (ไม่ชิดขอบ ตรงแนวกันทุกชุด): ตัวเลข
              มือถือและจอกว้าง = วางข้างกัน, จอย่อ/iPad (3 คอลัมน์แคบ) = เรียงลงมาจัดกลาง: หัวข้อ, ตัวเลข, ป้าย */}
          <div className="relative z-10 grid grid-cols-[13rem_auto] md:grid-cols-1 md:justify-items-center xl:grid-cols-[13rem_auto] xl:justify-items-start items-start gap-x-6 gap-y-3">
            <div className="min-w-0 md:contents xl:block">
              <div className="flex items-center">
                <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center mr-3 shrink-0 shadow-2xs">
                  <Flame className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">ภารกิจที่ต้องเคลียร์!</h3>
                  <p className="text-gray-500 text-xs mt-0.5">งานที่ยังไม่ได้ทำ และต้องแก้ไข</p>
                </div>
              </div>
              {fixCount > 0 && (
                <div className="mt-3 md:mt-0 md:order-last xl:mt-3 xl:order-none text-xs font-semibold">
                  <Link href="/homework" className="inline-flex items-center gap-1.5 bg-orange-500 px-2.5 py-1 rounded-lg border border-orange-500 text-white">
                    <Wrench className="w-3.5 h-3.5" />
                    ต้องแก้ไข: <strong>{fixCount}</strong>
                  </Link>
                </div>
              )}
            </div>
            <div className="flex items-baseline shrink-0">
              <span className="text-4xl sm:text-5xl font-black text-amber-600">{todoTasks}</span>
              <span className="ml-2 text-sm sm:text-base font-semibold text-gray-400">งาน</span>
            </div>
          </div>
        </div>

        {/* 3. Done Stats Card */}
        <div className="py-5 md:py-2 flex flex-col justify-between">
          {/* ซ้าย: หัวข้อ + ป้าย / ขวาของหัวข้อ (ไม่ชิดขอบ ตรงแนวกันทุกชุด): ตัวเลข
              มือถือและจอกว้าง = วางข้างกัน, จอย่อ/iPad (3 คอลัมน์แคบ) = เรียงลงมาจัดกลาง: หัวข้อ, ตัวเลข, ป้าย */}
          <div className="relative z-10 grid grid-cols-[13rem_auto] md:grid-cols-1 md:justify-items-center xl:grid-cols-[13rem_auto] xl:justify-items-start items-start gap-x-6 gap-y-3">
            <div className="min-w-0 md:contents xl:block">
              <div className="flex items-center">
                <div className="w-9 h-9 rounded-xl bg-[#eff2f7] text-[#57627a] flex items-center justify-center mr-3 shrink-0 shadow-2xs">
                  <Star className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">เก็บดาวได้แล้ว</h3>
                  <p className="text-gray-500 text-xs mt-0.5">งานที่ครูติ๊กแล้ว</p>
                </div>
              </div>
            </div>
            <div className="flex items-baseline shrink-0">
              <span className="text-4xl sm:text-5xl font-black text-[#57627a]">{completedTasks}</span>
              <span className="ml-2 text-sm sm:text-base font-semibold text-gray-400">งาน</span>
            </div>
          </div>
        </div>

      </div>

      {/* Subject Progress Cards (งานจากชีตครู) */}
      <div className="mt-8">
        <div className="flex items-center justify-between gap-3 mb-6">
          <h2 className="text-xl font-bold text-gray-800 flex items-center">
            <BookOpen className="w-6 h-6 text-[#597ecf] mr-2 shrink-0" />
            ความคืบหน้ารายวิชา
          </h2>
          <button
            onClick={handleSyncFromTeacher}
            disabled={syncing}
            aria-label="อัปเดตข้อมูลจากครู"
            title="อัปเดตข้อมูลการบ้านทั้งหมดจาก Google Sheet ของครู"
            className="h-11 w-11 sm:w-auto sm:px-4 rounded-xl text-sm font-semibold bg-[#597ecf] text-white hover:bg-[#486cb8] flex items-center justify-center shadow-xs hover:shadow-md active:scale-95 transition-all disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCcw className={clsx("w-4 h-4 sm:mr-2", syncing && "animate-spin")} />
            <span className="hidden sm:inline">{syncing ? 'กำลังดึงข้อมูล...' : 'อัปเดตข้อมูลจากครู'}</span>
          </button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {subjects.map(subject => {
            const stats = subjectStats[subject];
            const pendingCount = stats.total - stats.done;
            const waitingDotCount = stats.dots.filter(d => d.kind === 'waiting').length;
            const fixDotCount = stats.dots.filter(d => d.kind === 'fix').length;
            const todoCount = pendingCount - waitingDotCount - fixDotCount;
            const overallPercent = stats.total === 0 ? 0 : progressOf(stats.done + waitingDotCount, stats.total);

            const officialFinished = stats.officialDone + waitingDotCount;
            const officialPercent = stats.officialTotal === 0 ? 100 : progressOf(officialFinished, stats.officialTotal);
            const officialAllChecked = stats.officialDone === stats.officialTotal;

            const myTodo = stats.mine.total - stats.mine.done;
            const myPercent = stats.mine.total === 0 ? 0 : Math.round((stats.mine.done / stats.mine.total) * 100);
            // การ์ดเป็นสีเขียว (เสร็จหมด) เมื่อไม่มีงานค้างทั้งจากชีตครูและงานของฉัน
            const isCompleted = pendingCount === 0 && myTodo === 0 && (stats.total > 0 || stats.mine.total > 0);

            const cardContent = (
              <div className={clsx(
                "rounded-3xl p-5 shadow-xs border flex flex-col justify-between transition-all duration-300 relative overflow-hidden",
                !isCompleted
                  ? "bg-white border-[#e2e8f0] hover:shadow-md hover:-translate-y-1 hover:border-[#597ecf]/40 cursor-pointer group"
                  : "bg-gradient-to-br from-emerald-500 to-teal-700 border-emerald-600 text-white shadow-md"
              )}>
                {isCompleted && (
                  <div className="absolute -right-4 -bottom-4 opacity-15 text-white pointer-events-none drop-shadow-sm">
                    <Trophy className="w-28 h-28" />
                  </div>
                )}

                {/* Card Header: Subject Name & Total */}
                <div className="relative z-10 flex justify-between items-start mb-4">
                  <div className="truncate pr-3">
                    <h3 className={clsx(
                      "text-base font-bold truncate transition-colors",
                      !isCompleted ? "text-gray-900 group-hover:text-[#597ecf]" : "text-white"
                    )}>
                      {subject}
                    </h3>
                    {stats.officialTotal > 0 && <div className={clsx("text-xs mt-0.5 font-medium flex flex-wrap items-center gap-x-1.5", !isCompleted ? "text-gray-500" : "text-emerald-100")}>
                      <span>ทั้งหมด {stats.total} งาน</span>
                      <span>•</span>
                      <span className={!isCompleted ? "text-emerald-600 font-semibold" : "text-white font-semibold"}>เสร็จ {stats.done}</span>
                      {/* ค้าง = ยังไม่ทำ / รอครูติ๊ก = ทำเสร็จแล้วแต่ครูยังไม่ติ๊ก (แยกกัน สีตรงกับวงกลมใต้แถบ) */}
                      {fixDotCount > 0 && (
                        <>
                          <span>•</span>
                          <span className="bg-orange-500 text-white font-bold px-1.5 rounded">ต้องแก้ {fixDotCount}</span>
                        </>
                      )}
                      {todoCount > 0 && (
                        <>
                          <span>•</span>
                          <span className="text-rose-600 font-bold">ค้าง {todoCount}</span>
                        </>
                      )}
                      {waitingDotCount > 0 && (
                        <>
                          <span>•</span>
                          <span className="text-sky-600 font-bold">รออัปเดต {waitingDotCount}</span>
                        </>
                      )}
                    </div>}
                  </div>

                  {stats.officialTotal > 0 && <div className={clsx(
                    "text-xl font-black shrink-0",
                    !isCompleted ? getProgressColorClass(overallPercent) : "text-white"
                  )}>
                    {overallPercent}%
                  </div>}
                </div>

                {/* Dual Bars Section */}
                <div className="relative z-10 space-y-3.5 pt-1">

                  {/* Bar 1: งานตามชีตครู */}
                  {stats.officialTotal > 0 && <div>
                    <div className="flex justify-between items-center text-[11px] font-semibold mb-1">
                      <span className={clsx("flex items-center gap-1.5", !isCompleted ? "text-gray-700" : "text-emerald-50")}>
                        <CheckSquare className="w-3.5 h-3.5 opacity-80" />
                        <span>ชีตครู:</span>
                        <span className="font-normal">{officialFinished}/{stats.officialTotal}</span>
                      </span>
                      <span className={!isCompleted ? "text-gray-600 font-bold" : "text-white font-bold"}>
                        {officialPercent}%
                      </span>
                    </div>
                    <div className={clsx("w-full rounded-full h-3 relative shadow-inner overflow-visible", !isCompleted ? "bg-[#f1f3f6]" : "bg-white/20")}>
                      {waitingDotCount > 0 && (
                        <div
                          title={`ทำเสร็จ รออัปเดต ${waitingDotCount} งาน`}
                          className="absolute inset-y-0 left-0 rounded-full bg-sky-200 transition-all duration-1000 ease-out"
                          style={{ width: animateBars ? `${((stats.officialDone + waitingDotCount) / stats.officialTotal) * 100}%` : '0%' }}
                        />
                      )}
                      <div
                        className={clsx(
                          "h-full rounded-full transition-all duration-1000 ease-out relative",
                          isCompleted ? "bg-white/70" : "bg-gradient-to-r from-emerald-200 to-emerald-600"
                        )}
                        style={{ width: animateBars ? `${(stats.officialDone / stats.officialTotal) * 100}%` : '0%' }}
                      />
                      <div
                        className="absolute inset-y-0 left-0 transition-all duration-1000 ease-out pointer-events-none"
                        style={{ width: animateBars ? `${(officialFinished / stats.officialTotal) * 100}%` : '0%' }}
                      >
                        {officialPercent > 0 && (
                          <span className={clsx("absolute top-1/2 -translate-y-1/2 text-2xl leading-none drop-shadow-md z-10 pointer-events-none flex items-center justify-center", officialAllChecked ? "-right-3.5" : "-right-0.5")}>
                            {officialAllChecked ? '🏆' : <span className="inline-block rotate-45">✈️</span>}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* วงกลมงานที่ครูยังไม่ติ๊ก */}
                    {stats.dots.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-3" role="list" aria-label="งานที่ครูยังไม่ติ๊ก">
                        {[...stats.dots].sort((a, b) => DOT_ORDER[a.kind] - DOT_ORDER[b.kind]).map((d, i) => (
                          <span
                            key={i}
                            role="listitem"
                            title={`${d.name} — ${DOT_STYLE[d.kind].label}`}
                            aria-label={`${d.name}: ${DOT_STYLE[d.kind].label}`}
                            className={clsx("w-3.5 h-3.5 rounded-full border inline-flex items-center justify-center text-[10px] leading-none font-black", DOT_STYLE[d.kind].cls)}
                          >
                            {d.kind === 'fix' ? '!' : null}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>}

                  {/* Bar 2: งานของฉัน (แยกจากชีตครู) */}
                  {stats.mine.total > 0 && (
                    <div>
                      <div className="flex justify-between items-center text-[11px] font-semibold mb-1">
                        <span className={clsx("flex items-center gap-1.5", !isCompleted ? "text-gray-700" : "text-emerald-50")}>
                          <PenLine className="w-3.5 h-3.5 opacity-80" />
                          <span>งานของฉัน:</span>
                          <span className="font-normal">{stats.mine.done}/{stats.mine.total}</span>
                        </span>
                        <span className={!isCompleted ? "text-gray-600 font-bold" : "text-white font-bold"}>
                          {myPercent}%
                        </span>
                      </div>
                      <div className={clsx("w-full rounded-full h-3 relative shadow-inner overflow-visible", !isCompleted ? "bg-[#f1f3f6]" : "bg-white/20")}>
                        <div
                          className={clsx(
                            "h-full rounded-full transition-all duration-1000 ease-out relative",
                            isCompleted ? "bg-white/70" : myPercent === 100 ? "bg-gradient-to-r from-emerald-400 to-emerald-500" : "bg-gradient-to-r from-sky-300 via-[#597ecf] to-violet-500"
                          )}
                          style={{ width: animateBars ? `${myPercent}%` : '0%' }}
                        />
                      </div>
                      {stats.mine.dots.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mt-3" role="list" aria-label="งานของฉันที่ยังไม่ทำ">
                          {[...stats.mine.dots].sort((a, b) => DOT_ORDER[a.kind] - DOT_ORDER[b.kind]).map((d, i) => (
                            <span
                              key={i}
                              role="listitem"
                              title={`${d.name} — ${DOT_STYLE[d.kind].label}`}
                              aria-label={`${d.name}: ${DOT_STYLE[d.kind].label}`}
                              className={clsx("w-3.5 h-3.5 rounded-full border", DOT_STYLE[d.kind].cls)}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                </div>

              </div>
            );

            if (pendingCount > 0 || myTodo > 0) {
              // มีงานค้างจากครู -> ไปหน้างานค้างจากครู, ไม่มีแล้ว -> ไปหน้างานของฉัน
              const href = pendingCount > 0
                ? `/homework?subject=${encodeURIComponent(subject)}`
                : `/homework?view=mine&subject=${encodeURIComponent(subject)}`;
              return (
                <Link key={subject} href={href} className="block">
                  {cardContent}
                </Link>
              );
            }

            return (
              <div key={subject}>
                {cardContent}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
