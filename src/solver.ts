// The solver. A greedy pass fills the hardest shifts first, then simulated
// annealing improves the schedule with five kinds of move (see solve), and a
// final hill climb makes sure no single change could still improve it. Hard
// rules are never broken; the score only trades off the soft goals.

import { availableSpans, DAY, DAYS, formatClock, normalize, span, type Problem, type Rules, type Weights } from "./model";

export interface Assignment {
  shiftId: string;
  /** Which of the shift's `needed` places this is. */
  slot: number;
  employeeId: string | null;
  start: number;
  end: number;
}

export interface EmployeeSummary {
  id: string;
  name: string;
  hours: number;
  wages: number;
  shifts: number;
  underMinHours: number;
  avoidedDaysWorked: number;
}

export interface Uncovered {
  shiftId: string;
  slot: number;
  label: string;
  /** Why each person could not take it, given the rest of the schedule. */
  reasons: { employeeId: string; name: string; reason: string }[];
}

export interface Score {
  total: number;
  uncoveredHours: number;
  wages: number;
  underMinHours: number;
  avoidHits: number;
  /** Variance of how loaded people are (hours / max hours), 0 when everyone is equally loaded. */
  spread: number;
}

export interface Schedule {
  assignments: Assignment[];
  employees: EmployeeSummary[];
  uncovered: Uncovered[];
  score: Score;
  coveredSlots: number;
  totalSlots: number;
  iterations: number;
  elapsedMs: number;
}

export interface SolveOptions {
  seed?: number;
  iterations?: number;
}

interface Slot {
  shiftId: string;
  place: number;
  role: string;
  day: number;
  start: number;
  end: number;
  hours: number;
  label: string;
}

/** Everything about a problem that does not change while solving. */
export class Instance {
  readonly slots: Slot[] = [];
  readonly rules: Rules;
  readonly weights: Weights;
  readonly names: string[];
  readonly ids: string[];
  readonly rates: number[];
  readonly maxHours: number[];
  readonly minHours: number[];
  readonly avoid: Set<number>[];
  /** staticReason[e][s]: why e can never take s (training or availability), or null. */
  readonly staticReason: (string | null)[][];

  constructor(problem: Problem) {
    const p = normalize(problem);
    this.rules = p.rules;
    this.weights = p.weights;
    for (const shift of p.shifts) {
      const [start, end] = span(shift.day, shift.start, shift.end);
      for (let place = 0; place < shift.needed; place++) {
        this.slots.push({
          shiftId: shift.id,
          place,
          role: shift.role,
          day: shift.day,
          start,
          end,
          hours: (end - start) / 60,
          label: `${DAYS[shift.day]} ${shift.start}-${shift.end} ${shift.role}`,
        });
      }
    }
    const emps = p.employees;
    this.names = emps.map((e) => e.name);
    this.ids = emps.map((e) => e.id);
    this.rates = emps.map((e) => e.hourlyRate);
    this.maxHours = emps.map((e) => e.maxHours);
    this.minHours = emps.map((e) => e.minHours ?? 0);
    this.avoid = emps.map((e) => new Set(e.avoidDays ?? []));
    this.staticReason = emps.map((e) => {
      const windows = availableSpans(e.availability);
      return this.slots.map((s) => {
        if (!e.roles.includes(s.role)) return `isn't trained as ${article(s.role)}`;
        if (!windows.some(([a, b]) => a <= s.start && s.end <= b)) return `isn't available ${s.label.split(" ").slice(0, 2).join(" ")}`;
        return null;
      });
    });
  }

  get employeeCount(): number {
    return this.ids.length;
  }
}

const article = (role: string) => (/^[aeiou]/i.test(role) ? `an ${role}` : `a ${role}`);
const round = (x: number, places = 2) => Math.round(x * 10 ** places) / 10 ** places;

/** A schedule being worked on, with its score kept up to date as it changes. */
class State {
  readonly assign: Int32Array;
  readonly hours: Float64Array;
  readonly held: number[][];
  uncoveredHours = 0;
  wages = 0;
  avoidHits = 0;
  underMin = 0;
  loadSum = 0;
  loadSq = 0;
  private readonly loaded: number;

