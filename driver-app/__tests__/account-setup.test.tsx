jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);

import { act, fireEvent, screen } from "@testing-library/react-native";
import { Linking } from "react-native";
import { ApiError } from "@web/lib/api/errors";
import { setLogSink } from "../src/log/logger";
import { AccountSetupScreen } from "../src/screens/AccountSetupScreen";
import {
  SETUP_COPY,
  completeAccountSetup,
  handOverAccountSetupLink,
  takeAccountSetupLink,
} from "../src/session/account-setup";
import { SITE, clipboard, publicApi, renderScreen, resetHooks, setSession } from "./helpers/screen-hooks";

/**
 * The website's `app/driver-account-setup` tests (page, form, actions), scenario
 * by scenario, on the app's screen. The website reads the link from the address bar;
 * the app takes it from "Paste the link from your email" or an App Link's hand-over.
 */

const SETUP = "/api/v1/auth/driver-account-setup/complete";
const TOKEN = "private-one-use-token";
const link = `${SITE}/driver-account-setup#token=${TOKEN}`;

const logged: string[] = [];
beforeEach(() => {
  resetHooks();
  setSession({ status: "signed_out", driverId: null });
  takeAccountSetupLink();
  logged.length = 0;
  setLogSink((_level, event, fields) => logged.push(JSON.stringify({ event, fields })));
});
afterAll(() => setLogSink(null));

const open = () => renderScreen(AccountSetupScreen, "AccountSetup");
async function pasteLink(text = link) {
  clipboard.getString.mockResolvedValue(text);
  await open();
  await fireEvent.changeText(screen.getByLabelText(SETUP_COPY.pasteAction), text);
}
async function setPassword(password = "replacement-password", confirm = password) {
  await fireEvent.changeText(await screen.findByLabelText("New password"), password);
  await fireEvent.changeText(screen.getByLabelText("Confirm new password"), confirm);
  await fireEvent.press(screen.getByRole("button", { name: "Set password" }));
}

describe("completeAccountSetup (web actions.ts)", () => {
  it("sets the password through the one-use setup authority without creating a session", async () => {
    publicApi.POST.mockResolvedValue({ data: { message: "private service detail" } });
    await expect(
      completeAccountSetup(publicApi as never, {
        token: "one-use-setup-token",
        newPassword: "replacement-password",
        confirmPassword: "replacement-password",
      }),
    ).resolves.toEqual({ done: "Your account is ready. Sign in with your new password." });
    expect(publicApi.POST).toHaveBeenCalledWith(SETUP, {
      body: { token: "one-use-setup-token", new_password: "replacement-password" },
    });
  });

  it("keeps expired, rejected, superseded, and replayed setup actions indistinguishable", async () => {
    publicApi.POST.mockRejectedValue(
      new ApiError(400, {
        code: "DRIVER_ACCOUNT_SETUP_INVALID",
        message: "application 42 was rejected and token row 7 was replayed",
      }),
    );
    const result = await completeAccountSetup(publicApi as never, {
      token: "t",
      newPassword: "replacement-password",
      confirmPassword: "replacement-password",
    });
    expect(result).toEqual({ linkSpent: true, error: SETUP_COPY.linkInvalid });
    expect(JSON.stringify(result)).not.toContain("application 42");
  });

  it("rejects mismatched or short passwords without spending the setup authority", async () => {
    for (const [newPassword, confirmPassword, fieldErrors] of [
      ["replacement-password", "different-password", { confirmPassword: "The passwords don't match." }],
      ["short", "short", { newPassword: "Use at least 12 characters." }],
    ] as const)
      await expect(
        completeAccountSetup(publicApi as never, { token: "t", newPassword, confirmPassword }),
      ).resolves.toEqual({ fieldErrors });
    expect(publicApi.POST).not.toHaveBeenCalled();
  });

  it("maps the server's refusals to the website's wording", async () => {
    const input = { token: "t", newPassword: "replacement-password", confirmPassword: "replacement-password" };
    publicApi.POST.mockRejectedValue(new ApiError(400, { code: "PASSWORD_TOO_SHORT", message: "x" }));
    await expect(completeAccountSetup(publicApi as never, input)).resolves.toEqual({
      fieldErrors: { newPassword: "Use at least 12 characters." },
    });
    publicApi.POST.mockRejectedValue(new TypeError("Network request failed"));
    await expect(completeAccountSetup(publicApi as never, input)).resolves.toEqual({
      error: "We couldn't set your password. Try again.",
    });
  });
});

