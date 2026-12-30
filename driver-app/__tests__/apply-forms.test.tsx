jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);
jest.mock("../src/platform/files", () => ({
  ...jest.requireActual("../src/platform/files"),
  pickDocument: jest.fn(),
  photoFileBody: jest.fn((uri: string) => ({ uri })),
  sha256File: jest.fn(async () => "ab".repeat(32)),
  storageFetch: jest.fn(async () => ({ ok: true })),
}));
jest.mock("../src/platform/expo", () => {
  let n = 0;
  return { expoRandom: { randomUUID: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}` } };
});
jest.mock("../src/profile/document-upload", () => ({
  ...jest.requireActual("../src/profile/document-upload"),
  uploadOnboardingDocument: jest.fn(),
}));

import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { useState, type ReactElement } from "react";
import { ScrollView, Text, TextInput } from "react-native";
import { ApiError } from "@web/lib/api/errors";
import type { DetailsToSend } from "@web/lib/apply/continuation";
import { FullAgreement } from "../src/components/driver/DriverAgreement";
import { purgeTempFiles, setTempFileSystem, trackTempFile } from "../src/jobs/temp-files";
import { setLogSink } from "../src/log/logger";
import { pickDocument, storageFetch } from "../src/platform/files";
import { uploadOnboardingDocument, type PickedDocument } from "../src/profile/document-upload";
import { ApplicationBankDetails, type BankDetails } from "../src/screens/apply/ApplicationBankDetails";
import { DriverApplicationForms, NewLinkForm } from "../src/screens/apply/ApplicationForms";
import { PersonPayeeForm } from "../src/screens/apply/PersonPayeeForm";
import { CarChooser, VehicleForm } from "../src/screens/apply/VehicleForm";
import { Screen } from "../src/screens/Screen";
import { publicApi, renderScreen, resetHooks, setSession } from "./helpers/screen-hooks";

/**
 * The website's apply form tests, scenario by scenario, on the app's screens:
 * `actions.test.ts` and `application-forms.test.tsx` (contact details and "Email me a
 * link"), `car-chooser.test.tsx`, `person-payee-form.test.tsx`,
 * `components/driver/application-bank-details.test.tsx`, `upload-retry.test.tsx` and
 * `agreement/[version]/page.test.tsx`. Then the app's own rules: the public client
 * only, NIN, bank details and the token never logged and cleared after a send, and
 * temporary files deleted.
 */

/** Stands in for the application journey: the form goes once it has been sent. */
function UntilSent({ form }: { form: (onSent: () => void) => ReactElement }) {
  const [sent, setSent] = useState(false);
  return sent ? <Text role="status">Sent</Text> : form(() => setSent(true));
}

const upload = uploadOnboardingDocument as jest.Mock;
const pick = pickDocument as jest.Mock;
const actualUpload = jest.requireActual<typeof import("../src/profile/document-upload")>(
  "../src/profile/document-upload",
).uploadOnboardingDocument;
const files = { deleteFile: jest.fn(), emptyFolder: jest.fn() };
const logged: string[] = [];
const banks = [
  { code: "999992", name: "OPay" },
  { code: "50515", name: "Moniepoint" },
  { code: "058", name: "GTBank" },
  { code: "035", name: "Wema Bank" },
];
beforeEach(() => {
  resetHooks();
  setSession({ status: "signed_out", driverId: null });
  publicApi.GET.mockImplementation(async (path: string) => {
    if (path === "/api/v1/auth/driver-onboarding/banks") return { data: banks };
    throw new Error(`Unexpected GET ${path}`);
  });
  upload.mockReset();
  pick.mockReset();
  (storageFetch as jest.Mock).mockClear();
  setTempFileSystem(files);
  purgeTempFiles();
  files.deleteFile.mockClear();
  logged.length = 0;
  setLogSink((_level, event, fields) => logged.push(JSON.stringify({ event, fields })));
});
afterAll(() => {
  setTempFileSystem(null);
  setLogSink(null);
});

let picks = 0;
function phoneFile(overrides: Partial<PickedDocument> = {}): PickedDocument {
  picks += 1;
  const document = {
    uri: `content://documents/${picks}`,
    name: `same-${picks}.png`,
    type: "image/png",
    size: 2048,
    temporary: false,
    ...overrides,
  };
  if (document.temporary) trackTempFile(document.uri, "photos");
  return document;
}
async function choose(label: string, document = phoneFile(), source: "Choose file" | "Take photo" = "Choose file") {
  pick.mockResolvedValueOnce({ document });
  await fireEvent.press(screen.getByRole("button", { name: `${source}: ${label}` }));
  return document;
}
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};
const show = (element: React.ReactElement) => renderScreen(() => <ScrollView>{element}</ScrollView>);

const step1 = <DriverApplicationForms paste={(sent) => <Text>{sent ? "Paste it" : "Paste a link"}</Text>} />;

/** The form in its real page, whose parts all start 2000 down: where the page went, and the fields given the cursor. */
async function showPage(element: ReactElement) {
  const page = ScrollView.prototype as unknown as Record<"getInnerViewRef" | "measureLayout" | "scrollTo", jest.Mock>;
  const focus = (TextInput.prototype as unknown as { focus: jest.Mock }).focus;
  page.getInnerViewRef.mockReturnValue({});
  page.measureLayout.mockImplementation((_page: unknown, done: (x: number, y: number) => void) => done(0, 2000));
  page.scrollTo.mockClear();
  focus.mockClear();
  await renderScreen(() => <Screen variant="standalone">{element}</Screen>);
  return {
    scrolls: () => page.scrollTo.mock.calls.length,
    focused: () => focus.mock.contexts.map((field) => (field as { props: { accessibilityLabel: string } }).props.accessibilityLabel),
  };
}

