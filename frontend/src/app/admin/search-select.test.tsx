import type { FormEvent } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UNREACHABLE } from "@/lib/api/form-problem";
import { SearchSelect } from "./search-select";

const search = vi.hoisted(() => vi.fn());
vi.mock("./queue-options", () => ({ findCorrectableDrivers: search }));
beforeEach(() => {
  search.mockReset();
});

const picker = () => render(<SearchSelect name="driver_profile_id" label="Driver" />);
const field = () => screen.getByRole("searchbox", { name: "Driver's name or email" });
const driver = (at: number) => ({ id: `d${at}`, name: `Person ${at}`, email: `p${at}@x.test` });

describe("SearchSelect", () => {
  it("finds drivers, picks one, and lets the choice be changed", async () => {
    const user = userEvent.setup();
    search.mockResolvedValue({ total: 2, items: [driver(1), driver(2)] });
    const { container } = picker();
    const hidden = container.querySelector('input[type="hidden"]');
    await user.type(field(), "Per");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(search).toHaveBeenCalledWith({ q: "Per", offset: 0 });
    // Nothing is chosen until a person is pressed.
    const choice = await screen.findByRole("button", { name: /Person 2/ });
    expect(hidden).toHaveValue("");
    // One short list has no page buttons.
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    await user.click(choice);
    expect(hidden).toHaveValue("d2");
    expect(screen.getByText("p2@x.test")).toBeVisible();
    expect(screen.queryByRole("list")).toBeNull();
    const change = screen.getByRole("button", { name: "Change" });
    expect(change).toHaveFocus();
    await user.click(change);
    expect(hidden).toHaveValue("");
    expect(field()).toHaveFocus();
  });

  it("searches on Enter without sending the form around it", async () => {
    const user = userEvent.setup();
    const send = vi.fn((event: FormEvent) => event.preventDefault());
    search.mockResolvedValue({ total: 0, items: [] });
    render(
      <form onSubmit={send}>
        <SearchSelect name="driver_profile_id" label="Driver" />
        <button>Preview</button>
      </form>,
    );
    await user.type(field(), "zzz{Enter}");
    expect(await screen.findByRole("status")).toHaveTextContent('No match for "zzz".');
    expect(send).not.toHaveBeenCalled();
  });

  it("pages through a long list with the words that were searched", async () => {
    const user = userEvent.setup();
    search.mockImplementation(async ({ offset }) => ({ total: 30, items: [driver(offset)] }));
    picker();
    await user.type(field(), "Per");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByRole("button", { name: /Person 0/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    await user.type(field(), "son 9");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("button", { name: /Person 25/ })).toBeVisible();
    expect(search).toHaveBeenLastCalledWith({ q: "Per", offset: 25 });
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Previous" }));
    expect(await screen.findByRole("button", { name: /Person 0/ })).toBeVisible();
    expect(search).toHaveBeenLastCalledWith({ q: "Per", offset: 0 });
  });

  it("shows a failed search as an error instead of an empty result", async () => {
    const user = userEvent.setup();
    search.mockResolvedValueOnce({ items: [], total: 0, error: UNREACHABLE });
    picker();
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(UNREACHABLE);
    expect(screen.queryByRole("status")).toBeNull();
    search.mockRejectedValueOnce(new Error("offline"));
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(UNREACHABLE);
  });

  it("blocks a second search while one is still loading", async () => {
    let answer!: (value: unknown) => void;
    search.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    picker();
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByRole("button", { name: "Finding…" })).toBeDisabled();
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(search).toHaveBeenCalledTimes(1);
    await act(async () => answer({ total: 1, items: [driver(1)] }));
    expect(await screen.findByRole("button", { name: /Person 1/ })).toBeEnabled();
  });
});
