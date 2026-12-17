import assert from "node:assert/strict";
import { test } from "node:test";
import { cafe } from "../src/examples";
import { toCsv, toIcs } from "../src/export";
import { normalize, parseClock, ProblemError, span, type Employee, type Problem, type Shift } from "../src/model";
import { check, rng, scoreOf, solve } from "../src/solver";

const allWeek = (start = "00:00", end = "24:00") => [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start, end }));
const person = (id: string, roles: string[], extra: Partial<Employee> = {}): Employee => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  roles,
  hourlyRate: 20,
  maxHours: 40,
  availability: allWeek(),
  ...extra,
});

test("clock times, and shifts that run past midnight", () => {
  assert.equal(parseClock("09:30"), 570);
  assert.equal(parseClock("24:00"), 1440);
  assert.throws(() => parseClock("9.30"), ProblemError);
  assert.throws(() => parseClock("24:30"), ProblemError);
  assert.deepEqual(span(0, "22:00", "06:00"), [1320, 1440 + 360], "a night shift ends the next morning");
  assert.deepEqual(span(6, "18:00", "02:00"), [6 * 1440 + 1080, 7 * 1440 + 120], "even on Sunday night");
});

test("the café week is fully covered without breaking a rule, the same way every time", () => {
  const problem = cafe();
  const a = solve(problem, { seed: 42 });
  assert.equal(a.coveredSlots, a.totalSlots);
  assert.deepEqual(check(problem, a.assignments), []);
  assert.equal(a.employees.reduce((sum, e) => sum + e.underMinHours, 0), 0, "everyone gets their promised minimum");
  const b = solve(cafe(), { seed: 42 });
  assert.deepEqual(b.assignments, a.assignments, "same seed, same schedule");
});

test("the solver finds the true optimum on small problems (checked by brute force)", () => {
  const random = rng(7);
  const roles = ["barista", "cashier"];
  for (let round = 0; round < 60; round++) {
    const employees = ["ana", "bo", "cy"].map((id) =>
      person(id, roles.filter(() => random() < 0.7).concat(random() < 0.5 ? [] : [roles[0]]), {
        hourlyRate: 15 + Math.floor(random() * 10),
        maxHours: 8 + 8 * Math.floor(random() * 2),
        minHours: random() < 0.3 ? 8 : 0,
        avoidDays: random() < 0.3 ? [0] : [],
      }),
    );
    const shifts: Shift[] = Array.from({ length: 5 }, (_, i) => ({
      id: `s${i}`,
      day: Math.floor(random() * 3),
      start: ["06:00", "10:00", "14:00"][Math.floor(random() * 3)],
      end: ["14:00", "18:00", "22:00"][Math.floor(random() * 3)],
      role: roles[Math.floor(random() * 2)],
      needed: 1,
    })).map((s) => (parseClock(s.end) <= parseClock(s.start) ? { ...s, end: "23:00" } : s));
    const problem: Problem = { employees, shifts };

    // Every way of filling 5 places from 3 people or nobody: 4^5 = 1024.
    let best = Infinity;
    const choices = [null, ...employees.map((e) => e.id)];
    for (let code = 0; code < choices.length ** shifts.length; code++) {
      const people = shifts.map((_, i) => choices[Math.floor(code / choices.length ** i) % choices.length]);
      const assignments = shifts.map((s, i) => ({ shiftId: s.id, slot: 0, employeeId: people[i], start: 0, end: 0 }));
      if (check(problem, assignments).length) continue;
      best = Math.min(best, scoreOf(problem, people).total);
    }
    const found = solve(problem, { seed: round });
    assert.deepEqual(check(problem, found.assignments), []);
    assert.ok(Math.abs(found.score.total - best) < 1e-6, `round ${round}: solver scored ${found.score.total}, best possible is ${best}`);
  }
});

test("hard rules hold on random larger problems", () => {
  const random = rng(99);
  for (let round = 0; round < 10; round++) {
    const employees = Array.from({ length: 8 }, (_, i) =>
      person(`p${i}`, random() < 0.5 ? ["a", "b"] : ["a"], {
        maxHours: 16 + Math.floor(random() * 30),
        availability: allWeek().filter(() => random() < 0.8),
      }),
    );
    const shifts: Shift[] = [];
    for (let day = 0; day < 7; day++) {
      shifts.push({ id: `${day}-am`, day, start: "06:00", end: "14:00", role: "a", needed: 1 + Math.floor(random() * 2) });
      shifts.push({ id: `${day}-pm`, day, start: "14:00", end: "22:00", role: "b", needed: 1 });
      shifts.push({ id: `${day}-night`, day, start: "22:00", end: "06:00", role: "a", needed: 1 });
    }
    const problem = { employees, shifts, rules: { minRestHours: 11, maxDaysInRow: 5 } };
    const schedule = solve(problem, { seed: round, iterations: 20_000 });
    assert.deepEqual(check(problem, schedule.assignments), []);
  }
});

