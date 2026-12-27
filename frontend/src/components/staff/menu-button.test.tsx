import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Link from "next/link";
import { expect, it, vi } from "vitest";
import { MenuButton } from "./menu-button";

function Harness() {
  return (
    <>
      <MenuButton label="Workspaces" buttonClassName="b" menuClassName="m" buttonLabel="Finance">
        {(close) => (
          <>
            <Link role="menuitem" tabIndex={-1} href="/admin/operations" onClick={close}>
              Operations
            </Link>
            <Link role="menuitem" tabIndex={-1} href="/admin/finance" aria-current="page">
              Finance
            </Link>
            <Link role="menuitem" tabIndex={-1} href="/admin/compliance">
              Compliance
            </Link>
          </>
        )}
      </MenuButton>
      <p>Outside</p>
    </>
  );
}

it("opens on the current item and moves with the arrow, Home and End keys", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  const button = screen.getByRole("button", { name: "Finance" });
  expect(button).toHaveAttribute("aria-haspopup", "menu");
  expect(button).toHaveAttribute("aria-expanded", "false");
  await user.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("menu", { name: "Workspaces" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Finance" })).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "Compliance" })).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "Operations" })).toHaveFocus();
  await user.keyboard("{ArrowUp}");
  expect(screen.getByRole("menuitem", { name: "Compliance" })).toHaveFocus();
  await user.keyboard("{Home}");
  expect(screen.getByRole("menuitem", { name: "Operations" })).toHaveFocus();
  await user.keyboard("{End}");
  expect(screen.getByRole("menuitem", { name: "Compliance" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(button).toHaveFocus();
});

it("opens from the keyboard and closes on Tab or a click outside", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  const button = screen.getByRole("button", { name: "Finance" });
  button.focus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menu")).toBeVisible();
  await user.tab();
  expect(screen.queryByRole("menu")).toBeNull();
  await user.click(button);
  await user.click(screen.getByText("Outside"));
  expect(screen.queryByRole("menu")).toBeNull();
  await user.click(button);
  await user.click(button);
  expect(screen.queryByRole("menu")).toBeNull();
});

it("slides a menu that would open off the left of a phone back into view", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue({ left: -164 } as DOMRect);
  render(<Harness />);
  await userEvent.click(screen.getByRole("button", { name: "Finance" }));
  expect(screen.getByRole("menu").style.translate).toBe("180px 0");
  rect.mockRestore();
});
