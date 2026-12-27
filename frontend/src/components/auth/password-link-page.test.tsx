import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const setPassword = vi.hoisted(() => vi.fn());
vi.mock("@/app/reset-password/actions", () => ({ setLinkPasswordAction: setPassword }));

// REQ-316 F8: the links carry the token in the fragment, captured on the client, so each
// test opens the page at a URL and loads fresh page-memory state.
const PAGES = {
  reset: ["/reset-password", () => import("@/app/reset-password/page")],
  invite: ["/advertiser-invite", () => import("@/app/advertiser-invite/page")],
  registration: ["/register/password", () => import("@/app/register/password/page")],
  driver: ["/driver-account-setup", () => import("@/app/driver-account-setup/page")],
} as const;
type Purpose = keyof typeof PAGES;

async function openPage(purpose: Purpose, address = "#token=private-one-use-token") {
  const [path, load] = PAGES[purpose];
  window.history.replaceState(null, "", path + address);
  vi.resetModules();
  const { default: Page, metadata } = await load();
  return { Page, metadata };
}

async function submit(answer: object) {
  setPassword.mockResolvedValueOnce(answer);
  await userEvent.type(await screen.findByLabelText("New password"), "a-new-long-password");
  await userEvent.type(screen.getByLabelText("Confirm new password"), "a-new-long-password");
  await userEvent.click(screen.getByRole("button", { name: "Set password" }));
}

const links = () =>
  screen
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")])
    .filter(([, href]) => href !== "/");

const MAIL = ["Terrax Media", "mailto:terraxmediacompany@gmail.com"];
const REGISTER_AGAIN = [
  ["Register your company again", "/register"],
  ["Register your fleet again", "/register/fleet"],
];
const FINISHED = ["Sign in", "/login"];
const CASES: [Purpose, string, string, (string | null)[][], (string | null)[][]][] = [
  [
    "reset",
    "Choose a new password",
    "This reset link is incomplete. Request a new one.",
    [["Get a new link", "/forgot-password"]],
    [["Get a new link", "/forgot-password"]],
  ],
  [
    "invite",
    "Accept your invite",
    "This invite link is incomplete. Ask Terrax Media for a new invite.",
    [MAIL],
    [],
  ],
  [
    "registration",
    "Choose your password",
    "This link is incomplete. Open it again from your email, or register again.",
    [...REGISTER_AGAIN, FINISHED],
    [...REGISTER_AGAIN, FINISHED],
  ],
  [
    "driver",
    "Set up your driver account",
    "This link is incomplete. Ask Terrax Media for a new account setup email.",
    [MAIL],
    [FINISHED],
  ],
];

beforeEach(() => setPassword.mockReset());

describe.each(CASES)("the %s link's page", (purpose, title, incomplete, noToken, whenDead) => {
  it("shows only the password fields, and sends nothing until the password is", async () => {
    const { Page, metadata } = await openPage(purpose);
    render(<Page />);
    expect(screen.getByRole("heading", { name: title })).toBeVisible();
    expect(await screen.findByLabelText("New password")).toHaveAttribute(
      "autocomplete",
      "new-password",
    );
    expect(window.location.hash).toBe("");
    expect(metadata.referrer).toBe("no-referrer");
    expect(screen.queryByText("private-one-use-token")).toBeNull();
    expect(setPassword).not.toHaveBeenCalled();
  });

  it("sends the token with both passwords, then leaves only Sign in", async () => {
    const { Page } = await openPage(purpose);
    render(<Page />);
    await submit({ done: "Ready." });
    expect(await screen.findByRole("status")).toHaveTextContent("Ready.");
    expect(links()).toEqual([FINISHED]);
    expect(screen.queryByLabelText("New password")).toBeNull();
    const [sentPurpose, , form] = setPassword.mock.calls[0]! as [string, object, FormData];
    expect(sentPurpose).toBe(purpose);
    expect(Object.fromEntries(form)).toEqual({
      token: "private-one-use-token",
      new_password: "a-new-long-password",
      confirm_password: "a-new-long-password",
    });
  });

  it("puts a dead link's message and next step in place of the form", async () => {
    const { Page } = await openPage(purpose);
    render(<Page />);
    await submit({ linkDead: true, error: "This link has expired or was already used." });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This link has expired or was already used.",
    );
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(screen.queryByRole("button", { name: "Set password" })).toBeNull();
    if (whenDead.length) expect(links()).toEqual(whenDead);
  });

  it("shows no form for a missing, repeated, empty, oversized or query token", async () => {
    for (const address of [
      "",
      "#token=a&token=b",
      "#token=",
      `#token=${"x".repeat(513)}`,
      "?token=query-token",
    ]) {
      const { Page } = await openPage(purpose, address);
      const { unmount } = render(<Page />);
      expect(await screen.findByRole("alert")).toHaveTextContent(incomplete);
      expect(links()).toEqual(noToken);
      expect(screen.queryByLabelText("New password")).toBeNull();
      unmount();
    }
  });
});

