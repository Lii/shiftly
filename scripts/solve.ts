// Solve a problem from a JSON file and print the schedule.
//
//   npm run solve -- problem.json [--csv] [--seed 7] [--iterations 50000]
//   npm run solve                  (the café example)

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { cafe } from "../src/examples";
import { DAYS, type Problem } from "../src/model";
import { toCsv } from "../src/export";
import { solve } from "../src/solver";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { csv: { type: "boolean" }, seed: { type: "string" }, iterations: { type: "string" } },
});

const problem: Problem = positionals[0] ? JSON.parse(readFileSync(positionals[0], "utf8")) : cafe();
const schedule = solve(problem, {
  seed: values.seed ? Number(values.seed) : undefined,
  iterations: values.iterations ? Number(values.iterations) : undefined,
});

if (values.csv) {
  process.stdout.write(toCsv(problem, schedule));
} else {
  const names = new Map(problem.employees.map((e) => [e.id, e.name]));
  for (const shift of [...problem.shifts].sort((a, b) => a.day - b.day || a.start.localeCompare(b.start))) {
    const people = schedule.assignments.filter((a) => a.shiftId === shift.id).map((a) => (a.employeeId ? names.get(a.employeeId) : "--"));
    console.log(`${DAYS[shift.day]} ${shift.start}-${shift.end}  ${shift.role.padEnd(8)} ${people.join(", ")}`);
  }
  console.log();
  for (const e of schedule.employees) {
    console.log(`${e.name.padEnd(8)} ${String(e.hours).padStart(5)}h  $${e.wages}${e.underMinHours ? `  (${e.underMinHours}h short of their minimum)` : ""}`);
  }
  console.log(`\ncovered ${schedule.coveredSlots}/${schedule.totalSlots}, wages $${schedule.score.wages}, solved in ${schedule.elapsedMs} ms`);
  for (const u of schedule.uncovered) {
    console.log(`\nNobody can take ${u.label}:`);
    for (const r of u.reasons) console.log(`  ${r.name} ${r.reason}`);
  }
}
