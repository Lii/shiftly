import { cafe } from "../src/examples";
import { toCsv, toIcs } from "../src/export";
import { DAYS, type Problem } from "../src/model";
import { solve, type Schedule } from "../src/solver";

const ROLE_COLORS: Record<string, string> = { barista: "var(--barista)", cashier: "var(--cashier)", kitchen: "var(--kitchen)" };
const base = cafe();
const off = new Set<string>();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const rest = $<HTMLSelectElement>("rest");
const run = $<HTMLSelectElement>("run");
const fair = $<HTMLInputElement>("fair");
const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const short = (time: string) => time.replace(":00", "");

/** The coming Monday (or today, if it is Monday), as YYYY-MM-DD, for calendar exports. */
function nextMonday(): string {
  const d = new Date();
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function download(name: string, type: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  el("a", { href: url, download: name }).click();
  URL.revokeObjectURL(url);
}

function problem(): Problem {
  const p = structuredClone(base);
  for (const e of p.employees) e.availability = e.availability.filter((w) => !off.has(`${e.id}:${w.day}`));
  p.rules = { minRestHours: Number(rest.value), maxDaysInRow: Number(run.value) };
  p.weights = { fairness: fair.checked ? 400 : 0 };
  return p;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

let last: { problem: Problem; schedule: Schedule } | null = null;

function render(): void {
  const p = problem();
  const schedule = solve(p);
  last = { problem: p, schedule };
  const shifts = new Map(p.shifts.map((s) => [s.id, s]));

  // Headline numbers.
  const stats = $("stats");
  const covered = schedule.coveredSlots === schedule.totalSlots;
  stats.replaceChildren(
    ...[
      ["Shifts covered", `${schedule.coveredSlots} / ${schedule.totalSlots}`, covered ? "good" : "bad"],
      ["Wage bill", money(schedule.score.wages), ""],
      ["Hours scheduled", `${schedule.employees.reduce((sum, e) => sum + e.hours, 0)}`, ""],
      ["Solved in", `${Math.max(1, Math.round(schedule.elapsedMs))} ms`, ""],
    ].map(([label, value, tone]) => el("div", { class: `stat ${tone}` }, el("dt", {}, label), el("dd", {}, value))),
  );

  // The rota: one row per person, one column per day.
  const table = $("rota");
  const head = el("tr", {}, el("th", { scope: "col" }, "Team"), ...DAYS.map((d) => el("th", { scope: "col" }, d)));
  const rows = p.employees.map((e, index) => {
    const summary = schedule.employees[index];
    const original = base.employees[index];
    const pct = Math.min(100, (summary.hours / e.maxHours) * 100);
    const minPct = e.minHours ? (e.minHours / e.maxHours) * 100 : null;
    const bar = el("div", { class: "bar", title: `${summary.hours}h of ${e.maxHours}h max${e.minHours ? `, ${e.minHours}h promised` : ""}` }, el("span", { style: `width:${pct}%` }));
    if (minPct !== null) bar.append(el("i", { style: `left:${minPct}%` }));
    const who = el(
      "th",
      { scope: "row" },
      el("div", { class: "name" }, e.name, el("small", {}, `$${e.hourlyRate}/h`)),
      el("div", { class: "roles" }, ...e.roles.map((r) => el("span", { class: "role", style: `--c:${ROLE_COLORS[r]}` }, r))),
      el("div", { class: "hours" }, bar, el("b", { class: summary.underMinHours ? "short" : "" }, `${summary.hours}h`)),
    );
    if (summary.shifts > 0) {
      const ics = el("button", { type: "button", class: "ics", title: `Download ${e.name}'s shifts for the week of ${nextMonday()} as a calendar file` }, "Add to calendar");
      ics.addEventListener("click", () => download(`${e.id}-shifts.ics`, "text/calendar", toIcs(p, schedule, e.id, nextMonday())));
      who.append(ics);
    }
    const cells = DAYS.map((_, day) => {
      const key = `${e.id}:${day}`;
      const canWork = original.availability.some((w) => w.day === day);
      const mine = schedule.assignments.filter((a) => a.employeeId === e.id && shifts.get(a.shiftId)!.day === day);
      const cell = el("td", { class: off.has(key) ? "off" : canWork ? "" : "never" });
      if (off.has(key)) cell.append(el("span", { class: "tag" }, "Day off"));
      else if (!canWork) cell.append(el("span", { class: "tag" }, "Not available"));
      for (const a of mine) {
        const s = shifts.get(a.shiftId)!;
        cell.append(el("div", { class: "chip", style: `--c:${ROLE_COLORS[s.role]}` }, el("b", {}, `${short(s.start)}–${short(s.end)}`), s.role));
      }
      if (canWork) {
        cell.classList.add("toggle");
        cell.tabIndex = 0;
        cell.title = off.has(key) ? `Put ${e.name} back on ${DAYS[day]}` : `Give ${e.name} ${DAYS[day]} off`;
        const flip = () => {
          if (off.has(key)) off.delete(key);
          else off.add(key);
          render();
        };
        cell.addEventListener("click", flip);
        cell.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            flip();
          }
        });
      }
      return cell;
    });
    return el("tr", {}, who, ...cells);
  });
  const coverage = el(
    "tr",
    { class: "coverage" },
    el("th", { scope: "row" }, "Covered"),
    ...DAYS.map((_, day) => {
      const places = schedule.assignments.filter((a) => shifts.get(a.shiftId)!.day === day);
      const filled = places.filter((a) => a.employeeId).length;
      return el("td", { class: filled === places.length ? "good" : "bad" }, `${filled} / ${places.length}`);
    }),
  );
  table.replaceChildren(el("thead", {}, head), el("tbody", {}, ...rows, coverage));

  // Anything left uncovered, with the reason each person could not take it.
  const gaps = $("gaps");
  if (schedule.uncovered.length === 0) {
    gaps.replaceChildren(
      el("h2", {}, "Every shift is covered"),
      el("p", {}, "No one works a shift they aren't trained for or available for, nobody goes over their hours, and everyone gets their minimum rest."),
      el("p", { class: "muted" }, "Try giving Chloe Saturday off, or raising the minimum rest to 12 hours."),
    );
  } else {
    gaps.replaceChildren(
      el("h2", { class: "bad" }, `${schedule.uncovered.length} ${schedule.uncovered.length === 1 ? "shift needs" : "shifts need"} someone`),
      ...schedule.uncovered.map((u) =>
        el("details", { open: "" }, el("summary", {}, u.label), el("ul", {}, ...u.reasons.map((r) => el("li", {}, el("b", {}, r.name), ` ${r.reason}`)))),
      ),
    );
  }
}

$("csv").addEventListener("click", () => {
  if (last) download("rota.csv", "text/csv", toCsv(last.problem, last.schedule));
});
$("reset").addEventListener("click", () => {
  off.clear();
  rest.value = "10";
  run.value = "6";
  fair.checked = true;
  render();
});
for (const input of [rest, run, fair]) input.addEventListener("change", render);

render();
