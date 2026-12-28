import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Pagination } from "./pagination";

const show = (total: number, offset: number) =>
  render(
    <Pagination total={total} limit={25} offset={offset} hrefFor={(to) => `/list?offset=${to}`} />,
  );

it("says which page this is and leaves out a direction that doesn't exist", () => {
  show(60, 0);
  expect(screen.getByRole("navigation", { name: "Pagination" })).toHaveTextContent(
    "Page 1 of 3Next",
  );
  expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute("href", "/list?offset=25");
  expect(screen.queryByText("Previous")).toBeNull();
});

it("shows nothing when everything fits on one page", () => {
  show(25, 0);
  expect(screen.queryByRole("navigation")).toBeNull();
});

it.each([
  [30, "/list?offset=25"],
  [10, "/list?offset=0"],
])("leads back to the last page when the list of %i got shorter", (total, href) => {
  show(total, 75);
  expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute("href", href);
  expect(screen.queryByText(/^Page/)).toBeNull();
});
