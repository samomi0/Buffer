import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "../../stores/appStore";
import { syncHolidaysForYear } from "../../lib/holidaySync";
import { RichTextEditor } from "../RichTextEditor";
import { plainTextToTipTapJSON, isTipTapDoc } from "../../lib/richTextMigration";
import { loadTags, loadQuickOpenStore, saveQuickOpenStore } from "../../../modules/devlog/useDevlog";
import type { DevlogTag, QuickOpenItem, QuickOpenStats } from "../../../modules/devlog/devlog.types";
import { QuickOpenModal } from "./QuickOpenModal";
import "./CalendarModule.css";

type EventColor = "red" | "blue" | "green" | "orange" | "purple" | "teal" | "pink" | "cyan" | "holiday" | "workday";

type CalendarEvent = {
  id: string;
  title: string;
  startDate: string;
  startTime?: string;
  endDate?: string;
  endTime?: string;
  color?: EventColor;
  /** TipTap ProseMirror JSON doc — migrated from plain string on load */
  notes?: object | string;
};

type EventDraft = {
  id?: string;
  title: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  color: EventColor;
  notes: object;
};

type EditorState = {
  open: boolean;
  draft: EventDraft;
};

type CalendarMemoFile = {
  version: number;
  content: object;
  updatedAt?: string;
};

type CalendarDay = {
  key: string;
  date: Date | null;
  events: CalendarEvent[];
};

type CalendarEventSpan = {
  event: CalendarEvent;
  segmentStart: string;
  segmentEnd: string;
  startColumn: number;
  columnSpan: number;
  lane: number;
  startOffsetPercent: number;
  widthPercent: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
};

type CalendarWeek = {
  days: CalendarDay[];
  spans: CalendarEventSpan[];
  laneCount: number;
};

type MonthSection = {
  monthKey: string;
  monthDate: Date;
  weeks: CalendarWeek[];
};

/** 「快速打开」面板条目：合并开发手记标签与独立创建的项目 */
type QuickOpenEntry = {
  key: string;
  /** 访问统计的存储键（tag:<标签id> / item:<项目id>） */
  statKey: string;
  id: string;
  name: string;
  dir: string;
  color: string;
  /** true = 日历页独立创建的项目（可在此编辑/删除） */
  local: boolean;
};

function tagStatKey(id: string) {
  return `tag:${id}`;
}

function itemStatKey(id: string) {
  return `item:${id}`;
}

/** 常用的排前：先按打开次数降序，次数相同按最近打开时间降序，否则保持原有顺序 */
function sortQuickOpenEntries(
  entries: QuickOpenEntry[],
  stats: Record<string, QuickOpenStats>
): QuickOpenEntry[] {
  return [...entries].sort((a, b) => {
    const countDiff = (stats[b.statKey]?.count ?? 0) - (stats[a.statKey]?.count ?? 0);
    if (countDiff !== 0) return countDiff;
    return (stats[b.statKey]?.lastAt ?? "").localeCompare(stats[a.statKey]?.lastAt ?? "");
  });
}

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const MINI_WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];
const MONTH_NAMES = [
  "一月", "二月", "三月", "四月", "五月", "六月",
  "七月", "八月", "九月", "十月", "十一月", "十二月",
];
const EVENT_COLORS: EventColor[] = ["blue", "green", "orange", "red", "purple", "teal", "pink", "cyan"];
const MONTH_WINDOW_BEFORE = 3;
const MONTH_WINDOW_AFTER = 5;
const MAX_CELL_EVENTS = 3;
const AGENDA_HOUR_HEIGHT = 52;
const AGENDA_MIN_EVENT_HEIGHT = 36;
const AGENDA_QUARTERS = [15, 30, 45] as const;
const MINUTES_PER_DAY = 24 * 60;