it("names Terrax Media with a mail link when only staff can help", async () => {
  const { Page } = await openPage("driver");
  render(<Page />);
  await submit({ linkDead: true, error: "If not, contact Terrax Media." });
  await screen.findByRole("alert");
  expect(links()).toEqual([MAIL, FINISHED]);
});

it("shows a password problem under its field and keeps the form", async () => {
  const { Page } = await openPage("reset");
  render(<Page />);
  await submit({ fieldErrors: { confirmPassword: "The passwords don't match." } });
  expect(await screen.findByRole("alert")).toHaveTextContent("The passwords don't match.");
  expect(screen.getByLabelText("Confirm new password")).toHaveAccessibleDescription(
    "The passwords don't match.",
  );
  expect(screen.getByRole("button", { name: "Set password" })).toBeEnabled();
});

it("starts again when another link is opened in the same tab", async () => {
  const { Page } = await openPage("reset", "#token=old-token");
  render(<Page />);
  await submit({ linkDead: true, error: "This link has expired or was already used." });
  await screen.findByRole("alert");
  await act(async () => {
    window.history.replaceState(null, "", "/reset-password#token=newer-token");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(screen.queryByRole("alert")).toBeNull();
  await submit({ done: "Your password is changed. Sign in with it." });
  expect(await screen.findByRole("status")).toBeVisible();
  expect((setPassword.mock.calls[1]![2] as FormData).get("token")).toBe("newer-token");
});

it("empties the typed passwords, and hides them, when another link is opened", async () => {
  const { Page } = await openPage("reset", "#token=old-token");
  render(<Page />);
  await userEvent.type(await screen.findByLabelText("New password"), "a-new-long-password");
  await userEvent.type(screen.getByLabelText("Confirm new password"), "a-new-long-password");
  await userEvent.click(screen.getAllByRole("button", { name: "Show password" })[0]!);
  await act(async () => {
    window.history.replaceState(null, "", "/reset-password#token=newer-token");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  for (const label of ["New password", "Confirm new password"]) {
    expect(screen.getByLabelText(label)).toHaveValue("");
    expect(screen.getByLabelText(label)).toHaveAttribute("type", "password");
  }
});

it("renders a neutral loading state on the server, never the incomplete-link alert", async () => {
  const { Page } = await openPage("reset");
  const html = renderToString(<Page />);
  expect(html).toContain("Opening your link…");
  expect(html).not.toContain("incomplete");
  expect(html).not.toContain("private-one-use-token");
});

it("hydrates from loading straight to the form without flashing the incomplete alert", async () => {
  const { Page } = await openPage("reset", "");
  const container = document.createElement("div");
  container.innerHTML = renderToString(<Page />);
  document.body.append(container);
  const seen: string[] = [];
  const observer = new MutationObserver(() => seen.push(container.textContent ?? ""));
  observer.observe(container, { childList: true, subtree: true, characterData: true });
  window.history.replaceState(null, "", "/reset-password#token=reset-token");
  await act(async () => {
    hydrateRoot(container, <Page />);
  });
  observer.disconnect();
  expect(window.location.hash).toBe("");
  expect(container.querySelector("input[name=token]")).toHaveValue("reset-token");
  expect(seen.join("\n")).not.toContain("incomplete");
  container.remove();
});
