import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import AdminError from "./error";
import Loading from "./loading";

it("says the page couldn't load and retries on request", async () => {
  const retry = vi.fn();
  render(<AdminError error={new Error("boom")} retry={retry} />);
  expect(screen.getByRole("alert")).toHaveTextContent("This page couldn't load");
  expect(screen.queryByText("boom")).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledOnce();
});

it("shows a loading skeleton while a staff page streams", () => {
  render(<Loading />);
  expect(screen.getAllByRole("status", { name: "Loading" })).toHaveLength(2);
});