describe("Your contact details (website actions.ts, application-forms.tsx)", () => {
  async function fill(values: Record<string, string>) {
    for (const [label, value] of Object.entries(values)) await fireEvent.changeText(screen.getByLabelText(label), value);
  }
  const tick = (area: string) => fireEvent.press(screen.getByLabelText(area));

  it("submits allowlisted fields without showing the private application reference", async () => {
    publicApi.POST.mockResolvedValue({
      data: { status: "pending", message: "Application received for review.", application_reference: "reference-secret" },
    });
    await show(step1);
    await fill({
      Email: " Driver@Example.com ",
      "Full name": " Driver Name ",
      "Phone (optional)": "+2348000000000",
    });
    for (const area of ["Wuse II", "Jabi", "Kubwa", "Kubwa"]) await tick(area);
    await fireEvent.press(screen.getByRole("button", { name: "Send application" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Thanks. We've got your application. Check driver@example.com for the link to the next step.",
    );
    // Only what to do next is left, and the emailed link can be pasted right there.
    expect(screen.getByRole("header", { name: "Check your email" })).toBeTruthy();
    expect(screen.queryByLabelText("Full name")).toBeNull();
    expect(screen.getByText("Paste it")).toBeTruthy();
    expect(publicApi.POST).toHaveBeenCalledWith("/api/v1/auth/register-driver", {
      body: {
        email: "driver@example.com",
        full_name: "Driver Name",
        phone: "+2348000000000",
        usual_areas: ["wuse_ii", "jabi"],
        country_code: "NG",
      },
    });
    expect(screen.queryByText(/reference-secret/)).toBeNull();
  });

  it("gives someone with no email, or the wrong one, a way on", async () => {
    publicApi.POST.mockResolvedValue({ data: { status: "pending" } });
    await show(step1);
    await fill({ Email: "driver@exmaple.com", "Full name": "Driver Name" });
    await tick("Jabi");
    await fireEvent.press(screen.getByRole("button", { name: "Send application" }));
    expect(await screen.findByText(/Look in your spam folder/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "get a new link" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Use a different email" }));
    // Only the address is asked for again.
    expect(screen.getByLabelText("Email")).toHaveDisplayValue("");
    expect(screen.getByLabelText("Full name")).toHaveDisplayValue("Driver Name");
    expect(screen.getByLabelText("Jabi")).toBeChecked();
  });

  it("goes to the first field with something wrong", async () => {
    const page = await showPage(step1);
    const send = () => fireEvent.press(screen.getByRole("button", { name: "Send application" }));
    await fill({ "Full name": "Ada Driver", Email: "ada@" });
    await send();
    await waitFor(() => expect(page.focused()).toEqual(["Email"]));
    expect(page.scrolls()).toBe(1);
    // The areas have no field to type in: the page goes to them.
    await fill({ Email: "ada@example.com" });
    await send();
    await waitFor(() => expect(page.scrolls()).toBe(2));
    expect(page.focused()).toEqual(["Email"]);
  });

  it("keeps refused responses generic and the typed details on the form", async () => {
    publicApi.POST.mockRejectedValue(new ApiError(429, { code: "RATE_LIMITED", message: "hidden" }));
    await show(step1);
    await fill({ Email: "driver@example.com", "Full name": "Driver Name" });
    await tick("Jabi");
    await fireEvent.press(screen.getByRole("button", { name: "Send application" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't send your application right now. Try again later.",
    );
    expect(screen.queryByText("hidden")).toBeNull();
    expect(screen.getByLabelText("Email")).toHaveDisplayValue("driver@example.com");
    expect(screen.getByLabelText("Jabi")).toBeChecked();
  });

  it("shows the typed contact details again after a validation error, without calling the API", async () => {
    await show(step1);
    await fill({
      "Full name": "Ada Driver",
      Email: "ada@",
      "Phone (optional)": "+2348000000000",
    });
    await tick("Garki II");
    await fireEvent.press(screen.getByRole("button", { name: "Send application" }));
    expect(await screen.findByText("Enter a valid email address.")).toBeTruthy();
    expect(screen.getByLabelText("Full name")).toHaveDisplayValue("Ada Driver");
    expect(screen.getByLabelText("Email")).toHaveDisplayValue("ada@");
    expect(screen.getByLabelText("Phone (optional)")).toHaveDisplayValue("+2348000000000");
    expect(screen.getByLabelText("Garki II")).toBeChecked();
    expect(screen.getByLabelText("Garki")).not.toBeChecked();
    expect(publicApi.POST).not.toHaveBeenCalled();
  });

  it("clears each message once its field changes", async () => {
    await show(step1);
    await fill({ "Full name": "Ada Driver", Email: "ada@" });
    await fireEvent.press(screen.getByRole("button", { name: "Send application" }));
    expect(await screen.findByText("Enter a valid email address.")).toBeTruthy();
    await fill({ Email: "ada@example.com" });
    expect(screen.queryByText("Enter a valid email address.")).toBeNull();
    expect(screen.getByText("Choose at least one area you usually drive in.")).toBeTruthy();
    await tick("Jabi");
    expect(screen.queryByText("Choose at least one area you usually drive in.")).toBeNull();
  });

  it("refuses an application with no area ticked before calling the API", async () => {
    await show(step1);
    await fill({ Email: "driver@example.com", "Full name": "Driver Name" });
    await fireEvent.press(screen.getByRole("button", { name: "Send application" }));
    expect(await screen.findByText("Choose at least one area you usually drive in.")).toBeTruthy();
    expect(publicApi.POST).not.toHaveBeenCalled();
  });

  it("says so when the phone can't reach Cardvert", async () => {
    publicApi.POST.mockRejectedValue(new TypeError("Network request failed"));
    await show(step1);
    await fill({ Email: "driver@example.com", "Full name": "Driver Name" });
    await tick("Jabi");
    await fireEvent.press(screen.getByRole("button", { name: "Send application" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't connect. Check your internet connection and try again.",
    );
  });

  it("says where else to go under the form", async () => {
    await show(step1);
    expect(screen.getByRole("header", { name: "Apply to drive" })).toBeTruthy();
    expect(screen.getByText("Your car must be 2010 or newer.")).toBeTruthy();
    expect(screen.getByLabelText("Application steps: step 1 of 3")).toBeTruthy();
    expect(screen.getByText("Contact details")).toBeTruthy();
    // On a phone only the current step shows its name; the others are read out.
    expect(screen.queryByText("ID and bank details")).toBeNull();
    expect(screen.getByLabelText("ID and bank details")).toBeTruthy();
    expect(screen.getByLabelText("Your car")).toBeTruthy();
    // Top to bottom: the form, the field for the emailed link, then the ways elsewhere.
    expect(
      screen.getAllByText(/^(Send application|Paste a link|Sign in|Get a new link)$/).map((text) => text.props.children),
    ).toEqual(["Send application", "Paste a link", "Sign in", "Get a new link"]);
    await fireEvent.press(screen.getByRole("link", { name: "Sign in" }));
    expect(await screen.findByText("route:SignIn")).toBeTruthy();
  });

  it("says a phone number the server refuses under the phone", async () => {
    publicApi.POST.mockRejectedValue(new ApiError(422, { code: "INVALID_PHONE_NUMBER", message: "raw" }));
    await show(step1);
    await fill({ Email: "driver@example.com", "Full name": "Driver Name", "Phone (optional)": "080" });
    await tick("Jabi");
    await fireEvent.press(screen.getByRole("button", { name: "Send application" }));
    expect(
      await screen.findByText("Enter your number with the country code, for example +234 803 456 7890."),
    ).toBeTruthy();
    expect(screen.queryByText(/We couldn't send your application/)).toBeNull();
    expect(screen.getByLabelText("Phone (optional)")).toHaveDisplayValue("080");
  });
});

describe("Email me a link (website requestDriverOnboardingAccessAction, NewLinkForm)", () => {
  it("requests renewed onboarding access without confirming an application exists", async () => {
    publicApi.POST.mockResolvedValue({ data: { message: "private provider detail" } });
    await show(<NewLinkForm />);
    await fireEvent.changeText(screen.getByLabelText("Email you applied with"), " Driver@Example.com ");
    await fireEvent.press(screen.getByRole("button", { name: "Email me a link" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "If your application is still open, we've emailed you a link to continue.",
    );
    expect(publicApi.POST).toHaveBeenCalledWith("/api/v1/auth/driver-onboarding-access/request", {
      body: { email: "driver@example.com" },
    });
    expect(screen.queryByText(/provider/)).toBeNull();
    // The form is gone, so nobody sends twice; another address starts it again.
    expect(screen.queryByLabelText("Email you applied with")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Use a different email" }));
    expect(screen.getByLabelText("Email you applied with")).toHaveDisplayValue("");
  });

  it("does not expose renewal rate-limit, recipient, or provider details", async () => {
    publicApi.POST.mockRejectedValue(
      new ApiError(429, { code: "DRIVER_ONBOARDING_ACCESS_RATE_LIMITED", message: "recipient mailbox and provider detail" }),
    );
    await show(<NewLinkForm />);
    await fireEvent.changeText(screen.getByLabelText("Email you applied with"), "driver@example.com");
    await fireEvent.press(screen.getByRole("button", { name: "Email me a link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't send a new link right now. Try again in a few minutes.",
    );
    expect(screen.queryByText(/mailbox|provider/)).toBeNull();
  });

  it("refuses an invalid email before calling the API", async () => {
    await show(<NewLinkForm />);
    await fireEvent.changeText(screen.getByLabelText("Email you applied with"), "nope");
    await fireEvent.press(screen.getByRole("button", { name: "Email me a link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a valid email address.");
    expect(publicApi.POST).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText("Email you applied with"), "ada@example.com");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refuses an application with fixed text when email is off", async () => {
    publicApi.POST.mockRejectedValue(new ApiError(503, { code: "EMAIL_NOT_CONFIGURED", message: "untrusted" }));
    await show(step1);
    await fireEvent.changeText(screen.getByLabelText("Email"), "driver@example.test");
    await fireEvent.changeText(screen.getByLabelText("Full name"), "Driver");
    await fireEvent.press(screen.getByLabelText("Jabi"));
    await fireEvent.press(screen.getByRole("button", { name: "Send application" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Driver applications aren't available right now. Contact Terrax Media.",
    );
  });

  it("does the same for a new link", async () => {
    publicApi.POST.mockRejectedValue(new ApiError(503, { code: "EMAIL_NOT_CONFIGURED", message: "untrusted" }));
    await show(<NewLinkForm />);
    await fireEvent.changeText(screen.getByLabelText("Email you applied with"), "driver@example.test");
    await fireEvent.press(screen.getByRole("button", { name: "Email me a link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Application links aren't available right now. Contact Terrax Media.",
    );
  });
});

describe("Which car (website car-chooser.tsx)", () => {
  const cars = [
    { vehicle_id: "car-1", plate_number: "ABC-123-XY", status: "rejected" },
    { vehicle_id: "car-2", plate_number: "LND-222-ZZ", status: "approved" },
  ];
  let chosen: string | undefined;
  function Host({ list, initial }: { list: typeof cars; initial?: string }) {
    const [value, setValue] = useState<string | undefined>(initial);
    chosen = value;
    return <CarChooser cars={list} value={value} onChange={setValue} />;
  }

  it("lists the applicant's own cars by plate and keeps the chosen one as vehicle_id", async () => {
    await show(<Host list={cars} />);
    expect(screen.getByLabelText("Which car are you updating?")).toBeTruthy();
    expect(chosen).toBeUndefined();
    await fireEvent.press(screen.getByRole("radio", { name: "ABC-123-XY" }));
    expect(chosen).toBe("car-1");
    await fireEvent.press(screen.getByRole("radio", { name: "A different car" }));
    expect(chosen).toBe("");
    expect(screen.queryByText("car-1")).toBeNull();
  });

  it("preselects the only car", async () => {
    publicApi.POST.mockResolvedValue({ data: { status: "pending_review" } });
    upload.mockImplementation(async (_token: string, file: PickedDocument) => `${file.name}-id`);
    await show(<UntilSent form={(sent) => <VehicleForm accessToken="access" fleetName={null} cars={[cars[0]!]} onSent={sent} />} />);
    expect(screen.getByRole("radio", { name: "ABC-123-XY" }).props.accessibilityState).toMatchObject({ checked: true });
    for (const label of ["Registration papers", "Insurance certificate", "Photo of the car"]) await choose(label);
    await fireEvent.changeText(screen.getByLabelText("Year (2010 or newer)"), "2015");
    await fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
    expect(await screen.findByRole("status")).toBeTruthy();
    // Its plate is filled in from the car we already have.
    expect(publicApi.POST.mock.calls[0]![1].body).toMatchObject({ vehicle_id: "car-1", plate_number: "ABC-123-XY" });
  });

  it("fills in the chosen car's plate, and clears it for a different car", async () => {
    await show(<VehicleForm accessToken="access" fleetName={null} cars={cars} onSent={() => undefined} />);
    const plate = () => screen.getByLabelText("Plate number");
    expect(plate()).toHaveDisplayValue("");
    expect(screen.getByText(/^If you change your car or its papers/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("radio", { name: "LND-222-ZZ" }));
    expect(plate()).toHaveDisplayValue("LND-222-ZZ");
    await fireEvent.press(screen.getByRole("radio", { name: "A different car" }));
    expect(plate()).toHaveDisplayValue("");
  });

  it("tells a fleet's driver whose name the papers carry", async () => {
    await show(<VehicleForm accessToken="access" fleetName="Eko Cabs" cars={[]} onSent={() => undefined} />);
    expect(screen.getByText("The registration papers must be in the name of Eko Cabs.")).toBeTruthy();
  });

  it("clears a part's message when that part changes, and not before", async () => {
    await show(<VehicleForm accessToken="access" fleetName={null} cars={cars} onSent={() => undefined} />);
    expect(screen.queryByText(/must be in the name of/)).toBeNull();
    const send = () => fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent("Choose the car you are updating.");
    await fireEvent.changeText(screen.getByLabelText("Colour (optional)"), "Red");
    expect(screen.getByRole("alert")).toBeTruthy();
    await fireEvent.press(screen.getByRole("radio", { name: "A different car" }));
    expect(screen.queryByRole("alert")).toBeNull();
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent(/^Enter your plate number/);
    await fireEvent.changeText(screen.getByLabelText("Plate number"), "ABJ-714-KM");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says nothing about changing a car to someone sending their first", async () => {
    await show(<VehicleForm accessToken="access" fleetName={null} cars={[]} onSent={() => undefined} />);
    expect(screen.queryByText(/If you change your car/)).toBeNull();
  });

  it("shows nothing when the applicant has no cars yet", async () => {
    await show(<Host list={[]} />);
    expect(screen.queryByLabelText("Which car are you updating?")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
  });
});

describe("Bank details (website application-bank-details.tsx, bank-picker.tsx)", () => {
  let details: BankDetails | undefined;
  const onEdit = jest.fn();
  function Bank({ token }: { token: string }) {
    return <ApplicationBankDetails accessToken={token} onDetails={(next) => (details = next)} onEdit={onEdit} />;
  }
  const answerCheck = (reply: () => Promise<unknown>) =>
    publicApi.POST.mockImplementation(async (path: string) => {
      if (path !== "/api/v1/auth/driver-onboarding/account-name") throw new Error(`Unexpected ${path}`);
      return reply();
    });
  async function fill() {
    await fireEvent.press(await screen.findByRole("button", { name: "Bank" }));
    await fireEvent.press(await screen.findByRole("radio", { name: "OPay" }));
    await fireEvent.changeText(screen.getByLabelText("Account number (10 digits)"), "0123456789");
  }

  it("recovers a failed bank list fetch with the same picker", async () => {
    publicApi.GET.mockRejectedValueOnce(new Error("offline"));
    await show(<Bank token="private-code" />);
    expect(await screen.findByText("We couldn't load banks.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Bank" }).props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Bank" }).props.accessibilityState).toMatchObject({ disabled: false }),
    );
    expect(screen.queryByText("We couldn't load banks.")).toBeNull();
    expect(publicApi.GET).toHaveBeenCalledWith("/api/v1/auth/driver-onboarding/banks");
  });

  it("retries an account check failure without granting manual entry", async () => {
    let checks = 0;
    answerCheck(async () => {
      if (++checks === 1) throw new ApiError(503, { code: "INTERNAL", message: "Try again later" });
      return { data: { outcome: "resolved", account_name: "TEST DRIVER", bank_check_receipt: "retry-check" } };
    });
    await show(<Bank token="private-code" />);
    await fill();
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    expect(screen.queryByLabelText("Name on bank account")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("TEST DRIVER")).toBeTruthy();
    expect(checks).toBe(2);
    expect(publicApi.POST).toHaveBeenLastCalledWith("/api/v1/auth/driver-onboarding/account-name", {
      body: { application_access_token: "private-code", bank_code: "999992", account_number: "0123456789" },
    });
  });

  it("searches the full shared list and keeps popular banks first", async () => {
    await show(<Bank token="private-code" />);
    await fireEvent.press(await screen.findByRole("button", { name: "Bank" }));
    expect(screen.getAllByRole("radio").map((radio) => radio.props.accessibilityLabel)).toEqual([
      "OPay",
      "Moniepoint",
      "GTBank",
      "Wema Bank",
    ]);
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    await fireEvent.changeText(screen.getByLabelText("Search banks"), "wema");
    await fireEvent.press(screen.getByRole("button", { name: "Bank" }));
    expect(screen.queryByRole("radio", { name: "OPay" })).toBeNull();
    await fireEvent.press(screen.getByRole("radio", { name: "Wema Bank" }));
    expect(details?.bank_code).toBe("035");
    await fireEvent.changeText(screen.getByLabelText("Search banks"), "missing");
    expect(screen.getByRole("status")).toHaveTextContent("No banks found. Try another name.");
    // A bank the applicant picked stays.
    expect(details?.bank_code).toBe("035");
  });

  it("chooses the only bank left while typing, and clears it when the text stops matching", async () => {
    await show(<Bank token="private-code" />);
    await screen.findByRole("button", { name: "Bank" });
    await fireEvent.changeText(screen.getByLabelText("Search banks"), "m");
    expect(details?.bank_code).toBe("");
    await fireEvent.changeText(screen.getByLabelText("Search banks"), "mo");
    expect(details?.bank_code).toBe("50515");
    await fireEvent.changeText(screen.getByLabelText("Search banks"), "missing");
    expect(details?.bank_code).toBe("");
  });

  it("shows the resolved name and binds confirmation until an account edit", async () => {
    answerCheck(async () => ({
      data: { outcome: "resolved", account_name: "TEST DRIVER", bank_check_receipt: "signed-check" },
    }));
    await show(<Bank token="private-code" />);
    await fill();
    expect(await screen.findByText("TEST DRIVER")).toBeTruthy();
    expect(screen.queryByLabelText("Name on bank account")).toBeNull();
    expect(details).toMatchObject({ account_name_confirmed: false, bank_check_receipt: "signed-check", account_name: "TEST DRIVER" });
    await fireEvent.press(screen.getByRole("button", { name: "This is me" }));
    expect(details?.account_name_confirmed).toBe(true);
    expect(screen.getByText("Confirmed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "This is me" })).toBeNull();
    await fireEvent.changeText(screen.getByLabelText("Account number (10 digits)"), "012345678");
    expect(screen.queryByText(/TEST DRIVER/)).toBeNull();
    expect(details).toMatchObject({ bank_check_receipt: "", account_name_confirmed: false, account_name: "" });
  });

  it("offers typed name only after the server reports unavailable", async () => {
    answerCheck(async () => ({ data: { outcome: "unavailable", bank_check_receipt: "fallback" } }));
    await show(<Bank token="private-code" />);
    await fill();
    await fireEvent.changeText(await screen.findByLabelText("Name on bank account"), "Test Driver");
    expect(screen.queryByRole("button", { name: "This is me" })).toBeNull();
    expect(details).toMatchObject({ bank_check_outcome: "unavailable", account_name: "Test Driver", bank_check_receipt: "fallback" });
  });

  it.each([
    ["BANK_CHECK_INVALID", 422, "Check your bank and account number again."],
    ["BANK_CHECK_LIMITED", 429, "Too many bank checks. Wait a few minutes."],
    ["BANK_CHECK_LIMITED", 503, "Too many bank checks. Wait a few minutes."],
  ])("does not offer typed name after %s (%s)", async (code, status, message) => {
    answerCheck(async () => {
      throw new ApiError(status, { code, message: "untrusted backend detail" });
    });
    await show(<Bank token="private-code" />);
    await fill();
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByLabelText("Name on bank account")).toBeNull();
    expect(screen.queryByText(/untrusted/)).toBeNull();
  });

  it("discards an in-flight name result after the access code changes", async () => {
    const check = deferred<unknown>();
    answerCheck(() => check.promise);
    function Switch() {
      const [token, setToken] = useState("first-code");
      return (
        <>
          <Bank token={token} />
          <ScrollView>
            <TextButton onPress={() => setToken("second-code")} />
          </ScrollView>
        </>
      );
    }
    await show(<Switch />);
    await fill();
    await waitFor(() => expect(publicApi.POST).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByRole("button", { name: "switch" }));
    await act(async () =>
      check.resolve({ data: { outcome: "resolved", account_name: "STALE DRIVER", bank_check_receipt: "stale" } }),
    );
    expect(screen.queryByText(/STALE DRIVER/)).toBeNull();
  });
});

function TextButton({ onPress }: { onPress: () => void }) {
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="switch" onPress={onPress}>
      <Text>switch</Text>
    </Pressable>
  );
}

const ACCESS_TOKEN = "application-access-capability-secret";

describe("Your ID and bank details (website person-payee-form.tsx)", () => {
  function answer(personPayee: () => Promise<unknown> = async () => ({ data: { status: "pending_review", version: 1, masked_nin: "*******8901" } })) {
    let created = 0;
    publicApi.POST.mockImplementation(async (path: string, init: { params?: { path: Record<string, string> } }) => {
      if (path === "/api/v1/auth/driver-onboarding/account-name")
        return { data: { outcome: "unavailable", bank_check_receipt: "fallback-receipt" } };
      if (path === "/api/v1/auth/driver-onboarding/files/uploads") {
        created += 1;
        return {
          data: {
            upload_id: `00000000-0000-4000-8000-00000000000${created}`,
            upload: { url: `https://storage.test/${created}`, fields: { key: `private-${created}` } },
          },
        };
      }
      if (path === "/api/v1/auth/driver-onboarding/files/uploads/{upload_id}/confirm")
        return { data: { id: `file-for-${init.params!.path.upload_id}`, scan_status: "pending" } };
      if (path === "/api/v1/auth/driver-onboarding/files/{file_id}/status")
        return { data: { id: init.params!.path.file_id, scan_status: "clean" } };
      if (path === "/api/v1/auth/driver-onboarding/person-payee") return personPayee();
      throw new Error(`Unexpected request: ${path}`);
    });
  }
  async function fillDetails() {
    await fireEvent.changeText(screen.getByLabelText("NIN (11 digits)"), "12345678901");
    await fireEvent.press(await screen.findByRole("button", { name: "Bank" }));
    await fireEvent.press(await screen.findByRole("radio", { name: "GTBank" }));
    await fireEvent.changeText(screen.getByLabelText("Account number (10 digits)"), "0123456789");
    await fireEvent.changeText(await screen.findByLabelText("Name on bank account"), "Test Driver");
  }

  it("uploads two private files and records consent, waits for clean scans and never echoes identity", async () => {
    upload.mockImplementation(actualUpload);
    answer();
    await show(<UntilSent form={(sent) => <PersonPayeeForm accessToken={ACCESS_TOKEN} fleetName={null} toSend={null} onSent={sent} />} />);
    expect(screen.queryByLabelText("Signed agreement")).toBeNull();
    expect(screen.queryByLabelText("Code from your email")).toBeNull();
    expect(screen.getByRole("link", { name: "Read the full agreement" })).toBeTruthy();
    await fillDetails();
    await fireEvent.press(screen.getByLabelText("I agree"));
    await choose("Driving licence", phoneFile({ name: "licence.pdf", type: "application/pdf" }));
    await choose("Photo of you");
    await fireEvent.press(screen.getByRole("button", { name: "Send my details" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Sent");
    expect(screen.queryByRole("button", { name: "Send my details" })).toBeNull();
    expect(screen.queryByText(/\*{7}8901/)).toBeNull();
    expect(screen.queryByText("12345678901")).toBeNull();
    expect(screen.queryByText("0123456789")).toBeNull();
    const bodies = publicApi.POST.mock.calls.map(([, init]) => init.body);
    expect(bodies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          application_access_token: ACCESS_TOKEN,
          nin: "12345678901",
          account_number: "0123456789",
          account_name: "Test Driver",
          bank_code: "058",
          agreement_version: "2",
          agreement_accepted: true,
          bank_check_receipt: "fallback-receipt",
          account_name_confirmed: false,
          driver_license_file_id: "file-for-00000000-0000-4000-8000-000000000001",
          driver_photo_file_id: "file-for-00000000-0000-4000-8000-000000000002",
        }),
      ]),
    );
    expect(bodies.some((body) => body && "application_reference" in body)).toBe(false);
    // Storage got the files, never the token; nothing private reached the log.
    expect(JSON.stringify((storageFetch as jest.Mock).mock.calls)).not.toContain(ACCESS_TOKEN);
    expect(logged.join("\n")).not.toMatch(/12345678901|0123456789|Test Driver|application-access-capability/);
  });

  it("asks a fleet's driver for no bank details and sends none", async () => {
    upload.mockResolvedValue("file-id");
    answer();
    await show(<UntilSent form={(sent) => <PersonPayeeForm accessToken={ACCESS_TOKEN} fleetName="Eko Cabs" toSend={null} onSent={sent} />} />);
    expect(screen.getByText("We don't need your bank details. We keep your details private.")).toBeTruthy();
    expect(screen.queryByLabelText("Account number (10 digits)")).toBeNull();
    await fireEvent.changeText(screen.getByLabelText("NIN (11 digits)"), "12345678901");
    await fireEvent.press(screen.getByLabelText("I agree"));
    await choose("Driving licence");
    await choose("Photo of you");
    await fireEvent.press(screen.getByRole("button", { name: "Send my details" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Sent");
    const [, init] = publicApi.POST.mock.calls.find(([path]) => path === "/api/v1/auth/driver-onboarding/person-payee")!;
    for (const field of ["account_name", "account_number", "bank_code", "bank_check_receipt"])
      expect(init.body).not.toHaveProperty(field);
  });

  it("asks only for what staff ticked, and sends nothing else", async () => {
    upload.mockResolvedValue("file-id");
    answer();
    const toSend: DetailsToSend = { documents: ["driver_photo"], nin: false, bank: false, agreement: false };
    await show(
      <UntilSent
        form={(sent) => <PersonPayeeForm accessToken={ACCESS_TOKEN} fleetName={null} toSend={toSend} onSent={sent} />}
      />,
    );
    expect(screen.getByText("Send only what we ask for here. We keep the rest as you sent it.")).toBeTruthy();
    for (const label of ["NIN (11 digits)", "Account number (10 digits)", "I agree"])
      expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByRole("button", { name: "Choose file: Driving licence" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Send my details" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Add a photo of you.");
    await choose("Photo of you");
    expect(screen.queryByRole("alert")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Send my details" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Sent");
    const [, init] = publicApi.POST.mock.calls.find(([path]) => path === "/api/v1/auth/driver-onboarding/person-payee")!;
    expect(init.body).toEqual({
      application_access_token: ACCESS_TOKEN,
      client_request_id: expect.any(String),
      driver_photo_file_id: "file-id",
      account_name_confirmed: false,
    });
  });

  it("clears a part's message when that part changes, and not before", async () => {
    answer();
    await show(<PersonPayeeForm accessToken={ACCESS_TOKEN} fleetName={null} toSend={null} onSent={() => undefined} />);
    const send = () => fireEvent.press(screen.getByRole("button", { name: "Send my details" }));
    await send();
    await fireEvent.press(screen.getByLabelText("I agree"));
    expect(screen.getByRole("alert")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("NIN (11 digits)"), "12345678901");
    expect(screen.queryByRole("alert")).toBeNull();
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent(/^Choose your bank/);
    await fireEvent.changeText(screen.getByLabelText("Account number (10 digits)"), "0123456789");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the first thing wrong, from the top down, before any upload", async () => {
    answer();
    await show(<UntilSent form={(sent) => <PersonPayeeForm accessToken={ACCESS_TOKEN} fleetName={null} toSend={null} onSent={sent} />} />);
    const refused = async (message: string) => {
      await fireEvent.press(screen.getByRole("button", { name: "Send my details" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(message);
    };
    await fireEvent.changeText(screen.getByLabelText("NIN (11 digits)"), "1234567890");
    await refused("Your NIN has 11 digits. Type it again.");
    await fireEvent.changeText(screen.getByLabelText("NIN (11 digits)"), "12345678901");
    await refused("Choose your bank and enter your 10-digit account number.");
    await fillDetails();
    await refused("Add your driving licence and a photo of you.");
    await choose("Driving licence");
    await choose("Photo of you");
    await refused("Read and agree to the driver agreement.");
    expect(upload).not.toHaveBeenCalled();
    expect(publicApi.POST).not.toHaveBeenCalledWith("/api/v1/auth/driver-onboarding/person-payee", expect.anything());
  });

  it("says each problem at its own part and goes there, every time it is said", async () => {
    answer();
    const page = await showPage(<PersonPayeeForm accessToken={ACCESS_TOKEN} fleetName={null} toSend={null} onSent={() => undefined} />);
    const send = () => fireEvent.press(screen.getByRole("button", { name: "Send my details" }));
    /** Whether the message stands before a later part of the form. */
    const before = (words: string) => {
      const drawn = JSON.stringify(screen.toJSON());
      return drawn.indexOf('"role":"alert"') < drawn.indexOf(`"${words}"`);
    };
    await send();
    expect(page.focused()).toEqual(["NIN (11 digits)"]);
    await fillDetails();
    await fireEvent.changeText(screen.getByLabelText("Account number (10 digits)"), "01234");
    await send();
    expect(before("Driving licence")).toBe(true);
    await send();
    expect(page.scrolls()).toBe(3);
    await fillDetails();
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent("Add your driving licence and a photo of you.");
    expect(before("Driving licence")).toBe(false);
    expect(before("Driver agreement")).toBe(true);
    await choose("Driving licence");
    await choose("Photo of you");
    await send();
    expect(before("I agree")).toBe(false);
    expect(before("Send my details")).toBe(true);
    expect(page.scrolls()).toBe(5);
  });

  it("asks the applicant to confirm a name the bank gave", async () => {
    publicApi.POST.mockResolvedValue({
      data: { outcome: "resolved", account_name: "TEST DRIVER", bank_check_receipt: "signed" },
    });
    await show(<UntilSent form={(sent) => <PersonPayeeForm accessToken={ACCESS_TOKEN} fleetName={null} toSend={null} onSent={sent} />} />);
    await fireEvent.press(await screen.findByRole("button", { name: "Bank" }));
    await fireEvent.press(await screen.findByRole("radio", { name: "GTBank" }));
    await fireEvent.changeText(screen.getByLabelText("Account number (10 digits)"), "0123456789");
    await screen.findByText("TEST DRIVER");
    await fireEvent.changeText(screen.getByLabelText("NIN (11 digits)"), "12345678901");
    await choose("Driving licence");
    await choose("Photo of you");
    await fireEvent.press(screen.getByLabelText("I agree"));
    await fireEvent.press(screen.getByRole("button", { name: "Send my details" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Confirm the account name.");
    expect(upload).not.toHaveBeenCalled();
  });

  it("shows the full agreement in the app, over the form, without losing what was typed", async () => {
    answer();
    await show(<UntilSent form={(sent) => <PersonPayeeForm accessToken={ACCESS_TOKEN} fleetName={null} toSend={null} onSent={sent} />} />);
    await fireEvent.changeText(screen.getByLabelText("NIN (11 digits)"), "12345678901");
    await fireEvent.press(screen.getByRole("link", { name: "Read the full agreement" }));
    expect(await screen.findByText("Version 2")).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: "Back" }));
    await waitFor(() => expect(screen.queryByText("Version 2")).toBeNull());
    expect(screen.getByLabelText("NIN (11 digits)")).toHaveDisplayValue("12345678901");
  });

  it("keeps the NIN out of autofill and hides it until its eye is pressed", async () => {
    await show(<UntilSent form={(sent) => <PersonPayeeForm accessToken={ACCESS_TOKEN} fleetName={null} toSend={null} onSent={sent} />} />);
    const nin = screen.getByLabelText("NIN (11 digits)");
    expect(nin.props).toMatchObject({ secureTextEntry: true, autoComplete: "off", importantForAutofill: "no", maxLength: 11 });
    await fireEvent.press(screen.getByRole("button", { name: "Show NIN" }));
    expect(screen.getByLabelText("NIN (11 digits)").props.secureTextEntry).toBe(false);
    expect(screen.getByRole("button", { name: "Hide NIN" })).toBeTruthy();
  });

  it("clears the NIN, bank details and files after a send", async () => {
    upload.mockImplementation(async (_token: string, file: PickedDocument) => `${file.name}-id`);
    answer();
    await show(<UntilSent form={(sent) => <PersonPayeeForm accessToken={ACCESS_TOKEN} fleetName={null} toSend={null} onSent={sent} />} />);
    await fillDetails();
    const camera = await choose("Driving licence", phoneFile({ temporary: true, uri: "file:///cache/ImagePicker/l.jpg" }), "Take photo");
    await choose("Photo of you");
    await fireEvent.press(screen.getByLabelText("I agree"));
    await fireEvent.press(screen.getByRole("button", { name: "Send my details" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Sent");
    expect(files.deleteFile).toHaveBeenCalledWith(camera.uri);
    expect(screen.queryByDisplayValue("12345678901")).toBeNull();
    expect(screen.queryByDisplayValue("0123456789")).toBeNull();
  });
});

const cases = [
  {
    name: "details",
    show: () => show(<UntilSent form={(sent) => <PersonPayeeForm accessToken="first-access" fleetName={null} toSend={null} onSent={sent} />} />),
    files: ["Driving licence", "Photo of you"],
    field: "driver_license_file_id",
    path: "/api/v1/auth/driver-onboarding/person-payee",
    button: "Send my details",
  },
  {
    name: "car",
    show: () => show(<UntilSent form={(sent) => <VehicleForm accessToken="first-access" fleetName={null} cars={[]} onSent={sent} />} />),
    files: ["Registration papers", "Insurance certificate", "Photo of the car"],
    field: "registration_file_id",
    path: "/api/v1/auth/driver-onboarding/vehicle",
    button: "Send my car",
  },
];

jest.mock("../src/screens/apply/ApplicationBankDetails", () => {
  const actual = jest.requireActual<typeof import("../src/screens/apply/ApplicationBankDetails")>(
    "../src/screens/apply/ApplicationBankDetails",
  );
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    ApplicationBankDetails: (props: Parameters<typeof actual.ApplicationBankDetails>[0]) => {
      if (!mockFixedBank.on) return actual.ApplicationBankDetails(props);
      const { onDetails } = props;
      useEffect(() => {
        onDetails({
          ...actual.NO_BANK_DETAILS,
          bank_code: "058",
          account_number: "0123456789",
          account_name: "Test Driver",
          bank_check_receipt: "receipt",
          bank_check_outcome: "unavailable",
        });
      }, [onDetails]);
      return null;
    },
  };
});
const mockFixedBank = { on: false };

describe.each(cases)("$name upload retry (website upload-retry.test.tsx)", ({ show: render, files: labels, field, path, button }) => {
  const sends = () => publicApi.POST.mock.calls.filter(([url]) => url === path);
  beforeEach(() => {
    mockFixedBank.on = true;
    upload.mockImplementation(async (_token: string, file: PickedDocument, key: string) => `${file.name}-${key}`);
    let first = true;
    publicApi.POST.mockImplementation(async (url: string) => {
      if (url !== path) throw new Error(`Unexpected ${url}`);
      if (first) {
        first = false;
        throw new ApiError(503, { code: "INTERNAL", message: "Submission failed" });
      }
      return { data: { status: "pending_review", version: 1 } };
    });
  });
  afterEach(() => {
    mockFixedBank.on = false;
  });

  async function setup() {
    await render();
    for (const label of labels) await choose(label, phoneFile({ name: "same.png" }));
    const year = screen.queryByLabelText("Year (2010 or newer)");
    if (year) await fireEvent.changeText(year, "2015");
    const plate = screen.queryByLabelText("Plate number");
    if (plate) await fireEvent.changeText(plate, "ABJ-714-KM");
    const nin = screen.queryByLabelText("NIN (11 digits)");
    if (nin) await fireEvent.changeText(nin, "12345678901");
    const agreement = screen.queryByRole("checkbox", { name: "I agree" });
    if (agreement) await fireEvent.press(agreement);
  }
  const submit = () => fireEvent.press(screen.getByRole("button", { name: button }));
  async function fail() {
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
  }

  it("shows which file failed to upload and which uploaded", async () => {
    upload
      .mockResolvedValueOnce("first-file")
      .mockRejectedValueOnce(new Error("A file didn't upload."))
      .mockResolvedValueOnce("third-file");
    await setup();
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("A file didn't upload.");
    await waitFor(() => expect(screen.getAllByText("Uploaded")).toHaveLength(labels.length - 1));
    expect(screen.getAllByText("Upload failed")).toHaveLength(1);
    expect(sends()).toHaveLength(0);
  });

  it("reuses exact uploads and request identity on unchanged retry", async () => {
    await setup();
    await fail();
    await submit();
    await screen.findByRole("status");
    expect(upload).toHaveBeenCalledTimes(labels.length);
    expect(sends()[1]![1].body).toEqual(sends()[0]![1].body);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("rebinds uploads and submission identity after changing a file", async () => {
    await setup();
    await fail();
    await choose(labels[0]!, phoneFile({ name: "same.png" }));
    await submit();
    await screen.findByRole("status");
    expect(upload).toHaveBeenCalledTimes(labels.length + 1);
    const bodies = sends().map(([, init]) => init.body);
    expect(bodies[1][field]).not.toEqual(bodies[0][field]);
    expect(bodies[1].client_request_id).not.toEqual(bodies[0].client_request_id);
    expect(upload.mock.calls.every(([token]) => token === "first-access")).toBe(true);
  });

  it("cannot submit or cache stale uploads after a file changes in flight", async () => {
    const late = deferred<string>();
    upload.mockImplementationOnce(() => late.promise);
    await setup();
    await submit();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(labels.length));
    await choose(labels[0]!, phoneFile({ name: "same.png" }));
    await act(async () => late.resolve("obsolete-file"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: button }).props.accessibilityState).toMatchObject({ disabled: false }),
    );
    expect(sends()).toHaveLength(0);
    await submit();
    await screen.findByRole("alert");
    expect(upload).toHaveBeenCalledTimes(labels.length + 1);
    expect(sends()[0]![1].body[field]).not.toBe("obsolete-file");
  });

  it("treats a new same-content file as a replacement and retains clean siblings", async () => {
    await setup();
    await fail();
    const previous = upload.mock.calls[0]!;
    await choose(labels[0]!, phoneFile({ name: "same.png" }));
    await submit();
    await screen.findByRole("status");
    expect(upload).toHaveBeenCalledTimes(labels.length + 1);
    const replacement = upload.mock.calls[labels.length]!;
    expect(replacement[1]).not.toBe(previous[1]);
    expect(replacement[2]).not.toBe(previous[2]);
  });

  it("fences late upload results after leaving", async () => {
    const late = deferred<string>();
    upload.mockImplementationOnce(() => late.promise);
    const view = await (async () => {
      const shown = await render();
      for (const label of labels) await choose(label, phoneFile({ name: "same.png" }));
      const year = screen.queryByLabelText("Year (2010 or newer)");
      if (year) await fireEvent.changeText(year, "2015");
      const plate = screen.queryByLabelText("Plate number");
      if (plate) await fireEvent.changeText(plate, "ABJ-714-KM");
      const nin = screen.queryByLabelText("NIN (11 digits)");
      if (nin) await fireEvent.changeText(nin, "12345678901");
      const agreement = screen.queryByRole("checkbox", { name: "I agree" });
      if (agreement) await fireEvent.press(agreement);
      return shown;
    })();
    await submit();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(labels.length));
    await view.unmount();
    await act(async () => late.resolve("late-file"));
    expect(sends()).toHaveLength(0);
  });

  it("retries only the failed file while coalescing a sibling still running after rejection", async () => {
    const sibling = deferred<string>();
    upload.mockRejectedValueOnce(new Error("upload offline")).mockImplementationOnce(() => sibling.promise);
    await setup();
    await submit();
    await screen.findByText("upload offline");
    await submit();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(labels.length + 1));
    await act(async () => sibling.resolve("continuing-sibling"));
    await screen.findByText("Something went wrong. Try again.");
    expect(upload).toHaveBeenCalledTimes(labels.length + 1);
    await submit();
    await screen.findByRole("status");
    expect(upload).toHaveBeenCalledTimes(labels.length + 1);
    expect(Object.values(sends()[1]![1].body)).toContain("continuing-sibling");
  });

  it("resumes a failed scan through the real helper without recreating any received uploads", async () => {
    upload.mockImplementation(actualUpload);
    let intents = 0;
    let firstScan = true;
    const calls: string[] = [];
    publicApi.POST.mockImplementation(async (url: string, init: { params?: { path: Record<string, string> } }) => {
      calls.push(url);
      if (url === "/api/v1/auth/driver-onboarding/files/uploads") {
        intents += 1;
        return {
          data: {
            upload_id: `00000000-0000-4000-8000-00000000000${intents}`,
            upload: { url: `https://storage.test/${intents}`, fields: {} },
          },
        };
      }
      if (url.endsWith("/confirm"))
        return { data: { id: `file-${init.params!.path.upload_id!.slice(-1)}`, scan_status: "pending" } };
      if (url.endsWith("/status")) {
        if (init.params!.path.file_id === "file-1" && firstScan) {
          firstScan = false;
          throw new TypeError("Scan connection lost");
        }
        return { data: { id: init.params!.path.file_id, scan_status: "clean" } };
      }
      return { data: { status: "pending_review", version: 1 } };
    });
    await setup();
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    await waitFor(() => expect(screen.getAllByText("Uploaded")).toHaveLength(labels.length - 1));
    await submit();
    await screen.findByRole("status");
    expect(calls.filter((url) => url === "/api/v1/auth/driver-onboarding/files/uploads")).toHaveLength(labels.length);
    expect((storageFetch as jest.Mock).mock.calls).toHaveLength(labels.length);
    expect(calls.filter((url) => url.endsWith("/confirm"))).toHaveLength(labels.length);
    expect(calls.filter((url) => url.endsWith("/status"))).toHaveLength(labels.length + 1);
    expect(calls.at(-1)).toBe(path);
    for (const [, init] of publicApi.POST.mock.calls)
      expect(init.body.application_access_token).toBe("first-access");
  });

  it("deletes a camera photo once uploaded, a replaced one at once, and the rest when the form goes", async () => {
    await render();
    const replaced = await choose(labels[0]!, phoneFile({ temporary: true, uri: "file:///cache/ImagePicker/a.jpg" }), "Take photo");
    const kept = await choose(labels[0]!, phoneFile({ temporary: true, uri: "file:///cache/ImagePicker/b.jpg" }), "Take photo");
    expect(files.deleteFile).toHaveBeenCalledWith(replaced.uri);
    expect(files.deleteFile).not.toHaveBeenCalledWith(kept.uri);
    const inPlace = await choose(labels[1]!);
    const view = screen;
    expect(view.getByText(inPlace.name)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: `Remove: ${labels[0]}` }));
    expect(files.deleteFile).toHaveBeenCalledWith(kept.uri);
    expect(files.deleteFile).not.toHaveBeenCalledWith(inPlace.uri);
  });
});

describe("leaving during a send (app only)", () => {
  it("deletes the camera photos only after the running send has finished", async () => {
    mockFixedBank.on = true;
    const late = deferred<string>();
    upload.mockImplementationOnce(() => late.promise).mockResolvedValue("other-file");
    const view = await show(<UntilSent form={(sent) => <PersonPayeeForm accessToken="access" fleetName={null} toSend={null} onSent={sent} />} />);
    const camera = await choose("Driving licence", phoneFile({ temporary: true, uri: "file:///cache/ImagePicker/l.jpg" }), "Take photo");
    await choose("Photo of you");
    await fireEvent.changeText(screen.getByLabelText("NIN (11 digits)"), "12345678901");
    await fireEvent.press(screen.getByLabelText("I agree"));
    await fireEvent.press(screen.getByRole("button", { name: "Send my details" }));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    await view.unmount();
    expect(files.deleteFile).not.toHaveBeenCalledWith(camera.uri);
    await act(async () => late.resolve("licence-file"));
    await waitFor(() => expect(files.deleteFile).toHaveBeenCalledWith(camera.uri));
    expect(publicApi.POST).not.toHaveBeenCalledWith("/api/v1/auth/driver-onboarding/person-payee", expect.anything());
    mockFixedBank.on = false;
  });

  it("asks for a camera photo again when another car is chosen after it was uploaded", async () => {
    upload.mockImplementation(async (_token: string, file: PickedDocument, key: string) => `${file.name}-${key}`);
    publicApi.POST.mockRejectedValue(new ApiError(503, { code: "INTERNAL", message: "x" }));
    await show(
      <UntilSent
        form={(sent) => (
          <VehicleForm
            accessToken="access" fleetName={null}
            cars={[
              { vehicle_id: "car-a", plate_number: "CAR-A", status: "rejected" },
              { vehicle_id: "car-b", plate_number: "CAR-B", status: "rejected" },
            ]}
            onSent={sent}
          />
        )}
      />,
    );
    await choose("Registration papers");
    await choose("Insurance certificate");
    const camera = await choose("Photo of the car", phoneFile({ temporary: true, uri: "file:///cache/ImagePicker/car.jpg" }), "Take photo");
    await fireEvent.changeText(screen.getByLabelText("Year (2010 or newer)"), "2015");
    await fireEvent.press(screen.getByRole("radio", { name: "CAR-A" }));
    await fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    expect(files.deleteFile).toHaveBeenCalledWith(camera.uri);
    await fireEvent.press(screen.getByRole("radio", { name: "CAR-B" }));
    await fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Add all three files: the registration papers, the insurance certificate and a photo of the car.",
    );
    expect(upload).toHaveBeenCalledTimes(3);
  });
});

describe("vehicle upload scope (website upload-retry.test.tsx)", () => {
  it("replaces cached uploads when selecting another owned car, then reuses that car's retry", async () => {
    upload.mockImplementation(async (_token: string, file: PickedDocument, key: string) => `${file.name}-${key}`);
    let attempts = 0;
    publicApi.POST.mockImplementation(async () => {
      attempts += 1;
      if (attempts < 3) throw new ApiError(503, { code: "INTERNAL", message: "Submission failed" });
      return { data: { status: "pending_review", version: 1, vehicle_id: "car-b" } };
    });
    await show(
      <UntilSent
        form={(sent) => (
          <VehicleForm
            accessToken="access" fleetName={null}
            cars={[
              { vehicle_id: "car-a", plate_number: "CAR-A", status: "rejected" },
              { vehicle_id: "car-b", plate_number: "CAR-B", status: "rejected" },
            ]}
            onSent={sent}
          />
        )}
      />,
    );
    for (const label of ["Registration papers", "Insurance certificate", "Photo of the car"])
      await choose(label, phoneFile({ name: `${label}.png` }));
    await fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose the car you are updating.");
    // Beside the question, above the car's own fields.
    const drawn = JSON.stringify(screen.toJSON());
    expect(drawn.indexOf("Choose the car you are updating.")).toBeLessThan(drawn.indexOf("Plate number"));
    await fireEvent.changeText(screen.getByLabelText("Year (2010 or newer)"), "2015");
    await fireEvent.press(screen.getByRole("radio", { name: "CAR-A" }));
    const submissions = () => publicApi.POST.mock.calls.filter(([url]) => url === "/api/v1/auth/driver-onboarding/vehicle");
    await fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    expect(upload).toHaveBeenCalledTimes(3);
    const first = submissions()[0]![1].body;
    expect(first.vehicle_id).toBe("car-a");

    await fireEvent.press(screen.getByRole("radio", { name: "CAR-B" }));
    expect(screen.queryAllByText("Uploaded")).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
    await waitFor(() => expect(submissions()).toHaveLength(2));
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    const second = submissions()[1]![1].body;
    expect(second.vehicle_id).toBe("car-b");
    expect(upload).toHaveBeenCalledTimes(6);
    for (const key of ["registration_file_id", "insurance_file_id", "vehicle_photo_file_id"]) expect(second[key]).not.toBe(first[key]);
    for (let index = 0; index < 3; index += 1) expect(upload.mock.calls[index + 3]![1]).toBe(upload.mock.calls[index]![1]);

    await fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
    await screen.findByRole("status");
    expect(upload).toHaveBeenCalledTimes(6);
    expect(submissions()[2]![1].body).toEqual(submissions()[1]![1].body);
    expect(second).toMatchObject({ plate_country_code: "NG", vehicle_type: "car", make: null, model: null, year: 2015, color: null });
  });

  it("refuses a missing or pre-2010 year before any file is uploaded, then sends 2010", async () => {
    upload.mockImplementation(async (_token: string, file: PickedDocument) => `${file.name}-id`);
    publicApi.POST.mockResolvedValue({ data: { status: "pending_review" } });
    await show(<UntilSent form={(sent) => <VehicleForm accessToken="access" fleetName={null} cars={[]} onSent={sent} />} />);
    for (const label of ["Registration papers", "Insurance certificate", "Photo of the car"]) await choose(label);
    await fireEvent.changeText(screen.getByLabelText("Plate number"), "ABJ-714-KM");
    for (const typed of ["", "2009"]) {
      await fireEvent.changeText(screen.getByLabelText("Year (2010 or newer)"), typed);
      await fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Cardvert accepts cars from 2010 or newer.");
    }
    expect(upload).not.toHaveBeenCalled();
    expect(publicApi.POST).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText("Year (2010 or newer)"), "2010");
    await fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(publicApi.POST.mock.calls[0]![1].body.year).toBe(2010);
  });

  it("asks for a missing plate number first, before any file is uploaded", async () => {
    const page = await showPage(<VehicleForm accessToken="access" fleetName={null} cars={[]} onSent={() => undefined} />);
    await fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("Enter your plate number as it appears on the car.");
    expect(page.focused()).toEqual(["Plate number"]);
    expect(page.scrolls()).toBe(1);
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    ["INVALID_PLATE_NUMBER", "Enter your plate number as it appears on the car."],
    ["DUPLICATE_VEHICLE_PLATE", "A car with this plate number is already registered. Check the plate number."],
  ])("says the server's %s at the plate number", async (code, message) => {
    upload.mockResolvedValue("file-id");
    publicApi.POST.mockRejectedValue(new ApiError(409, { code, message: "raw" }));
    const page = await showPage(<VehicleForm accessToken="access" fleetName={null} cars={[]} onSent={() => undefined} />);
    await fireEvent.changeText(screen.getByLabelText("Plate number"), "ABJ-714-KM");
    await fireEvent.changeText(screen.getByLabelText("Year (2010 or newer)"), "2015");
    for (const label of ["Registration papers", "Insurance certificate", "Photo of the car"]) await choose(label);
    await fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(page.focused()).toEqual(["Plate number"]);
  });

  it("sends the typed car details as the website does", async () => {
    upload.mockImplementation(async (_token: string, file: PickedDocument) => `${file.name}-id`);
    publicApi.POST.mockResolvedValue({ data: { status: "pending_review" } });
    await show(<UntilSent form={(sent) => <VehicleForm accessToken="access" fleetName={null} cars={[]} onSent={sent} />} />);
    await fireEvent.changeText(screen.getByLabelText("Plate number"), "ABJ-714-KM");
    await fireEvent.changeText(screen.getByLabelText("Year (2010 or newer)"), "2015");
    await fireEvent.changeText(screen.getByLabelText("Make (optional)"), " Toyota ");
    await fireEvent.changeText(screen.getByLabelText("Model (optional)"), "Corolla");
    await fireEvent.changeText(screen.getByLabelText("Colour (optional)"), "Silver");
    for (const label of ["Registration papers", "Insurance certificate", "Photo of the car"]) await choose(label);
    await fireEvent.press(screen.getByRole("button", { name: "Send my car" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Sent");
    expect(publicApi.POST.mock.calls[0]![1].body).toMatchObject({
      application_access_token: "access",
      vehicle_id: null,
      plate_number: "ABJ-714-KM",
      plate_country_code: "NG",
      vehicle_type: "car",
      make: "Toyota",
      model: "Corolla",
      year: 2015,
      color: "Silver",
    });
    expect(upload.mock.calls.every(([, , , purpose]) => purpose === "vehicle_evidence")).toBe(true);
  });
});

describe("Driver agreement page (website agreement/[version]/page.tsx)", () => {
  it("renders the current agreement and its trip-only GPS terms", async () => {
    await show(<FullAgreement version="2" onClose={() => undefined} />);
    expect(screen.getByRole("header", { name: "Driver agreement" })).toBeTruthy();
    expect(screen.getByText("Version 2")).toBeTruthy();
    expect(screen.getByText(/GPS is tracked only while you are on a trip/)).toBeTruthy();
    expect(screen.queryByText(/draft|placeholder/i)).toBeNull();
  });

  it.each(["1", "constructor", "__proto__"])("shows not found for unsupported version %s", async (version) => {
    await show(<FullAgreement version={version} onClose={() => undefined} />);
    expect(screen.getByRole("header", { name: "Page not found" })).toBeTruthy();
    expect(screen.queryByText(/Version/)).toBeNull();
  });
});
