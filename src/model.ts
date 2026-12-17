// The scheduling problem: who can work, which shifts need people, and the
// rules a schedule must follow. Times are minutes from Monday 00:00, so a
// week is 0 to 10,080 and an overnight shift simply ends past midnight.

export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const DAY = 24 * 60;

/** A stretch of a day someone can work. An end at or before the start runs past midnight. */
export interface Window {
  day: number;
  start: string;
  end: string;
}

export interface Employee {
  id: string;
  name: string;
  /** What they are trained to do, e.g. "barista", "cashier". */
  roles: string[];
  hourlyRate: number;
  maxHours: number;
  /** Hours they were promised. Falling short is allowed but costs score. */
  minHours?: number;
  availability: Window[];
  /** Days they would rather not work. */
  avoidDays?: number[];
}

export interface Shift {
  id: string;
  day: number;
  start: string;
  end: string;
  role: string;
  /** How many people this shift needs. */
  needed: number;
}

export interface Rules {
  /** Hours off between the end of one shift and the start of the next. */
  minRestHours: number;
  maxDaysInRow: number;
  maxShiftsPerDay: number;
}

/** How much each kind of shortfall costs. Only the ratios matter. */
export interface Weights {
  /** Per hour of a shift nobody is covering. Large, so coverage comes first. */
  uncoveredHour: number;
  /** Per unit of wages. */
  wage: number;
  /** Per hour below someone's promised minimum. */
  underMinHour: number;
  /** Per shift on a day someone asked to avoid. */
  avoidDay: number;
  /** Times the spread of how loaded people are, so work is shared out. */
  fairness: number;
}

export interface Problem {
  employees: Employee[];
  shifts: Shift[];
  rules?: Partial<Rules>;
  weights?: Partial<Weights>;
}

export const DEFAULT_RULES: Rules = { minRestHours: 10, maxDaysInRow: 6, maxShiftsPerDay: 1 };
export const DEFAULT_WEIGHTS: Weights = { uncoveredHour: 1000, wage: 1, underMinHour: 40, avoidDay: 25, fairness: 400 };

export class ProblemError extends Error {}

/** "09:30" -> 570. Accepts "24:00" as the end of the day. */
export function parseClock(text: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!match) throw new ProblemError(`"${text}" is not a time like 09:30`);
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (minutes > 59 || hours > 24 || (hours === 24 && minutes > 0)) throw new ProblemError(`"${text}" is not a valid time`);
  return hours * 60 + minutes;
}

export function formatClock(minutes: number): string {
  const m = ((minutes % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** The absolute [start, end) of a day and clock times; an end at or before the start is the next day. */
export function span(day: number, start: string, end: string): [number, number] {
  const a = parseClock(start);
  let b = parseClock(end);
  if (b <= a) b += DAY;
  return [day * DAY + a, day * DAY + b];
}

/**
 * Someone's availability as absolute intervals, with windows that touch or
 * overlap merged, so "Fri until midnight" plus "Sat from midnight" covers a
 * Friday night shift.
 */
export function availableSpans(windows: Window[]): [number, number][] {
  const spans = windows.map((w) => span(w.day, w.start, w.end)).sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of spans) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

/** Checks a problem and fills in default rules and weights. */
export function normalize(problem: Problem): Required<Problem> & { rules: Rules; weights: Weights } {
  const ids = new Set<string>();
  for (const e of problem.employees) {
    if (!e.id || ids.has(e.id)) throw new ProblemError(`employee id "${e.id}" is missing or used twice`);
    ids.add(e.id);
    if (!(e.maxHours >= 0)) throw new ProblemError(`${e.name}: maxHours must be zero or more`);
    if (!(e.hourlyRate >= 0)) throw new ProblemError(`${e.name}: hourlyRate must be zero or more`);
    for (const w of e.availability) {
      if (!Number.isInteger(w.day) || w.day < 0 || w.day > 6) throw new ProblemError(`${e.name}: availability day must be 0 (Mon) to 6 (Sun)`);
      span(w.day, w.start, w.end);
    }
  }
  const shiftIds = new Set<string>();
  for (const s of problem.shifts) {
    if (!s.id || shiftIds.has(s.id)) throw new ProblemError(`shift id "${s.id}" is missing or used twice`);
    shiftIds.add(s.id);
    if (!Number.isInteger(s.day) || s.day < 0 || s.day > 6) throw new ProblemError(`shift ${s.id}: day must be 0 (Mon) to 6 (Sun)`);
    if (!Number.isInteger(s.needed) || s.needed < 1 || s.needed > 50) throw new ProblemError(`shift ${s.id}: needed must be 1 to 50`);
    const [a, b] = span(s.day, s.start, s.end);
    if (b - a > 16 * 60) throw new ProblemError(`shift ${s.id} is longer than 16 hours`);
  }
  return {
    employees: problem.employees,
    shifts: problem.shifts,
    rules: { ...DEFAULT_RULES, ...problem.rules },
    weights: { ...DEFAULT_WEIGHTS, ...problem.weights },
  };
}
