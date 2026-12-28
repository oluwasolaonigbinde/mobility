jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);

import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { Linking } from "react-native";
import { ApiError } from "@web/lib/api/errors";
import { ChangePasswordScreen } from "../src/screens/ChangePasswordScreen";
import { ForgotPasswordScreen } from "../src/screens/ForgotPasswordScreen";
import { ResetPasswordScreen } from "../src/screens/ResetPasswordScreen";
import { SignInScreen } from "../src/screens/SignInScreen";
import { RESET_COPY } from "../src/session/password-reset";
import { SESSION_COPY } from "../src/session/session";
import {
  SITE,
  actions,
  clipboard,
  engineState,
  publicApi,
  renderScreen,
  resetHooks,
  resetPasswordFlow,
  setEngine,
  setSession,
} from "./helpers/screen-hooks";

let openURL: jest.SpyInstance;
beforeEach(() => {
  resetHooks();
  resetPasswordFlow();
  setSession({ status: "signed_out", driverId: null });
  openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
});
afterEach(() => openURL.mockRestore());

describe("Sign in (web login/page.tsx + login-form.tsx)", () => {
  it("shows the web heading, form and application link", async () => {
    await renderScreen(SignInScreen, "SignIn");
    expect(screen.getByRole("header", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByText("Welcome to Cardvert")).toBeTruthy();
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(screen.getByLabelText("Password")).toBeTruthy();
    expect(screen.getByText("New to Cardvert?")).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: "Apply to drive" }));
    expect(await screen.findByText("route:Apply")).toBeTruthy();
    expect(openURL).not.toHaveBeenCalled();
    expect(screen.queryByText(/demo|synthetic/i)).toBeNull();
  });

  it("opens Forgot password", async () => {
    await renderScreen(SignInScreen, "SignIn");
    await fireEvent.press(screen.getByRole("link", { name: "Forgot password?" }));
    expect(await screen.findByText("route:ForgotPassword")).toBeTruthy();
  });

  it("signs in with the typed email and password", async () => {
    actions.login.mockResolvedValue({ status: "signed_in" });
    await renderScreen(SignInScreen, "SignIn");
    await fireEvent.changeText(screen.getByLabelText("Email"), "ada@example.com");
    await fireEvent.changeText(screen.getByLabelText("Password"), "a-long-password");
    await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
    expect(actions.login).toHaveBeenCalledWith("ada@example.com", "a-long-password");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the typed email again after a failed sign-in and leaves the password empty", async () => {
    actions.login.mockResolvedValue({ status: "failed", error: SESSION_COPY.invalidCredentials });
    await renderScreen(SignInScreen, "SignIn");
    await fireEvent.changeText(screen.getByLabelText("Email"), "person@example.test");
    await fireEvent.changeText(screen.getByLabelText("Password"), "wrong");
    await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SESSION_COPY.invalidCredentials);
    expect(screen.getByLabelText("Email").props.value).toBe("person@example.test");
    expect(screen.getByLabelText("Password").props.value).toBe("");
  });

  it("shows field errors and the pending state", async () => {
    let finish: (value: unknown) => void = () => undefined;
    actions.login.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await renderScreen(SignInScreen, "SignIn");
    await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("button", { name: "Signing in…" }).props.accessibilityState).toMatchObject({ disabled: true });
    await act(async () =>
      finish({ status: "invalid", fieldErrors: { email: SESSION_COPY.emailInvalid, password: SESSION_COPY.passwordMissing } }),
    );
    expect(screen.getByText(SESSION_COPY.emailInvalid)).toBeTruthy();
    expect(screen.getByText(SESSION_COPY.passwordMissing)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("asks before removing another driver's unsent trip, and can back out", async () => {
    actions.login.mockImplementation(async () => {
      setSession({ accountSwitchPending: true });
      return { status: "confirm_removal" };
    });
    actions.cancelAccountSwitch.mockImplementation(async () => setSession({ accountSwitchPending: false }));
    actions.confirmAccountSwitch.mockResolvedValue({ status: "signed_in" });
    await renderScreen(SignInScreen, "SignIn");
    await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText(SESSION_COPY.removeOtherTrip)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Remove it and sign in" }));
    expect(actions.confirmAccountSwitch).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(actions.cancelAccountSwitch).toHaveBeenCalledTimes(1);
    expect(await screen.findByLabelText("Email")).toBeTruthy();
  });

  it.each([
    [{ status: "lapsed", lapseReason: "not_driver" }, SESSION_COPY.driversOnly],
    [{ status: "lapsed", lapseReason: "revoked" }, SESSION_COPY.signedOut],
  ] as const)("says why the driver is signed out: %j", async (session, message) => {
    setSession(session);
    await renderScreen(SignInScreen, "SignIn");
    expect(screen.getByRole("alert")).toHaveTextContent(message);
  });
});

