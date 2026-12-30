import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type TouchEvent } from "react";
import {
  addToast,
  Button,
  Card,
  CardBody,
  Chip,
  Divider,
  Textarea,
  Tooltip,
} from "@heroui/react";
import { copyText } from "../../utils/copyText";
import {
  MAX_YEAR,
  MIN_YEAR,
  WEEK_LABELS,
  addDays,
  addMonths,
  buildMonthMatrix,
  clampDate,
  daysBetween,
  daysInMonth,
  formatDateKey,
  formatDistanceFromToday,
  getCalendarDay,
  getDayDetail,
  getLunarDateParts,
  getLunarMonthOptions,
  getMonthSolarTerms,
  isValidDateParts,
  lunarDayName,
  parseDateKey,
  parseLunarMonthValue,
  solarFromLunar,
  todayParts,
  weekDayOf,
  type CalendarDay,
  type DateParts,
  type DayDetail,
  type WeekStart,
} from "./calendar";

const MEMO_KEY = "nicetools.perpetual-calendar.memos";
const WEEK_START_KEY = "nicetools.perpetual-calendar.week-start.v2";
const MEMO_LIMIT = 1000;

type ViewMode = "month" | "year";

type ScrollTarget = {
  year: number;
  month: number;
  nonce: number;
  smooth: boolean;
};

type MonthRange = {
  start: number;
  end: number;
};

const MIN_MONTH_SERIAL = MIN_YEAR * 12;
const MAX_MONTH_SERIAL = MAX_YEAR * 12 + 11;
const MONTH_RANGE_RADIUS = 12;

function monthSerial(year: number, month: number): number {
  return year * 12 + month - 1;
}

function monthFromSerial(serial: number): { year: number; month: number } {
  return { year: Math.floor(serial / 12), month: (serial % 12) + 1 };
}

function clampMonthSerial(serial: number): number {
  return Math.min(MAX_MONTH_SERIAL, Math.max(MIN_MONTH_SERIAL, serial));
}

function centeredMonthRange(serial: number): MonthRange {
  const center = clampMonthSerial(serial);
  return {
    start: Math.max(MIN_MONTH_SERIAL, center - MONTH_RANGE_RADIUS),
    end: Math.min(MAX_MONTH_SERIAL, center + MONTH_RANGE_RADIUS),
  };
}

