// Pure parsing helpers. No Obsidian imports here, so this file can be unit tested.

export type ReminderSource = "reminder" | "kanban" | "tasks-reminder" | "tasks-due";

/** How hard the alert interrupts. Unset is a normal notification. */
export type Urgency = "high" | "low";

/** Tasks plugin priority marks: highest and high break through a Focus, low and lowest arrive silently. */
function urgencyOf(body: string): Urgency | undefined {
  if (/[🔺⏫]/u.test(body)) return "high";
  if (/[🔽⏬]/u.test(body)) return "low";
  return undefined;
}

export interface ParsedReminder {
  /** Stable id: hash of file path and task title (plus a suffix for duplicates). */
  id: string;
  /** Task text with the date syntax and Tasks fields removed. */
  title: string;
  /** When the alert should fire, as an ISO 8601 UTC string. */
  fireAt: string;
  path: string;
  /** Zero-based line number in the file. */
  line: number;
  source: ReminderSource;
  /** True when the task had a date but no time, so the default time was used. */
  dateOnly: boolean;
  urgency?: Urgency;
  /** For an extra ⏰ alarm: the id of the task's first alarm, so the phone can show one row per task. */
  task?: string;
  recurring: boolean;
}

export interface ParseOptions {
  /** Time used for date-only reminders, "HH:mm". */
  defaultTime: string;
  /** Also turn plain Tasks due dates (📅) into reminders. */
  includeDueDates: boolean;
  /** Converts a wall-clock time in the user's zone into an instant. Defaults to the device's zone. */
  toInstant?: (y: number, m: number, d: number, hh: number, mm: number) => Date;
}

export const DEFAULT_PARSE_OPTIONS: ParseOptions = {
  defaultTime: "09:00",
  includeDueDates: true,
};

const TASK_LINE = /^(\s*[-*+]|\s*\d+[.)])\s+\[(.)\]\s+(.*)$/;
const OPEN_STATUSES = new Set([" ", "/"]);

const DATE = String.raw`(\d{4}-\d{2}-\d{2})`;
const TIME = String.raw`(\d{1,2}:\d{2})`;

const RE_REMINDER = new RegExp(String.raw`\(@${DATE}(?:\s+${TIME})?\)`);
const RE_KANBAN_DATE = new RegExp(String.raw`@\{${DATE}\}`);
const RE_KANBAN_TIME = new RegExp(String.raw`@@\{${TIME}\}`);
// One ⏰ alarm: a date with an optional time, an early warning before the due date (-1d, -1d 18:00, -2h),
// or a time on the due date. Groups: date, time, count, unit, warning time, due-date time.
const RE_ALARM = new RegExp(String.raw`⏰️?\s*(?:${DATE}(?:\s+${TIME})?|-(\d{1,3})([mhdw])(?:\s+${TIME})?|${TIME})`, "gu");
const RE_TASKS_DUE = new RegExp(String.raw`📅️?\s*${DATE}`);

// Tasks plugin fields that should not show up in a notification title.
const TASKS_FIELD_PATTERNS: RegExp[] = [
  new RegExp(String.raw`[🛫⏳➕✅❌]️?\s*\d{4}-\d{2}-\d{2}`, "gu"),
  /🔁️?\s*[^📅⏰🛫⏳➕✅❌⏫🔼🔽⏬🔺🆔⛔^]*/gu,
  /[⏫🔼🔽⏬🔺]️?/gu,
  /🆔️?\s*\S+/gu,
  /⛔️?\s*\S+/gu,
  /\s\^[A-Za-z0-9-]+\s*$/u,
];

export function defaultToInstant(y: number, m: number, d: number, hh: number, mm: number): Date {
  return new Date(y, m - 1, d, hh, mm, 0, 0);
}

function parseTime(t: string): [number, number] | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh > 23 || mm > 59) return null;
  return [hh, mm];
}

function buildInstant(date: string, time: string | undefined, opts: ParseOptions): { at: Date; dateOnly: boolean } | null {
  const [y, m, d] = date.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const parsed = parseTime(time ?? opts.defaultTime);
  if (!parsed) return null;
  const at = (opts.toInstant ?? defaultToInstant)(y, m, d, parsed[0], parsed[1]);
  if (Number.isNaN(at.getTime())) return null;
  return { at, dateOnly: time === undefined };
}

type Hit = { at: Date; dateOnly: boolean };

/** An early warning: n days or weeks before the due date at a set or default time, or n hours or minutes before the default time. */
function earlyWarning(due: string, n: number, unit: string, time: string | undefined, opts: ParseOptions): Hit | null {
  if (unit === "d" || unit === "w") {
    const [y, m, d] = due.split("-").map(Number);
    const day = new Date(Date.UTC(y, m - 1, d - n * (unit === "w" ? 7 : 1)));
    return buildInstant(day.toISOString().slice(0, 10), time, opts);
  }
  if (time) return null; // A clock time only makes sense with days or weeks.
  const base = buildInstant(due, undefined, opts);
  return base && { at: new Date(base.at.getTime() - n * (unit === "h" ? 3_600_000 : 60_000)), dateOnly: false };
}

