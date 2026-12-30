import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { DocumentRenewals } from "./document-renewals";

/** The form's button, whatever it sends (`sendLabel`). */
const SEND = /^Send /;
const mocks = vi.hoisted(() => ({ upload: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/lib/files/onboarding-upload", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/files/onboarding-upload")>()),
  uploadDriverDocument: mocks.upload,
}));
const OWNER = { driverId: "driver", fleetName: null, vehicles: [], carCount: 0, closed: false };
const fetchMock = vi.fn();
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
      vehicle_id: "vehicle",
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
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(Response.json(documents));
  mocks.upload.mockReset();
  mocks.upload.mockResolvedValue("file-id");
  mocks.refresh.mockReset();
});

it.each(["person-submission", "vehicle-submission", "vehicle-id"])(
  "fences late uploads when current %s is refreshed",
  async (change) => {
    const changedPerson = change === "person-submission";
    const current = structuredClone(documents);
    if (changedPerson) current.vehicles[0]!.documents.insurance.status = "accepted";
    else current.person_payee.documents.driver_license.status = "accepted";
    fetchMock.mockResolvedValueOnce(Response.json(current));
    let release!: (id: string) => void;
    mocks.upload.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    render(<DocumentRenewals {...OWNER} />);
    const label = changedPerson ? "Driving licence" : "Insurance";
    const oldInput = await screen.findByLabelText(label);
    fireEvent.change(oldInput, { target: { files: [selectedFile()] } });
    const forms = screen.getAllByRole("button", { name: SEND });
    const oldForm = forms[changedPerson ? 0 : 1]!.closest("form")!;
    fireEvent.submit(oldForm);
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(1));
    const next = structuredClone(current);
    if (changedPerson) next.person_payee.submission_id = "new-person-submission";
    else if (change === "vehicle-id") next.vehicles[0]!.vehicle_id = "different-vehicle";
    else next.vehicles[0]!.submission_id = "new-car-submission";
    fetchMock.mockResolvedValueOnce(Response.json({ id: "auxiliary-renewal" }));
    fetchMock.mockResolvedValueOnce(Response.json(next));
    const refreshed = new Promise<void>((resolve) => {
      mocks.refresh.mockImplementationOnce(() => resolve());
    });
    // The refresh signal follows setDocuments, but only act also commits the
    // keyed form replacement and its cleanup before the old upload completes.
    await act(async () => {
      fireEvent.submit(forms[changedPerson ? 1 : 0]!.closest("form")!);
      await refreshed;
    });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(oldForm).not.toBeInTheDocument();
    expect(screen.getByLabelText(label)).not.toBe(oldInput);
    await act(async () => {
      release("old-record-file");
    });
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]![1].body).not.toContain("old-record-file");
  },
);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("shows each recorded outcome, only failed uploads, no filenames or saved identity/bank fields", async () => {
  render(<DocumentRenewals {...OWNER} />);
  expect(screen.getByRole("status")).toHaveAccessibleName("Loading your documents");
  await screen.findByText("Hard to read. Upload a clearer photo.");
  expect(screen.getByText("Expired on 3 Oct. Upload a current one.")).toBeTruthy();
  // Accepted papers need nothing, so only the two asked for are named.
  expect(screen.queryByText(/accepted/i)).toBeNull();
  expect(screen.queryByText("Car registration")).toBeNull();
  expect(screen.getAllByText(/Your other documents stay as they are\./)).toHaveLength(2);
  expect(screen.getByLabelText("Driving licence")).toBeTruthy();
  expect(screen.getByLabelText("Insurance")).toBeTruthy();
  // Why each is asked for is read before choosing a file.
  expect(screen.getByLabelText("Driving licence")).toHaveAccessibleDescription(
    "Hard to read. Upload a clearer photo.",
  );
  expect(screen.getByRole("button", { name: "Send new documents" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Send car documents" })).toBeVisible();
  expect(screen.queryByLabelText("NIN")).toBeNull();
  expect(screen.queryByLabelText("Bank account number")).toBeNull();
  expect(screen.queryByLabelText("Your photo")).toBeNull();
  expect(screen.queryByText(/\.png|No file chosen|Choose File/)).toBeNull();
  // Said once for the driver, not again for the car.
  expect(screen.getAllByText(/You can't start trips/)).toHaveLength(1);
});
it("offers a named bank list only for rejected bank details", async () => {
  fetchMock.mockResolvedValue(
    Response.json({
      ...documents,
      person_payee: {
        ...documents.person_payee,
        replace_bank: true,
        documents: { driver_license: { status: "accepted" } },
      },
      vehicles: [],
    }),
  );
  fetchMock.mockImplementation(async (url: string) =>
    url.includes("/banks")
      ? Response.json([{ code: "058", name: "GTBank" }])
      : Response.json({
          ...documents,
          person_payee: {
            ...documents.person_payee,
            replace_bank: true,
            documents: { driver_license: { status: "accepted" } },
          },
          vehicles: [],
        }),
  );
  render(<DocumentRenewals {...OWNER} />);
  await screen.findByRole("option", { name: "GTBank" });
  expect(screen.getByRole("option", { name: "GTBank" })).toHaveValue("058");
  expect(screen.queryByLabelText("Bank code")).toBeNull();
  expect(screen.queryByLabelText("NIN")).toBeNull();
  expect(screen.queryByLabelText("Driving licence")).toBeNull();
});
it.each([
  [
    { status: "approved", bank_account_verified: true },
    "Bank account verified. To change it, contact Terrax Media.",
  ],
  [
    { status: "approved", bank_account_verified: false },
    "Terrax Media is checking your bank account.",
  ],
  [
    { status: "pending_review", bank_account_verified: false },
    "Terrax Media is checking your bank account.",
  ],
  [{ status: "not_submitted", bank_account_verified: false }, "Bank account not added yet."],
  [
    { status: "rejected", bank_account_verified: false },
    "Your bank account will be checked when you send your updated details.",
  ],
])("shows the bank status line for %o", async (stage, line) => {
  fetchMock.mockResolvedValue(
    Response.json({
      person_payee: {
        agreement_version: "2",
        agreement_accepted_at: "2026-10-12T12:00:00Z",
        documents: {},
        ...stage,
      },
      vehicles: [],
    }),
  );
  render(<DocumentRenewals {...OWNER} />);
  const heading = await screen.findByRole("heading", { name: "Your documents" });
  await waitFor(() => expect(heading.parentElement).toHaveTextContent(line));
});

it("leaves rejected bank details to the replacement message", async () => {
  fetchMock.mockImplementation(async (url: string) =>
    url.includes("/banks")
      ? Response.json([])
      : Response.json({
          person_payee: {
            ...documents.person_payee,
            reason_code: "bank_account_mismatch",
            replace_bank: true,
            documents: {},
          },
          vehicles: [],
        }),
  );
  render(<DocumentRenewals {...OWNER} />);
  expect(await screen.findByText(/Bank details did not match/)).toBeVisible();
  expect(screen.queryByText(/Bank account verified|checking your bank account/)).toBeNull();
});

const approved = {
  ...documents.person_payee,
  status: "approved",
  reason_code: null,
  documents: { driver_license: { status: "accepted" }, driver_photo: { status: "accepted" } },
};

it("says a fleet is paid, and asks its driver for no bank details", async () => {
  fetchMock.mockResolvedValue(Response.json({ person_payee: approved, vehicles: [] }));
  render(<DocumentRenewals {...OWNER} fleetName="Eko Cabs" />);
  expect(await screen.findByText("All documents accepted.")).toBeVisible();
  expect(screen.getByText("Paid to Eko Cabs. Ask them for your share.")).toBeVisible();
  expect(screen.queryByRole("button", { name: SEND })).toBeNull();
});

it("asks a driver who left a fleet for bank details, with their papers kept", async () => {
  fetchMock.mockImplementation(async (url: string) =>
    url.includes("/banks")
      ? Response.json([])
      : Response.json({ person_payee: { ...approved, replace_bank: true }, vehicles: [] }),
  );
  render(<DocumentRenewals {...OWNER} />);
  expect(await screen.findByText(/You're no longer in a fleet/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Send bank details" })).toBeVisible();
  // What is asked comes before what is already fine.
  expect(
    screen
      .getByText(/You're no longer in a fleet/)
      .compareDocumentPosition(screen.getByText("All documents accepted.")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.queryByLabelText("Driving licence")).toBeNull();
});

it("takes the first papers of a car staff added", async () => {
  const added = { vehicle_id: "new-car", plate_number: "ABC-123", status: "not_submitted" };
  fetchMock.mockImplementation(async () =>
    Response.json({ person_payee: approved, vehicles: [added] }),
  );
  render(<DocumentRenewals {...OWNER} fleetName="Eko Cabs" />);
  for (const label of ["Car registration", "Insurance", "Car photo"])
    fireEvent.change(await screen.findByLabelText(label), { target: { files: [selectedFile()] } });
  fireEvent.submit(screen.getByRole("button", { name: "Send car documents" }).closest("form")!);
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
  const [url, init] = fetchMock.mock.calls.find(([, options]) => options?.method === "POST")!;
  expect(url).toContain("new-car");
  expect(JSON.parse(init.body)).not.toHaveProperty("expected_submission_id");
});

const CAR = {
  id: "vehicle",
  driver_profile_id: "profile",
  plate_number: "ABJ-714-KM",
  vehicle_type: "car",
  status: "active",
  work_ready: true,
  work_block: null,
  year: 2021,
  make: "Toyota",
  model: "Corolla",
  color: "Silver",
} as unknown as React.ComponentProps<typeof DocumentRenewals>["vehicles"][number];

it("puts each car's papers with the car, and names only what is wrong with it (D221)", async () => {
  const other = { ...CAR, id: "other", plate_number: "XYZ-9", color: null };
  const expired = { ...CAR, work_ready: false, work_block: "car_approval_expired" as const };
  fetchMock.mockResolvedValue(
    Response.json({ person_payee: approved, vehicles: documents.vehicles }),
  );
  render(<DocumentRenewals {...OWNER} vehicles={[expired, other]} carCount={23} />);

  const car = within(screen.getByRole("region", { name: "ABJ-714-KM" }));
  expect(car.getByText("2021 Toyota Corolla Silver")).toBeVisible();
  expect(car.getByText("Approval expired")).toBeVisible();
  expect(await car.findByLabelText("Insurance")).toBeInTheDocument();
  expect(
    car.getByText(
      "You can't start trips in this car until Terrax Media approves it. You can finish a trip already in progress. You can continue with your other approved car.",
    ),
  ).toBeVisible();
  const ready = screen.getByRole("region", { name: "XYZ-9" });
  expect(ready).toHaveTextContent(/^XYZ-92021 Toyota Corolla$/);
  expect(screen.getByRole("heading", { name: "Your cars" })).toBeVisible();
  expect(screen.getByText("Showing 2 of 23 cars.")).toBeVisible();
});

it("says when there is no car, or nothing more is known about one", async () => {
  fetchMock.mockImplementation(async () => Response.json({ person_payee: approved, vehicles: [] }));
  const { unmount } = render(<DocumentRenewals {...OWNER} />);
  expect(screen.getByText("No car yet. Terrax Media adds it once it's approved.")).toBeVisible();
  unmount();
  const bare = { ...CAR, year: null, make: null, model: null, color: null };
  render(<DocumentRenewals {...OWNER} vehicles={[bare]} carCount={1} />);
  expect(screen.getByText("Car details not added")).toBeVisible();
  await screen.findByText("All documents accepted.");
});

it("leaves a closed account's trips to the note above", async () => {
  render(<DocumentRenewals {...OWNER} closed />);
  await screen.findByLabelText("Driving licence");
  expect(screen.queryByText(/You can't start trips/)).toBeNull();
});

it("handles loading failure and retry", async () => {
  fetchMock.mockRejectedValueOnce(new Error("offline"));
  render(<DocumentRenewals {...OWNER} />);
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Hard to read. Upload a clearer photo.");
});
it("requests all fresh vehicle files after payload purge", async () => {
  fetchMock.mockResolvedValue(
    Response.json({
      person_payee: { status: "approved" },
      vehicles: [{ ...documents.vehicles[0], purged_at: "2026-10-07T10:00:00Z", documents: {} }],
    }),
  );
  render(<DocumentRenewals {...OWNER} />);
  await screen.findByLabelText("Car registration");
  expect(screen.getByLabelText("Insurance")).toBeTruthy();
  expect(screen.getByLabelText("Car photo")).toBeTruthy();
});
it.each(["driver_photo", "insurance"])(
  "offers the missing retained document (%s)",
  async (kind) => {
    const data = structuredClone(documents);
    const group = kind === "insurance" ? data.vehicles[0]!.documents : data.person_payee.documents;
    Object.assign(group, { [kind]: { status: "rejected", reason_code: "missing_evidence" } });
    fetchMock.mockResolvedValue(Response.json(data));
    render(<DocumentRenewals {...OWNER} />);
    await screen.findByText("Missing. Upload it.");
    expect(screen.getByLabelText(kind === "insurance" ? "Insurance" : "Your photo")).toBeTruthy();
  },
);
it("hides renewal controls while waiting and for approved documents", async () => {
  fetchMock.mockResolvedValue(
    Response.json({
      ...documents,
      person_payee: { status: "pending_review" },
      vehicles: [
        { vehicle_id: "v", status: "approved", documents: { insurance: { status: "accepted" } } },
      ],
    }),
  );
  render(<DocumentRenewals {...OWNER} />);
  expect(await screen.findByText("Being checked.")).toBeVisible();
  expect(screen.getByText("All documents accepted.")).toBeVisible();
  expect(screen.queryByRole("button", { name: SEND })).toBeNull();
});
it("offers zero-file renewal for an expired whole-car approval without relabelling accepted insurance", async () => {
  fetchMock.mockResolvedValue(
    Response.json({
      person_payee: { status: "approved" },
      vehicles: [
        {
          vehicle_id: "v",
          submission_id: "s",
          status: "expired",
          valid_until: "2026-10-03T10:00:00Z",
          documents: { insurance: { status: "accepted" } },
        },
      ],
    }),
  );
  render(<DocumentRenewals {...OWNER} />);
  await screen.findByText("Car approval expired on 3 Oct 2026.");
  expect(screen.getByText("All documents accepted.")).toBeTruthy();
  expect(screen.queryByLabelText("Insurance")).toBeNull();
  fireEvent.submit(screen.getByRole("button", { name: SEND }).closest("form")!);
  await waitFor(() =>
    expect(fetchMock.mock.calls.some((call) => call[1]?.method === "POST")).toBe(true),
  );
  expect(mocks.upload).not.toHaveBeenCalled();
});
function selectedFile() {
  const file = new File(["fictional document"], "secret-filename.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new ArrayBuffer(4) });
  const original = globalThis.crypto;
  vi.stubGlobal("crypto", {
    randomUUID: () => original.randomUUID(),
    subtle: { digest: async () => new ArrayBuffer(32) },
  });
  return file;
}
it.each([0, 1])(
  "retries one replacement without duplicate upload or changing the request (%s)",
  async (index) => {
    const file = selectedFile();
    render(<DocumentRenewals {...OWNER} />);
    await screen.findByText("Hard to read. Upload a clearer photo.");
    const form = screen.getAllByRole("button", { name: SEND })[index]!.closest("form")!;
    fireEvent.change(screen.getByLabelText(index ? "Insurance" : "Driving licence"), {
      target: { files: [file] },
    });
    fetchMock.mockRejectedValueOnce(new Error("Connection lost. Try again."));
    fireEvent.submit(form);
    await screen.findByText("Connection lost. Try again.");
    const firstBody = fetchMock.mock.calls.find((call) => call[1]?.method === "POST")![1].body;
    const body = JSON.parse(firstBody);
    expect(Object.keys(body).sort()).toEqual(
      [
        "client_request_id",
        "expected_submission_id",
        index ? "insurance_file_id" : "driver_license_file_id",
      ].sort(),
    );
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(Response.json({ id: "new" }));
    fetchMock.mockResolvedValueOnce(
      Response.json({
        person_payee: { status: "pending_review" },
        vehicles: [{ ...documents.vehicles[0], status: "pending_review", documents: {} }],
      }),
    );
    fireEvent.submit(form);
    await screen.findByText("Sent. Terrax Media will check it.");
    const posts = fetchMock.mock.calls.filter((call) => call[1]?.method === "POST");
    expect(posts[1]![1].body).toBe(firstBody);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  },
);
it("recovers a failed scan without submitting a revision", async () => {
  const file = selectedFile();
  mocks.upload.mockRejectedValueOnce(new Error("Choose another file."));
  render(<DocumentRenewals {...OWNER} />);
  await screen.findByText("Hard to read. Upload a clearer photo.");
  fireEvent.change(screen.getByLabelText("Driving licence"), { target: { files: [file] } });
  fireEvent.submit(screen.getAllByRole("button", { name: SEND })[0]!.closest("form")!);
  await screen.findByText("Choose another file.");
  expect(fetchMock.mock.calls.some((call) => call[1]?.method === "POST")).toBe(false);
});

it("reuses a completed renewal sibling and the unfinished file's progress on retry", async () => {
  fetchMock.mockResolvedValue(
    Response.json({
      ...documents,
      vehicles: [],
      person_payee: {
        ...documents.person_payee,
        documents: { driver_license: { status: "rejected" }, driver_photo: { status: "rejected" } },
      },
    }),
  );
  mocks.upload
    .mockResolvedValueOnce("license-clean")
    .mockRejectedValueOnce(new Error("Scan offline"));
  render(<DocumentRenewals {...OWNER} />);
  await screen.findByLabelText("Your photo");
  fireEvent.change(screen.getByLabelText("Driving licence"), {
    target: { files: [selectedFile()] },
  });
  fireEvent.change(screen.getByLabelText("Your photo"), {
    target: { files: [selectedFile()] },
  });
  const form = screen.getByRole("button", { name: SEND }).closest("form")!;
  fireEvent.submit(form);
  await screen.findByText("Scan offline");
  const unfinished = mocks.upload.mock.calls[1]!;
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  fireEvent.submit(form);
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true),
  );
  expect(mocks.upload).toHaveBeenCalledTimes(3);
  expect(mocks.upload.mock.calls[2]).toEqual(unfinished);
  const body = JSON.parse(
    fetchMock.mock.calls.find(([, init]) => init?.method === "POST")![1].body,
  );
  expect(body.driver_license_file_id).toBe("license-clean");
  expect(body.driver_photo_file_id).toBe("file-id");
});

it("does not reuse a renewal File replaced by a new File with identical contents", async () => {
  const get = FormData.prototype.get;
  vi.spyOn(FormData.prototype, "get").mockImplementation(function (this: FormData, name) {
    if (name === "driver_license")
      return (screen.getByLabelText("Driving licence") as HTMLInputElement).files![0]!;
    return get.call(this, name);
  });
  render(<DocumentRenewals {...OWNER} />);
  await screen.findByLabelText("Driving licence");
  fireEvent.change(screen.getByLabelText("Driving licence"), {
    target: { files: [selectedFile()] },
  });
  const form = screen.getAllByRole("button", { name: SEND })[0]!.closest("form")!;
  fetchMock.mockRejectedValueOnce(new Error("Submission offline"));
  fireEvent.submit(form);
  await screen.findByText("Submission offline");
  const first = mocks.upload.mock.calls[0]!;
  fireEvent.change(screen.getByLabelText("Driving licence"), {
    target: { files: [selectedFile()] },
  });
  fetchMock.mockRejectedValueOnce(new Error("Submission offline again"));
  fireEvent.submit(form);
  await screen.findByText("Submission offline again");
  expect(mocks.upload).toHaveBeenCalledTimes(2);
  expect(mocks.upload.mock.calls[1]![0]).not.toBe(first[0]);
  expect(mocks.upload.mock.calls[1]![1]).not.toBe(first[1]);
  expect(mocks.upload.mock.calls[1]![3]).not.toBe(first[3]);
});

it.each(["owner", "unmount", "logout"])(
  "fences renewal upload completion after %s changes",
  async (change) => {
    let release!: (id: string) => void;
    mocks.upload.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const view = render(<DocumentRenewals {...OWNER} />);
    await screen.findByLabelText("Driving licence");
    fireEvent.change(screen.getByLabelText("Driving licence"), {
      target: { files: [selectedFile()] },
    });
    fireEvent.submit(screen.getAllByRole("button", { name: SEND })[0]!.closest("form")!);
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(1));
    if (change === "owner") view.rerender(<DocumentRenewals {...OWNER} driverId="other-driver" />);
    else if (change === "unmount") view.unmount();
    else fireEvent(window, new Event("cardvert-driver-logout"));
    await act(async () => {
      release("late-old-owner-file");
    });
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect(mocks.refresh).not.toHaveBeenCalled();
  },
);

it("resumes renewal scanning through the real helper and sends only the clean ID", async () => {
  const real = await vi.importActual<typeof import("@/lib/files/onboarding-upload")>(
    "@/lib/files/onboarding-upload",
  );
  mocks.upload.mockImplementation(real.uploadDriverDocument);
  let firstScan = true;
  let sent = false;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === "/api/driver/documents")
      return Response.json(
        sent ? { person_payee: { status: "pending_review" }, vehicles: [] } : documents,
      );
    if (url === "/api/driver/files/uploads")
      return Response.json({
        upload_id: "original",
        upload: { url: "https://storage/renewal", fields: {} },
      });
    if (url === "https://storage/renewal") return new Response(null, { status: 204 });
    if (url.endsWith("/confirm")) return Response.json({ id: "received", scan_status: "pending" });
    if (url === "/api/driver/files/received") {
      if (firstScan) {
        firstScan = false;
        throw new Error("Scan offline");
      }
      return Response.json({ scan_status: "clean" });
    }
    expect(JSON.parse(init!.body as string).driver_license_file_id).toBe("received");
    sent = true;
    return Response.json({ id: "new-submission" });
  });
  render(<DocumentRenewals {...OWNER} />);
  await screen.findByLabelText("Driving licence");
  fireEvent.change(screen.getByLabelText("Driving licence"), {
    target: { files: [selectedFile()] },
  });
  const form = screen.getAllByRole("button", { name: SEND })[0]!.closest("form")!;
  fireEvent.submit(form);
  await screen.findByText("Scan offline");
  expect(sent).toBe(false);
  fireEvent.submit(form);
  await screen.findByText("Sent. Terrax Media will check it.");
  const urls = fetchMock.mock.calls.map(([url]) => url);
  expect(urls.filter((url) => url === "/api/driver/files/uploads")).toHaveLength(1);
  expect(urls.filter((url) => url === "https://storage/renewal")).toHaveLength(1);
  expect(urls.filter((url) => url.endsWith("/confirm"))).toHaveLength(1);
  expect(urls.filter((url) => url === "/api/driver/files/received")).toHaveLength(2);
});

it("tells a fleet's driver whose name the registration carries, only where it is asked for", async () => {
  const rule = "The registration papers must be in the name of Eko Cabs.";
  const { unmount } = render(<DocumentRenewals {...OWNER} fleetName="Eko Cabs" />);
  await screen.findByLabelText("Insurance");
  expect(screen.queryByText(rule)).toBeNull();
  unmount();
  const all = structuredClone(documents);
  all.vehicles[0]!.documents.registration = { status: "rejected" };
  fetchMock.mockImplementation(async () => Response.json(all));
  const fleet = render(<DocumentRenewals {...OWNER} fleetName="Eko Cabs" />);
  await screen.findByLabelText("Car registration");
  expect(screen.getByText(rule)).toBeVisible();
  fleet.unmount();
  render(<DocumentRenewals {...OWNER} />);
  await screen.findByLabelText("Car registration");
  expect(screen.queryByText(/must be in the name of/)).toBeNull();
});