describe("Forgot password (web forgot-password/page.tsx)", () => {
  const generic = RESET_COPY.requestDone;

  it("explains the request and links back to sign in and to the paste screen", async () => {
    await renderScreen(ForgotPasswordScreen, "ForgotPassword");
    expect(screen.getByRole("header", { name: "Reset your password" })).toBeTruthy();
    expect(screen.getByText("Enter your email and we’ll send you a link to choose a new password.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: RESET_COPY.pasteAction }));
    expect(await screen.findByText("route:ResetPassword")).toBeTruthy();
  });

  it("goes back to sign in", async () => {
    await renderScreen(ForgotPasswordScreen, "ForgotPassword");
    await fireEvent.press(screen.getByRole("link", { name: "Back to sign in" }));
    expect(await screen.findByText("route:SignIn")).toBeTruthy();
  });

  it("submits the email and shows only the generic confirmation", async () => {
    publicApi.POST.mockResolvedValue({ data: {} });
    await renderScreen(ForgotPasswordScreen, "ForgotPassword");
    await fireEvent.changeText(screen.getByLabelText("Email"), "Ada@Example.com ");
    await fireEvent.press(screen.getByRole("button", { name: "Email me a link" }));
    expect(await screen.findByRole("status")).toHaveTextContent(generic);
    expect(screen.queryByRole("alert")).toBeNull();
    // Nothing left to send twice.
    expect(screen.queryByRole("button", { name: "Email me a link" })).toBeNull();
    expect(screen.queryByText(/Enter your email/)).toBeNull();
    expect(publicApi.POST).toHaveBeenCalledWith("/api/v1/auth/password-reset/request", {
      body: { email: "ada@example.com" },
    });
    await fireEvent.press(screen.getByRole("button", { name: "Use a different email" }));
    expect(screen.getByLabelText("Email").props.value).toBe("");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("goes on to paste the link once it is sent", async () => {
    publicApi.POST.mockResolvedValue({ data: {} });
    await renderScreen(ForgotPasswordScreen, "ForgotPassword");
    await fireEvent.changeText(screen.getByLabelText("Email"), "ada@example.com");
    await fireEvent.press(screen.getByRole("button", { name: "Email me a link" }));
    await fireEvent.press(await screen.findByRole("button", { name: RESET_COPY.pasteAction }));
    expect(await screen.findByText("route:ResetPassword")).toBeTruthy();
  });

  it("gives a mail link when resets are off", async () => {
    publicApi.POST.mockRejectedValue(new ApiError(503, { code: "EMAIL_NOT_CONFIGURED", message: "off" }));
    await renderScreen(ForgotPasswordScreen, "ForgotPassword");
    await fireEvent.changeText(screen.getByLabelText("Email"), "ada@example.com");
    await fireEvent.press(screen.getByRole("button", { name: "Email me a link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(RESET_COPY.requestNotConfigured);
    await fireEvent.press(screen.getByText("Terrax Media"));
    expect(openURL).toHaveBeenCalledWith("mailto:terraxmediacompany@gmail.com");
  });

  it("shows a validation refusal and keeps the entered email", async () => {
    await renderScreen(ForgotPasswordScreen, "ForgotPassword");
    await fireEvent.changeText(screen.getByLabelText("Email"), "not-an-email");
    await fireEvent.press(screen.getByRole("button", { name: "Email me a link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(RESET_COPY.emailInvalid);
    expect(screen.getByLabelText("Email").props.value).toBe("not-an-email");
    expect(screen.queryByRole("status")).toBeNull();
    expect(publicApi.POST).not.toHaveBeenCalled();
  });

  it("shows the rate-limit message from the server", async () => {
    publicApi.POST.mockRejectedValue(new ApiError(429, { code: "PASSWORD_RESET_RATE_LIMITED", message: "slow down" }));
    await renderScreen(ForgotPasswordScreen, "ForgotPassword");
    await fireEvent.changeText(screen.getByLabelText("Email"), "ada@example.com");
    await fireEvent.press(screen.getByRole("button", { name: "Email me a link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(RESET_COPY.requestRateLimited);
  });
});

describe("Reset password (web reset-password, pasted link)", () => {
  const link = `${SITE}/reset-password#token=reset-token`;

  async function pasteLink(text = link) {
    await renderScreen(ResetPasswordScreen, "ResetPassword");
    await fireEvent.changeText(screen.getByLabelText(RESET_COPY.pasteAction), text);
  }

  it("refuses a link that isn't a Cardvert reset link, without showing the form", async () => {
    for (const [text, message] of [
      ["hello", RESET_COPY.notALink],
      ["https://evil.example/reset-password#token=a", RESET_COPY.wrongSite],
      [`${SITE}/driver-account-setup#token=a`, RESET_COPY.wrongPage],
      [`${SITE}/reset-password#token=`, RESET_COPY.linkIncomplete],
    ] as const) {
      resetPasswordFlow();
      const view = await renderScreen(ResetPasswordScreen, "ResetPassword");
      await fireEvent.changeText(screen.getByLabelText(RESET_COPY.pasteAction), text);
      expect(await screen.findByRole("alert")).toHaveTextContent(message);
      expect(screen.queryByLabelText("New password")).toBeNull();
      await view.unmount();
    }
  });

  it("offers a new link for an incomplete one", async () => {
    await pasteLink(`${SITE}/reset-password#token=`);
    await fireEvent.press(await screen.findByRole("link", { name: "Get a new link" }));
    expect(await screen.findByText("route:ForgotPassword")).toBeTruthy();
  });

  it("submits the token with the new password, forgets the link and offers sign in", async () => {
    clipboard.getString.mockResolvedValue(link);
    publicApi.POST.mockResolvedValue({ data: {} });
    await pasteLink();
    expect(await screen.findByLabelText("New password")).toBeTruthy();
    expect(clipboard.setString).toHaveBeenCalledWith("");
    expect(screen.queryByText(link)).toBeNull();
    await fireEvent.changeText(screen.getByLabelText("New password"), "a-new-long-password");
    await fireEvent.changeText(screen.getByLabelText("Confirm new password"), "a-new-long-password");
    await fireEvent.press(screen.getByRole("button", { name: "Set password" }));
    expect(await screen.findByText(RESET_COPY.resetDone)).toBeTruthy();
    expect(publicApi.POST).toHaveBeenCalledWith("/api/v1/auth/password-reset/complete", {
      body: { token: "reset-token", new_password: "a-new-long-password" },
    });
    expect(screen.queryByRole("button", { name: "Set password" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("route:SignIn")).toBeTruthy();
  });

  it("offers a new link after the server refuses the link", async () => {
    publicApi.POST.mockRejectedValue(new ApiError(400, { code: "PASSWORD_RESET_INVALID", message: "invalid" }));
    await pasteLink();
    await fireEvent.changeText(await screen.findByLabelText("New password"), "a-new-long-password");
    await fireEvent.changeText(screen.getByLabelText("Confirm new password"), "a-new-long-password");
    await fireEvent.press(screen.getByRole("button", { name: "Set password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(RESET_COPY.linkInvalid);
    await fireEvent.press(screen.getByRole("link", { name: "Get a new link" }));
    expect(await screen.findByText("route:ForgotPassword")).toBeTruthy();
  });

  it("keeps password-validation errors editable without suggesting a new link", async () => {
    await pasteLink();
    await fireEvent.changeText(await screen.findByLabelText("New password"), "a-new-long-password");
    await fireEvent.changeText(screen.getByLabelText("Confirm new password"), "different-password");
    await fireEvent.press(screen.getByRole("button", { name: "Set password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(RESET_COPY.passwordsDiffer);
    expect(screen.queryByRole("link", { name: "Get a new link" })).toBeNull();
    expect(screen.getByRole("button", { name: "Set password" }).props.accessibilityState).toMatchObject({ disabled: false });
    expect(publicApi.POST).not.toHaveBeenCalled();
  });
});

describe("Change password (web driver/change-password)", () => {
  beforeEach(() => setSession({ status: "must_change_password", driverId: "driver-1" }));

  it("asks for the driver's own password before a trip and keeps sign out reachable", async () => {
    await renderScreen(ChangePasswordScreen, "ChangePassword");
    expect(screen.getByRole("header", { name: "Change password" })).toBeTruthy();
    expect(screen.getByText("Set your own password before starting a trip.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Back to Profile" })).toBeNull();
  });

  it("also lets a driver change their password voluntarily, with Back to Profile", async () => {
    setSession({ status: "active" });
    await renderScreen(ChangePasswordScreen, "ChangePassword");
    expect(screen.getByText("At least 12 characters")).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: "Back to Profile" }));
    expect(await screen.findByText("route:Portal/Profile")).toBeTruthy();
    expect(openURL).not.toHaveBeenCalled();
  });

  it("says a voluntary change worked and stays, as the website does", async () => {
    setSession({ status: "active" });
    actions.changePassword.mockResolvedValueOnce({ status: "changed" });
    await renderScreen(ChangePasswordScreen, "ChangePassword");
    await fireEvent.press(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Your password is changed.");
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(screen.getByRole("link", { name: "Back to Profile" })).toBeTruthy();
  });

  it("sends the three fields and shows the web's errors", async () => {
    actions.changePassword
      .mockResolvedValueOnce({ status: "invalid", fieldErrors: { currentPassword: SESSION_COPY.currentPasswordWrong } })
      .mockResolvedValueOnce({ status: "failed", error: SESSION_COPY.changeTooManyAttempts })
      .mockResolvedValueOnce({ status: "changed" });
    await renderScreen(ChangePasswordScreen, "ChangePassword");
    await fireEvent.changeText(screen.getByLabelText("Current password"), "old-password");
    await fireEvent.changeText(screen.getByLabelText("New password"), "a-new-long-password");
    await fireEvent.changeText(screen.getByLabelText("Confirm new password"), "a-new-long-password");
    await fireEvent.press(screen.getByRole("button", { name: "Change password" }));
    expect(actions.changePassword).toHaveBeenCalledWith({
      currentPassword: "old-password",
      newPassword: "a-new-long-password",
      confirmPassword: "a-new-long-password",
    });
    expect(await screen.findByText(SESSION_COPY.currentPasswordWrong)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SESSION_COPY.changeTooManyAttempts);
    await fireEvent.press(screen.getByRole("button", { name: "Change password" }));
    await waitFor(() => expect(screen.getByLabelText("Current password").props.value).toBe(""));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the pending label", async () => {
    actions.changePassword.mockReturnValue(new Promise(() => undefined));
    await renderScreen(ChangePasswordScreen, "ChangePassword");
    await fireEvent.press(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByRole("button", { name: "Changing password…" }).props.accessibilityState).toMatchObject({ disabled: true });
  });
});

describe("Sign out (web logout-button.tsx)", () => {
  beforeEach(() => setSession({ status: "must_change_password", driverId: "driver-1" }));

  it("warns that the website signs out too, then signs out", async () => {
    actions.logout.mockResolvedValue({ status: "signed_out", everywhere: true });
    await renderScreen(ChangePasswordScreen, "ChangePassword");
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByText(/also signs you out of the Cardvert website/)).toBeTruthy();
    expect(actions.logout).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    expect(actions.logout).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("can back out of the warning", async () => {
    await renderScreen(ChangePasswordScreen, "ChangePassword");
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/also signs you out/)).toBeNull();
    expect(actions.logout).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: "failed", error: SESSION_COPY.signOutUnconfirmed }, SESSION_COPY.signOutUnconfirmed],
    [{ status: "blocked", reason: "unsent", error: SESSION_COPY.signOutWithUnsent }, SESSION_COPY.signOutWithUnsent],
  ] as const)("shows the refusal %j", async (result, message) => {
    actions.logout.mockResolvedValue(result);
    await renderScreen(ChangePasswordScreen, "ChangePassword");
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });

  it("refuses at once while a trip is open on this phone", async () => {
    setEngine(engineState({ trip: { id: "trip-1" } }));
    await renderScreen(ChangePasswordScreen, "ChangePassword");
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByRole("alert")).toHaveTextContent(SESSION_COPY.signOutDuringTrip);
    expect(actions.logout).not.toHaveBeenCalled();
  });
});
