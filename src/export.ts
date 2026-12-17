// Getting a schedule out: a CSV for spreadsheets and payroll, and an
// iCalendar file per person so their shifts land in their phone's calendar.

import { DAY, DAYS, formatClock, normalize, type Problem } from "./model";
import type { Schedule } from "./solver";

const csvField = (value: string | number) => {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function toCsv(problem: Problem, schedule: Schedule): string {
  const shifts = new Map(problem.shifts.map((s) => [s.id, s]));
  const names = new Map(problem.employees.map((e) => [e.id, e.name]));
  const rows = [["day", "start", "end", "role", "shift", "employee", "hours"]];
  for (const a of [...schedule.assignments].sort((x, y) => x.start - y.start || x.shiftId.localeCompare(y.shiftId))) {
    const shift = shifts.get(a.shiftId)!;
    rows.push([
      DAYS[shift.day],
      shift.start,
      shift.end,
      shift.role,
      shift.id,
      a.employeeId ? names.get(a.employeeId)! : "UNCOVERED",
      String((a.end - a.start) / 60),
    ]);
  }
  return rows.map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";
}

const icsText = (text: string) => text.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");

/** Lines longer than 75 octets are folded, as RFC 5545 requires. */
function fold(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const n = new TextEncoder().encode(char).length;
    if (size + n > (parts.length ? 74 : 75)) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += n;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

/**
 * One person's shifts as an iCalendar file. `weekOf` is the Monday the week
 * starts on (YYYY-MM-DD); times are floating local times, as a rota is.
 */
export function toIcs(problem: Problem, schedule: Schedule, employeeId: string, weekOf: string): string {
  normalize(problem);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(weekOf);
  if (!match) throw new Error("weekOf must be a date like 2026-01-05");
  const monday = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (new Date(monday).getUTCDay() !== 1) throw new Error(`${weekOf} is not a Monday`);
  const shifts = new Map(problem.shifts.map((s) => [s.id, s]));
  const stamp = (minutes: number) => {
    const d = new Date(monday + Math.floor(minutes / DAY) * 86_400_000);
    const date = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
    return `${date}T${formatClock(minutes).replace(":", "")}00`;
  };
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Lii//shiftly//EN", "CALSCALE:GREGORIAN"];
  for (const a of schedule.assignments) {
    if (a.employeeId !== employeeId) continue;
    const shift = shifts.get(a.shiftId)!;
    lines.push(
      "BEGIN:VEVENT",
      `UID:${a.shiftId}-${a.slot}-${employeeId}-${weekOf}@shiftly`,
      `DTSTAMP:${stamp(0).slice(0, 8)}T000000Z`,
      `DTSTART:${stamp(a.start)}`,
      `DTEND:${stamp(a.end)}`,
      fold(`SUMMARY:${icsText(`${shift.role[0].toUpperCase()}${shift.role.slice(1)} shift`)}`),
      fold(`DESCRIPTION:${icsText(`${shift.start}-${shift.end}, shift ${shift.id}`)}`),
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}
