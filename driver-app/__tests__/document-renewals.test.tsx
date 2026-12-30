jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);
jest.mock("../src/platform/files", () => ({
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
  uploadDocument: jest.fn(),
}));

import { useNavigation } from "@react-navigation/native";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { useState, type ComponentProps } from "react";
import { Linking, ScrollView } from "react-native";
import { ApiError } from "@web/lib/api/errors";
import { setTempFileSystem, trackTempFile, trackedTempFiles, purgeTempFiles } from "../src/jobs/temp-files";
import { setLogSink } from "../src/log/logger";
import { pickDocument, storageFetch } from "../src/platform/files";
import { uploadDocument, type PickedDocument } from "../src/profile/document-upload";
import { DocumentRenewals } from "../src/screens/profile/DocumentRenewals";
import { api, renderScreen, resetHooks } from "./helpers/screen-hooks";

/** The form's button, whatever it sends (`sendLabel`). */
const SEND = /^Send /;

/**
 * The website's `profile/document-renewals.test.tsx`, scenario by scenario, on the
 * app's screen, plus the app's own rules: the phone's two file sources, PDFs, the
 * limits before upload, and temporary files and private fields never kept.
 */

const upload = uploadDocument as jest.Mock;
const pick = pickDocument as jest.Mock;

const documents = {
  person_payee: {
    agreement_version: "2",
    agreement_accepted_at: "2026-10-12T12:00:00Z",
    status: "rejected",
    submission_id: "person",
    reason_code: "unreadable_evidence",
    documents: {
      driver_license: { status: "rejected", reason_code: "unreadable_evidence" },
      driver_photo: { status: "accepted" },
    },
  },
  vehicles: [
    {
      vehicle_id: "11111111-1111-4111-8111-111111111111",
      submission_id: "car",
      plate_number: "ABJ-714-KM",
      status: "expired",
      documents: {
        registration: { status: "accepted" },
        insurance: { status: "expired", reason_code: "expired_evidence", expires_on: "2026-10-03" },
        vehicle_photo: { status: "accepted" },
      },
    },
  ],
};
type Documents = typeof documents & Record<string, unknown>;

/** Each GET answer in turn (the last one repeats); banks have their own answer. */
let documentAnswers: unknown[];
let banks: unknown = [{ code: "058", name: "Guaranty Trust Bank" }];
function answerDocuments(...answers: unknown[]) {
  documentAnswers = answers;
}
beforeEach(() => {
  resetHooks();
  fleetName = null;
  cars = [];
  closed = false;
  answerDocuments(documents);
  banks = [{ code: "058", name: "Guaranty Trust Bank" }];
  api.GET.mockImplementation(async (path: string) => {
    if (path === "/api/v1/auth/driver-onboarding/banks") {
      if (banks instanceof Error) throw banks;
      return { data: banks };
    }
    const next = await (documentAnswers.length > 1 ? documentAnswers.shift() : documentAnswers[0]);
    if (next instanceof Error) throw next;
    return { data: next };
  });
  api.POST.mockResolvedValue({ data: { id: "new" } });
  upload.mockReset().mockResolvedValue("file-id");
  pick.mockReset();
  (storageFetch as jest.Mock).mockClear();
  setTempFileSystem(files);
  purgeTempFiles();
  files.deleteFile.mockClear();
  onChanged.mockClear();
});
afterAll(() => setTempFileSystem(null));

const files = { deleteFile: jest.fn(), emptyFolder: jest.fn() };
const onChanged = jest.fn();
let fleetName: string | null;
type Cars = ComponentProps<typeof DocumentRenewals>["vehicles"];
let cars: Cars;
let closed: boolean;
const CAR = {
  id: "11111111-1111-4111-8111-111111111111",
  plate_number: "ABJ-714-KM",
  vehicle_type: "car",
  status: "active",
  work_ready: true,
  work_block: null,
  year: 2021,
  make: "Toyota",
  model: "Corolla",
  color: "Silver",
} as Cars[number];
let setDriver: (id: string) => void = () => undefined;
let navigate: (to: "PhoneCheck" | "back") => void = () => undefined;

function Host() {
  const [driverId, setId] = useState("driver");
  const navigation = useNavigation();
  setDriver = setId;
  navigate = (to) => (to === "back" ? navigation.goBack() : navigation.navigate(to));
  return (
    <ScrollView>
      <DocumentRenewals
        driverId={driverId}
        fleetName={fleetName}
        vehicles={cars}
        carCount={cars.length}
        closed={closed}
        onChanged={onChanged}
      />
    </ScrollView>
  );
}
const open = () => renderScreen(Host);

