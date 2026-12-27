import { expect, it, vi } from "vitest";

const notFound = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ notFound }));

import MissingStaffPage from "./page";

it("answers any unknown staff address with the staff not-found page", () => {
  MissingStaffPage();
  expect(notFound).toHaveBeenCalledOnce();
});
