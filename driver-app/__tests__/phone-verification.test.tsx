jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);

import { useNavigation } from "@react-navigation/native";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { useState } from "react";
import { AppState, ScrollView, type AppStateStatus } from "react-native";
import { ApiError } from "@web/lib/api/errors";
import { PhoneVerification } from "../src/screens/profile/PhoneVerification";
import { api, renderScreen, resetHooks } from "./helpers/screen-hooks";

/**
 * The website's `profile/phone-verification.test.tsx`, scenario by scenario, on the
 * app's screen. The phone going to the background stands in for the browser tab
 * being hidden, and leaving Profile hides the code too.
 */

const code = "485921";
const challenge = {
  id: "challenge",
  code,
  status: "pending",
  attempt_count: 0,
  max_attempts: 5,
  phone_version_id: "version",
  verified_at: null,
  expires_at: new Date(Date.now() + 600000).toISOString(),
  terrax_number: "+447700900999",
};
const contact = {
  verification_available: true,
  phone: { verified: false, masked_phone: "+44••••0101" },
  challenge: { id: "challenge", status: "pending" },
};

/** The contact read and the code request; each overridable, an Error is thrown. */
let read: () => unknown;
let issue: () => unknown;
beforeEach(() => {
  resetHooks();
  read = () => contact;
  issue = () => challenge;
  api.GET.mockImplementation(async () => {
    const value = await read();
    if (value instanceof Error) throw value;
    return { data: value };
  });
  api.POST.mockImplementation(async () => {
    const value = await issue();
    if (value instanceof Error) throw value;
    return { data: value };
  });
  api.PUT.mockResolvedValue({ data: { id: "version" } });
  onChanged.mockClear();
  changes.length = 0;
});

// The phone going to the background: every AppState listener the screen adds.
const changes: ((state: AppStateStatus) => void)[] = [];
jest.spyOn(AppState, "addEventListener").mockImplementation((_type, handler) => {
  changes.push(handler as (state: AppStateStatus) => void);
  return { remove: jest.fn() };
});

const onChanged = jest.fn();
let setSaved: (phone: string) => void = () => undefined;
let navigate: (to: "PhoneCheck" | "back") => void = () => undefined;
function Host({ initial }: { initial: string }) {
  const [savedPhone, setPhone] = useState(initial);
  const navigation = useNavigation();
  setSaved = setPhone;
  navigate = (to) => (to === "back" ? navigation.goBack() : navigation.navigate(to));
  return (
    <ScrollView>
      <PhoneVerification savedPhone={savedPhone} onChanged={onChanged} />
    </ScrollView>
  );
}
const open = (initial = "+447700900101") => renderScreen(() => <Host initial={initial} />);
const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));

it.each(["verified", "replaced", "expired"])(
  "does not redisplay delayed issuance after authoritative %s status",
  async (status) => {
    let release!: (value: unknown) => void;
    await open();
    expect(await screen.findByRole("button", { name: "Verify my phone" })).toBeTruthy();
    issue = () => new Promise((resolve) => (release = resolve));
    read = () => ({
      ...contact,
      phone: { ...contact.phone, verified: status === "verified" },
      challenge: { id: status === "replaced" ? "new" : "challenge", status: status === "expired" ? "expired" : "pending" },
    });
    await press("Verify my phone");
    await press("Check verification status");
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    await act(async () => release(challenge));
    expect(screen.queryByText(code)).toBeNull();
  },
);

it("hides issuance without configured authority and shows loading safely", async () => {
  let answer!: (value: unknown) => void;
  read = () => new Promise((resolve) => (answer = resolve));
  await open();
  expect(screen.getByText("Checking phone status…")).toBeTruthy();
  await act(async () => answer({ ...contact, verification_available: false }));
  expect(await screen.findByText("Not verified")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Verify my phone" })).toBeNull();
  expect(screen.queryByText(code)).toBeNull();
  expect(api.GET).toHaveBeenCalledWith("/api/v1/driver/contact");
});

it("shows driver-only instructions, recovers same live code, hides on phone change and records verified refresh", async () => {
  await open();
  await fireEvent.press(await screen.findByRole("button", { name: "Verify my phone" }));
  expect(await screen.findByText(code)).toBeTruthy();
  expect(api.POST).toHaveBeenCalledWith("/api/v1/driver/contact/phone-verification");
  expect(screen.getByText(/Send this code by WhatsApp or SMS/)).toBeTruthy();
  expect(screen.getByText("+447700900999")).toBeTruthy();
  expect(screen.getByText(/Nigeria time \(WAT\)\. Terrax Media will record your message/)).toBeTruthy();
  await press("Hide code");
  expect(screen.queryByText(code)).toBeNull();
  await press("Verify my phone");
  expect(await screen.findByText(code)).toBeTruthy();
  await act(async () => setSaved("+447700900102"));
  expect(screen.queryByText(code)).toBeNull();
  read = () => ({ ...contact, phone: { verified: true } });
  await fireEvent.press(await screen.findByRole("button", { name: "Check verification status" }));
  expect(await screen.findByText("Verified")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Check verification status" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Verify my phone" })).toBeNull();
  expect(onChanged).toHaveBeenCalled();
});