test("rest between shifts: a closer cannot open the next morning", () => {
  const problem: Problem = {
    employees: [person("sam", ["barista"])],
    shifts: [
      { id: "mon-close", day: 0, start: "14:00", end: "22:00", role: "barista", needed: 1 },
      { id: "tue-open", day: 1, start: "06:00", end: "14:00", role: "barista", needed: 1 },
    ],
  };
  const schedule = solve(problem);
  assert.equal(schedule.coveredSlots, 1);
  assert.match(schedule.uncovered[0].reasons[0].reason, /only 8h rest (after|before) .* \(minimum 10h\)/);
  const relaxed = solve({ ...problem, rules: { minRestHours: 8 } });
  assert.equal(relaxed.coveredSlots, 2, "with an 8 hour minimum, both work");
});

test("uncovered shifts explain why each person could not take them", () => {
  const problem = cafe();
  // Chloe and Gus are both off on Saturday, so the café is short of baristas.
  for (const id of ["chloe", "gus"]) {
    const e = problem.employees.find((x) => x.id === id)!;
    e.availability = e.availability.filter((w) => w.day !== 5);
  }
  const schedule = solve(problem);
  assert.ok(schedule.uncovered.length > 0);
  assert.deepEqual(check(problem, schedule.assignments), []);
  const reasons = schedule.uncovered.flatMap((u) => u.reasons.map((r) => `${r.name} ${r.reason}`)).join("\n");
  assert.match(reasons, /Chloe isn't available Sat/);
  assert.match(reasons, /Ema isn't trained as a barista|Dev isn't trained as a barista/);
});

test("fairness spreads hours when wages are equal", () => {
  const employees = ["a", "b", "c"].map((id) => person(id, ["x"]));
  const shifts: Shift[] = [0, 1, 2, 3, 4, 5].map((day) => ({ id: `s${day}`, day, start: "09:00", end: "17:00", role: "x", needed: 1 }));
  const schedule = solve({ employees, shifts });
  assert.deepEqual(schedule.employees.map((e) => e.hours), [16, 16, 16]);
});

test("cheaper people get the hours when fairness is turned off", () => {
  const employees = [person("pricey", ["x"], { hourlyRate: 40 }), person("cheap", ["x"], { hourlyRate: 15 })];
  const shifts: Shift[] = [0, 1, 2].map((day) => ({ id: `s${day}`, day, start: "09:00", end: "17:00", role: "x", needed: 1 }));
  const schedule = solve({ employees, shifts, weights: { fairness: 0 } });
  assert.deepEqual(schedule.employees.map((e) => e.hours), [0, 24]);
});

test("bad input is refused with a clear message", () => {
  const ok = cafe();
  assert.throws(() => normalize({ ...ok, employees: [...ok.employees, ok.employees[0]] }), /used twice/);
  assert.throws(() => normalize({ ...ok, shifts: [{ id: "x", day: 7, start: "09:00", end: "17:00", role: "x", needed: 1 }] }), /day must be/);
  assert.throws(() => normalize({ ...ok, shifts: [{ id: "x", day: 0, start: "06:00", end: "23:00", role: "x", needed: 1 }] }), /longer than 16 hours/);
});

test("exports: CSV for spreadsheets, iCalendar for each person", () => {
  const problem: Problem = {
    employees: [person("nia", ["guard"], { name: 'Nia "N" Okafor' })],
    shifts: [
      { id: "fri-night", day: 4, start: "22:00", end: "06:00", role: "guard", needed: 1 },
      { id: "sun-day", day: 6, start: "09:00", end: "17:00", role: "guard", needed: 1 },
    ],
  };
  const schedule = solve(problem);
  const csv = toCsv(problem, schedule).split("\r\n");
  assert.equal(csv[0], "day,start,end,role,shift,employee,hours");
  assert.equal(csv[1], 'Fri,22:00,06:00,guard,fri-night,"Nia ""N"" Okafor",8');

  const ics = toIcs(problem, schedule, "nia", "2026-01-05");
  assert.equal(ics.match(/BEGIN:VEVENT/g)?.length, 2);
  assert.match(ics, /DTSTART:20260109T220000\r\nDTEND:20260110T060000/, "the night shift ends on Saturday morning");
  assert.match(ics, /DTSTART:20260111T090000/);
  for (const line of ics.split("\r\n")) assert.ok(new TextEncoder().encode(line).length <= 75);
  assert.throws(() => toIcs(problem, schedule, "nia", "2026-01-06"), /not a Monday/);
});