function loadMemos(): Record<string, string> {
  try {
    const raw = localStorage.getItem(MEMO_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim() && parseDateKey(key)) {
        result[key] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function loadWeekStart(): WeekStart {
  try {
    return localStorage.getItem(WEEK_START_KEY) === "1" ? 1 : 0;
  } catch {
    return 0;
  }
}

function ChevronIcon({ direction, double = false }: { direction: "left" | "right"; double?: boolean }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {direction === "left" ? (
        <>
          <path d="m15 18-6-6 6-6" />
          {double && <path d="m8 18-6-6 6-6" />}
        </>
      ) : (
        <>
          <path d="m9 18 6-6-6-6" />
          {double && <path d="m16 18 6-6-6-6" />}
        </>
      )}
    </svg>
  );
}

function formatCompactDate(dateKey: string): string {
  const parts = parseDateKey(dateKey);
  return parts ? `${parts.month}月${parts.day}日` : dateKey;
}

function hasMemoFor(memos: Record<string, string>, key: string): boolean {
  return Boolean(memos[key]?.trim());
}

function isDateInRange(parts: DateParts): boolean {
  return parts.year >= MIN_YEAR && parts.year <= MAX_YEAR;
}

function subToneClass(tone: CalendarDay["subTone"]): string {
  if (tone === "term") return "text-success-700 dark:text-success-300";
  if (tone === "festival") return "text-primary-600 dark:text-primary-300";
  if (tone === "lunarMonth") return "font-medium text-primary";
  return "text-default-500";
}

function buildSummary(detail: DayDetail, selected: DateParts, today: DateParts, memo: string): string {
  const lines = [
    `${detail.dateText} ${detail.weekdayText}`,
    detail.lunarText,
    `干支：${detail.ganZhi.year}年 ${detail.ganZhi.month}月 ${detail.ganZhi.day}日`,
    `生肖：${detail.zodiac} · 星座：${detail.constellation}`,
    `距今天：${formatDistanceFromToday(selected, today)} · 本年第 ${detail.dayOfYear} 天`,
  ];
  if (detail.solarTerm) lines.push(`节气：${detail.solarTerm}`);
  if (detail.festivalLabels.length) lines.push(`节日：${detail.festivalLabels.join("、")}`);
  if (detail.holiday) lines.push(`节假日：${detail.holiday.name}（${detail.holiday.work ? "调休上班" : "休息"}）`);
  lines.push(`宜：${detail.yi.join("、") || "无"}`);
  lines.push(`忌：${detail.ji.join("、") || "无"}`);
  if (detail.nextTerm) lines.push(`下一节气：${detail.nextTerm.name}（${detail.nextTerm.dateText}）`);
  if (memo.trim()) lines.push(`备忘：${memo.trim()}`);
  return lines.join("\n");
}

function MonthSection({
  year,
  month,
  selectedKey,
  todayKey,
  weekStart,
  memos,
  onSelect,
}: {
  year: number;
  month: number;
  selectedKey: string;
  todayKey: string;
  weekStart: WeekStart;
  memos: Record<string, string>;
  onSelect: (parts: DateParts) => void;
}) {
  const cells = useMemo(() => buildMonthMatrix(year, month, weekStart), [year, month, weekStart]);
  const weekOrder = weekStart === 1 ? [1, 2, 3, 4, 5, 6, 0] : [0, 1, 2, 3, 4, 5, 6];
  const monthTerms = useMemo(() => getMonthSolarTerms(year, month), [year, month]);

  return (
    <section className="px-3 pb-4 pt-3 sm:px-4">
      <div className="mb-2.5 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-base font-bold sm:text-lg">{year}年{month}月</h2>
          <p className="mt-0.5 text-[11px] text-default-500">
            {monthTerms.length > 0
              ? `本月节气：${monthTerms.map(term => `${term.name} ${formatCompactDate(term.dateKey)}`).join(" · ")}`
              : "点击日期查看农历、黄历与宜忌"}
          </p>
        </div>
        <span className="text-[11px] text-default-400">农历 · 节气 · 节日</span>
      </div>

      <div className="overflow-hidden rounded-medium border border-dashed border-default-300 bg-content1 shadow-sm">
        <div className="grid grid-cols-7 border-b border-dashed border-default-200 bg-default-50/70">
          {weekOrder.map((week, index) => (
            <div
              key={week}
              className={`py-1.5 text-center text-[11px] font-medium ${index < 6 ? "border-r border-dashed border-default-200" : ""} ${week === 0 || week === 6 ? "text-danger" : "text-default-500"}`}
            >
              周{WEEK_LABELS[week]}
            </div>
          ))}
        </div>

        <div role="grid" aria-label={`${year}年${month}月日历`} className="grid grid-cols-7">
          {cells.map((day, index) => {
            const info = getCalendarDay(day.year, day.month, day.day);
            const inMonth = day.year === year && day.month === month;
            const isSelected = info.key === selectedKey;
            const isToday = info.key === todayKey;
            const hasMemo = hasMemoFor(memos, info.key);
            const col = index % 7;
            const row = Math.floor(index / 7);
            const dashedBorder = `${col < 6 ? "border-r" : ""} ${row < 5 ? "border-b" : ""} border-dashed border-default-200`;
            const title = [
              `${info.key} 农历${info.lunarMonth}月${info.lunarDay}`,
              info.solarTerm ? `节气：${info.solarTerm}` : "",
              info.festivalLabels.length ? `节日：${info.festivalLabels.join("、")}` : "",
              info.holiday ? `${info.holiday.name}（${info.holiday.work ? "调休上班" : "放假"}）` : "",
              hasMemo ? "有备忘" : "",
            ].filter(Boolean).join(" · ");

            return (
              <button
                key={info.key}
                type="button"
                role="gridcell"
                aria-selected={isSelected}
                aria-label={`${info.year}年${info.month}月${info.day}日 农历${info.lunarMonth}月${info.lunarDay}${info.solarTerm ? ` ${info.solarTerm}` : ""}${info.festivalLabels.length ? ` ${info.festivalLabels.join("、")}` : ""}`}
                title={title}
                onClick={() => onSelect({ year: info.year, month: info.month, day: info.day })}
                className={`relative flex min-h-[66px] min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 py-1 text-center transition-colors focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60 sm:min-h-[76px] ${dashedBorder} ${
                  isSelected
                    ? "bg-primary-50 dark:bg-primary-50/10"
                    : isToday
                      ? "bg-primary-50/45 dark:bg-primary-50/5"
                      : "bg-transparent hover:bg-default-100/80"
                } ${inMonth ? "" : "opacity-45"}`}
              >
                {hasMemo && (
                  <span aria-hidden="true" className="absolute left-1.5 top-2 h-1.5 w-1.5 rounded-full bg-primary" />
                )}
                {info.holiday && (
                  <span
                    className={`absolute right-1 top-1 rounded px-1 text-[10px] font-semibold leading-4 ${
                      info.holiday.work
                        ? "bg-warning-100 text-warning-700 dark:bg-warning-50/20 dark:text-warning-300"
                        : "bg-danger-50 text-danger-600 dark:bg-danger-50/20 dark:text-danger-400"
                    }`}
                  >
                    {info.holiday.work ? "班" : "休"}
                  </span>
                )}
                <span
                  className={`flex h-8 w-8 items-center justify-center rounded-full text-[15px] font-semibold tabular-nums ${
                    isSelected
                      ? "bg-primary text-primary-foreground"
                      : isToday
                        ? "bg-primary-100 text-primary"
                        : info.isWeekend
                          ? "text-danger"
                          : "text-foreground"
                  }`}
                >
                  {info.day}
                </span>
                <span className={`max-w-full truncate px-0.5 text-[11px] leading-4 ${subToneClass(info.subTone)}`}>
                  {info.subLabel}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function MonthScroller({
  initialYear,
  initialMonth,
  selectedKey,
  todayKey,
  weekStart,
  memos,
  scrollTarget,
  onSelect,
  onVisibleMonthChange,
  onSwipeMonth,
  onKeyDown,
}: {
  initialYear: number;
  initialMonth: number;
  selectedKey: string;
  todayKey: string;
  weekStart: WeekStart;
  memos: Record<string, string>;
  scrollTarget: ScrollTarget;
  onSelect: (parts: DateParts) => void;
  onVisibleMonthChange: (year: number, month: number) => void;
  onSwipeMonth: (delta: number) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const [range, setRange] = useState<MonthRange>(() => centeredMonthRange(monthSerial(initialYear, initialMonth)));
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pendingTargetRef = useRef<{ serial: number; smooth: boolean } | null>(null);
  const pendingRestoreRef = useRef<{ serial: number; offset: number } | null>(null);
  const firstTargetRef = useRef(true);
  const rafRef = useRef<number | null>(null);
  const lastVisibleRef = useRef<number | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  const getMonthNode = useCallback((serial: number): HTMLElement | null => {
    return containerRef.current?.querySelector<HTMLElement>(`[data-serial="${serial}"]`) ?? null;
  }, []);

  const scrollToSerial = useCallback((serial: number, smooth: boolean) => {
    const container = containerRef.current;
    const node = getMonthNode(serial);
    if (!container || !node) return;
    const top = Math.max(0, node.offsetTop);
    if (smooth) container.scrollTo({ top, behavior: "smooth" });
    else container.scrollTop = top;
  }, [getMonthNode]);

  useLayoutEffect(() => {
    const serial = clampMonthSerial(monthSerial(scrollTarget.year, scrollTarget.month));
    const smooth = firstTargetRef.current ? false : scrollTarget.smooth;
    firstTargetRef.current = false;
    const currentRange = rangeRef.current;
    const nearStart = serial - currentRange.start <= 2 && currentRange.start > MIN_MONTH_SERIAL;
    const nearEnd = currentRange.end - serial <= 2 && currentRange.end < MAX_MONTH_SERIAL;
    if (serial < currentRange.start || serial > currentRange.end || nearStart || nearEnd) {
      pendingTargetRef.current = { serial, smooth };
      setRange(centeredMonthRange(serial));
    } else {
      scrollToSerial(serial, smooth);
    }
  }, [scrollTarget, scrollToSerial, getMonthNode]);

  useLayoutEffect(() => {
    const restore = pendingRestoreRef.current;
    if (restore) {
      pendingRestoreRef.current = null;
      const container = containerRef.current;
      const node = getMonthNode(restore.serial);
      if (container && node) container.scrollTop = node.offsetTop + restore.offset;
      return;
    }
    const pending = pendingTargetRef.current;
    if (!pending) return;
    pendingTargetRef.current = null;
    const container = containerRef.current;
    const node = getMonthNode(pending.serial);
    if (container && node) {
      const top = Math.max(0, node.offsetTop);
      if (pending.smooth) container.scrollTo({ top, behavior: "smooth" });
      else container.scrollTop = top;
    }
  }, [range.start, range.end, getMonthNode]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  function handleScroll(): void {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const container = containerRef.current;
      if (!container) return;
      const currentRange = rangeRef.current;
      const nodes = Array.from(container.querySelectorAll<HTMLElement>("[data-serial]"));
      let visible = currentRange.start;
      for (const node of nodes) {
        if (node.offsetTop <= container.scrollTop + 18) {
          visible = Number(node.dataset.serial);
        } else {
          break;
        }
      }
      if (visible !== lastVisibleRef.current) {
        lastVisibleRef.current = visible;
        const parts = monthFromSerial(visible);
        onVisibleMonthChange(parts.year, parts.month);
      }
      const nearStart = visible - currentRange.start <= 2 && currentRange.start > MIN_MONTH_SERIAL;
      const nearEnd = currentRange.end - visible <= 2 && currentRange.end < MAX_MONTH_SERIAL;
      if (nearStart || nearEnd) {
        const node = getMonthNode(visible);
        const nextRange = centeredMonthRange(visible);
        if (node && (nextRange.start !== currentRange.start || nextRange.end !== currentRange.end)) {
          pendingRestoreRef.current = { serial: visible, offset: container.scrollTop - node.offsetTop };
          setRange(nextRange);
        }
      }
    });
  }

  function handleTouchStart(event: TouchEvent<HTMLDivElement>): void {
    const touch = event.touches[0];
    if (touch) touchStart.current = { x: touch.clientX, y: touch.clientY };
  }

  function handleTouchEnd(event: TouchEvent<HTMLDivElement>): void {
    const start = touchStart.current;
    touchStart.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    onSwipeMonth(dx > 0 ? -1 : 1);
  }

  const serials = useMemo(
    () => Array.from({ length: range.end - range.start + 1 }, (_, index) => range.start + index),
    [range.start, range.end],
  );

  return (
    <Card className="min-w-0 self-start border border-default-200 shadow-sm">
      <CardBody className="gap-2 p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3.5">
          <div>
            <h2 className="text-sm font-semibold">连续月历</h2>
            <p className="mt-0.5 text-[11px] text-default-500">滚轮上下平滑浏览相邻月份，顶部月份会随滚动联动</p>
          </div>
          <span className="rounded-full border border-dashed border-default-300 px-2 py-0.5 text-[10px] text-default-400">1900–2100 · 滚动自动延展</span>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 text-[11px] text-default-500">
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-primary" /> 选中 / 备忘</span>
          <span className="inline-flex items-center gap-1"><span className="rounded bg-danger-50 px-1 text-[10px] font-semibold text-danger-600 dark:bg-danger-50/20">休</span> 放假</span>
          <span className="inline-flex items-center gap-1"><span className="rounded bg-warning-100 px-1 text-[10px] font-semibold text-warning-700 dark:bg-warning-50/20">班</span> 调休</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-success-500" /> 节气</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-primary-400" /> 节日</span>
        </div>

        <div
          ref={containerRef}
          role="region"
          tabIndex={0}
          aria-label="连续月历，可上下滚动浏览月份"
          onScroll={handleScroll}
          onKeyDown={onKeyDown}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          className="relative mx-2 mb-2 h-[min(72vh,720px)] min-h-[520px] touch-pan-y overflow-y-auto overscroll-contain rounded-large border border-dashed border-default-200 bg-default-50/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-default-300 [&::-webkit-scrollbar-track]:bg-transparent"
        >
          {serials.map(serial => {
            const parts = monthFromSerial(serial);
            return (
              <div key={serial} data-serial={serial} data-month={`${parts.year}-${parts.month}`}>
                <MonthSection
                  year={parts.year}
                  month={parts.month}
                  selectedKey={selectedKey}
                  todayKey={todayKey}
                  weekStart={weekStart}
                  memos={memos}
                  onSelect={onSelect}
                />
              </div>
            );
          })}
        </div>

        <p className="px-4 pb-3 text-[11px] text-default-400">
          方向键切换日期 · PgUp / PgDn 切换月份 · 左右滑动切换月份 · 点击日期查看右侧详情
        </p>
      </CardBody>
    </Card>
  );
}

function MiniMonth({
  year,
  month,
  selected,
  todayKey,
  weekStart,
  memos,
  onSelectDay,
  onOpenMonth,
}: {
  year: number;
  month: number;
  selected: DateParts;
  todayKey: string;
  weekStart: WeekStart;
  memos: Record<string, string>;
  onSelectDay: (parts: DateParts) => void;
  onOpenMonth: (month: number) => void;
}) {
  const selectedKey = formatDateKey(selected.year, selected.month, selected.day);
  const terms = useMemo(() => getMonthSolarTerms(year, month), [year, month]);
  const weekOrder = weekStart === 1 ? [1, 2, 3, 4, 5, 6, 0] : [0, 1, 2, 3, 4, 5, 6];
  const firstWeekday = weekDayOf({ year, month, day: 1 });
  const lead = weekStart === 1 ? (firstWeekday + 6) % 7 : firstWeekday;
  const total = daysInMonth(year, month);
  const cells: Array<CalendarDay | null> = [];
  for (let index = 0; index < lead; index += 1) cells.push(null);
  for (let day = 1; day <= total; day += 1) cells.push(getCalendarDay(year, month, day));
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <Card className="border border-dashed border-default-300 shadow-none">
      <CardBody className="gap-2 p-3">
        <button
          type="button"
          onClick={() => onOpenMonth(month)}
          className="group flex w-full items-center justify-between gap-2 rounded-small px-1 py-0.5 text-left transition-colors hover:bg-default-100"
        >
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="text-base font-bold group-hover:text-primary">{month}月</span>
            <span className="truncate text-[11px] text-default-500">
              {terms.length ? terms.map(term => term.name).join(" · ") : `${year}年`}
            </span>
          </span>
          <span className="shrink-0 text-[11px] text-default-400 group-hover:text-primary">月历 ›</span>
        </button>
        <div className="grid grid-cols-7 gap-0.5 text-center text-[10px] text-default-400">
          {weekOrder.map(week => (
            <span key={week} className={week === 0 || week === 6 ? "text-danger/80" : ""}>
              {WEEK_LABELS[week]}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-0.5">
          {cells.map((info, index) => {
            if (!info) return <span key={`empty-${month}-${index}`} className="h-10" />;
            const isSelected = info.key === selectedKey;
            const isToday = info.key === todayKey;
            const hasMemo = hasMemoFor(memos, info.key);
            const title = [
              `${info.key} 农历${info.lunarMonth}月${info.lunarDay}`,
              info.solarTerm ? `节气：${info.solarTerm}` : "",
              info.festivalLabels.length ? `节日：${info.festivalLabels.join("、")}` : "",
              info.holiday ? `${info.holiday.name}${info.holiday.work ? "调休上班" : "放假"}` : "",
              hasMemo ? "有备忘" : "",
            ].filter(Boolean).join(" · ");
            return (
              <button
                key={info.key}
                type="button"
                title={title}
                onClick={() => onSelectDay({ year: info.year, month: info.month, day: info.day })}
                className={`relative flex h-10 min-w-0 flex-col items-center justify-center gap-0.5 rounded-small px-0.5 transition-colors hover:bg-default-100 ${
                  isSelected ? "bg-primary-50 dark:bg-primary-50/10" : isToday ? "bg-primary-50/40" : ""
                }`}
              >
                {hasMemo && <span aria-hidden="true" className="absolute left-1 top-1 h-1 w-1 rounded-full bg-primary" />}
                {info.holiday && (
                  <span
                    className={`absolute right-0 top-0 rounded px-0.5 text-[8px] font-semibold leading-3 ${
                      info.holiday.work
                        ? "bg-warning-100 text-warning-700 dark:bg-warning-50/20 dark:text-warning-300"
                        : "bg-danger-50 text-danger-600 dark:bg-danger-50/20 dark:text-danger-400"
                    }`}
                  >
                    {info.holiday.work ? "班" : "休"}
                  </span>
                )}
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-medium tabular-nums ${
                    isSelected
                      ? "bg-primary text-primary-foreground"
                      : isToday
                        ? "bg-primary-100 text-primary"
                        : info.isWeekend
                          ? "text-danger"
                          : "text-foreground"
                  }`}
                >
                  {info.day}
                </span>
                <span className={`max-w-full truncate px-0.5 text-[9px] leading-3 ${subToneClass(info.subTone)}`}>
                  {info.subLabel}
                </span>
              </button>
            );
          })}
        </div>
      </CardBody>
    </Card>
  );
}

function YearCalendar({
  year,
  selected,
  todayKey,
  weekStart,
  memos,
  onSelectDay,
  onOpenMonth,
}: {
  year: number;
  selected: DateParts;
  todayKey: string;
  weekStart: WeekStart;
  memos: Record<string, string>;
  onSelectDay: (parts: DateParts) => void;
  onOpenMonth: (month: number) => void;
}) {
  return (
    <Card className="border border-default-200 shadow-sm">
      <CardBody className="gap-4 p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold">{year}年全年</h2>
            <p className="mt-0.5 text-xs text-default-500">每格显示农历、节气与重要节日；点击日期查看详情，点击月份标题进入月历</p>
          </div>
          <Chip size="sm" variant="flat">12 个月</Chip>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-default-500">
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-primary" /> 选中 / 备忘</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-success-500" /> 节气</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-primary-400" /> 节日</span>
          <span className="inline-flex items-center gap-1"><span className="rounded bg-danger-50 px-1 text-[10px] font-semibold text-danger-600 dark:bg-danger-50/20">休</span> 放假</span>
          <span className="inline-flex items-center gap-1"><span className="rounded bg-warning-100 px-1 text-[10px] font-semibold text-warning-700 dark:bg-warning-50/20">班</span> 调休</span>
        </div>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 12 }, (_, index) => index + 1).map(month => (
            <MiniMonth
              key={month}
              year={year}
              month={month}
              selected={selected}
              todayKey={todayKey}
              weekStart={weekStart}
              memos={memos}
              onSelectDay={onSelectDay}
              onOpenMonth={onOpenMonth}
            />
          ))}
        </div>
      </CardBody>
    </Card>
  );
}

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 gap-2 text-xs">
      <span className="w-14 shrink-0 text-default-500">{label}</span>
      <span className="min-w-0 text-foreground">{children}</span>
    </div>
  );
}

function PillarCard({ title, value, naYin }: { title: string; value: string; naYin: string }) {
  return (
    <div className="rounded-medium border border-default-200 bg-default-50 px-2 py-2.5 text-center">
      <p className="text-[11px] text-default-500">{title}</p>
      <p className="mt-0.5 text-lg font-bold tracking-wider">{value}</p>
      <p className="mt-0.5 truncate text-[10px] text-default-500" title={naYin}>{naYin}</p>
    </div>
  );
}

type CalcTab = "diff" | "offset" | "lunar";

function DateToolsCard({
  selected,
  today,
  onJump,
}: {
  selected: DateParts;
  today: DateParts;
  onJump: (parts: DateParts) => void;
}) {
  const selectedKey = formatDateKey(selected.year, selected.month, selected.day);
  const todayKey = formatDateKey(today.year, today.month, today.day);
  const [tab, setTab] = useState<CalcTab>("diff");
  const [diffStart, setDiffStart] = useState(selectedKey);
  const [diffEnd, setDiffEnd] = useState(todayKey);
  const [offsetAmount, setOffsetAmount] = useState("30");
  const [offsetDirection, setOffsetDirection] = useState<"after" | "before">("after");
  const initialLunar = useMemo(() => getLunarDateParts(selected), [selected.year, selected.month, selected.day]);
  const [lunarYear, setLunarYear] = useState(initialLunar.year);
  const [lunarMonthValue, setLunarMonthValue] = useState(`${initialLunar.leap ? "L" : ""}${initialLunar.month}`);
  const [lunarDay, setLunarDay] = useState(initialLunar.day);

  useEffect(() => {
    setDiffStart(selectedKey);
  }, [selectedKey]);

  useEffect(() => {
    const lunar = getLunarDateParts(selected);
    setLunarYear(lunar.year);
    setLunarMonthValue(`${lunar.leap ? "L" : ""}${lunar.month}`);
    setLunarDay(lunar.day);
  }, [selected.year, selected.month, selected.day]);

  const diffStartParts = parseDateKey(diffStart);
  const diffEndParts = parseDateKey(diffEnd);
  const diffDays = diffStartParts && diffEndParts ? daysBetween(diffStartParts, diffEndParts) : null;
  const absDiff = diffDays === null ? 0 : Math.abs(diffDays);
  const diffWeeks = Math.floor(absDiff / 7);
  const diffRemainder = absDiff % 7;

  const offsetDays = Math.min(99999, Math.max(0, Math.trunc(Number(offsetAmount) || 0)));
  const offsetResult = useMemo(() => {
    if (!Number.isFinite(offsetDays) || offsetDays < 0) return null;
    const result = addDays(selected, offsetDirection === "after" ? offsetDays : -offsetDays);
    return isValidDateParts(result) ? result : null;
  }, [selected, offsetDays, offsetDirection]);
  const offsetInfo = offsetResult ? getCalendarDay(offsetResult.year, offsetResult.month, offsetResult.day) : null;

  const lunarMonthOptions = useMemo(() => getLunarMonthOptions(lunarYear), [lunarYear]);
  const lunarMonthOption = useMemo(
    () => lunarMonthOptions.find(option => option.value === lunarMonthValue) ?? lunarMonthOptions[0],
    [lunarMonthOptions, lunarMonthValue],
  );
  const lunarDayCount = lunarMonthOption?.dayCount ?? 30;
  const lunarTarget = useMemo(() => {
    const parsed = parseLunarMonthValue(lunarMonthValue);
    if (!parsed) return null;
    return solarFromLunar(lunarYear, parsed.month, parsed.leap, lunarDay);
  }, [lunarYear, lunarMonthValue, lunarDay]);
  const lunarTargetInfo = lunarTarget ? getCalendarDay(lunarTarget.year, lunarTarget.month, lunarTarget.day) : null;

  function changeLunarYear(year: number): void {
    setLunarYear(year);
    const options = getLunarMonthOptions(year);
    if (!options.some(option => option.value === lunarMonthValue)) {
      const parsed = parseLunarMonthValue(lunarMonthValue);
      const fallback =
        (parsed ? options.find(option => !option.leap && option.month === parsed.month) : undefined)
        ?? options.find(option => !option.leap)
        ?? options[0];
      if (fallback) {
        setLunarMonthValue(fallback.value);
        setLunarDay(day => Math.min(day, fallback.dayCount));
      }
    }
  }

  function changeLunarMonth(value: string): void {
    setLunarMonthValue(value);
    const option = lunarMonthOptions.find(item => item.value === value);
    if (option) setLunarDay(day => Math.min(day, option.dayCount));
  }

  const years = useMemo(
    () => Array.from({ length: MAX_YEAR - MIN_YEAR + 1 }, (_, index) => MIN_YEAR + index),
    [],
  );

  return (
    <Card className="min-w-0 border border-default-200 shadow-sm">
      <CardBody className="gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">日期计算与农历跳转</h3>
            <p className="mt-0.5 text-[11px] text-default-400">本地计算日期间隔、N 天后/前日期，以及农历转公历跳转</p>
          </div>
          <div className="flex items-center gap-1 rounded-medium bg-default-100 p-0.5">
            {([
              { key: "diff", label: "日期间隔" },
              { key: "offset", label: "N 天后/前" },
              { key: "lunar", label: "农历跳转" },
            ] as const).map(item => (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={`rounded-small px-2 py-1 text-[11px] transition-colors ${tab === item.key ? "bg-primary text-primary-foreground" : "text-default-500 hover:bg-default-200/60"}`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {tab === "diff" && (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-[11px] text-default-500">
                开始日期
                <input
                  type="date"
                  aria-label="开始日期"
                  value={diffStart}
                  min={`${MIN_YEAR}-01-01`}
                  max={`${MAX_YEAR}-12-31`}
                  onChange={event => setDiffStart(event.target.value)}
                  className="h-9 rounded-medium border border-default-200 bg-default-100 px-2.5 text-sm text-foreground outline-none focus:border-primary"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-default-500">
                结束日期
                <input
                  type="date"
                  aria-label="结束日期"
                  value={diffEnd}
                  min={`${MIN_YEAR}-01-01`}
                  max={`${MAX_YEAR}-12-31`}
                  onChange={event => setDiffEnd(event.target.value)}
                  className="h-9 rounded-medium border border-default-200 bg-default-100 px-2.5 text-sm text-foreground outline-none focus:border-primary"
                />
              </label>
            </div>
            <div className="rounded-medium border border-dashed border-default-300 bg-default-50 px-3 py-2.5">
              {diffDays === null ? (
                <p className="text-xs text-default-500">请选择两个有效日期</p>
              ) : (
                <>
                  <p className="text-sm font-semibold">
                    相差 {absDiff} 天
                    <span className="ml-2 text-xs font-normal text-default-500">约 {diffWeeks} 周 {diffRemainder} 天</span>
                  </p>
                  <p className="mt-1 text-[11px] text-default-500">
                    {diffDays === 0
                      ? "两个日期为同一天"
                      : diffDays > 0
                        ? `结束日期在开始日期之后 ${diffDays} 天`
                        : `结束日期在开始日期之前 ${Math.abs(diffDays)} 天`}
                  </p>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="flat"
                isDisabled={!diffStartParts}
                onPress={() => diffStartParts && onJump(diffStartParts)}
              >
                跳到开始日期
              </Button>
              <Button
                size="sm"
                variant="flat"
                isDisabled={!diffEndParts}
                onPress={() => diffEndParts && onJump(diffEndParts)}
              >
                跳到结束日期
              </Button>
              <Button
                size="sm"
                variant="light"
                onPress={() => {
                  setDiffStart(diffEnd);
                  setDiffEnd(diffStart);
                }}
              >
                交换
              </Button>
            </div>
          </div>
        )}

        {tab === "offset" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-default-500">从 {formatDateKey(selected.year, selected.month, selected.day)}</span>
              <input
                type="number"
                aria-label="天数"
                min={0}
                max={99999}
                value={offsetAmount}
                onChange={event => setOffsetAmount(event.target.value)}
                className="h-9 w-24 rounded-medium border border-default-200 bg-default-100 px-2.5 text-sm text-foreground outline-none focus:border-primary"
              />
              <div className="inline-flex items-center rounded-medium border border-default-200 p-0.5 text-xs">
                <button
                  type="button"
                  aria-pressed={offsetDirection === "after"}
                  onClick={() => setOffsetDirection("after")}
                  className={`rounded-small px-2 py-1 transition-colors ${offsetDirection === "after" ? "bg-primary text-primary-foreground" : "text-default-500 hover:bg-default-100"}`}
                >
                  天后
                </button>
                <button
                  type="button"
                  aria-pressed={offsetDirection === "before"}
                  onClick={() => setOffsetDirection("before")}
                  className={`rounded-small px-2 py-1 transition-colors ${offsetDirection === "before" ? "bg-primary text-primary-foreground" : "text-default-500 hover:bg-default-100"}`}
                >
                  天前
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { amount: 7, direction: "after" as const, label: "7 天后" },
                { amount: 30, direction: "after" as const, label: "30 天后" },
                { amount: 100, direction: "after" as const, label: "100 天后" },
                { amount: 30, direction: "before" as const, label: "30 天前" },
                { amount: 100, direction: "before" as const, label: "100 天前" },
              ].map(preset => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setOffsetAmount(String(preset.amount));
                    setOffsetDirection(preset.direction);
                  }}
                  className="rounded-full border border-default-200 px-2 py-0.5 text-[11px] text-default-500 transition-colors hover:border-primary hover:text-primary"
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="rounded-medium border border-dashed border-default-300 bg-default-50 px-3 py-2.5">
              {offsetResult && offsetInfo ? (
                <>
                  <p className="text-sm font-semibold">
                    {offsetDays} {offsetDirection === "after" ? "天后" : "天前"}
                    <span className="ml-2 text-xs font-normal text-default-500">
                      {offsetInfo.year}年{offsetInfo.month}月{offsetInfo.day}日 · 周{WEEK_LABELS[offsetInfo.week]}
                    </span>
                  </p>
                  <p className="mt-1 text-[11px] text-default-500">
                    农历{offsetInfo.lunarMonth}月{offsetInfo.lunarDay}
                    {offsetInfo.solarTerm ? ` · 节气 ${offsetInfo.solarTerm}` : ""}
                    {offsetInfo.festivalLabels.length ? ` · ${offsetInfo.festivalLabels.join("、")}` : ""}
                  </p>
                </>
              ) : (
                <p className="text-xs text-default-500">结果超出 1900–2100 年范围</p>
              )}
            </div>
            <Button
              size="sm"
              color="primary"
              variant="flat"
              isDisabled={!offsetResult}
              onPress={() => offsetResult && onJump(offsetResult)}
            >
              跳转到结果日期
            </Button>
          </div>
        )}

        {tab === "lunar" && (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="flex flex-col gap-1 text-[11px] text-default-500">
                农历年
                <select
                  aria-label="选择农历年"
                  value={lunarYear}
                  onChange={event => changeLunarYear(Number(event.target.value))}
                  className="h-9 rounded-medium border border-default-200 bg-default-100 px-2 text-sm text-foreground outline-none focus:border-primary"
                >
                  {years.map(year => <option key={year} value={year}>{year}年</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-default-500">
                农历月
                <select
                  aria-label="选择农历月"
                  value={lunarMonthOption?.value ?? ""}
                  onChange={event => changeLunarMonth(event.target.value)}
                  className="h-9 rounded-medium border border-default-200 bg-default-100 px-2 text-sm text-foreground outline-none focus:border-primary"
                >
                  {lunarMonthOptions.map(option => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-default-500">
                农历日
                <select
                  aria-label="选择农历日"
                  value={Math.min(lunarDay, lunarDayCount)}
                  onChange={event => setLunarDay(Number(event.target.value))}
                  className="h-9 rounded-medium border border-default-200 bg-default-100 px-2 text-sm text-foreground outline-none focus:border-primary"
                >
                  {Array.from({ length: lunarDayCount }, (_, index) => index + 1).map(day => (
                    <option key={day} value={day}>{lunarDayName(day)}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="rounded-medium border border-dashed border-default-300 bg-default-50 px-3 py-2.5">
              {lunarTarget && lunarTargetInfo ? (
                <>
                  <p className="text-sm font-semibold">
                    农历{lunarYear}年{lunarMonthOption?.label ?? ""}{lunarDayName(lunarDay)}
                    <span className="mx-1.5 text-default-400">→</span>
                    公历 {lunarTarget.year}年{lunarTarget.month}月{lunarTarget.day}日 周{WEEK_LABELS[lunarTargetInfo.week]}
                  </p>
                  <p className="mt-1 text-[11px] text-default-500">
                    距今天 {formatDistanceFromToday(lunarTarget, today)}
                    {lunarTargetInfo.solarTerm ? ` · 节气 ${lunarTargetInfo.solarTerm}` : ""}
                    {lunarTargetInfo.festivalLabels.length ? ` · ${lunarTargetInfo.festivalLabels.join("、")}` : ""}
                  </p>
                </>
              ) : (
                <p className="text-xs text-default-500">当前农历日期超出可转换范围或当月没有该日</p>
              )}
            </div>
            <Button
              size="sm"
              color="primary"
              variant="flat"
              isDisabled={!lunarTarget}
              onPress={() => lunarTarget && onJump(lunarTarget)}
            >
              跳转到该公历日期
            </Button>
          </div>
        )}
      </CardBody>
    </Card>
  );
}

function DayDetailCard({
  detail,
  selected,
  today,
  memo,
  memoError,
  onMemoChange,
  onClearMemo,
  onCopy,
}: {
  detail: DayDetail;
  selected: DateParts;
  today: DateParts;
  memo: string;
  memoError: string;
  onMemoChange: (value: string) => void;
  onClearMemo: () => void;
  onCopy: () => void;
}) {
  const isToday = formatDateKey(selected.year, selected.month, selected.day) === formatDateKey(today.year, today.month, today.day);
  const distanceDays = daysBetween(today, selected);
  const distance = formatDistanceFromToday(selected, today);
  const chong = detail.chongDesc.startsWith("冲") ? detail.chongDesc : `冲${detail.chongDesc}`;

  return (
    <Card className="min-w-0 border border-default-200 shadow-sm">
      <CardBody className="gap-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold sm:text-2xl">{detail.dateText}</h2>
              <Chip size="sm" variant="flat" color={isToday ? "primary" : "default"}>
                {isToday ? `今天 · ${detail.weekdayText}` : detail.weekdayText}
              </Chip>
              <Chip size="sm" variant="flat" color={isToday ? "success" : distanceDays > 0 ? "primary" : "warning"}>
                {distance}
              </Chip>
            </div>
            <p className="mt-1 text-sm font-medium text-foreground">{detail.lunarText}</p>
            <p className="mt-1 text-xs text-default-500">
              {detail.lunarYearGanZhi}{detail.zodiac}年 · {detail.constellation}
            </p>
          </div>
          <Tooltip content="复制日期、农历、干支与宜忌摘要">
            <Button size="sm" variant="flat" color="primary" onPress={onCopy}>复制摘要</Button>
          </Tooltip>
        </div>

        {(detail.solarTerm || detail.festivalLabels.length > 0 || detail.holiday) && (
          <div className="flex flex-wrap gap-1.5">
            {detail.solarTerm && <Chip size="sm" variant="flat" color="success">节气 · {detail.solarTerm}</Chip>}
            {detail.festivalLabels.map(label => (
              <Chip key={label} size="sm" variant="flat" color="primary">{label}</Chip>
            ))}
            {detail.holiday && (
              <Chip size="sm" variant="flat" color={detail.holiday.work ? "warning" : "danger"}>
                {detail.holiday.name} · {detail.holiday.work ? "调休上班" : "放假"}
              </Chip>
            )}
          </div>
        )}
        {detail.otherFestivals.length > 0 && (
          <p className="text-[11px] text-default-400">其他纪念日：{detail.otherFestivals.join("、")}</p>
        )}

        <div className="grid grid-cols-3 gap-2">
          <PillarCard title="年柱" value={detail.ganZhi.year} naYin={detail.naYin.year} />
          <PillarCard title="月柱" value={detail.ganZhi.month} naYin={detail.naYin.month} />
          <PillarCard title="日柱" value={detail.ganZhi.day} naYin={detail.naYin.day} />
        </div>

        <Divider />

        <section>
          <h3 className="mb-2 text-sm font-semibold">今日宜忌</h3>
          <div className="space-y-2.5">
            <div className="flex items-start gap-2">
              <Chip size="sm" variant="flat" color="success" className="mt-0.5 shrink-0">宜</Chip>
              <div className="flex min-w-0 flex-wrap gap-1.5">
                {detail.yi.length > 0 ? detail.yi.map(item => (
                  <Chip key={item} size="sm" variant="flat" color="success">{item}</Chip>
                )) : <span className="text-xs text-default-400">无</span>}
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Chip size="sm" variant="flat" color="danger" className="mt-0.5 shrink-0">忌</Chip>
              <div className="flex min-w-0 flex-wrap gap-1.5">
                {detail.ji.length > 0 ? detail.ji.map(item => (
                  <Chip key={item} size="sm" variant="flat" color="danger">{item}</Chip>
                )) : <span className="text-xs text-default-400">无</span>}
              </div>
            </div>
          </div>
        </section>

        <section className="rounded-medium border border-default-200 bg-default-50 p-3">
          <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
            <InfoRow label="值神">{detail.tianShen}（{detail.tianShenType} · {detail.tianShenLuck}）</InfoRow>
            <InfoRow label="建除">{detail.zhiXing}日</InfoRow>
            <InfoRow label="星宿">{detail.xiu}宿（{detail.xiuLuck}）</InfoRow>
            <InfoRow label="冲煞">{chong} · 煞{detail.sha}</InfoRow>
            <InfoRow label="胎神">{detail.tai}</InfoRow>
            <InfoRow label="旬空">{detail.xunKong}</InfoRow>
            <InfoRow label="月相">{detail.yueXiang}</InfoRow>
            <InfoRow label="年日">第 {detail.dayOfYear} 天 / 共 {detail.daysInYear} 天</InfoRow>
            <InfoRow label="下一节气">
              {detail.nextTerm ? `${detail.nextTerm.name} · ${detail.nextTerm.dateText}（${detail.nextTerm.daysAfter} 天后）` : "—"}
            </InfoRow>
            <InfoRow label="纳音">年 {detail.naYin.year} · 日 {detail.naYin.day}</InfoRow>
          </div>
          <p className="mt-2 border-t border-default-200 pt-2 text-[11px] leading-5 text-default-500">
            星宿歌诀：{detail.xiuSong}
          </p>
        </section>

        <section>
          <h3 className="mb-2 text-sm font-semibold">吉神方位</h3>
          <div className="grid grid-cols-5 gap-1.5">
            {detail.positions.map(position => (
              <div key={position.label} className="rounded-medium bg-default-100 px-1 py-2 text-center">
                <p className="text-[10px] text-default-500">{position.label}</p>
                <p className="mt-0.5 truncate text-xs font-semibold" title={position.value}>{position.value || "—"}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="grid gap-3 sm:grid-cols-2">
          <div>
            <h3 className="mb-1.5 text-xs font-semibold text-success-700 dark:text-success-300">吉神宜趋</h3>
            <p className="text-xs leading-5 text-default-600">{detail.jiShen.join("、") || "—"}</p>
          </div>
          <div>
            <h3 className="mb-1.5 text-xs font-semibold text-danger">凶煞宜忌</h3>
            <p className="text-xs leading-5 text-default-600">{detail.xiongSha.join("、") || "—"}</p>
          </div>
        </section>

        <section className="rounded-medium bg-default-100 px-3 py-2">
          <h3 className="mb-1 text-xs font-semibold text-default-600">彭祖百忌</h3>
          <p className="text-xs leading-5 text-default-600">{detail.pengZuGan}</p>
          <p className="text-xs leading-5 text-default-600">{detail.pengZuZhi}</p>
        </section>

        <Divider />

        <section>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">本日备忘</h3>
            <span className="text-[11px] text-default-400">{memo.length}/{MEMO_LIMIT}</span>
          </div>
          <Textarea
            aria-label="本日备忘"
            placeholder="记录会议、生日、纪念日或待办事项…"
            value={memo}
            maxLength={MEMO_LIMIT}
            minRows={2}
            maxRows={6}
            onValueChange={onMemoChange}
            description="自动保存在本机浏览器，不会上传服务器。"
            classNames={{ inputWrapper: "bg-default-100" }}
          />
          <div className="mt-2 flex min-h-6 items-center justify-between gap-2">
            <span role={memoError ? "alert" : "status"} className={`text-[11px] ${memoError ? "text-danger" : "text-default-400"}`}>
              {memoError || (memo ? "已自动保存到本机" : "选择日期后可直接输入备忘")}
            </span>
            {memo && (
              <Button size="sm" variant="light" color="danger" onPress={onClearMemo}>清空备忘</Button>
            )}
          </div>
        </section>
      </CardBody>
    </Card>
  );
}

export default function PerpetualCalendar() {
  const [today, setToday] = useState<DateParts>(() => todayParts());
  const [selected, setSelected] = useState<DateParts>(() => todayParts());
  const [viewYear, setViewYear] = useState(() => todayParts().year);
  const [viewMonth, setViewMonth] = useState(() => todayParts().month);
  const [viewMode, setViewMode] = useState<ViewMode>("month");
  const [weekStart, setWeekStart] = useState<WeekStart>(loadWeekStart);
  const [memos, setMemos] = useState<Record<string, string>>(loadMemos);
  const [memoError, setMemoError] = useState("");
  const [scrollTarget, setScrollTarget] = useState<ScrollTarget>(() => {
    const now = todayParts();
    return { year: now.year, month: now.month, nonce: 0, smooth: false };
  });

  const todayKey = formatDateKey(today.year, today.month, today.day);
  const selectedKey = formatDateKey(selected.year, selected.month, selected.day);
  const detail = useMemo(
    () => getDayDetail(selected.year, selected.month, selected.day),
    [selected.year, selected.month, selected.day],
  );
  const memo = memos[selectedKey] ?? "";
  const years = useMemo(
    () => Array.from({ length: MAX_YEAR - MIN_YEAR + 1 }, (_, index) => MIN_YEAR + index),
    [],
  );

  useEffect(() => {
    const timer = window.setInterval(() => setToday(todayParts()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(WEEK_START_KEY, String(weekStart));
    } catch {
      // localStorage 不可用时仍保持当前会话设置。
    }
  }, [weekStart]);

  function commitMemos(next: Record<string, string>): void {
    setMemos(next);
    try {
      localStorage.setItem(MEMO_KEY, JSON.stringify(next));
      setMemoError("");
    } catch {
      setMemoError("本机存储不可用，备忘可能无法保留。");
    }
  }

  function updateMemo(value: string): void {
    const next = { ...memos };
    if (value.trim()) {
      next[selectedKey] = value;
    } else {
      delete next[selectedKey];
    }
    commitMemos(next);
  }

  function clearMemo(): void {
    if (!memo) return;
    const next = { ...memos };
    delete next[selectedKey];
    commitMemos(next);
    addToast({ title: "已清空本日备忘", color: "success" });
  }

  function scrollToMonth(year: number, month: number, smooth: boolean): void {
    const target = clampDate({ year, month, day: 1 });
    setViewYear(target.year);
    setViewMonth(target.month);
    setScrollTarget(prev => ({ year: target.year, month: target.month, nonce: prev.nonce + 1, smooth }));
  }

  function selectDate(parts: DateParts, options: { scroll?: boolean; smooth?: boolean } = {}): void {
    const next = clampDate(parts);
    setSelected(next);
    if (viewMode === "year") {
      setViewYear(next.year);
      setViewMonth(next.month);
      return;
    }
    if (options.scroll === false) return;
    const nextSerial = monthSerial(next.year, next.month);
    const currentSerial = monthSerial(viewYear, viewMonth);
    if (nextSerial !== currentSerial) {
      scrollToMonth(next.year, next.month, options.smooth ?? true);
    }
  }

  function jumpToDate(parts: DateParts): void {
    const next = clampDate(parts);
    setSelected(next);
    setViewYear(next.year);
    setViewMonth(next.month);
    setViewMode("month");
    setScrollTarget(prev => ({ year: next.year, month: next.month, nonce: prev.nonce + 1, smooth: true }));
  }

  function jumpToMonth(month: number): void {
    const next = clampDate({ year: viewYear, month, day: selected.day });
    setSelected(next);
    setViewYear(next.year);
    setViewMonth(next.month);
    setViewMode("month");
    setScrollTarget(prev => ({ year: next.year, month: next.month, nonce: prev.nonce + 1, smooth: false }));
  }

  function navigateMonth(delta: number): void {
    const target = addMonths({ year: viewYear, month: viewMonth, day: 1 }, delta);
    if (target.year < MIN_YEAR || target.year > MAX_YEAR) return;
    scrollToMonth(target.year, target.month, true);
  }

  function navigateYear(delta: number): void {
    const year = viewYear + delta;
    if (year < MIN_YEAR || year > MAX_YEAR) return;
    if (viewMode === "year") {
      const next = clampDate({ year, month: viewMonth, day: selected.day });
      setSelected(next);
      setViewYear(year);
      setViewMonth(next.month);
      return;
    }
    scrollToMonth(year, viewMonth, true);
  }

  function selectYear(year: number): void {
    if (viewMode === "year") {
      const next = clampDate({ year, month: viewMonth, day: selected.day });
      setSelected(next);
      setViewYear(year);
      setViewMonth(next.month);
      return;
    }
    scrollToMonth(year, viewMonth, true);
  }

  function switchViewMode(mode: ViewMode): void {
    setViewMode(mode);
    if (mode === "month") {
      setScrollTarget(prev => ({ year: viewYear, month: viewMonth, nonce: prev.nonce + 1, smooth: false }));
    }
  }

  function goToday(): void {
    const now = todayParts();
    setToday(now);
    setSelected(now);
    setViewYear(now.year);
    setViewMonth(now.month);
    setScrollTarget(prev => ({ year: now.year, month: now.month, nonce: prev.nonce + 1, smooth: true }));
  }

  function handleVisibleMonthChange(year: number, month: number): void {
    setViewYear(year);
    setViewMonth(month);
  }

  function changeWeekStart(value: WeekStart): void {
    setWeekStart(value);
  }

  function handleGridKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    let target: DateParts | null = null;
    if (event.key === "ArrowLeft") target = addDays(selected, -1);
    else if (event.key === "ArrowRight") target = addDays(selected, 1);
    else if (event.key === "ArrowUp") target = addDays(selected, -7);
    else if (event.key === "ArrowDown") target = addDays(selected, 7);
    else if (event.key === "PageUp") target = addMonths(selected, -1);
    else if (event.key === "PageDown") target = addMonths(selected, 1);
    else if (event.key === "Home") target = todayParts();
    if (!target || !isDateInRange(target)) return;
    event.preventDefault();
    selectDate(target);
  }

  async function handleCopySummary(): Promise<void> {
    const ok = await copyText(buildSummary(detail, selected, today, memo));
    addToast({
      title: ok ? "已复制日期摘要" : "复制失败，请手动选择内容",
      color: ok ? "success" : "danger",
    });
  }

  const selectedDistance = formatDistanceFromToday(selected, today);
  const monthTerms = viewMode === "month" ? getMonthSolarTerms(viewYear, viewMonth) : [];

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-[1360px] flex-col gap-4">
      <Card className="border border-default-200 shadow-sm">
        <CardBody className="gap-3 p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                {viewMode === "month" ? (
                  <>
                    <Tooltip content="上一年">
                      <Button isIconOnly size="sm" variant="flat" aria-label="上一年" onPress={() => navigateYear(-1)}>
                        <ChevronIcon direction="left" double />
                      </Button>
                    </Tooltip>
                    <Tooltip content="上个月">
                      <Button isIconOnly size="sm" variant="flat" aria-label="上个月" onPress={() => navigateMonth(-1)}>
                        <ChevronIcon direction="left" />
                      </Button>
                    </Tooltip>
                  </>
                ) : (
                  <Tooltip content="上一年">
                    <Button isIconOnly size="sm" variant="flat" aria-label="上一年" onPress={() => navigateYear(-1)}>
                      <ChevronIcon direction="left" />
                    </Button>
                  </Tooltip>
                )}
              </div>
              <h1 className="min-w-[6.5rem] text-center text-lg font-bold tabular-nums sm:min-w-[8rem] sm:text-xl">
                {viewMode === "month" ? `${viewYear}年${viewMonth}月` : `${viewYear}年`}
              </h1>
              <div className="flex items-center gap-1">
                {viewMode === "month" ? (
                  <>
                    <Tooltip content="下个月">
                      <Button isIconOnly size="sm" variant="flat" aria-label="下个月" onPress={() => navigateMonth(1)}>
                        <ChevronIcon direction="right" />
                      </Button>
                    </Tooltip>
                    <Tooltip content="下一年">
                      <Button isIconOnly size="sm" variant="flat" aria-label="下一年" onPress={() => navigateYear(1)}>
                        <ChevronIcon direction="right" double />
                      </Button>
                    </Tooltip>
                  </>
                ) : (
                  <Tooltip content="下一年">
                    <Button isIconOnly size="sm" variant="flat" aria-label="下一年" onPress={() => navigateYear(1)}>
                      <ChevronIcon direction="right" />
                    </Button>
                  </Tooltip>
                )}
              </div>
              <Button size="sm" variant="flat" color="primary" onPress={goToday}>今天</Button>
            </div>

            <div className="flex items-center gap-1 rounded-medium bg-default-100 p-0.5">
              <Button
                size="sm"
                variant={viewMode === "month" ? "solid" : "light"}
                color={viewMode === "month" ? "primary" : "default"}
                onPress={() => switchViewMode("month")}
              >
                月历
              </Button>
              <Button
                size="sm"
                variant={viewMode === "year" ? "solid" : "light"}
                color={viewMode === "year" ? "primary" : "default"}
                onPress={() => switchViewMode("year")}
              >
                年历
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-default-500">
              <span className="sr-only">选择年份</span>
              <select
                aria-label="选择年份"
                value={viewYear}
                onChange={event => selectYear(Number(event.target.value))}
                className="h-9 rounded-medium border border-default-200 bg-default-100 px-2 text-sm text-foreground outline-none focus:border-primary"
              >
                {years.map(year => <option key={year} value={year}>{year}年</option>)}
              </select>
            </label>
            {viewMode === "month" && (
              <label className="inline-flex items-center gap-1.5 text-xs text-default-500">
                <span className="sr-only">选择月份</span>
                <select
                  aria-label="选择月份"
                  value={viewMonth}
                  onChange={event => scrollToMonth(viewYear, Number(event.target.value), true)}
                  className="h-9 rounded-medium border border-default-200 bg-default-100 px-2 text-sm text-foreground outline-none focus:border-primary"
                >
                  {Array.from({ length: 12 }, (_, index) => index + 1).map(month => (
                    <option key={month} value={month}>{month}月</option>
                  ))}
                </select>
              </label>
            )}
            <input
              type="date"
              aria-label="跳转到指定日期"
              value={selectedKey}
              min={`${MIN_YEAR}-01-01`}
              max={`${MAX_YEAR}-12-31`}
              onChange={event => {
                const parts = parseDateKey(event.target.value);
                if (parts) jumpToDate(parts);
              }}
              className="h-9 rounded-medium border border-default-200 bg-default-100 px-2.5 text-sm text-foreground outline-none focus:border-primary"
            />
            <div className="inline-flex items-center rounded-medium border border-default-200 p-0.5 text-xs">
              <button
                type="button"
                aria-pressed={weekStart === 0}
                onClick={() => changeWeekStart(0)}
                className={`rounded-small px-2 py-1 transition-colors ${weekStart === 0 ? "bg-primary text-primary-foreground" : "text-default-500 hover:bg-default-100"}`}
              >
                周日开头
              </button>
              <button
                type="button"
                aria-pressed={weekStart === 1}
                onClick={() => changeWeekStart(1)}
                className={`rounded-small px-2 py-1 transition-colors ${weekStart === 1 ? "bg-primary text-primary-foreground" : "text-default-500 hover:bg-default-100"}`}
              >
                周一开头
              </button>
            </div>
            <span className="ml-auto hidden text-xs text-default-400 sm:inline">
              {viewMode === "month"
                ? (monthTerms.length ? `本月 ${monthTerms.map(term => term.name).join(" · ")}` : "农历 · 节气 · 黄历")
                : "全年概览"}
            </span>
          </div>
        </CardBody>
      </Card>

      {viewMode === "month" ? (
        <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1.08fr)_minmax(380px,0.92fr)]">
          <MonthScroller
            initialYear={viewYear}
            initialMonth={viewMonth}
            selectedKey={selectedKey}
            todayKey={todayKey}
            weekStart={weekStart}
            memos={memos}
            scrollTarget={scrollTarget}
            onSelect={selectDate}
            onVisibleMonthChange={handleVisibleMonthChange}
            onSwipeMonth={navigateMonth}
            onKeyDown={handleGridKeyDown}
          />
          <div className="flex min-w-0 flex-col gap-4">
            <DateToolsCard selected={selected} today={today} onJump={jumpToDate} />
            <DayDetailCard
              detail={detail}
              selected={selected}
              today={today}
              memo={memo}
              memoError={memoError}
              onMemoChange={updateMemo}
              onClearMemo={clearMemo}
              onCopy={() => void handleCopySummary()}
            />
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-4">
          <YearCalendar
            year={viewYear}
            selected={selected}
            todayKey={todayKey}
            weekStart={weekStart}
            memos={memos}
            onSelectDay={selectDate}
            onOpenMonth={jumpToMonth}
          />
          <DateToolsCard selected={selected} today={today} onJump={jumpToDate} />
          <DayDetailCard
            detail={detail}
            selected={selected}
            today={today}
            memo={memo}
            memoError={memoError}
            onMemoChange={updateMemo}
            onClearMemo={clearMemo}
            onCopy={() => void handleCopySummary()}
          />
        </div>
      )}

      <p className="text-center text-[11px] text-default-400">
        农历、节气、干支、宜忌与节假日均基于本地算法与内置数据在浏览器计算；支持连续月历滚动、农历跳转、日期间隔与 N 天后/前计算 · 法定节假日数据覆盖 2001–2027 年 · 当前选中：{detail.dateText}（{selectedDistance}）
      </p>
    </div>
  );
}