describe("Account setup screen (web password-link-page.tsx)", () => {
  it("shows the website's heading and asks for the link from the email", async () => {
    await open();
    expect(screen.getByRole("header", { name: "Set up your driver account" })).toBeTruthy();
    expect(screen.getByLabelText(SETUP_COPY.pasteAction)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Set password" })).toBeNull();
  });

  it("refuses a link that isn't a Cardvert set-up link, without showing the form", async () => {
    for (const [text, message] of [
      ["hello", SETUP_COPY.notALink],
      [`https://evil.example/driver-account-setup#token=${TOKEN}`, SETUP_COPY.wrongSite],
      [`http://cardvert.example/driver-account-setup#token=${TOKEN}`, SETUP_COPY.wrongSite],
      [`${SITE}/reset-password#token=${TOKEN}`, SETUP_COPY.wrongPage],
      [`${SITE}/apply#application_access_token=${TOKEN}`, SETUP_COPY.wrongPage],
      [`${SITE}/driver-account-setup?token=${TOKEN}`, SETUP_COPY.wrongPage],
    ] as const) {
      const view = await open();
      await fireEvent.changeText(screen.getByLabelText(SETUP_COPY.pasteAction), text);
      expect(await screen.findByRole("alert")).toHaveTextContent(message);
      expect(screen.queryByLabelText("New password")).toBeNull();
      expect(publicApi.POST).not.toHaveBeenCalled();
      await view.unmount();
    }
  });

  it("fails closed when the setup authority is missing, with a mail link to Terrax Media", async () => {
    await pasteLink(`${SITE}/driver-account-setup#token=`);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This link is incomplete. Ask Terrax Media for a new account setup email.",
    );
    expect(screen.queryByRole("button", { name: "Set password" })).toBeNull();
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    await fireEvent.press(screen.getByText("Terrax Media"));
    expect(openURL).toHaveBeenCalledWith("mailto:terraxmediacompany@gmail.com");
    openURL.mockRestore();
  });

  it("sets the password with the pasted link's token, forgets the link and offers sign in", async () => {
    publicApi.POST.mockResolvedValue({ data: { message: "private service detail" } });
    await pasteLink();
    expect(await screen.findByText(SETUP_COPY.linkAccepted)).toBeTruthy();
    // The clipboard held the link: it is cleared, and the field no longer shows it.
    expect(clipboard.setString).toHaveBeenCalledWith("");
    expect(screen.queryByDisplayValue(link)).toBeNull();
    expect(screen.queryByText(TOKEN, { exact: false })).toBeNull();
    expect(screen.getByLabelText("New password").props.autoComplete).toBe("new-password");
    await setPassword();
    expect(await screen.findByText("Your account is ready. Sign in with your new password.")).toBeTruthy();
    expect(publicApi.POST).toHaveBeenCalledWith(SETUP, {
      body: { token: TOKEN, new_password: "replacement-password" },
    });
    expect(screen.queryByRole("button", { name: "Set password" })).toBeNull();
    expect(screen.queryByText("private service detail")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("route:SignIn")).toBeTruthy();
    expect(logged.join("\n")).not.toContain(TOKEN);
  });

  it("shows the pending state while the password is set", async () => {
    let finish: (value: unknown) => void = () => undefined;
    publicApi.POST.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await pasteLink();
    await setPassword();
    expect(screen.getByRole("button", { name: "Saving…" }).props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await act(async () => finish({ data: {} }));
    expect(await screen.findByText("Your account is ready. Sign in with your new password.")).toBeTruthy();
  });

  it("keeps password errors editable without spending the link", async () => {
    await pasteLink();
    await setPassword("replacement-password", "different-password");
    expect(await screen.findByRole("alert")).toHaveTextContent("The passwords don't match.");
    expect(screen.getByRole("button", { name: "Set password" })).toBeTruthy();
    expect(publicApi.POST).not.toHaveBeenCalled();
  });

  it("forgets a spent link and asks for a new one to be pasted", async () => {
    publicApi.POST.mockRejectedValue(new ApiError(400, { code: "DRIVER_ACCOUNT_SETUP_INVALID", message: "x" }));
    await pasteLink();
    await setPassword();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This link has expired or was already used. If you've set your password, sign in. If not, contact Terrax Media.",
    );
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(screen.getByLabelText(SETUP_COPY.pasteAction)).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: "Sign in" }));
    expect(await screen.findByText("route:SignIn")).toBeTruthy();
  });

  it("keeps the form after a temporary failure so the driver can try again", async () => {
    publicApi.POST.mockRejectedValueOnce(new TypeError("Network request failed")).mockResolvedValueOnce({ data: {} });
    await pasteLink();
    await setPassword();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't set your password. Try again.",
    );
    await fireEvent.press(screen.getByRole("button", { name: "Set password" }));
    expect(await screen.findByText("Your account is ready. Sign in with your new password.")).toBeTruthy();
    expect(publicApi.POST).toHaveBeenLastCalledWith(SETUP, {
      body: { token: TOKEN, new_password: "replacement-password" },
    });
  });

  it("takes a link handed over by an App Link, on opening or while open", async () => {
    handOverAccountSetupLink("app-link-token");
    publicApi.POST.mockResolvedValue({ data: {} });
    await open();
    expect(await screen.findByLabelText("New password")).toBeTruthy();
    // Taken once: nothing is left behind for another screen.
    expect(takeAccountSetupLink()).toBeNull();
    await act(async () => handOverAccountSetupLink(null));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This link is incomplete. Ask Terrax Media for a new account setup email.",
    );
    await act(async () => handOverAccountSetupLink("newer-token"));
    await setPassword();
    expect(publicApi.POST).toHaveBeenCalledWith(SETUP, {
      body: { token: "newer-token", new_password: "replacement-password" },
    });
  });

  it("forgets the link when the screen closes", async () => {
    const view = await open();
    await fireEvent.changeText(screen.getByLabelText(SETUP_COPY.pasteAction), link);
    await screen.findByLabelText("New password");
    await view.unmount();
    await open();
    expect(screen.getByLabelText(SETUP_COPY.pasteAction)).toBeTruthy();
    expect(screen.queryByLabelText("New password")).toBeNull();
  });
});