let picks = 0;
/** A file from the phone's files (read in place), or a camera photo (the app's own temporary copy). */
function phoneFile(overrides: Partial<PickedDocument> = {}): PickedDocument {
  picks += 1;
  const document = {
    uri: `content://documents/${picks}`,
    name: `secret-filename-${picks}.png`,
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
const sendButtons = () => screen.getAllByRole("button", { name: SEND });
const posts = () => api.POST.mock.calls;
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};

describe("Your documents (website document-renewals.tsx)", () => {
  it.each(["person-submission", "vehicle-submission", "vehicle-id"])(
    "fences late uploads when current %s is refreshed",
    async (change) => {
      const changedPerson = change === "person-submission";
      const current = structuredClone(documents) as Documents;
      if (changedPerson) current.vehicles[0]!.documents.insurance.status = "accepted";
      else current.person_payee.documents.driver_license.status = "accepted";
      const next = structuredClone(current);
      if (changedPerson) next.person_payee.submission_id = "new-person-submission";
      else if (change === "vehicle-id") next.vehicles[0]!.vehicle_id = "22222222-2222-4222-8222-222222222222";
      else next.vehicles[0]!.submission_id = "new-car-submission";
      answerDocuments(current, next);
      const late = deferred<string>();
      upload.mockImplementationOnce(() => late.promise);
      await open();
      await choose(changedPerson ? "Driving licence" : "Insurance");
      await fireEvent.press(sendButtons()[changedPerson ? 0 : 1]!);
      await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
      // The other form, still idle, sends and the documents are read again.
      await fireEvent.press(sendButtons()[0]!);
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(screen.getAllByRole("button", { name: SEND })).toHaveLength(2);
      await act(async () => late.resolve("old-record-file"));
      expect(posts()).toHaveLength(1);
      expect(JSON.stringify(posts()[0])).not.toContain("old-record-file");
    },
  );

  it("shows each recorded outcome, only failed uploads, no filenames or saved identity/bank fields", async () => {
    const first = deferred<unknown>();
    answerDocuments(first.promise, documents);
    await open();
    expect(screen.getByLabelText("Loading")).toBeTruthy();
    await act(async () => first.resolve(documents));
    expect(await screen.findByText("Hard to read. Upload a clearer photo.")).toBeTruthy();
    expect(screen.getByText("Expired on 3 Oct. Upload a current one.")).toBeTruthy();
    // Accepted papers need nothing, so only the two asked for are named.
    expect(screen.queryByText(/accepted/i)).toBeNull();
    expect(screen.queryByText("Car registration")).toBeNull();
    expect(screen.getByLabelText("Driving licence")).toBeTruthy();
    expect(screen.getByLabelText("Insurance")).toBeTruthy();
    expect(screen.queryByLabelText("NIN")).toBeNull();
    expect(screen.queryByLabelText("Bank account number")).toBeNull();
    expect(screen.queryByLabelText("Your photo")).toBeNull();
    expect(screen.queryByText(/\.png|No file chosen/)).toBeNull();
    // Said once for the driver, not again for the car.
    expect(screen.getAllByText(/You can't start trips/)).toHaveLength(1);
    expect(screen.getByRole("header", { name: "ABJ-714-KM" })).toBeTruthy();
    for (const size of ["10 MB", "20 MB"])
      expect(
        screen.getByText(
          `Choose a PDF, JPEG, PNG or WebP. Up to ${size} per file. Your other documents stay as they are.`,
        ),
      ).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/v1/driver/documents");
  });

  it("offers a named bank list only for rejected bank details", async () => {
    answerDocuments({
      ...documents,
      person_payee: { ...documents.person_payee, replace_bank: true, documents: { driver_license: { status: "accepted" } } },
      vehicles: [],
    });
    await open();
    await fireEvent.press(await screen.findByRole("button", { name: "Bank" }));
    expect(await screen.findByRole("radio", { name: "Guaranty Trust Bank" })).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/v1/auth/driver-onboarding/banks");
    expect(screen.queryByLabelText("Bank code")).toBeNull();
    expect(screen.queryByLabelText("NIN")).toBeNull();
    expect(screen.queryByLabelText("Driving licence")).toBeNull();
    expect(screen.getByText("If your bank is missing, contact Terrax Media to add it.")).toBeTruthy();
  });

  it.each([
    [{ status: "approved", bank_account_verified: true }, "Bank account verified. To change it, contact Terrax Media."],
    [{ status: "approved", bank_account_verified: false }, "Terrax Media is checking your bank account."],
    [{ status: "pending_review", bank_account_verified: false }, "Terrax Media is checking your bank account."],
    [{ status: "not_submitted", bank_account_verified: false }, "Bank account not added yet."],
    [
      { status: "rejected", bank_account_verified: false },
      "Your bank account will be checked when you send your updated details.",
    ],
  ])("shows the bank status line for %o", async (stage, line) => {
    answerDocuments({
      person_payee: {
        agreement_version: "2",
        agreement_accepted_at: "2026-10-12T12:00:00Z",
        documents: {},
        ...stage,
      },
      vehicles: [],
    });
    await open();
    expect(await screen.findByText(line)).toBeTruthy();
  });

  it("leaves rejected bank details to the replacement message", async () => {
    banks = [];
    answerDocuments({
      person_payee: { ...documents.person_payee, reason_code: "bank_account_mismatch", replace_bank: true, documents: {} },
      vehicles: [],
    });
    await open();
    expect(await screen.findByText(/Bank details did not match/)).toBeTruthy();
    expect(screen.queryByText(/Bank account verified|checking your bank account/)).toBeNull();
  });

  const approved = {
    ...documents.person_payee,
    status: "approved",
    reason_code: null,
    documents: { driver_license: { status: "accepted" }, driver_photo: { status: "accepted" } },
  };

  it("says a fleet is paid, and asks its driver for no bank details", async () => {
    fleetName = "Eko Cabs";
    answerDocuments({ person_payee: approved, vehicles: [] });
    await open();
    expect(await screen.findByText("All documents accepted.")).toBeTruthy();
    expect(screen.getByText("Paid to Eko Cabs. Ask them for your share.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();
  });

  it("asks a driver who left a fleet for bank details, with their papers kept", async () => {
    banks = [];
    answerDocuments({ person_payee: { ...approved, replace_bank: true }, vehicles: [] });
    await open();
    expect(await screen.findByText(/You're no longer in a fleet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send bank details" })).toBeTruthy();
    expect(screen.queryByLabelText("Driving licence")).toBeNull();
  });

  it("tells a fleet's driver whose name a car's papers carry", async () => {
    fleetName = "Eko Cabs";
    answerDocuments({
      person_payee: approved,
      vehicles: [{ vehicle_id: "33333333-3333-4333-8333-333333333333", plate_number: "ABC-123", status: "not_submitted" }],
    });
    await open();
    expect(await screen.findByText("The registration papers must be in the name of Eko Cabs.")).toBeTruthy();
  });

  it("takes the first papers of a car staff added", async () => {
    const vehicle_id = "33333333-3333-4333-8333-333333333333";
    answerDocuments({
      person_payee: approved,
      vehicles: [{ vehicle_id, plate_number: "ABC-123", status: "not_submitted" }],
    });
    await open();
    expect(await screen.findByLabelText("Car registration")).toBeTruthy();
    for (const label of ["Car registration", "Insurance", "Car photo"]) await choose(label);
    await fireEvent.press(sendButtons()[0]!);
    await waitFor(() => expect(posts()).toHaveLength(1));
    const [path, init] = posts()[0]!;
    expect(path).toBe("/api/v1/driver/vehicles/{vehicle_id}/evidence-submissions");
    expect(init.params.path.vehicle_id).toBe(vehicle_id);
    expect(init.body).not.toHaveProperty("expected_submission_id");
  });

  it("puts each car's papers with the car, and names only what is wrong with it (D221)", async () => {
    cars = [
      { ...CAR, work_ready: false, work_block: "car_approval_expired" },
      { ...CAR, id: "other", plate_number: "XYZ-9", year: null, make: null, model: null, color: null },
    ];
    answerDocuments({ person_payee: approved, vehicles: documents.vehicles });
    await open();
    expect(await screen.findByLabelText("Insurance")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Your cars" })).toBeTruthy();
    expect(screen.getByText("2021 Toyota Corolla Silver")).toBeTruthy();
    expect(screen.getByText("Approval expired")).toBeTruthy();
    expect(screen.getByText("Car details not added")).toBeTruthy();
    expect(screen.queryByText("Approved")).toBeNull();
    expect(
      screen.getByText(
        "You can't start trips in this car until Terrax Media approves it. You can finish a trip already in progress. You can continue with your other approved car.",
      ),
    ).toBeTruthy();
  });

  it("says when there is no car", async () => {
    answerDocuments({ person_payee: approved, vehicles: [] });
    await open();
    expect(await screen.findByText("No car yet. Terrax Media adds it once it's approved.")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Your car" })).toBeTruthy();
  });

  it("leaves a closed account's trips to the note above", async () => {
    closed = true;
    await open();
    expect(await screen.findByLabelText("Driving licence")).toBeTruthy();
    expect(screen.queryByText(/You can't start trips/)).toBeNull();
  });

  it("handles loading failure and retry", async () => {
    answerDocuments(new Error("offline"), documents);
    await open();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your documents. Try again.");
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Hard to read. Upload a clearer photo.")).toBeTruthy();
  });

  it("requests all fresh vehicle files after payload purge", async () => {
    answerDocuments({
      person_payee: { status: "approved" },
      vehicles: [{ ...documents.vehicles[0], purged_at: "2026-10-07T10:00:00Z", documents: {} }],
    });
    await open();
    expect(await screen.findByLabelText("Car registration")).toBeTruthy();
    expect(screen.getByLabelText("Insurance")).toBeTruthy();
    expect(screen.getByLabelText("Car photo")).toBeTruthy();
  });

  it.each(["driver_photo", "insurance"])("offers the missing retained document (%s)", async (kind) => {
    const data = structuredClone(documents) as Documents;
    const group: Record<string, unknown> =
      kind === "insurance" ? data.vehicles[0]!.documents : data.person_payee.documents;
    group[kind] = { status: "rejected", reason_code: "missing_evidence" };
    answerDocuments(data);
    await open();
    expect(await screen.findByText("Missing. Upload it.")).toBeTruthy();
    expect(screen.getByLabelText(kind === "insurance" ? "Insurance" : "Your photo")).toBeTruthy();
  });

  it("hides renewal controls while waiting and for approved documents", async () => {
    answerDocuments({
      ...documents,
      person_payee: { status: "pending_review" },
      vehicles: [
        {
          vehicle_id: "11111111-1111-4111-8111-111111111111",
          status: "approved",
          documents: { insurance: { status: "accepted" } },
        },
      ],
    });
    await open();
    expect(await screen.findByText("Being checked.")).toBeTruthy();
    expect(screen.getByText("All documents accepted.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();
  });

  it("offers zero-file renewal for an expired whole-car approval without relabelling accepted insurance", async () => {
    answerDocuments({
      person_payee: { status: "approved" },
      vehicles: [
        {
          vehicle_id: "11111111-1111-4111-8111-111111111111",
          submission_id: "s",
          status: "expired",
          valid_until: "2026-10-03T10:00:00Z",
          documents: { insurance: { status: "accepted" } },
        },
      ],
    });
    await open();
    expect(await screen.findByText(/Car approval expired on/)).toBeTruthy();
    expect(screen.getByText("All documents accepted.")).toBeTruthy();
    expect(screen.queryByLabelText("Insurance")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: SEND }));
    await waitFor(() =>
      expect(api.POST).toHaveBeenCalledWith("/api/v1/driver/vehicles/{vehicle_id}/evidence-submissions", {
        params: { path: { vehicle_id: "11111111-1111-4111-8111-111111111111" } },
        body: { client_request_id: expect.any(String), expected_submission_id: "s" },
      }),
    );
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([0, 1])("retries one replacement without duplicate upload or changing the request (%s)", async (index) => {
    await open();
    expect(await screen.findByText("Hard to read. Upload a clearer photo.")).toBeTruthy();
    await choose(index ? "Insurance" : "Driving licence");
    api.POST.mockRejectedValueOnce(new TypeError("Network request failed"));
    await fireEvent.press(sendButtons()[index]!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    const first = posts()[0]![1].body;
    expect(Object.keys(first).sort()).toEqual(
      ["client_request_id", "expected_submission_id", index ? "insurance_file_id" : "driver_license_file_id"].sort(),
    );
    expect(posts()[0]![0]).toBe(
      index ? "/api/v1/driver/vehicles/{vehicle_id}/evidence-submissions" : "/api/v1/driver/documents/person-payee",
    );
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0]![2]).toBe(index ? "vehicle_evidence" : "driver_kyc");
    const [car] = documents.vehicles;
    answerDocuments({
      person_payee: { status: "pending_review" },
      vehicles: [{ ...car, status: "pending_review", documents: {} }],
    });
    await fireEvent.press(sendButtons()[index]!);
    expect(await screen.findByText("Sent. Terrax Media will check it.")).toBeTruthy();
    expect(posts()[1]![1].body).toEqual(first);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("recovers a failed scan without submitting a revision", async () => {
    upload.mockRejectedValueOnce(new Error("Choose another file."));
    await open();
    expect(await screen.findByText("Hard to read. Upload a clearer photo.")).toBeTruthy();
    await choose("Driving licence");
    await fireEvent.press(sendButtons()[0]!);
    expect(await screen.findByText("Choose another file.")).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("reuses a completed renewal sibling and the unfinished file's progress on retry", async () => {
    answerDocuments({
      ...documents,
      vehicles: [],
      person_payee: {
        ...documents.person_payee,
        documents: { driver_license: { status: "rejected" }, driver_photo: { status: "rejected" } },
      },
    });
    upload.mockResolvedValueOnce("license-clean").mockRejectedValueOnce(new Error("Scan offline"));
    await open();
    expect(await screen.findByLabelText("Your photo")).toBeTruthy();
    await choose("Driving licence");
    await choose("Your photo");
    expect(screen.getAllByRole("button", { name: /^Remove: / })).toHaveLength(2);
    await fireEvent.press(sendButtons()[0]!);
    expect(await screen.findByText("Scan offline")).toBeTruthy();
    const unfinished = upload.mock.calls[1]!;
    expect(api.POST).not.toHaveBeenCalled();
    await fireEvent.press(sendButtons()[0]!);
    await waitFor(() => expect(api.POST).toHaveBeenCalledTimes(1));
    expect(upload).toHaveBeenCalledTimes(3);
    expect(upload.mock.calls[2]!.slice(0, 4)).toEqual(unfinished.slice(0, 4));
    expect(upload.mock.calls[2]![3]).toBe(unfinished[3]);
    const body = posts()[0]![1].body;
    expect(body.driver_license_file_id).toBe("license-clean");
    expect(body.driver_photo_file_id).toBe("file-id");
  });

  it("does not reuse a renewal file replaced by a new file with identical contents", async () => {
    await open();
    expect(await screen.findByLabelText("Driving licence")).toBeTruthy();
    await choose("Driving licence", phoneFile({ uri: "content://documents/same" }));
    api.POST.mockRejectedValueOnce(new ApiError(503, { code: "TRY_AGAIN_SOON", message: "x" }));
    await fireEvent.press(sendButtons()[0]!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    const first = upload.mock.calls[0]!;
    await choose("Driving licence", phoneFile({ uri: "content://documents/same" }));
    expect(screen.queryByRole("alert")).toBeNull();
    api.POST.mockRejectedValueOnce(new ApiError(503, { code: "TRY_AGAIN_SOON", message: "x" }));
    await fireEvent.press(sendButtons()[0]!);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls[1]![0]).not.toBe(first[0]);
    expect(upload.mock.calls[1]![1]).not.toBe(first[1]);
    expect(upload.mock.calls[1]![3]).not.toBe(first[3]);
    expect(posts()[1]![1].body.client_request_id).not.toBe(posts()[0]![1].body.client_request_id);
  });

  it.each(["owner", "unmount"])("fences renewal upload completion after %s changes", async (change) => {
    const late = deferred<string>();
    upload.mockImplementationOnce(() => late.promise);
    const view = await open();
    expect(await screen.findByLabelText("Driving licence")).toBeTruthy();
    await choose("Driving licence");
    await fireEvent.press(sendButtons()[0]!);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    if (change === "owner") await act(async () => setDriver("other-driver"));
    else await view.unmount();
    await act(async () => late.resolve("late-old-owner-file"));
    expect(api.POST).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("resumes renewal scanning through the real helper and sends only the clean id", async () => {
    const real = jest.requireActual<typeof import("../src/profile/document-upload")>("../src/profile/document-upload");
    upload.mockImplementation(real.uploadDocument);
    let firstScan = true;
    let sent = false;
    api.GET.mockImplementation(async (path: string) => {
      if (path === "/api/v1/driver/documents")
        return { data: sent ? { person_payee: { status: "pending_review" }, vehicles: [] } : documents };
      if (path === "/api/v1/driver/files/{file_id}") {
        if (firstScan) {
          firstScan = false;
          throw new TypeError("Network request failed");
        }
        return { data: { id: "received", scan_status: "clean" } };
      }
      throw new Error(`unexpected ${path}`);
    });
    api.POST.mockImplementation(async (path: string, options: { body?: Record<string, unknown> }) => {
      if (path === "/api/v1/driver/files/uploads")
        return { data: { upload_id: "original", upload: { url: "https://storage.example/renewal", fields: { key: "k" } } } };
      if (path === "/api/v1/driver/files/uploads/{upload_id}/confirm")
        return { data: { id: "received", scan_status: "pending" } };
      expect(options.body!.driver_license_file_id).toBe("received");
      sent = true;
      return { data: { id: "new-submission" } };
    });
    await open();
    expect(await screen.findByLabelText("Driving licence")).toBeTruthy();
    await choose("Driving licence", phoneFile({ type: "application/pdf", name: "licence.pdf" }));
    await fireEvent.press(sendButtons()[0]!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    expect(sent).toBe(false);
    await fireEvent.press(sendButtons()[0]!);
    expect(await screen.findByText("Sent. Terrax Media will check it.")).toBeTruthy();
    const paths = [...api.POST.mock.calls, ...api.GET.mock.calls].map(([path]) => path);
    expect(paths.filter((path) => path === "/api/v1/driver/files/uploads")).toHaveLength(1);
    expect(storageFetch).toHaveBeenCalledTimes(1);
    expect(paths.filter((path) => path === "/api/v1/driver/files/uploads/{upload_id}/confirm")).toHaveLength(1);
    expect(paths.filter((path) => path === "/api/v1/driver/files/{file_id}")).toHaveLength(2);
    // The create call names the PDF exactly; the bytes go to storage without the bearer.
    expect(api.POST).toHaveBeenCalledWith("/api/v1/driver/files/uploads", {
      body: expect.objectContaining({ purpose: "driver_kyc", content_type: "application/pdf", filename: "licence.pdf" }),
    });
    expect((storageFetch as jest.Mock).mock.calls[0]![1]).toMatchObject({ method: "POST", credentials: "omit" });
  });
});

describe("the app's document rules", () => {
  it.each([
    ["Driving licence", { type: "application/pdf", size: 10 * 1024 * 1024 + 1 }, "Identity documents must be no bigger than 10 MB."],
    ["Insurance", { type: "application/pdf", size: 20 * 1024 * 1024 + 1 }, "Vehicle documents and photos must be no bigger than 20 MB."],
    ["Driving licence", { type: "image/gif", size: 1024 }, "Choose a PDF, JPEG, PNG or WebP file."],
  ])("refuses %s files over the server's limit or of the wrong type before any upload", async (label, file, message) => {
    upload.mockImplementation(jest.requireActual("../src/profile/document-upload").uploadDocument);
    await open();
    expect(await screen.findByLabelText(label)).toBeTruthy();
    await choose(label, phoneFile(file));
    await fireEvent.press(sendButtons()[label === "Insurance" ? 1 : 0]!);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(api.POST).not.toHaveBeenCalled();
    expect(storageFetch).not.toHaveBeenCalled();
  });

  it("accepts a 15 MB car document, as the vehicle limit is 20 MB", async () => {
    await open();
    expect(await screen.findByLabelText("Insurance")).toBeTruthy();
    await choose("Insurance", phoneFile({ type: "application/pdf", size: 15 * 1024 * 1024 }));
    await fireEvent.press(sendButtons()[1]!);
    await waitFor(() => expect(api.POST).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls[0]![2]).toBe("vehicle_evidence");
  });

  it("asks for a file before sending, with the website's wording", async () => {
    await open();
    expect(await screen.findByLabelText("Driving licence")).toBeTruthy();
    await fireEvent.press(sendButtons()[0]!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a file for driving licence.");
    expect(upload).not.toHaveBeenCalled();
  });

  it("sends the corrected NIN and bank details only in the request, then forgets them", async () => {
    const logged: string[] = [];
    setLogSink((_level, event, fields) => logged.push(JSON.stringify({ event, fields })));
    answerDocuments(
      {
        person_payee: {
          ...documents.person_payee,
          reason_code: "bank_account_mismatch",
          replace_nin: true,
          replace_bank: true,
          documents: { driver_license: { status: "accepted" } },
        },
        vehicles: [],
      },
      { person_payee: { status: "pending_review" }, vehicles: [] },
    );
    await open();
    expect(await screen.findByText("Identity details did not match. Enter your corrected NIN.")).toBeTruthy();
    expect(screen.getByText(/Bank details did not match/)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("NIN"), "12345678901");
    await fireEvent.changeText(screen.getByLabelText("Bank account name"), "Ada Driver");
    await fireEvent.changeText(screen.getByLabelText("Bank account number"), "0123456789");
    await fireEvent.changeText(screen.getByLabelText("Search banks"), "GTBank");
    await fireEvent.press(screen.getByRole("button", { name: "Bank" }));
    await fireEvent.press(await screen.findByRole("radio", { name: "Guaranty Trust Bank" }));
    await fireEvent.press(sendButtons()[0]!);
    expect(await screen.findByText("Sent. Terrax Media will check it.")).toBeTruthy();
    expect(api.POST).toHaveBeenCalledWith("/api/v1/driver/documents/person-payee", {
      body: {
        client_request_id: expect.any(String),
        expected_submission_id: "person",
        nin: "12345678901",
        account_name: "Ada Driver",
        account_number: "0123456789",
        bank_code: "058",
      },
    });
    expect(screen.queryByLabelText("NIN")).toBeNull();
    expect(logged.join("\n")).not.toMatch(/12345678901|0123456789|Ada Driver/);
    setLogSink(null);
  });

  it("refuses an empty NIN or bank details before anything is uploaded", async () => {
    answerDocuments({ person_payee: { ...documents.person_payee, replace_nin: true }, vehicles: [] });
    await open();
    await fireEvent.changeText(await screen.findByLabelText("NIN"), "1234");
    await choose("Driving licence");
    await fireEvent.press(sendButtons()[0]!);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Some details aren't right. Check what you typed, then send again.",
    );
    expect(upload).not.toHaveBeenCalled();
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("asks for the driver agreement when the saved acceptance is older, and opens it in the app over the form", async () => {
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    answerDocuments({
      person_payee: { status: "approved", submission_id: "person", agreement_version: "0", documents: {} },
      vehicles: [],
    });
    await open();
    expect(await screen.findByText("Driver agreement")).toBeTruthy();
    expect(screen.getByText("You work as an independent contractor.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: SEND }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Read and agree to the driver agreement.");
    expect(api.POST).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("link", { name: "Read the full agreement" }));
    expect(await screen.findByText("Version 2")).toBeTruthy();
    expect(screen.getByText(/GPS is tracked only while you are on a trip\. Start a trip/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: "Back" }));
    await waitFor(() => expect(screen.queryByText("Version 2")).toBeNull());
    expect(openURL).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("checkbox", { name: "I agree" }));
    await fireEvent.press(screen.getByRole("button", { name: SEND }));
    await waitFor(() =>
      expect(api.POST).toHaveBeenCalledWith("/api/v1/driver/documents/person-payee", {
        body: {
          client_request_id: expect.any(String),
          expected_submission_id: "person",
          agreement_version: "2",
          agreement_accepted: true,
        },
      }),
    );
    openURL.mockRestore();
  });

  it("searches banks by name and by GTBank or UBA, and says when none match", async () => {
    banks = [
      { code: "058", name: "Guaranty Trust Bank" },
      { code: "033", name: "United Bank for Africa" },
      { code: "044", name: "Access Bank" },
    ];
    answerDocuments({ person_payee: { ...documents.person_payee, replace_bank: true, documents: {} }, vehicles: [] });
    await open();
    await fireEvent.changeText(await screen.findByLabelText("Search banks"), "uba");
    await fireEvent.press(screen.getByRole("button", { name: "Bank" }));
    expect(await screen.findByRole("radio", { name: "United Bank for Africa" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "Access Bank" })).toBeNull();
    await fireEvent.press(screen.getByRole("radio", { name: "United Bank for Africa" }));
    await fireEvent.changeText(screen.getByLabelText("Search banks"), "zzz");
    expect(screen.getByText("No banks found. Try another name.")).toBeTruthy();
    // The chosen bank stays chosen when the search hides it.
    expect(screen.getByRole("button", { name: "Bank" }).props.accessibilityValue).toEqual({ text: "United Bank for Africa" });
  });

  it("shows Loading banks…, and Try again when the bank list can't load", async () => {
    banks = new Error("offline");
    answerDocuments({ person_payee: { ...documents.person_payee, replace_bank: true, documents: {} }, vehicles: [] });
    await open();
    expect(await screen.findByText("We couldn't load banks.")).toBeTruthy();
    banks = [{ code: "058", name: "Guaranty Trust Bank" }];
    await fireEvent.press(screen.getAllByRole("button", { name: "Try again" })[0]!);
    await waitFor(() => expect(screen.queryByText("We couldn't load banks.")).toBeNull());
    expect(screen.getByRole("button", { name: "Bank" }).props.accessibilityState).toMatchObject({ disabled: false });
  });

  it("deletes a camera photo after its upload, but never a file chosen from the phone", async () => {
    answerDocuments({
      ...documents,
      vehicles: [],
      person_payee: {
        ...documents.person_payee,
        documents: { driver_license: { status: "rejected" }, driver_photo: { status: "rejected" } },
      },
    });
    api.POST.mockRejectedValueOnce(new TypeError("Network request failed"));
    await open();
    const photo = await choose("Driving licence", phoneFile({ temporary: true, type: "image/jpeg" }), "Take photo");
    const own = await choose("Your photo");
    expect(trackedTempFiles()).toEqual([photo.uri]);
    await fireEvent.press(sendButtons()[0]!);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(files.deleteFile).toHaveBeenCalledWith(photo.uri);
    expect(files.deleteFile).not.toHaveBeenCalledWith(own.uri);
    expect(trackedTempFiles()).toEqual([]);
  });

  it("deletes a replaced camera photo straight away", async () => {
    await open();
    expect(await screen.findByLabelText("Driving licence")).toBeTruthy();
    const first = await choose("Driving licence", phoneFile({ temporary: true }), "Take photo");
    await choose("Driving licence", phoneFile({ temporary: true }), "Take photo");
    expect(files.deleteFile).toHaveBeenCalledWith(first.uri);
  });

  it("clears the chosen files and typed NIN when the driver leaves Profile, and deletes the camera's copy", async () => {
    answerDocuments({ person_payee: { ...documents.person_payee, replace_nin: true }, vehicles: [] });
    await open();
    await fireEvent.changeText(await screen.findByLabelText("NIN"), "12345678901");
    const photo = await choose("Driving licence", phoneFile({ temporary: true }), "Take photo");
    expect(screen.getByRole("button", { name: "Remove: Driving licence" })).toBeTruthy();
    await act(async () => navigate("PhoneCheck"));
    expect(files.deleteFile).toHaveBeenCalledWith(photo.uri);
    await act(async () => navigate("back"));
    expect(await screen.findByLabelText("NIN")).toBeTruthy();
    expect(screen.getByLabelText("NIN").props.value).toBe("");
    expect(screen.queryByRole("button", { name: "Remove: Driving licence" })).toBeNull();
  });

  it("lets a running send finish when the driver leaves Profile, then clears its files", async () => {
    const late = deferred<string>();
    upload.mockImplementationOnce(() => late.promise);
    answerDocuments(documents, { person_payee: { status: "pending_review" }, vehicles: [] });
    await open();
    expect(await screen.findByLabelText("Driving licence")).toBeTruthy();
    const photo = await choose("Driving licence", phoneFile({ temporary: true }), "Take photo");
    await fireEvent.press(sendButtons()[0]!);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    await act(async () => navigate("PhoneCheck"));
    expect(files.deleteFile).not.toHaveBeenCalled();
    await act(async () => late.resolve("clean-file"));
    await waitFor(() => expect(api.POST).toHaveBeenCalledTimes(1));
    expect(posts()[0]![1].body.driver_license_file_id).toBe("clean-file");
    expect(files.deleteFile).toHaveBeenCalledWith(photo.uri);
  });

  it("deletes the camera's copy when the form goes away", async () => {
    const view = await open();
    expect(await screen.findByLabelText("Driving licence")).toBeTruthy();
    const photo = await choose("Driving licence", phoneFile({ temporary: true }), "Take photo");
    await view.unmount();
    expect(files.deleteFile).toHaveBeenCalledWith(photo.uri);
  });

  it("explains a refused camera and a file that can't be opened", async () => {
    await open();
    expect(await screen.findByLabelText("Driving licence")).toBeTruthy();
    pick.mockResolvedValueOnce({ denied: true });
    await fireEvent.press(screen.getByRole("button", { name: "Take photo: Driving licence" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Allow Cardvert to use the camera, or choose a file from your phone.",
    );
    pick.mockRejectedValueOnce(new Error("unreadable"));
    await fireEvent.press(screen.getByRole("button", { name: "Choose file: Driving licence" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That file couldn't be opened. Try again.");
    pick.mockResolvedValueOnce(null);
    await fireEvent.press(screen.getByRole("button", { name: "Choose file: Driving licence" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByRole("button", { name: "Remove: Driving licence" })).toBeNull();
  });

  it("reads the documents again when the driver comes back to Profile", async () => {
    await open();
    expect(await screen.findByText("Hard to read. Upload a clearer photo.")).toBeTruthy();
    await act(async () => navigate("PhoneCheck"));
    answerDocuments({ person_payee: { status: "pending_review" }, vehicles: [] });
    await act(async () => navigate("back"));
    expect(await screen.findByText("Being checked.")).toBeTruthy();
  });

  it("shows the upload's progress on the send button", async () => {
    let status: ((message: string) => void) | undefined;
    upload.mockImplementationOnce((_file, _id, _purpose, progress) => {
      status = progress.onStatus;
      return new Promise(() => undefined);
    });
    await open();
    expect(await screen.findByLabelText("Driving licence")).toBeTruthy();
    await choose("Driving licence");
    await fireEvent.press(sendButtons()[0]!);
    expect(await screen.findByRole("button", { name: "Uploading Driving licence…" })).toBeTruthy();
    await act(async () => status?.("Checking file…"));
    expect(screen.getByRole("button", { name: "Checking file…" }).props.accessibilityState).toMatchObject({
      disabled: true,
    });
  });
});