/** Every ⏰ alarm on a task, in the order written, without repeated times. */
function alarmTimes(body: string, opts: ParseOptions): Hit[] {
  const due = RE_TASKS_DUE.exec(body)?.[1];
  const out: Hit[] = [];
  for (const [, date, time, n, unit, warnTime, dueTime] of body.matchAll(RE_ALARM)) {
    let hit: Hit | null = null;
    if (date) hit = buildInstant(date, time, opts);
    else if (n && due) hit = earlyWarning(due, Number(n), unit, warnTime, opts);
    else if (dueTime && due) hit = buildInstant(due, dueTime, opts);
    if (hit && !out.some((h) => h.at.getTime() === hit.at.getTime())) out.push(hit);
  }
  return out;
}

/** 32-bit FNV-1a, rendered as 8 hex chars. Enough to tell tasks apart within one vault. */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function cleanTitle(text: string): string {
  let out = text;
  for (const re of [RE_REMINDER, RE_KANBAN_DATE, RE_KANBAN_TIME, RE_ALARM, RE_TASKS_DUE]) {
    out = out.replace(new RegExp(re.source, "gu"), " ");
  }
  for (const re of TASKS_FIELD_PATTERNS) out = out.replace(re, " ");
  return out.replace(/\s+/g, " ").trim();
}

interface LineMatch {
  title: string;
  at: Date;
  dateOnly: boolean;
  source: ReminderSource;
  recurring: boolean;
  urgency?: Urgency;
  /** More ⏰ alarms on the same task, after the first. */
  extraTimes: Hit[];
}

export function parseTaskLine(lineText: string, opts: ParseOptions = DEFAULT_PARSE_OPTIONS): LineMatch | null {
  const task = TASK_LINE.exec(lineText);
  if (!task) return null;
  if (!OPEN_STATUSES.has(task[2])) return null;
  const body = task[3];
  const recurring = /🔁/u.test(body);

  let hit: { at: Date; dateOnly: boolean } | null = null;
  let source: ReminderSource | null = null;

  const reminder = RE_REMINDER.exec(body);
  if (reminder) {
    hit = buildInstant(reminder[1], reminder[2], opts);
    source = "reminder";
  }

  if (!hit) {
    const kDate = RE_KANBAN_DATE.exec(body);
    if (kDate) {
      const kTime = RE_KANBAN_TIME.exec(body);
      hit = buildInstant(kDate[1], kTime?.[1], opts);
      source = "kanban";
    }
  }

  let extraTimes: Hit[] = [];
  if (!hit) {
    const alarms = alarmTimes(body, opts);
    if (alarms.length) {
      [hit, ...extraTimes] = alarms;
      source = "tasks-reminder";
    }
  }

  if (!hit && opts.includeDueDates) {
    const due = RE_TASKS_DUE.exec(body);
    if (due) {
      hit = buildInstant(due[1], undefined, opts);
      source = "tasks-due";
    }
  }

  if (!hit || !source) return null;
  const title = cleanTitle(body);
  if (!title) return null;
  const urgency = urgencyOf(body);
  return { title, at: hit.at, dateOnly: hit.dateOnly, source, recurring, ...(urgency && { urgency }), extraTimes };
}

/** Parses every open task with a reminder time in one file. */
export function parseFile(path: string, content: string, opts: ParseOptions = DEFAULT_PARSE_OPTIONS): ParsedReminder[] {
  const out: ParsedReminder[] = [];
  const seen = new Map<string, number>();
  const lines = content.split(/\r?\n/);
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = parseTaskLine(lines[i], opts);
    if (!match) continue;
    const base = fnv1a(`${path}\n${match.title}`);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const first: ParsedReminder = {
      id: count === 1 ? base : `${base}-${count}`,
      title: match.title,
      fireAt: match.at.toISOString(),
      path,
      line: i,
      source: match.source,
      dateOnly: match.dateOnly,
      recurring: match.recurring,
      ...(match.urgency && { urgency: match.urgency }),
    };
    out.push(first);
    // Each extra alarm gets its own 8-hex id, so the first alarm keeps the id it had before.
    match.extraTimes.forEach((t, k) =>
      out.push({ ...first, id: fnv1a(`${first.id}#${k + 2}`), task: first.id, fireAt: t.at.toISOString(), dateOnly: t.dateOnly }),
    );
  }
  return out;
}

function pad(n: number): string {
  return n.toString().padStart(2, "0");
}

export function localDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Marks one task line as done. Returns the new line, or null if the line is not an open task.
 * Recurring tasks are left alone, because the Tasks plugin has to create the next occurrence.
 */
export function markLineDone(lineText: string, today: Date = new Date()): string | null {
  const task = TASK_LINE.exec(lineText);
  if (!task || !OPEN_STATUSES.has(task[2])) return null;
  if (/🔁/u.test(task[3])) return null;
  const checked = lineText.replace(/\[(.)\]/, "[x]");
  const usesTasksFormat = /[📅⏰]/u.test(task[3]);
  if (!usesTasksFormat) return checked;
  const blockRef = /(\s\^[A-Za-z0-9-]+)\s*$/.exec(checked);
  const stamp = ` ✅ ${localDate(today)}`;
  if (blockRef) return checked.slice(0, blockRef.index) + stamp + blockRef[1];
  return checked.trimEnd() + stamp;
}
