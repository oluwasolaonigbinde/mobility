import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { NotFoundCard } from "./not-found-card";

it("leads into an account and to the website", () => {
  render(<NotFoundCard />);
  expect(screen.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Go to your account" })).toHaveAttribute(
    "href",
    "/login",
  );
  expect(screen.getByRole("link", { name: "Terrax Media home page" })).toHaveAttribute("href", "/");
});

it("leads only back home inside a portal", () => {
  render(<NotFoundCard home="/driver" />);
  expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/driver");
  expect(screen.getAllByRole("link")).toHaveLength(1);
});