  constructor(private readonly inst: Instance) {
    this.assign = new Int32Array(inst.slots.length).fill(-1);
    this.hours = new Float64Array(inst.employeeCount);
    this.held = Array.from({ length: inst.employeeCount }, () => []);
    for (const s of inst.slots) this.uncoveredHours += s.hours;
    for (let e = 0; e < inst.employeeCount; e++) this.underMin += inst.minHours[e];
    this.loaded = inst.maxHours.filter((m) => m > 0).length;
  }

  copyFrom(other: State): void {
    this.assign.set(other.assign);
    this.hours.set(other.hours);
    for (let e = 0; e < this.held.length; e++) this.held[e] = [...other.held[e]];
    this.uncoveredHours = other.uncoveredHours;
    this.wages = other.wages;
    this.avoidHits = other.avoidHits;
    this.underMin = other.underMin;
    this.loadSum = other.loadSum;
    this.loadSq = other.loadSq;
  }

  total(): number {
    const w = this.inst.weights;
    return (
      this.uncoveredHours * w.uncoveredHour +
      this.wages * w.wage +
      this.underMin * w.underMinHour +
      this.avoidHits * w.avoidDay +
      this.spread() * w.fairness
    );
  }

  spread(): number {
    if (this.loaded === 0) return 0;
    const mean = this.loadSum / this.loaded;
    return Math.max(0, this.loadSq / this.loaded - mean * mean);
  }

  score(): Score {
    return {
      total: round(this.total()),
      uncoveredHours: round(this.uncoveredHours),
      wages: round(this.wages),
      underMinHours: round(this.underMin),
      avoidHits: this.avoidHits,
      spread: round(this.spread(), 4),
    };
  }

  /** Gives slot `s` to employee `e` (or to nobody, with -1). Does not check the rules. */
  set(s: number, e: number): void {
    const old = this.assign[s];
    if (old === e) return;
    const slot = this.inst.slots[s];
    if (old >= 0) {
      this.move(old, -slot.hours, slot);
      const list = this.held[old];
      list.splice(list.indexOf(s), 1);
    } else {
      this.uncoveredHours -= slot.hours;
    }
    if (e >= 0) {
      this.move(e, slot.hours, slot);
      this.held[e].push(s);
    } else {
      this.uncoveredHours += slot.hours;
    }
    this.assign[s] = e;
  }

  private move(e: number, delta: number, slot: Slot): void {
    const inst = this.inst;
    const before = this.hours[e];
    const after = before + delta;
    this.hours[e] = after;
    this.wages += delta * inst.rates[e];
    if (inst.avoid[e].has(slot.day)) this.avoidHits += Math.sign(delta);
    this.underMin += Math.max(0, inst.minHours[e] - after) - Math.max(0, inst.minHours[e] - before);
    const max = inst.maxHours[e];
    if (max > 0) {
      const a = before / max;
      const b = after / max;
      this.loadSum += b - a;
      this.loadSq += b * b - a * a;
    }
  }

  /**
   * Why employee `e` cannot take slot `s` on top of what they already hold
   * (ignoring `except`, a slot they are giving up in the same move), or null if they can.
   */
  whyNot(e: number, s: number, except = -1): string | null {
    const inst = this.inst;
    const fixed = inst.staticReason[e][s];
    if (fixed) return fixed;
    const slot = inst.slots[s];
    const rules = inst.rules;
    let hours = slot.hours;
    let sameDay = 1;
    let clash: string | null = null;
    const days = new Set<number>([slot.day]);
    for (const t of this.held[e]) {
      if (t === except || t === s) continue;
      const other = inst.slots[t];
      hours += other.hours;
      if (other.day === slot.day) sameDay++;
      days.add(other.day);
      if (clash) continue;
      const after = slot.start >= other.end;
      const gap = after ? slot.start - other.end : other.start >= slot.end ? other.start - slot.end : -1;
      if (gap < 0) clash = `is already working ${other.label} then`;
      else if (gap === 0) clash = `would go straight ${after ? "on from" : "into"} ${other.label} with no break`;
      else if (gap < rules.minRestHours * 60) {
        clash = `would get only ${round(gap / 60, 1)}h rest ${after ? "after" : "before"} ${other.label} (minimum ${rules.minRestHours}h)`;
      }
    }
    if (sameDay > rules.maxShiftsPerDay) return `already has ${rules.maxShiftsPerDay === 1 ? "a shift" : `${rules.maxShiftsPerDay} shifts`} on ${DAYS[slot.day]}`;
    if (clash) return clash;
    if (hours > inst.maxHours[e] + 1e-9) return `would work ${round(hours, 1)}h, over their ${inst.maxHours[e]}h limit`;
    if (longestRun(days) > rules.maxDaysInRow) return `would work more than ${rules.maxDaysInRow} days in a row`;
    return null;
  }
}

