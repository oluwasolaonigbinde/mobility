import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RerunReportForm } from "./report-actions";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh }),
}));
const fetchMock = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the same staff rerun request after an uncertain result", async () => {
  fetchMock
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce(Response.json({ id: "report" }, { status: 202 }));
  render(<RerunReportForm campaignId="campaign" staffId="staff" />);
  fireEvent.click(screen.getByRole("button", { name: "Re-run" }));
  fireEvent.click(await screen.findByRole("button", { name: "Check request" }));
  await screen.findByText(/Report requested/);
  expect(fetchMock.mock.calls[1]?.[1]?.body).toEqual(fetchMock.mock.calls[0]?.[1]?.body);
  expect(refresh).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem("campaign-report-rerun:staff:campaign")).toBeNull();
});

it("does not restore another staff member's request", () => {
  sessionStorage.setItem("campaign-report-rerun:other:campaign", "other-request");
  render(<RerunReportForm campaignId="campaign" staffId="staff" />);
  expect(screen.getByRole("button", { name: "Re-run" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Check request" })).not.toBeInTheDocument();
});

it("shows a department refusal as the server words it and keeps the request id", async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json(
      { error: { code: "FORBIDDEN_DEPARTMENT", message: "This belongs to Operations." } },
      { status: 403 },
    ),
  );
  render(<RerunReportForm campaignId="campaign" staffId="staff" />);
  fireEvent.click(screen.getByRole("button", { name: "Re-run" }));
  expect(await screen.findByText("This belongs to Operations.")).toBeVisible();
  expect(sessionStorage.getItem("campaign-report-rerun:staff:campaign")).not.toBeNull();
  expect(refresh).not.toHaveBeenCalled();
});

it("keeps the general message for other refusals and lets a new request start", async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { code: "CONFLICT", message: "x" } }, { status: 409 }),
  );
  render(<RerunReportForm campaignId="campaign" staffId="staff" />);
  fireEvent.click(screen.getByRole("button", { name: "Re-run" }));
  expect(await screen.findByText(/We couldn't confirm this request/)).toBeVisible();
  expect(sessionStorage.getItem("campaign-report-rerun:staff:campaign")).toBeNull();
});

it("says why a report can't be re-run yet when the server gives the reason", async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { code: "REPORT_NOT_DUE", message: "x" } }, { status: 409 }),
  );
  render(<RerunReportForm campaignId="campaign" staffId="staff" />);
  fireEvent.click(screen.getByRole("button", { name: "Re-run" }));
  expect(
    await screen.findByText(/No report is due yet, or its daily figures aren't ready/),
  ).toBeVisible();
  // Certain: nothing was requested, so a new request can start.
  expect(screen.getByRole("button", { name: "Re-run" })).toBeEnabled();
  expect(sessionStorage.getItem("campaign-report-rerun:staff:campaign")).toBeNull();
});
