import { afterEach, beforeEach, vi } from "vitest";

/**
 * Holds "today" still for every test in the file. Staff pages leave the year off a date
 * in the current year, so a test that reads a printed date would otherwise start failing
 * on 1 January. Only the date is held; timers and waiting work as usual.
 */
export function pinToday(today = "2026-12-28T12:00:00Z") {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(today) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}