function longestRun(days: Set<number>): number {
  let best = 0;
  let run = 0;
  for (let d = 0; d < 7; d++) {
    run = days.has(d) ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best;
}

/**
 * Gives `a` everything `b` was working and `b` everything `a` was working, if
 * both can legally take the other's shifts. Returns false (and changes
 * nothing) if not. Swapping single shifts cannot reach these: halfway through,
 * someone would be double-booked.
 */
function exchange(state: State, a: number, b: number): boolean {
  const fromA = [...state.held[a]];
  const fromB = [...state.held[b]];
  for (const s of fromA) state.set(s, -1);
  for (const s of fromB) state.set(s, -1);
  const undo = () => {
    for (const s of [...state.held[a], ...state.held[b]]) state.set(s, -1);
    for (const s of fromA) state.set(s, a);
    for (const s of fromB) state.set(s, b);
    return false;
  };
  for (const s of fromB) {
    if (state.whyNot(a, s) !== null) return undo();
    state.set(s, a);
  }
  for (const s of fromA) {
    if (state.whyNot(b, s) !== null) return undo();
    state.set(s, b);
  }
  return true;
}

/** Small, fast, seedable random numbers (mulberry32), so a seed always gives the same schedule. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function solve(problem: Problem, options: SolveOptions = {}): Schedule {
  const started = performance.now();
  const inst = new Instance(problem);
  const n = inst.slots.length;
  const people = inst.employeeCount;
  const random = rng(options.seed ?? 1);
  const pick = (k: number) => Math.floor(random() * k);
  const state = new State(inst);

  // 1. Greedy: the shifts with the fewest possible people go first, each to
  //    whoever adds the least to the score.
  const eligible = inst.slots.map((_, s) => inst.staticReason.filter((row) => row[s] === null).length);
  const order = [...inst.slots.keys()].sort((a, b) => eligible[a] - eligible[b] || inst.slots[a].start - inst.slots[b].start);
  for (const s of order) {
    let best = -1;
    let bestTotal = Infinity;
    for (let e = 0; e < people; e++) {
      if (state.whyNot(e, s) !== null) continue;
      state.set(s, e);
      const total = state.total();
      if (total < bestTotal) {
        bestTotal = total;
        best = e;
      }
      state.set(s, -1);
    }
    if (best >= 0) state.set(s, best);
  }

  // 2. Simulated annealing.
  const best = new State(inst);
  best.copyFrom(state);
  let bestTotal = state.total();
  let current = bestTotal;
  const iterations = n === 0 || people === 0 ? 0 : (options.iterations ?? Math.min(200_000, 2_000 * n));
  const averageShift = n ? inst.slots.reduce((sum, s) => sum + s.hours, 0) / n : 1;
  const averageRate = people ? inst.rates.reduce((a, b) => a + b, 0) / people : 1;
  const hot = Math.max(1, averageShift * averageRate * inst.weights.wage);
  const cold = hot / 1000;

  for (let it = 0; it < iterations; it++) {
    const temperature = hot * (cold / hot) ** (it / iterations);
    const accept = (next: number) => next <= current || random() < Math.exp((current - next) / temperature);
    const roll = random();

    if (roll < 0.5) {
      // Hand one place to someone else, or to nobody.
      const s = pick(n);
      const from = state.assign[s];
      const to = random() < 0.05 ? -1 : pick(people);
      if (to === from || (to >= 0 && state.whyNot(to, s) !== null)) continue;
      state.set(s, to);
      const next = state.total();
      if (accept(next)) current = next;
      else state.set(s, from);
    } else if (roll < 0.7) {
      // Swap two people's shifts.
      const a = pick(n);
      const b = pick(n);
      const ea = state.assign[a];
      const eb = state.assign[b];
      if (ea === eb || ea < 0 || eb < 0) continue;
      if (state.whyNot(ea, b, a) !== null || state.whyNot(eb, a, b) !== null) continue;
      state.set(a, -1);
      state.set(b, ea);
      state.set(a, eb);
      const next = state.total();
      if (accept(next)) current = next;
      else {
        state.set(a, -1);
        state.set(b, eb);
        state.set(a, ea);
      }
    } else if (roll < 0.75) {
      // Trade whole weeks between two people.
      const a = pick(people);
      const b = pick(people);
      if (a === b || !exchange(state, a, b)) continue;
      const next = state.total();
      if (accept(next)) current = next;
      else exchange(state, a, b);
    } else if (roll < 0.9) {
      // Ruin and recreate: free a few places, then refill every empty place
      // greedily in a random order. This reaches schedules that need several
      // shifts to move at once, which single moves only reach by first making
      // coverage worse.
      const undo: [number, number][] = [];
      const change = (slot: number, e: number) => {
        undo.push([slot, state.assign[slot]]);
        state.set(slot, e);
      };
      for (let k = 1 + pick(3); k > 0; k--) {
        const slot = pick(n);
        if (state.assign[slot] >= 0) change(slot, -1);
      }
      const empty = [...inst.slots.keys()].filter((slot) => state.assign[slot] < 0);
      for (let i = empty.length - 1; i > 0; i--) {
        const j = pick(i + 1);
        [empty[i], empty[j]] = [empty[j], empty[i]];
      }
      for (const slot of empty) {
        let to = -1;
        let target = state.total();
        for (let e = 0; e < people; e++) {
          if (state.whyNot(e, slot) !== null) continue;
          state.set(slot, e);
          const total = state.total();
          state.set(slot, -1);
          if (total < target) {
            target = total;
            to = e;
          }
        }
        if (to >= 0) change(slot, to);
      }
      const next = state.total();
      if (accept(next)) current = next;
      else for (let i = undo.length - 1; i >= 0; i--) state.set(undo[i][0], undo[i][1]);
    } else {
      // Ejection: cover an empty place by freeing one of someone's other shifts.
      const s = pick(n);
      if (state.assign[s] >= 0) continue;
      const e = pick(people);
      const held = state.held[e];
      if (inst.staticReason[e][s] !== null || held.length === 0) continue;
      const t = held[pick(held.length)];
      if (state.whyNot(e, s, t) !== null) continue;
      state.set(t, -1);
      state.set(s, e);
      const next = state.total();
      if (accept(next)) current = next;
      else {
        state.set(s, -1);
        state.set(t, e);
      }
    }

    if (current < bestTotal - 1e-9) {
      bestTotal = current;
      best.copyFrom(state);
    }
  }

  // 3. Hill climb: keep making the best single reassignment, or trading two
  //    people's weeks, until nothing helps.
  for (let improved = true; improved; ) {
    improved = false;
    for (let s = 0; s < n; s++) {
      const from = best.assign[s];
      let bestTo = from;
      let target = best.total() - 1e-9;
      for (let e = -1; e < people; e++) {
        if (e === from || (e >= 0 && best.whyNot(e, s) !== null)) continue;
        best.set(s, e);
        const total = best.total();
        if (total < target) {
          target = total;
          bestTo = e;
        }
        best.set(s, from);
      }
      if (bestTo !== from) {
        best.set(s, bestTo);
        improved = true;
      }
    }
    for (let a = 0; a < people; a++) {
      for (let b = a + 1; b < people; b++) {
        const before = best.total();
        if (!exchange(best, a, b)) continue;
        if (best.total() < before - 1e-9) improved = true;
        else exchange(best, a, b);
      }
    }
  }

  return report(inst, best, iterations, performance.now() - started);
}

function report(inst: Instance, state: State, iterations: number, elapsedMs: number): Schedule {
  const assignments: Assignment[] = inst.slots.map((slot, s) => ({
    shiftId: slot.shiftId,
    slot: slot.place,
    employeeId: state.assign[s] >= 0 ? inst.ids[state.assign[s]] : null,
    start: slot.start,
    end: slot.end,
  }));
  const employees: EmployeeSummary[] = inst.ids.map((id, e) => ({
    id,
    name: inst.names[e],
    hours: round(state.hours[e]),
    wages: round(state.hours[e] * inst.rates[e]),
    shifts: state.held[e].length,
    underMinHours: round(Math.max(0, inst.minHours[e] - state.hours[e])),
    avoidedDaysWorked: state.held[e].filter((s) => inst.avoid[e].has(inst.slots[s].day)).length,
  }));
  const uncovered: Uncovered[] = [];
  inst.slots.forEach((slot, s) => {
    if (state.assign[s] >= 0) return;
    uncovered.push({
      shiftId: slot.shiftId,
      slot: slot.place,
      label: slot.label,
      reasons: inst.ids.map((id, e) => ({ employeeId: id, name: inst.names[e], reason: state.whyNot(e, s) ?? "could take it, but it would make the schedule worse overall" })),
    });
  });
  return {
    assignments,
    employees,
    uncovered,
    score: state.score(),
    coveredSlots: inst.slots.length - uncovered.length,
    totalSlots: inst.slots.length,
    iterations,
    elapsedMs: round(elapsedMs, 1),
  };
}

/**
 * Checks a schedule against the hard rules from scratch, independently of the
 * solver's own bookkeeping. Returns one message per broken rule.
 */
export function check(problem: Problem, assignments: Assignment[]): string[] {
  const p = normalize(problem);
  const problems: string[] = [];
  const shifts = new Map(p.shifts.map((s) => [s.id, s]));
  for (const e of p.employees) {
    const mine = assignments
      .filter((a) => a.employeeId === e.id)
      .map((a) => {
        const shift = shifts.get(a.shiftId)!;
        const [start, end] = span(shift.day, shift.start, shift.end);
        return { shift, start, end };
      })
      .sort((a, b) => a.start - b.start);
    const windows = availableSpans(e.availability);
    let hours = 0;
    const perDay = new Map<number, number>();
    for (const [i, m] of mine.entries()) {
      hours += (m.end - m.start) / 60;
      perDay.set(m.shift.day, (perDay.get(m.shift.day) ?? 0) + 1);
      if (!e.roles.includes(m.shift.role)) problems.push(`${e.name} is not trained for ${m.shift.id}`);
      if (!windows.some(([a, b]) => a <= m.start && m.end <= b)) problems.push(`${e.name} is not available for ${m.shift.id}`);
      if (i > 0 && m.start - mine[i - 1].end < p.rules.minRestHours * 60) problems.push(`${e.name} has too little rest before ${m.shift.id}`);
    }
    if (hours > e.maxHours + 1e-9) problems.push(`${e.name} works ${hours}h, over ${e.maxHours}h`);
    for (const [day, count] of perDay) if (count > p.rules.maxShiftsPerDay) problems.push(`${e.name} has ${count} shifts on ${DAYS[day]}`);
    if (longestRun(new Set(perDay.keys())) > p.rules.maxDaysInRow) problems.push(`${e.name} works too many days in a row`);
  }
  for (const s of p.shifts) {
    const places = assignments.filter((a) => a.shiftId === s.id);
    if (places.length !== s.needed) problems.push(`${s.id} has ${places.length} places, expected ${s.needed}`);
    const people = places.map((a) => a.employeeId).filter(Boolean);
    if (new Set(people).size !== people.length) problems.push(`${s.id} has the same person twice`);
  }
  return problems;
}

/** Scores any assignment of people to places (in the solver's slot order), for comparisons and tests. */
export function scoreOf(problem: Problem, people: (string | null)[]): Score {
  const inst = new Instance(problem);
  const state = new State(inst);
  people.forEach((id, s) => state.set(s, id === null ? -1 : inst.ids.indexOf(id)));
  return state.score();
}

export { DAY, formatClock };
