import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FirstRows } from "./first-rows";

const list = (count: number) => (
  <FirstRows
    shown={2}
    anchors={["row-3"]}
    rows={Array.from({ length: count }, (_, n) => (
      <li key={n} id={`row-${n}`}>
        Row {n}
      </li>
    ))}
  />
);

describe("FirstRows", () => {
  afterEach(() => {
    window.location.hash = "";
  });

  it("shows the first rows and the rest on request", () => {
    render(list(4));
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("has no button when every row fits", () => {
    render(list(2));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("opens at the row an address names", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(list(4));
    act(() => {
      window.location.hash = "#row-3";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(scroll).toHaveBeenCalledOnce();
  });
});
