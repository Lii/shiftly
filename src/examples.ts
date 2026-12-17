// A week at a small café: seven people, four kinds of shift, and the usual
// complications (a student who can only do evenings, someone who would rather
// not work Sundays, promised minimum hours).

import type { Employee, Problem, Shift, Window } from "./model";

const every = (days: number[], start: string, end: string): Window[] => days.map((day) => ({ day, start, end }));
const week = [0, 1, 2, 3, 4, 5, 6];

export const CAFE_EMPLOYEES: Employee[] = [
  { id: "ava", name: "Ava", roles: ["barista", "cashier"], hourlyRate: 22, maxHours: 40, minHours: 32, availability: every([0, 1, 2, 3, 4], "06:00", "22:00") },
  { id: "ben", name: "Ben", roles: ["barista"], hourlyRate: 20, maxHours: 40, minHours: 24, availability: every(week, "06:00", "22:00"), avoidDays: [6] },
  { id: "chloe", name: "Chloe", roles: ["barista", "cashier"], hourlyRate: 21, maxHours: 40, minHours: 24, availability: every([2, 3, 4, 5, 6], "06:00", "22:00") },
  { id: "dev", name: "Dev", roles: ["cashier", "kitchen"], hourlyRate: 19, maxHours: 40, availability: every(week, "06:00", "22:00") },
  { id: "ema", name: "Ema", roles: ["kitchen"], hourlyRate: 23, maxHours: 40, minHours: 32, availability: every([0, 1, 2, 3, 4, 5], "06:00", "22:00") },
  {
    id: "finn",
    name: "Finn",
    roles: ["barista", "kitchen"],
    hourlyRate: 18,
    maxHours: 24,
    availability: [...every([0, 2, 4], "14:00", "22:00"), ...every([5, 6], "06:00", "22:00")],
  },
  { id: "gus", name: "Gus", roles: ["cashier", "barista"], hourlyRate: 17, maxHours: 24, availability: every([4, 5, 6], "06:00", "22:00") },
];

function cafeShifts(): Shift[] {
  const shifts: Shift[] = [];
  for (const day of week) {
    const weekend = day >= 5;
    shifts.push({ id: `d${day}-open`, day, start: "06:00", end: "14:00", role: "barista", needed: weekend ? 2 : 1 });
    shifts.push({ id: `d${day}-close`, day, start: "14:00", end: "22:00", role: "barista", needed: 1 });
    shifts.push({ id: `d${day}-till`, day, start: "08:00", end: "16:00", role: "cashier", needed: 1 });
    shifts.push({ id: `d${day}-kitchen`, day, start: "07:00", end: "15:00", role: "kitchen", needed: 1 });
  }
  return shifts;
}

export function cafe(): Problem {
  return { employees: structuredClone(CAFE_EMPLOYEES), shifts: cafeShifts() };
}