it("clears expired code and explains exhausted challenges", async () => {
  read = () => ({ ...contact, challenge: { status: "exhausted" } });
  issue = () => ({ ...challenge, expires_at: new Date(Date.now() - 100).toISOString() });
  await open();
  expect(await screen.findByText(/previous code can no longer be used/)).toBeTruthy();
  await press("Verify my phone");
  await waitFor(() => expect(screen.queryByText(code)).toBeNull());
  expect(screen.getByText("Your previous code can no longer be used. Request another code.")).toBeTruthy();
});

it("saves a changed phone, clears code and reports failed issuance without secret state", async () => {
  await open();
  await fireEvent.press(await screen.findByRole("button", { name: "Verify my phone" }));
  expect(await screen.findByText(code)).toBeTruthy();
  // The number shows as text until the driver wants to change it.
  expect(screen.queryByLabelText("Your phone number, including country code")).toBeNull();
  await press("Change phone number");
  expect(screen.queryByRole("button", { name: "Verify my phone" })).toBeNull();
  await fireEvent.changeText(screen.getByLabelText("Your phone number, including country code"), "+447700900102");
  await press("Save phone number");
  await waitFor(() =>
    expect(api.PUT).toHaveBeenCalledWith("/api/v1/driver/contact/phone", { body: { phone: "+447700900102" } }),
  );
  await waitFor(() => expect(screen.queryByText(code)).toBeNull());
  expect(onChanged).toHaveBeenCalled();
  issue = () => new ApiError(503, { code: "PROVIDER_UNAVAILABLE", message: "Verification unavailable" });
  await press("Verify my phone");
  expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
  expect(screen.queryByText(code)).toBeNull();
});

it("clears code on backgrounding and handles initial load failure", async () => {
  const view = await open();
  await fireEvent.press(await screen.findByRole("button", { name: "Verify my phone" }));
  expect(await screen.findByText(code)).toBeTruthy();
  await act(async () => changes.forEach((change) => change("background")));
  expect(screen.queryByText(code)).toBeNull();
  await view.unmount();
  read = () => new Error("offline");
  await open("");
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your phone status. Refresh to try again.");
  expect(screen.queryByRole("button", { name: "Verify my phone" })).toBeNull();
});

it("replaces terminal status after requesting a fresh code without retaining a stale expiry hint", async () => {
  read = () => ({ ...contact, challenge: { id: "old", status: "expired" } });
  await open();
  expect(await screen.findByText(/previous code can no longer be used/)).toBeTruthy();
  await press("Verify my phone");
  expect(await screen.findByText(code)).toBeTruthy();
  expect(screen.queryByText(/previous code can no longer be used/)).toBeNull();
  await press("Hide code");
  expect(screen.queryByText(code)).toBeNull();
  expect(screen.queryByText(/previous code can no longer be used/)).toBeNull();
});

it("recognizes a saved number established by first issuance even after hiding the code", async () => {
  read = () => ({ ...contact, phone: null, challenge: null });
  await open();
  expect(await screen.findByText("Not verified")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Check verification status" })).toBeNull();
  await press("Verify my phone");
  expect(await screen.findByText(code)).toBeTruthy();
  await press("Hide code");
  expect(screen.getByText("Not verified")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Check verification status" })).toBeTruthy();
  expect(screen.queryByText(code)).toBeNull();
});

it("hides the code when the driver leaves Profile", async () => {
  await open();
  await fireEvent.press(await screen.findByRole("button", { name: "Verify my phone" }));
  expect(await screen.findByText(code)).toBeTruthy();
  await act(async () => navigate("PhoneCheck"));
  await act(async () => navigate("back"));
  expect(await screen.findByRole("button", { name: "Verify my phone" })).toBeTruthy();
  expect(screen.queryByText(code)).toBeNull();
});

it("asks for a number first when none is saved", async () => {
  read = () => ({ ...contact, phone: null, challenge: null });
  await open("");
  expect(await screen.findByText("Save your number before verifying it.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Verify my phone" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
});

it("goes back to the saved number when a change is cancelled", async () => {
  await open();
  await press("Change phone number");
  await fireEvent.changeText(screen.getByLabelText("Your phone number, including country code"), "+44");
  await press("Cancel");
  expect(screen.getByText("+447700900101")).toBeTruthy();
  await press("Change phone number");
  expect(screen.getByLabelText("Your phone number, including country code").props.value).toBe("+447700900101");
});

it("shows the website's message when a save is refused, and Please wait… while it runs", async () => {
  api.PUT.mockRejectedValueOnce(new ApiError(422, { code: "VALIDATION_ERROR", message: "bad" }));
  await open();
  await press("Change phone number");
  await press("Save phone number");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Some details aren't right. Check what you typed, then send again.",
  );
  api.PUT.mockReturnValueOnce(new Promise(() => undefined));
  await press("Save phone number");
  expect(screen.getByRole("button", { name: "Saving…" }).props.accessibilityState).toMatchObject({ disabled: true });
});

it("says when the status check fails", async () => {
  await open();
  expect(await screen.findByRole("button", { name: "Check verification status" })).toBeTruthy();
  read = () => new Error("offline");
  await press("Check verification status");
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't check your phone status. Try again.");
});
