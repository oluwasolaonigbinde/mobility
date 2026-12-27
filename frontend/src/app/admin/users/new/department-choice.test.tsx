import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { DepartmentChoice } from "./department-choice";

it("offers every department and sets the others aside for Super Admin", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<DepartmentChoice initial={["finance"]} onChange={onChange} />);
  expect(screen.getByRole("group", { name: "Departments" })).toBeVisible();
  expect(screen.getAllByRole("checkbox").map((box) => box.getAttribute("value"))).toEqual([
    "super_admin",
    "operations",
    "compliance",
    "finance",
    "customer_service",
  ]);
  expect(screen.getByRole("checkbox", { name: "Finance" })).toBeChecked();

  await user.click(screen.getByRole("checkbox", { name: "Compliance" }));
  expect(onChange).toHaveBeenLastCalledWith(["finance", "compliance"]);

  await user.click(screen.getByRole("checkbox", { name: /Super Admin/ }));
  expect(screen.getByRole("checkbox", { name: "Finance" })).toBeDisabled();
  expect(screen.getByText("Everything, including Administration")).toBeVisible();

  await user.click(screen.getByRole("checkbox", { name: /Super Admin/ }));
  await user.click(screen.getByRole("checkbox", { name: "Finance" }));
  expect(onChange).toHaveBeenLastCalledWith(["compliance"]);
});

it("says why under its name when nothing is ticked", () => {
  render(<DepartmentChoice error="Choose at least one department." />);
  expect(screen.getByRole("group", { name: "Departments" })).toHaveAccessibleDescription(
    "Choose at least one department.",
  );
});

it("can be locked while a change is saving", () => {
  render(<DepartmentChoice disabled />);
  for (const box of screen.getAllByRole("checkbox")) expect(box).toBeDisabled();
});
