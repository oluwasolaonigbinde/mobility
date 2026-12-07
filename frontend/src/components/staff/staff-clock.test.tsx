import { act, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { StaffClock } from "./staff-clock";

// 13:45 UTC is 2:45 pm in Lagos.
const START = Date.parse("2026-12-07T13:45:10Z");

afterEach(() => vi.useRealTimers());

it("shows the Nigeria date and time, named Nigeria time for screen readers and on hover", () => {
  vi.useFakeTimers({ now: START });
  const html = renderToString(<StaffClock start={START} />);
  expect(html).toContain("Mon 7 Dec");
  render(<StaffClock start={START} />);
  const line = screen.getByTitle("Nigeria time");
  expect(line).toHaveTextContent("Mon 7 Dec · 2:45 pm Nigeria time");
  expect(line.querySelector("time")).toHaveAttribute("datetime", "2026-12-07T14:45+01:00");
  expect(screen.getByText("Nigeria time")).toHaveClass("sr-only");
});

it("keeps the time current while the page is open", () => {
  vi.useFakeTimers({ now: START });
  render(<StaffClock start={START} />);
  expect(screen.getByTitle("Nigeria time")).toHaveTextContent("2:45 pm");
  act(() => vi.advanceTimersByTime(60_000));
  expect(screen.getByTitle("Nigeria time")).toHaveTextContent("2:46 pm");
});
