import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

const { captureClientError } = vi.hoisted(() => ({ captureClientError: vi.fn() }));
vi.mock("@/lib/client-monitoring", () => ({ captureClientError }));

import AdvertiserError from "./error";

it("reports an unexpected error, tries again and leads to Help", async () => {
  const error = Object.assign(new Error("render failed"), { digest: "digest-123" });
  const retry = vi.fn();
  render(<AdvertiserError error={error} retry={retry} />);
  await waitFor(() => expect(captureClientError).toHaveBeenCalledWith(error));
  expect(document.body).not.toHaveTextContent(/render failed|digest-123/);
  expect(screen.getByRole("link", { name: "contact Terrax Media" })).toHaveAttribute(
    "href",
    "/advertiser/help",
  );
  await userEvent.click(screen.getByRole("button", { name: "Reload page" }));
  expect(retry).toHaveBeenCalledOnce();
});