export function CalendarModule() {
  const dataDir = useAppStore((s) => s.dataDir);
  const pushTool = useAppStore((s) => s.pushTool);
  const setDevlogDateFilter = useAppStore((s) => s.setDevlogDateFilter);
  const devlogOpenCmd = useAppStore((s) => s.devlogOpenCmd);

  // 每分钟刷新当前时间，供“现在”指示线使用，并在跨夜后更新今天
  const [now, setNow] = useState(() => new Date());
  const [today, setToday] = useState(() => startOfDay(new Date()));
  useEffect(() => {
    const tick = () => {
      const current = new Date();
      setNow(current);
      setToday(startOfDay(current));
    };
    tick();
    const timer = setInterval(tick, 60_000);
    return () => clearInterval(timer);
  }, []);

  const todayKey = formatDateKey(today);
  const initialMonth = useMemo(() => startOfMonth(today), [today]);

  const [focusMonth, setFocusMonth] = useState(initialMonth);
  const [selectedDay, setSelectedDay] = useState(todayKey);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [memoContent, setMemoContent] = useState<object>(initialContent());
  const [memoOpen, setMemoOpen] = useState(false);
  const [memoDraft, setMemoDraft] = useState<object>(initialContent());
  const [memoDirty, setMemoDirty] = useState(false);
  const [memoSaving, setMemoSaving] = useState(false);
  const [memoError, setMemoError] = useState<string | null>(null);
  const [devlogCounts, setDevlogCounts] = useState<Record<string, number>>({});
  const [devlogQuickTags, setDevlogQuickTags] = useState<DevlogTag[]>([]);
  const [quickItems, setQuickItems] = useState<QuickOpenItem[]>([]);
  const [quickStats, setQuickStats] = useState<Record<string, QuickOpenStats>>({});
  const [quickEditor, setQuickEditor] = useState<{ open: boolean; item: QuickOpenItem | null }>({
    open: false,
    item: null,
  });
  const [months, setMonths] = useState(() =>
    createMonthWindow(initialMonth, MONTH_WINDOW_BEFORE, MONTH_WINDOW_AFTER)
  );
  const [editor, setEditor] = useState<EditorState>({
    open: false,
    draft: createDraft(todayKey),
  });

  const scrollRef = useRef<HTMLDivElement>(null);
  const agendaScrollRef = useRef<HTMLDivElement>(null);
  const monthRefs = useRef<Record<string, HTMLElement | null>>({});
  const shellRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const didInitialScrollRef = useRef(false);
  const pendingPrependRef = useRef<string | null>(null);

  useEffect(() => {
    async function load() {
      if (!dataDir) {
        setEvents([]);
        return;
      }
      try {
        const raw = await invoke<string>("read_calendar_events", { dataDir });
        const parsed = JSON.parse(raw) as CalendarEvent[];
        setEvents(Array.isArray(parsed) ? normalizeEvents(parsed) : []);
      } catch {
        setEvents([]);
      }
    }
    load();
  }, [dataDir]);

  useEffect(() => {
    async function loadMemo() {
      if (!dataDir) {
        setMemoContent(initialContent());
        return;
      }
      try {
        const raw = await invoke<string>("read_calendar_memo", { dataDir });
        const parsed = JSON.parse(raw) as Partial<CalendarMemoFile>;
        setMemoContent(normalizeMemoContent(parsed.content));
      } catch {
        setMemoContent(initialContent());
      }
    }
    loadMemo();
  }, [dataDir]);

  // 自动同步当年节假日：每年 1 月 1 日后，若当年假日事件尚未创建则从 APIsBO 拉取
  const holidaySyncTriedRef = useRef(false);
  useEffect(() => {
    if (!dataDir || holidaySyncTriedRef.current) return;
    const now = new Date();
    const currentYear = now.getFullYear();
    if (now < new Date(currentYear, 0, 1)) return;

    async function doSync() {
      holidaySyncTriedRef.current = true;
      try {
        const result = await syncHolidaysForYear(dataDir!, currentYear);
        if (result) {
          setEvents(normalizeEvents(result.merged));
        }
      } catch {
        // 静默失败，不影响正常使用
      }
    }
    doSync();
  }, [dataDir]);

  // 加载开发手记（计数用于热力图）
  useEffect(() => {
    if (!dataDir) return;
    invoke<string>("list_devlog_notes", { dataDir })
      .then((notesRaw) => {
        const notes = JSON.parse(notesRaw) as { id: string; title: string; content: object; tags: string[]; createdAt?: string; archived?: boolean; progressId?: string; progressAt?: string }[];
        const validNotes = Array.isArray(notes) ? notes.filter(n => n.createdAt) : [];
        const counts: Record<string, number> = {};
        for (const note of validNotes) {
          const key = note.createdAt!.slice(0, 10);
          counts[key] = (counts[key] ?? 0) + 1;
        }
        setDevlogCounts(counts);
      }).catch(() => {});
  }, [dataDir]);

  // 加载「快速打开」：开发手记中带标记的标签 + 独立保存的项目（含访问统计）
  useEffect(() => {
    if (!dataDir) {
      setDevlogQuickTags([]);
      setQuickItems([]);
      setQuickStats({});
      return;
    }
    Promise.all([loadTags(dataDir), loadQuickOpenStore(dataDir)])
      .then(([tags, store]) => {
        setDevlogQuickTags(tags.filter((tag) => tag.quickOpen));
        setQuickItems(store.items);
        setQuickStats(store.stats);
      })
      .catch(() => {});
  }, [dataDir]);

  const monthSections = useMemo(
    () => months.map((monthKey) => buildMonthSection(parseMonthKey(monthKey), events)),
    [months, events]
  );

  const sidebarDays = useMemo(() => buildMonthGrid(focusMonth), [focusMonth]);

  const quickOpenEntries = useMemo<QuickOpenEntry[]>(() => {
    const entries: QuickOpenEntry[] = [
      ...devlogQuickTags.map((tag) => ({
        key: `tag-${tag.id}`,
        statKey: tagStatKey(tag.id),
        id: tag.id,
        name: tag.name,
        dir: tag.dir ?? "",
        color: tag.color,
        local: false,
      })),
      ...quickItems.map((item) => ({
        key: `item-${item.id}`,
        statKey: itemStatKey(item.id),
        id: item.id,
        name: item.name,
        dir: item.dir,
        color: item.color,
        local: true,
      })),
    ];
    return sortQuickOpenEntries(entries, quickStats);
  }, [devlogQuickTags, quickItems, quickStats]);

  useEffect(() => {
    if (!pendingPrependRef.current) return;
    const scroller = scrollRef.current;
    const first = monthRefs.current[pendingPrependRef.current];
    const second = months[1] ? monthRefs.current[months[1]] : null;
    if (scroller && first && second) {
      scroller.scrollTop += second.offsetTop - first.offsetTop;
    }
    pendingPrependRef.current = null;
  }, [months]);

  // 大日历格尺寸：格高优先满足“一整个月（最多 6 周）基本可见”，
  // 格宽 = 格高 × 1.4（宽 > 高，比例更自然）。据此确定主日历宽度，
  // 剩余横向空间交给左侧栏（“快速打开”）。
  // 用 useLayoutEffect，保证先按真实行高定好布局，再执行下方“今天居中”。
  useLayoutEffect(() => {
    const applyCellLayout = () => {
      const shellEl = shellRef.current;
      const mainEl = mainRef.current;
      const scrollEl = scrollRef.current;
      if (!shellEl || !mainEl || !scrollEl) return;
      const gridEl = mainEl.querySelector<HTMLElement>(".calendar-month-grid");
      const mainW = mainEl.getBoundingClientRect().width;
      const gridW = gridEl ? gridEl.getBoundingClientRect().width : mainW - 36;
      // main 卡片除格子以外的“壳”（左右内边距 + 边框 + 滚动条等）
      const chrome = Math.max(mainW - gridW, 36);
      const shellW = shellEl.getBoundingClientRect().width;
      const gap = parseFloat(getComputedStyle(shellEl).columnGap) || 12;
      const viewportH = scrollEl.clientHeight;
      const ratio = 1.4; // 格宽 / 格高
      const minRowH = 88;
      // 按高度定行高：让 6 周基本放得下
      let rowH = Math.max(minRowH, Math.floor((viewportH - 8) / 6));
      let cellW = Math.round(rowH * ratio);
      let mainWidth = chrome + 7 * cellW;
      // 窗口偏窄时：以可用宽度为上限反推行高
      const maxMainW = Math.max(0, shellW - 220 - gap);
      if (mainWidth > maxMainW) {
        cellW = Math.max(72, Math.floor((maxMainW - chrome) / 7));
        rowH = Math.max(minRowH, Math.round(cellW / ratio));
        mainWidth = chrome + 7 * cellW;
      }
      shellEl.style.setProperty("--row-h", `${rowH}px`);
      shellEl.style.setProperty("--main-w", `${Math.round(mainWidth)}px`);
    };
    applyCellLayout();
    const shellEl = shellRef.current;
    if (!shellEl) return;
    const observer = new ResizeObserver(applyCellLayout);
    observer.observe(shellEl);
    return () => observer.disconnect();
  }, []);

  // 首页进入/重进时：在首次绘制前就把今天的格子放在可视区中间，
  // 避免先显示月初再跳动（不居中、抖动）。放在尺寸布局之后执行。
  useLayoutEffect(() => {
    if (didInitialScrollRef.current) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const cell = scroller.querySelector<HTMLElement>(".calendar-grid-cell.today");
    if (!cell) return;
    didInitialScrollRef.current = true;
    const sRect = scroller.getBoundingClientRect();
    const cRect = cell.getBoundingClientRect();
    const delta = cRect.top - sRect.top + cRect.height / 2 - scroller.clientHeight / 2;
    scroller.scrollTop = Math.max(scroller.scrollTop + delta, 0);
    setFocusMonth(initialMonth);
  }, [initialMonth, months]);

  useEffect(() => {
    if (!editor.open && !memoOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (memoOpen) closeMemo();
        else closeEditor();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [editor.open, memoOpen, saving, memoSaving]);

  const persistEvents = async (nextEvents: CalendarEvent[]) => {
    const normalized = normalizeEvents(nextEvents);
    setEvents(normalized);
    setSaveError(null);
    if (!dataDir) return;
    setSaving(true);
    try {
      await invoke("write_calendar_events", {
        dataDir,
        json: JSON.stringify(normalized, null, 2),
      });
    } catch (error) {
      setSaveError(String(error));
    } finally {
      setSaving(false);
    }
  };

  const ensureMonthAvailable = (targetMonth: Date) => {
    const targetKey = formatMonthKey(startOfMonth(targetMonth));
    setMonths((current) => {
      if (current.includes(targetKey)) return current;
      let next = [...current];
      while (compareMonthKeys(targetKey, next[0]) < 0) {
        next = [formatMonthKey(addMonths(parseMonthKey(next[0]), -1)), ...next];
      }
      while (compareMonthKeys(targetKey, next[next.length - 1]) > 0) {
        next = [...next, formatMonthKey(addMonths(parseMonthKey(next[next.length - 1]), 1))];
      }
      return next;
    });
  };

  const scrollToMonth = (monthDate: Date) => {
    const monthStart = startOfMonth(monthDate);
    const key = formatMonthKey(monthStart);
    ensureMonthAvailable(monthStart);
    requestAnimationFrame(() => {
      const scroller = scrollRef.current;
      const monthEl = monthRefs.current[key];
      if (scroller && monthEl) {
        scroller.scrollTo({ top: Math.max(monthEl.offsetTop - 12, 0), behavior: "smooth" });
      }
    });
  };

  // “今天”按钮：确保今天的月份已加载后，单次平滑滚动直接让今天的
  // 格子垂直居中（格子的垂直中线 = 日历可视区域高度的一半）。
  // 不先跳到月初，避免“从上到下”的抖动。
  const goToToday = () => {
    const monthStart = startOfMonth(today);
    ensureMonthAvailable(monthStart);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        const cell = scroller.querySelector<HTMLElement>(".calendar-grid-cell.today");
        if (!cell) return;
        const sRect = scroller.getBoundingClientRect();
        const cRect = cell.getBoundingClientRect();
        const delta = cRect.top - sRect.top + cRect.height / 2 - scroller.clientHeight / 2;
        const target = Math.max(scroller.scrollTop + delta, 0);
        scroller.scrollTo({ top: target, behavior: "smooth" });
      });
    });
  };

  const handleScroll = () => {
    const scroller = scrollRef.current;
    if (!scroller || months.length === 0) return;

    if (scroller.scrollTop < 240) {
      const prependKey = formatMonthKey(addMonths(parseMonthKey(months[0]), -1));
      pendingPrependRef.current = prependKey;
      setMonths((current) => (current[0] === prependKey ? current : [prependKey, ...current]));
    }

    if (scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 420) {
      const appendKey = formatMonthKey(addMonths(parseMonthKey(months[months.length - 1]), 1));
      setMonths((current) =>
        current[current.length - 1] === appendKey ? current : [...current, appendKey]
      );
    }

    const viewportTop = scroller.scrollTop;
    const viewportBottom = viewportTop + scroller.clientHeight;
    const sRect = scroller.getBoundingClientRect();

    // 左上角年月：取当前“实际可见天数”最多的那个月（而非单纯按区块重叠面积）
    let bestKey = months[0];
    let bestCount = -1;
    for (const monthKey of months) {
      const monthEl = monthRefs.current[monthKey];
      if (!monthEl) continue;
      const mRect = monthEl.getBoundingClientRect();
      const mTop = mRect.top - sRect.top + viewportTop;
      const mBottom = mRect.bottom - sRect.top + viewportTop;
      if (mBottom <= viewportTop || mTop >= viewportBottom) continue;
      const dayCells = monthEl.querySelectorAll<HTMLElement>(
        ".calendar-grid-cell:not(.calendar-grid-cell-empty)"
      );
      let count = 0;
      for (const cell of dayCells) {
        const r = cell.getBoundingClientRect();
        const cTop = r.top - sRect.top + viewportTop;
        const cBottom = r.bottom - sRect.top + viewportTop;
        if (cBottom > viewportTop && cTop < viewportBottom) count += 1;
      }
      if (count > bestCount) {
        bestCount = count;
        bestKey = monthKey;
      }
    }

    const nextFocus = parseMonthKey(bestKey);
    if (
      nextFocus.getFullYear() !== focusMonth.getFullYear() ||
      nextFocus.getMonth() !== focusMonth.getMonth()
    ) {
      setFocusMonth(nextFocus);
    }
  };

  const openCreateEditor = (date: string) => {
    setMemoOpen(false);
    setEditor({ open: true, draft: createDraft(date) });
    setSaveError(null);
  };

  const openEditEditor = (event: CalendarEvent) => {
    setMemoOpen(false);
    let notesObj: object;
    const raw = event.notes;
    if (isTipTapDoc(raw)) {
      notesObj = raw;
    } else if (typeof raw === "string" && raw.trim()) {
      notesObj = plainTextToTipTapJSON(raw);
    } else {
      notesObj = initialContent();
    }
    setEditor({
      open: true,
      draft: {
        id: event.id,
        title: event.title,
        startDate: event.startDate,
        startTime: event.startTime ?? "",
        endDate: event.endDate ?? event.startDate,
        endTime: event.endTime ?? "",
        color: event.color ?? "blue",
        notes: notesObj,
      },
    });
    setSaveError(null);
  };

  const closeEditor = () => {
    if (saving) return;
    setEditor((current) => ({ ...current, open: false }));
  };

  const openMemo = () => {
    setEditor((current) => ({ ...current, open: false }));
    setMemoDraft(memoContent);
    setMemoDirty(false);
    setMemoError(null);
    setMemoOpen(true);
  };

  const closeMemo = () => {
    if (memoSaving) return;
    setMemoOpen(false);
  };

  const persistMemo = async (content: object) => {
    if (!dataDir) return false;
    setMemoSaving(true);
    setMemoError(null);
    const nextMemo: CalendarMemoFile = {
      version: 1,
      content,
      updatedAt: new Date().toISOString(),
    };
    try {
      await invoke("write_calendar_memo", {
        dataDir,
        json: JSON.stringify(nextMemo, null, 2),
      });
      setMemoContent(content);
      setMemoDirty(false);
      return true;
    } catch (error) {
      setMemoError(String(error));
      return false;
    } finally {
      setMemoSaving(false);
    }
  };

  useEffect(() => {
    if (!memoOpen || !memoDirty || !dataDir) return;
    const timer = window.setTimeout(() => {
      void persistMemo(memoDraft);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [dataDir, memoDirty, memoDraft, memoOpen]);

  const handleMemoSave = async () => {
    const saved = await persistMemo(memoDraft);
    if (saved) setMemoOpen(false);
  };

  const updateDraft = <K extends keyof EventDraft>(key: K, value: EventDraft[K]) => {
    setEditor((current) => ({
      ...current,
      draft: { ...current.draft, [key]: value },
    }));
  };

  const handleSave = async () => {
    const draft = editor.draft;
    const title = draft.title.trim();
    if (!title) {
      setSaveError("事件标题不能为空");
      return;
    }
    if (draft.endDate < draft.startDate) {
      setSaveError("结束日期不能早于开始日期");
      return;
    }
    if (draft.endDate === draft.startDate && draft.startTime && draft.endTime && draft.endTime < draft.startTime) {
      setSaveError("同一天内结束时间不能早于开始时间");
      return;
    }

    // 仅当备注非空时保存
    const notesObj = draft.notes as { type?: string; content?: unknown[] };
    const hasNotes = notesObj?.type === "doc" && Array.isArray(notesObj.content) && notesObj.content.length > 0;

    const nextEvent: CalendarEvent = {
      id: draft.id ?? createEventId(),
      title,
      startDate: draft.startDate,
      startTime: draft.startTime || undefined,
      endDate: draft.endDate,
      endTime: draft.endTime || undefined,
      color: draft.color,
      notes: hasNotes ? notesObj : undefined,
    };

    const nextEvents = draft.id
      ? events.map((event) => (event.id === draft.id ? nextEvent : event))
      : [...events, nextEvent];

    await persistEvents(nextEvents);
    setEditor((current) => ({ ...current, open: false }));
    scrollToMonth(new Date(`${draft.startDate}T00:00:00`));
  };

  const handleDelete = async () => {
    if (!editor.draft.id) return;
    await persistEvents(events.filter((event) => event.id !== editor.draft.id));
    setEditor((current) => ({ ...current, open: false }));
  };

  /* ── 快速打开 ─────────────────────────────────────────────── */

  /** 保存 items + stats（访问统计与项目列表同一个文件） */
  const persistQuickStore = async (
    items: QuickOpenItem[],
    stats: Record<string, QuickOpenStats>
  ) => {
    setQuickItems(items);
    setQuickStats(stats);
    if (!dataDir) return;
    try {
      await saveQuickOpenStore(dataDir, { version: 1, items, stats });
    } catch (error) {
      setSaveError(String(error));
    }
  };

  const openQuickTarget = (entry: QuickOpenEntry) => {
    if (!entry.dir) return;
    // 记录访问：常用的会被排到前面
    const previous = quickStats[entry.statKey];
    void persistQuickStore(quickItems, {
      ...quickStats,
      [entry.statKey]: {
        count: (previous?.count ?? 0) + 1,
        lastAt: new Date().toISOString(),
      },
    });
    invoke("open_dir_with_cmd", { path: entry.dir, cmd: devlogOpenCmd }).catch((error) => {
      console.error("[CalendarModule] open_dir_with_cmd failed:", error);
    });
  };

  const openCreateQuickItem = () => {
    setQuickEditor({ open: true, item: null });
  };

  const openEditQuickItem = (entry: QuickOpenEntry) => {
    if (!entry.local) return;
    setQuickEditor({
      open: true,
      item: { id: entry.id, name: entry.name, dir: entry.dir, color: entry.color },
    });
  };

  const closeQuickEditor = () => {
    setQuickEditor({ open: false, item: null });
  };

  const handleSaveQuickItem = async (item: QuickOpenItem) => {
    const exists = quickItems.some((entry) => entry.id === item.id);
    const next = exists
      ? quickItems.map((entry) => (entry.id === item.id ? item : entry))
      : [...quickItems, item];
    await persistQuickStore(next, quickStats);
    closeQuickEditor();
  };

  const handleDeleteQuickItem = async (id: string) => {
    const nextStats = { ...quickStats };
    delete nextStats[itemStatKey(id)];
    await persistQuickStore(quickItems.filter((entry) => entry.id !== id), nextStats);
    closeQuickEditor();
  };

  const memoPreview = renderMemoPreview(memoContent);
  const selectedDate = parseDateKey(selectedDay);
  const selectedDayEvents = events.filter((event) => overlapsDay(event, selectedDay));
  const allDayEvents = selectedDayEvents.filter((event) => !event.startTime);
  const agendaItems = selectedDayEvents
    .filter((event) => event.startTime)
    .map((event) => buildAgendaTimedItem(event, selectedDay))
    .sort((a, b) => a.startMinutes - b.startMinutes || a.durationMinutes - b.durationMinutes);
  const agendaKey = agendaItems
    .map(({ event }) => `${event.id}:${event.startDate}:${event.startTime}:${event.endDate ?? ""}:${event.endTime ?? ""}`)
    .join("|");
  const isSelectedToday = selectedDay === todayKey;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const nowClock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const nowTop = (nowMinutes / 60) * AGENDA_HOUR_HEIGHT;

  useLayoutEffect(() => {
    if (agendaItems.length === 0) return;
    const scroller = agendaScrollRef.current;
    if (!scroller) return;
    const focusMinutes = isSelectedToday
      ? nowMinutes - 120
      : agendaItems[0].startMinutes - 60;
    const maxScroll = scroller.scrollHeight - scroller.clientHeight;
    scroller.scrollTop = Math.max(
      0,
      Math.min((focusMinutes / 60) * AGENDA_HOUR_HEIGHT, maxScroll)
    );
    // 只在切换日期、日程内容变化或跨天时重新定位，不打断用户手动滚动。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDay, agendaKey, isSelectedToday]);

  return (
    <section className="calendar-shell" ref={shellRef}>
      <aside className="calendar-sidebar">
        <section className="calendar-day-agenda frosted" aria-label="当天日程">
          <header className="calendar-agenda-head">
            <h2>{selectedDate.toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" })}</h2>
            {(isSelectedToday || selectedDayEvents.length > 0) && (
              <div className="calendar-agenda-meta">
                {isSelectedToday && <span className="calendar-agenda-today">今天</span>}
                {selectedDayEvents.length > 0 && (
                  <span className="calendar-agenda-count">{selectedDayEvents.length} 项</span>
                )}
              </div>
            )}
          </header>
          {allDayEvents.length > 0 && (
            <div className="calendar-agenda-allday">
              <span className="calendar-agenda-allday-label">全天</span>
              <div className="calendar-agenda-allday-list">
                {allDayEvents.map((event) => (
                  <button
                    key={event.id}
                    className={`calendar-agenda-event calendar-agenda-allday-chip event-${event.color ?? "blue"}`}
                    title={event.title}
                    onClick={() => openEditEditor(event)}
                  >
                    <span>{event.title}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {agendaItems.length === 0 ? (
            <div className="calendar-agenda-empty">
              <div className="calendar-agenda-empty-art" aria-hidden="true">
                <AgendaEmptyIcon />
              </div>
              <h3>{allDayEvents.length > 0 ? "没有具体时段的安排" : "这一天还没有安排"}</h3>
              <p>{allDayEvents.length > 0 ? "全天事项已经列在上面。" : "留一点空白，或者现在加一项。"}</p>
              <button className="calendar-agenda-empty-add" onClick={() => openCreateEditor(selectedDay)}>
                <PlusIcon />
                添加日程
              </button>
            </div>
          ) : (
            <div className="calendar-agenda-scroll" ref={agendaScrollRef}>
              <div className="calendar-agenda-timeline">
                {Array.from({ length: 24 }, (_, hour) => (
                  <div className="calendar-agenda-hour" key={hour}>
                    {hour % 2 === 0 ? (
                      <span>{String(hour).padStart(2, "0")}:00</span>
                    ) : (
                      <span aria-hidden="true" />
                    )}
                    <i />
                    {AGENDA_QUARTERS.map((minute) => (
                      <b
                        key={minute}
                        className={`calendar-agenda-quarter q${minute}`}
                        style={{ top: `${(minute / 60) * AGENDA_HOUR_HEIGHT}px` }}
                      />
                    ))}
                  </div>
                ))}
                {isSelectedToday && (
                  <div
                    className="calendar-agenda-now"
                    role="img"
                    aria-label={`现在 ${nowClock}`}
                    style={{ top: `${nowTop}px` }}
                  />
                )}
                {agendaItems.map((item) => {
                  const { event } = item;
                  return (
                    <button
                      key={event.id}
                      className={[
                        "calendar-agenda-event",
                        "calendar-agenda-timed",
                        item.compact ? "is-compact" : "",
                        `event-${event.color ?? "blue"}`,
                      ].filter(Boolean).join(" ")}
                      style={{ top: item.top, height: item.height }}
                      title={event.title}
                      onClick={() => openEditEditor(event)}
                    >
                      {item.compact ? (
                        <span className="calendar-agenda-timed-line">
                          <span className="calendar-agenda-timed-time">{item.compactLabel}</span>
                          <strong>{event.title}</strong>
                        </span>
                      ) : (
                        <>
                          <strong>{event.title}</strong>
                          <span className="calendar-agenda-timed-time">{item.timeLabel}</span>
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>
        <div className="calendar-sidebar-card frosted">
          <div className="calendar-sidebar-header">
            <h3>{MONTH_NAMES[focusMonth.getMonth()]} {focusMonth.getFullYear()} 年</h3>
            <div className="calendar-sidebar-nav">
              <button onClick={() => scrollToMonth(addMonths(focusMonth, -1))} title="上个月">
                <ChevronLeft />
              </button>
              <button onClick={() => scrollToMonth(today)} title="今天">
                <TodayIcon />
              </button>
              <button onClick={() => scrollToMonth(addMonths(focusMonth, 1))} title="下个月">
                <ChevronRight />
              </button>
            </div>
          </div>

          <div className="calendar-mini-weekdays">
            {MINI_WEEKDAY_LABELS.map((day, index) => (
              <span
                key={day}
                className={index === 0 ? "weekend-sunday" : index === 6 ? "weekend-saturday" : ""}
              >
                {day}
              </span>
            ))}
          </div>

          <div className="calendar-mini-grid">
            {sidebarDays.map((date) => {
              const key = formatDateKey(date);
              const isToday = key === todayKey;
              const inMonth = date.getMonth() === focusMonth.getMonth();
              const hasEvents = events.some((event) => overlapsDay(event, key));
              const noteCount = inMonth ? (devlogCounts[key] ?? 0) : 0;
              const heatLevel = noteCount === 0 ? 0 : noteCount === 1 ? 1 : noteCount === 2 ? 2 : noteCount <= 3 ? 3 : 4;
              return (
                <button
                  key={key}
                  className={[
                    "calendar-mini-cell",
                    inMonth ? "" : "muted",
                    isToday ? "today" : "",
                    date.getDay() === 0 ? "weekend-sunday" : "",
                    date.getDay() === 6 ? "weekend-saturday" : "",
                    inMonth && heatLevel > 0 ? `heat-${heatLevel}` : "",
                  ].join(" ").trim()}
                  onClick={() => {
                    scrollToMonth(date);
                    if (noteCount > 0) {
                      pushTool("DevLog");
                      setDevlogDateFilter(key);
                    }
                  }}
                  title={inMonth && noteCount > 0 ? `${noteCount} 条开发手记` : undefined}
                >
                  <span>{date.getDate()}</span>
                  {hasEvents && <i />}
                </button>
              );
            })}
          </div>
        </div>

        <div
          className="calendar-memo frosted"
          style={{ display: "none" }}
          role="button"
          tabIndex={0}
          onClick={openMemo}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              openMemo();
            }
          }}
        >
          {memoPreview && (
            <span className="calendar-memo-logo" aria-hidden="true">
              <MemoLogoIcon />
            </span>
          )}
          <div className={`calendar-memo-preview ${memoPreview ? "has-content" : ""}`}>
            {memoPreview ?? <span className="calendar-memo-empty">随手记</span>}
          </div>
        </div>

        <div className="calendar-quickopen frosted" style={{ display: "none" }}>
          <div className="calendar-quickopen-head">
            <h3 title="按使用频率排序，越常用越靠前">快速打开</h3>
            <div className="calendar-quickopen-btn-group">
              <button
                className="calendar-quickopen-add"
                onClick={openCreateQuickItem}
                title="新建快速打开项目"
              >
                <PlusIcon />
              </button>
            </div>
          </div>

          <div className="calendar-quickopen-list">
            {quickOpenEntries.length === 0 && (
              <div className="calendar-empty-state">
                还没有快速打开项目，点击右上角「+」新建，或在开发手记标签中开启「快速打开」。
              </div>
            )}
            {quickOpenEntries.map((entry) => (
              <button
                key={entry.key}
                className="quickopen-item"
                style={{ "--quickopen-color": entry.color } as React.CSSProperties}
                onClick={() => openQuickTarget(entry)}
                onContextMenu={
                  entry.local
                    ? (event) => {
                        event.preventDefault();
                        openEditQuickItem(entry);
                      }
                    : undefined
                }
                disabled={!entry.dir}
                title={`${entry.name}\n${entry.dir || "未配置本地目录"}`}
              >
                <span className="quickopen-name">{entry.name}</span>
              </button>
            ))}
          </div>
        </div>
      </aside>

      <div className="calendar-main frosted" ref={mainRef}>
        <div className="calendar-main-top">
          <h3>{formatMonthTitle(focusMonth)}</h3>
          <div className="calendar-main-nav">
            <button
              className="calendar-main-add-btn"
              onClick={() => openCreateEditor(todayKey)}
              title="新建事件"
            >
              <PlusIcon />
            </button>
            <button onClick={() => scrollToMonth(addMonths(focusMonth, -1))} title="上个月">
              <ChevronLeft />
            </button>
            <button className="calendar-main-today-btn" onClick={goToToday} title="今天">
              {formatCompactDate(today)}
            </button>
            <button onClick={() => scrollToMonth(addMonths(focusMonth, 1))} title="下个月">
              <ChevronRight />
            </button>
          </div>
        </div>

        <div className="calendar-grid-weekdays">
          {WEEKDAY_LABELS.map((day, index) => (
            <div
              key={day}
              className={index === 0 ? "weekend-sunday" : index === 6 ? "weekend-saturday" : ""}
            >
              {day}
            </div>
          ))}
        </div>

        <div className="calendar-scroll" ref={scrollRef} onScroll={handleScroll}>
          {monthSections.map((section, sectionIndex) => (
            <section
              key={section.monthKey}
              className={`calendar-month-section ${sectionIndex === 0 ? "is-first" : ""}`}
              ref={(node) => {
                monthRefs.current[section.monthKey] = node;
              }}
            >
              <div className="calendar-month-grid">
                {section.weeks.map((week, weekIndex) => (
                  <div
                    key={`${section.monthKey}-week-${weekIndex}`}
                    className="calendar-week-row"
                    style={{ "--span-lanes": week.laneCount } as React.CSSProperties}
                  >
                    {week.days.map((day) => {
                      if (!day.date) {
                        return (
                          <div
                            key={day.key}
                            className="calendar-grid-cell calendar-grid-cell-empty"
                          />
                        );
                      }
                      const dayColumn = week.days.indexOf(day);
                      const hasSpan = week.spans.some(
                        (span) => dayColumn >= span.startColumn
                          && dayColumn < span.startColumn + span.columnSpan
                      );
                      const cellEvents = day.events.filter(
                        (event) => (event.endDate ?? event.startDate) === event.startDate
                      );
                      const visibleEvents = cellEvents.slice(0, MAX_CELL_EVENTS);
                      const overflowCount = cellEvents.length - visibleEvents.length;
                      return (
                        <div
                          key={day.key}
                          className={[
                            "calendar-grid-cell",
                            day.key === todayKey ? "today" : "",
                            day.key === selectedDay ? "selected" : "",
                            day.date.getDay() === 0 ? "weekend-sunday" : "",
                            day.date.getDay() === 6 ? "weekend-saturday" : "",
                          ].join(" ").trim()}
                          onClick={() => setSelectedDay(day.key)}
                        >
                          <div className="calendar-grid-dayhead">
                            <span className="calendar-grid-daynum">{day.date.getDate()}</span>
                            <button className="calendar-cell-add" title="新建事件" aria-label="新建事件" onClick={(event) => { event.stopPropagation(); openCreateEditor(day.key); }}><PlusIcon /></button>
                            {day.events.length > 0 && (
                              <span className="calendar-grid-daycount">{day.events.length}</span>
                            )}
                          </div>

                          <div className={`calendar-grid-events ${hasSpan ? "has-span" : ""}`.trim()}>
                            {visibleEvents.map((event) => (
                              <button
                                key={`${day.key}-${event.id}`}
                                className={`calendar-event-pill event-${event.color ?? "blue"}`}
                                onClick={(mouseEvent) => {
                                  mouseEvent.stopPropagation();
                                  openEditEditor(event);
                                }}
                              >
                                <EventTimeLabel label={formatEventChipTime(event, day.key)} />
                                <strong>{event.title}</strong>
                              </button>
                            ))}
                            {overflowCount > 0 && (
                              <span className="calendar-more-events">还有 {overflowCount} 项</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    <div className="calendar-week-spans">
                      {week.spans.map((span) => (
                        <button
                          key={span.event.id}
                          className={[
                            "calendar-event-span",
                            `event-${span.event.color ?? "blue"}`,
                            span.continuesBefore ? "continues-before" : "",
                            span.continuesAfter ? "continues-after" : "",
                          ].join(" ")}
                          style={{
                            gridColumn: `${span.startColumn + 1} / span ${span.columnSpan}`,
                            gridRow: span.lane + 1,
                            marginLeft: `${span.startOffsetPercent}%`,
                            width: `${span.widthPercent}%`,
                          }}
                          title={span.event.title}
                          onClick={() => openEditEditor(span.event)}
                        >
                          <EventTimeLabel label={formatEventSpanTime(span)} />
                          <strong>{span.event.title}</strong>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>

      {editor.open && (
        <div className="calendar-modal-backdrop" onClick={closeEditor}>
          <div className="calendar-modal" onClick={(event) => event.stopPropagation()}>
            <div className="calendar-modal-header">
              <h3>{editor.draft.id ? "编辑日历事件" : "创建日历事件"}</h3>
              <button className="calendar-modal-close" onClick={closeEditor}>
                <CloseIcon />
              </button>
            </div>

            <div className="calendar-modal-form">
              <label>
                <span>标题</span>
                <input
                  type="text"
                  value={editor.draft.title}
                  onChange={(event) => updateDraft("title", event.target.value)}
                  placeholder="例如：Review PR"
                />
              </label>

              <div className="calendar-modal-grid">
                <label>
                  <span>开始日期</span>
                  <input
                    type="date"
                    value={editor.draft.startDate}
                    onChange={(event) => updateDraft("startDate", event.target.value)}
                  />
                </label>
                <label>
                  <span>开始时间</span>
                  <input
                    type="time"
                    value={editor.draft.startTime}
                    onChange={(event) => updateDraft("startTime", event.target.value)}
                  />
                </label>
                <label>
                  <span>结束日期</span>
                  <input
                    type="date"
                    value={editor.draft.endDate}
                    onChange={(event) => updateDraft("endDate", event.target.value)}
                  />
                </label>
                <label>
                  <span>结束时间</span>
                  <input
                    type="time"
                    value={editor.draft.endTime}
                    onChange={(event) => updateDraft("endTime", event.target.value)}
                  />
                </label>
              </div>

              <label>
                <span>颜色</span>
                <div className="calendar-color-row">
                  {EVENT_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`calendar-color-dot event-${color} ${editor.draft.color === color ? "active" : ""}`}
                      onClick={() => updateDraft("color", color)}
                    />
                  ))}
                </div>
              </label>

              <div className="calendar-notes-label">
                <span>备注</span>
                <div className="calendar-rich-editor">
                  <RichTextEditor
                    key={editor.draft.id ?? "new"}
                    initialContent={editor.draft.notes as object}
                    onChange={(json) => updateDraft("notes", json as EventDraft["notes"])}
                    placeholder="可选备注…"
                    hideLinkToolbar
                  />
                </div>
              </div>

              {saveError && <div className="calendar-error">{saveError}</div>}
            </div>

            <div className="calendar-modal-actions">
              {editor.draft.id && (
                <button className="calendar-danger-btn" onClick={handleDelete} disabled={saving}>
                  删除
                </button>
              )}
              <button className="calendar-ghost-btn" onClick={closeEditor} disabled={saving}>
                取消
              </button>
              <button className="calendar-primary-btn" onClick={handleSave} disabled={saving}>
                {saving ? "保存中..." : "保存"}
              </button>
            </div>
          </div>
        </div>
      )}

      {memoOpen && (
        <div className="calendar-modal-backdrop" onClick={closeMemo}>
          <div className="calendar-modal calendar-memo-modal" onClick={(event) => event.stopPropagation()}>
            <div className="calendar-modal-header">
              <h3>随手记</h3>
              <button className="calendar-modal-close" onClick={closeMemo}>
                <CloseIcon />
              </button>
            </div>

            <div className="calendar-memo-editor">
              <RichTextEditor
                initialContent={memoDraft}
                onChange={(content) => {
                  setMemoDraft(content);
                  setMemoDirty(true);
                }}
                placeholder="写下此刻想到的事…"
              />
            </div>
            {memoError && <div className="calendar-error">{memoError}</div>}
            <div className="calendar-modal-actions">
              <button className="calendar-ghost-btn" onClick={closeMemo} disabled={memoSaving}>
                取消
              </button>
              <button className="calendar-primary-btn" onClick={handleMemoSave} disabled={memoSaving}>
                {memoSaving ? "保存中..." : "保存"}
              </button>
            </div>
          </div>
        </div>
      )}

      {quickEditor.open && (
        <QuickOpenModal
          item={quickEditor.item}
          onSave={handleSaveQuickItem}
          onDelete={quickEditor.item ? handleDeleteQuickItem : undefined}
          onClose={closeQuickEditor}
        />
      )}
    </section>
  );
}

function buildMonthSection(monthDate: Date, events: CalendarEvent[]): MonthSection {
  const firstDay = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1);
  const daysInMonth = new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0).getDate();
  const days: CalendarDay[] = [];

  for (let blank = 0; blank < firstDay.getDay(); blank += 1) {
    days.push({
      key: `${formatMonthKey(monthDate)}-lead-${blank}`,
      date: null,
      events: [],
    });
  }

  for (let dayOfMonth = 1; dayOfMonth <= daysInMonth; dayOfMonth += 1) {
    const date = new Date(monthDate.getFullYear(), monthDate.getMonth(), dayOfMonth);
    const key = formatDateKey(date);
    days.push({
      key,
      date,
      events: sortEvents(events.filter((event) => overlapsDay(event, key))),
    });
  }

  const trailing = (7 - (days.length % 7)) % 7;
  for (let blank = 0; blank < trailing; blank += 1) {
    days.push({
      key: `${formatMonthKey(monthDate)}-tail-${blank}`,
      date: null,
      events: [],
    });
  }

  const weeks: CalendarWeek[] = [];
  for (let index = 0; index < days.length; index += 7) {
    const weekDays = days.slice(index, index + 7);
    const actualDays = weekDays.filter((day) => day.date);
    const firstKey = actualDays[0]?.key;
    const lastKey = actualDays[actualDays.length - 1]?.key;
    const laneEnds: number[] = [];
    const spans: CalendarEventSpan[] = [];

    if (firstKey && lastKey) {
      for (const event of sortEvents(events.filter((item) => {
        const endDate = item.endDate ?? item.startDate;
        return item.startDate < endDate && item.startDate <= lastKey && endDate >= firstKey;
      }))) {
        const eventEnd = event.endDate ?? event.startDate;
        const segmentStart = event.startDate < firstKey ? firstKey : event.startDate;
        const segmentEnd = eventEnd > lastKey ? lastKey : eventEnd;
        const startColumn = weekDays.findIndex((day) => day.key === segmentStart);
        const endColumn = weekDays.findIndex((day) => day.key === segmentEnd);
        if (startColumn < 0 || endColumn < startColumn) continue;

        let lane = laneEnds.findIndex((lastColumn) => lastColumn < startColumn);
        if (lane < 0) lane = laneEnds.length;
        laneEnds[lane] = endColumn;

        const columnSpan = endColumn - startColumn + 1;
        const startsHere = event.startDate === segmentStart;
        const endsHere = eventEnd === segmentEnd;
        const startFraction = startsHere && event.startTime
          ? getTimeOfDayFraction(event.startTime, false)
          : 0;
        const endFraction = endsHere && event.endTime
          ? getTimeOfDayFraction(event.endTime, true)
          : 1;
        const widthPercent = Math.max(
          0,
          (columnSpan - startFraction - (1 - endFraction)) / columnSpan
        ) * 100;
        spans.push({
          event,
          segmentStart,
          segmentEnd,
          startColumn,
          columnSpan,
          lane,
          startOffsetPercent: (startFraction / columnSpan) * 100,
          widthPercent,
          continuesBefore: event.startDate < segmentStart,
          continuesAfter: eventEnd > segmentEnd,
        });
      }
    }

    weeks.push({ days: weekDays, spans, laneCount: laneEnds.length });
  }

  return {
    monthKey: formatMonthKey(monthDate),
    monthDate,
    weeks,
  };
}

function normalizeEvents(items: CalendarEvent[]) {
  return sortEvents(
    items
      .map((event) => {
        const legacy = event as CalendarEvent & { date?: string; time?: string };
        const startDate = event.startDate ?? legacy.date;
        if (!startDate) return null;
        return {
          ...event,
          id: event.id ?? createEventId(),
          title: event.title ?? "未命名事件",
          startDate,
          startTime: event.startTime ?? legacy.time,
          endDate: event.endDate ?? startDate,
          endTime: event.endTime,
          color: event.color ?? "blue",
          notes: event.notes,
        } as CalendarEvent;
      })
      .filter((event): event is CalendarEvent => Boolean(event))
  );
}

function sortEvents(items: CalendarEvent[]) {
  return [...items].sort((a, b) => {
    const left = `${a.startDate} ${a.startTime ?? "99:99"} ${a.endDate ?? a.startDate}`;
    const right = `${b.startDate} ${b.startTime ?? "99:99"} ${b.endDate ?? b.startDate}`;
    return left.localeCompare(right);
  });
}

function overlapsDay(event: CalendarEvent, dayKey: string) {
  return event.startDate <= dayKey && (event.endDate ?? event.startDate) >= dayKey;
}

type AgendaTimedItem = {
  event: CalendarEvent;
  startMinutes: number;
  durationMinutes: number;
  top: number;
  height: number;
  compact: boolean;
  compactLabel: string;
  timeLabel: string;
};

/** 时间字符串转当天分钟数；非法值返回 null，交给调用方兜底 */
function toMinutes(value: string | undefined) {
  if (!value) return null;
  const [hours, minutes] = value.split(":").map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  return Math.min(MINUTES_PER_DAY, Math.max(0, hours * 60 + minutes));
}

/** 把事件裁剪到所选日期，供左侧时间轴按可见时段定位和显示 */
function buildAgendaTimedItem(event: CalendarEvent, dayKey: string): AgendaTimedItem {
  const startDate = event.startDate;
  const endDate = event.endDate ?? startDate;
  const continuesBefore = startDate < dayKey;
  const continuesAfter = endDate > dayKey;
  const rawStart = toMinutes(event.startTime) ?? 0;
  const rawEnd = toMinutes(event.endTime) ?? Math.min(MINUTES_PER_DAY, rawStart + 60);
  const startMinutes = continuesBefore ? 0 : rawStart;
  let endMinutes = continuesAfter ? MINUTES_PER_DAY : rawEnd;
  if (endMinutes <= startMinutes) {
    endMinutes = Math.min(MINUTES_PER_DAY, startMinutes + 60);
  }
  const durationMinutes = endMinutes - startMinutes;
  const startLabel = event.startTime ?? "";
  let compactLabel = startLabel;
  let timeLabel = startLabel;

  if (continuesBefore && continuesAfter) {
    compactLabel = "进行中";
    timeLabel = "跨多天 · 进行中";
  } else if (continuesBefore) {
    compactLabel = event.endTime ? `至 ${event.endTime}` : "继续";
    timeLabel = event.endTime ? `昨天开始 · 至 ${event.endTime}` : "昨天开始";
  } else if (continuesAfter) {
    timeLabel = `${startLabel} – 次日 ${event.endTime ?? "结束"}`;
  } else if (event.endTime) {
    timeLabel = `${startLabel} – ${event.endTime}`;
  }

  return {
    event,
    startMinutes,
    durationMinutes,
    top: (startMinutes / 60) * AGENDA_HOUR_HEIGHT,
    height: Math.max(AGENDA_MIN_EVENT_HEIGHT, (durationMinutes / 60) * AGENDA_HOUR_HEIGHT),
    compact: durationMinutes < 60,
    compactLabel,
    timeLabel,
  };
}

function getTimeOfDayFraction(time: string, isEnd: boolean) {
  const [hours, minutes] = time.split(":").map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return isEnd ? 1 : 0;
  const totalMinutes = Math.min(24 * 60, Math.max(0, hours * 60 + minutes));
  if (totalMinutes <= 8 * 60) return isEnd ? 1 / 3 : 0;
  if (totalMinutes <= 16 * 60) return isEnd ? 2 / 3 : 1 / 3;
  return isEnd ? 1 : 2 / 3;
}

function formatEventSpanTime(span: CalendarEventSpan) {
  const { event } = span;
  const startsHere = event.startDate === span.segmentStart;
  const endsHere = (event.endDate ?? event.startDate) === span.segmentEnd;

  if (startsHere && endsHere && event.startTime && event.endTime) {
    return `${event.startTime}-${event.endTime}`;
  }
  if (startsHere && event.startTime) return event.startTime;
  if (endsHere && event.endTime) return event.endTime;
  return "跨天";
}

/** 事件时间标签：全天（没有具体时间）时不显示任何标记 */
function EventTimeLabel({ label }: { label: string | null }) {
  if (!label) return null;
  return <span className="calendar-event-time">{label}</span>;
}

function formatEventChipTime(event: CalendarEvent, dayKey: string) {
  const endDate = event.endDate ?? event.startDate;
  const isSingleDay = event.startDate === endDate;
  if (isSingleDay) {
    if (event.startTime && event.endTime) return `${event.startTime}-${event.endTime}`;
    return event.startTime ?? null;
  }
  if (dayKey === event.startDate) return event.startTime ? event.startTime : "跨天";
  if (dayKey === endDate) return event.endTime ? event.endTime : "跨天";
  return "跨天";
}

function createMonthWindow(centerMonth: Date, before: number, after: number) {
  return Array.from({ length: before + after + 1 }, (_, index) =>
    formatMonthKey(addMonths(centerMonth, index - before))
  );
}

function buildMonthGrid(monthDate: Date) {
  const first = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1);
  const start = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1 - first.getDay());
  return Array.from({ length: 42 }, (_, index) =>
    new Date(start.getFullYear(), start.getMonth(), start.getDate() + index)
  );
}

function startOfWeek(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - date.getDay());
}

function addDays(date: Date, offset: number) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
}

function isSameMonth(date: Date, month: Date) {
  return date.getFullYear() === month.getFullYear() && date.getMonth() === month.getMonth();
}

function initialContent(): object {
  return { type: "doc", content: [] };
}

function normalizeMemoContent(value: unknown): object {
  if (isTipTapDoc(value)) return value;
  if (typeof value === "string" && value.trim()) return plainTextToTipTapJSON(value);
  return initialContent();
}

function renderMemoPreview(doc: unknown): ReactNode | null {
  if (!isTipTapDoc(doc)) return null;
  const document = doc as { content: unknown[] };
  if (document.content.length === 0) return null;

  const renderNode = (node: unknown, key: string): ReactNode => {
    if (!node || typeof node !== "object") return null;
    const value = node as {
      type?: string;
      text?: string;
      content?: unknown[];
      marks?: { type?: string; attrs?: Record<string, unknown> }[];
    };
    if (value.type === "text") {
      let content: ReactNode = value.text ?? "";
      for (const [index, mark] of (value.marks ?? []).entries()) {
        const markKey = `${key}-mark-${index}`;
        if (mark.type === "bold") content = <strong key={markKey}>{content}</strong>;
        else if (mark.type === "italic") content = <em key={markKey}>{content}</em>;
        else if (mark.type === "underline") content = <u key={markKey}>{content}</u>;
        else if (mark.type === "strike") content = <s key={markKey}>{content}</s>;
        else if (mark.type === "code") content = <code key={markKey}>{content}</code>;
        else if (mark.type === "link") content = <span className="calendar-memo-link" key={markKey}>{content}</span>;
        else if (mark.type === "textStyle" && mark.attrs?.color) {
          content = <span style={{ color: String(mark.attrs.color) }} key={markKey}>{content}</span>;
        }
      }
      return <span key={key}>{content}</span>;
    }
    if (value.type === "hardBreak") return <br key={key} />;

    const children = (value.content ?? []).map((child, index) => renderNode(child, `${key}-${index}`));
    switch (value.type) {
      case "paragraph":
        return <p key={key}>{children}</p>;
      case "heading":
        return <div className="calendar-memo-heading" key={key}>{children}</div>;
      case "bulletList":
        return <ul key={key}>{children}</ul>;
      case "orderedList":
        return <ol key={key}>{children}</ol>;
      case "listItem":
        return <li key={key}>{children}</li>;
      case "blockquote":
        return <blockquote key={key}>{children}</blockquote>;
      case "codeBlock":
        return <pre key={key}><code>{children}</code></pre>;
      case "horizontalRule":
        return <hr key={key} />;
      default:
        return <span key={key}>{children}</span>;
    }
  };

  return <>{document.content.map((node, index) => renderNode(node, `memo-${index}`))}</>;
}

function createDraft(date: string): EventDraft {
  return {
    title: "",
    startDate: date,
    startTime: "",
    endDate: date,
    endTime: "",
    color: "blue",
    notes: initialContent(),
  };
}

function createEventId() {
  return globalThis.crypto?.randomUUID?.() ?? `evt-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addMonths(date: Date, offset: number) {
  return new Date(date.getFullYear(), date.getMonth() + offset, 1);
}

function formatMonthTitle(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  return `${y}年${m}月`;
}

function formatCompactDate(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function formatDateKey(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatMonthKey(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function parseMonthKey(value: string) {
  return new Date(`${value}-01T00:00:00`);
}

function compareMonthKeys(left: string, right: string) {
  return parseMonthKey(left).getTime() - parseMonthKey(right).getTime();
}

function parseDateKey(value: string) {
  return new Date(`${value}T00:00:00`);
}

function ChevronLeft() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="15 18 9 12 15 6" />
    </svg>
  );
}

function ChevronRight() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
      <path d="M18 6L6 18M6 6l12 12" />
    </svg>
  );
}

function MemoLogoIcon() {
  return (
    <svg width="58" height="58" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 6h17l7 7v25H12a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3Z" fill="currentColor" fillOpacity="0.08" />
      <path d="M29 6v7h7M14 20h14M14 25h10M14 30h7" />
      <path d="m27.5 35.5 9.2-9.2 3.4 3.4-9.2 9.2-4.6 1.2z" fill="currentColor" fillOpacity="0.14" />
      <path d="m36.1 27.4 2.1 2.1" />
    </svg>
  );
}

function AgendaEmptyIcon() {
  return (
    <svg width="52" height="52" viewBox="0 0 52 52" fill="none" aria-hidden="true">
      <circle cx="26" cy="26" r="19" stroke="currentColor" strokeOpacity="0.18" strokeWidth="1.5" />
      <circle cx="26" cy="26" r="13" stroke="currentColor" strokeOpacity="0.32" strokeWidth="1.2" strokeDasharray="2 4" />
      <path d="M26 17.5V26l6 3.5" stroke="currentColor" strokeOpacity="0.54" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="26" cy="26" r="2.4" fill="var(--accent)" />
    </svg>
  );
}

function TodayIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="18" rx="3" />
      <path d="M8 2v4M16 2v4M8 14h8" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
      <path d="M12 6v12M6 12h12" />
    </svg>
  );
}
