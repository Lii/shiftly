# shiftly

[![CI](https://github.com/Lii/shiftly/actions/workflows/ci.yml/badge.svg)](https://github.com/Lii/shiftly/actions/workflows/ci.yml)

**[Try it live](https://lii.github.io/shiftly/)**: a café's week, solved in your browser. Click a day in anyone's row to give them the day off and the rota rebuilds itself in milliseconds.

Building the weekly rota is a job most small-business owners do by hand, every week, in a spreadsheet. shiftly does it in milliseconds: it covers every shift it can without ever breaking a labour rule, keeps the wage bill down, gives people the hours they were promised, shares the rest out fairly, and when a shift really cannot be covered it says exactly why, person by person.

```
Sat 14:00-22:00 barista needs someone:
  Ava    isn't available Sat 14:00-22:00
  Ben    already has a shift on Sat
  Chloe  isn't available Sat 14:00-22:00
  Dev    isn't trained as a barista
  Ema    isn't trained as a barista
  Finn   already has a shift on Sat
  Gus    isn't available Sat 14:00-22:00
```

TypeScript, no runtime dependencies. The solver is about 600 lines and runs the same in Node and in the browser.

## The problem

- **People** have the roles they are trained for, an hourly rate, a maximum and optionally a promised minimum number of hours, when they are available, and days they would rather not work.
- **Shifts** have a day, start and end times (overnight shifts are fine), a role and how many people they need.
- **Hard rules**, which are never broken: right role, inside someone's availability, no double-booking, a minimum rest between shifts (10 hours by default), a maximum number of shifts per day and of days in a row, and nobody over their maximum hours.
- **Soft goals**, traded off by weight: cover every hour of every shift first, then keep wages low, meet promised minimums, respect days people asked to avoid, and spread the load evenly.

## How it solves it

1. **Greedy start.** Shifts with the fewest people who could possibly work them are filled first, each by whoever adds least to the score.
2. **Simulated annealing** with five kinds of move:
   - hand one place to someone else (or to nobody),
   - swap two people's shifts,
   - trade two people's entire weeks, which single swaps cannot reach without double-booking someone halfway,
   - eject one of someone's shifts so they can take one nobody else can,
   - ruin and recreate: free a few places, then refill every empty place greedily in a random order. This finds schedules where several shifts must move at once, which otherwise means first accepting worse coverage.
3. **Hill climb** until no single reassignment or week trade improves the score.

The score is kept up to date incrementally as moves are made, so each move costs a handful of operations instead of a full re-score, and the café example (30 places, 7 people, about 60,000 moves) solves in tens of milliseconds.

## How it is tested

- **Against brute force.** For 60 random small problems the test enumerates every possible schedule (1,024 each), keeps the ones that break no rule, and checks the solver found the best score. Developing against this test is what showed single-shift moves were not enough and led to the week-trade and ruin-and-recreate moves; with them it matched brute force on 300 out of 300 problems.
- **An independent checker.** `check()` re-verifies every hard rule from scratch, without the solver's bookkeeping, and runs on every schedule in the tests, including random problems with overnight shifts, 11-hour rest and 5-day limits.
- **Behaviour.** A closer cannot open the next morning; promised minimums are met; with equal pay, hours are shared equally; with fairness off, the cheaper person gets the hours; the same seed always gives the same rota.
- **Exports.** CSV quoting, and iCalendar files with overnight shifts ending on the right date and lines folded to 75 octets as RFC 5545 requires.

## Use it

```ts
import { solve } from "./src/solver";

const schedule = solve({
  employees: [
    { id: "ava", name: "Ava", roles: ["barista"], hourlyRate: 22, maxHours: 40, minHours: 30,
      availability: [{ day: 0, start: "06:00", end: "22:00" }] },
  ],
  shifts: [{ id: "mon-open", day: 0, start: "06:00", end: "14:00", role: "barista", needed: 1 }],
  rules: { minRestHours: 11, maxDaysInRow: 5 },
});

schedule.assignments; // who works each place
schedule.uncovered;   // anything left, with every person's reason
schedule.employees;   // hours, wages and shortfalls per person
```

`toCsv(problem, schedule)` gives a spreadsheet, and `toIcs(problem, schedule, employeeId, "2026-01-05")` gives one person's shifts as a calendar file for that week.

```sh
npm install
npm run solve                      # the café example
npm run solve -- problem.json --csv
npm run dev                        # the demo, locally
npm test
```

## Layout

```
src/model.ts      the problem: people, shifts, rules, weights, times and validation
src/solver.ts     greedy start, annealing, hill climb, explanations and the independent checker
src/export.ts     CSV and iCalendar
src/examples.ts   the café week
web/              the demo
scripts/solve.ts  the command line
```
