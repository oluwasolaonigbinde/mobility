import { useState, type ReactElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadOnboardingFile } from "@/lib/files/onboarding-upload";
import { PersonPayeeForm } from "./person-payee-form";
import { VehicleForm } from "./vehicle-form";

vi.mock("@/lib/files/onboarding-upload", async (original) => ({
  ...(await original<object>()),
  uploadOnboardingFile: vi.fn(),
}));

vi.mock("@/components/driver/application-bank-details", async (original) => ({
  ...(await original<object>()),
  ApplicationBankDetails: () => (
    <>
      <input name="bank_code" value="058" readOnly />
      <input name="account_number" value="0123456789" readOnly />
      <input name="bank_check_receipt" value="receipt" readOnly />
      <input name="account_name" value="Test Driver" readOnly />
    </>
  ),
}));
/** Stands in for the application journey: the form goes once it has been sent. */
function UntilSent({ form }: { form: (onSent: () => void) => ReactElement }) {
  const [sent, setSent] = useState(false);
  return sent ? <p role="status">Sent</p> : form(() => setSent(true));
}
afterEach(() => vi.unstubAllGlobals());
const cases = [
  {
    show: () =>
      render(
        <UntilSent
          form={(sent) => (
            <PersonPayeeForm
              accessToken="first-access"
              fleetName={null}
              toSend={null}
              onSent={sent}
            />
          )}
        />,
      ),
    files: ["Driving licence", "Photo of you"],
    field: "driver_license_file_id",
  },
  {
    show: () =>
      render(
        <UntilSent
          form={(sent) => (
            <VehicleForm accessToken="first-access" fleetName={null} cars={[]} onSent={sent} />
          )}
        />,
      ),
    files: ["Registration papers", "Insurance certificate", "Photo of the car"],
    field: "registration_file_id",
  },
];

describe.each(cases)("$field upload retry", ({ show, files, field }) => {
  beforeEach(() => {
    vi.mocked(uploadOnboardingFile).mockReset();
    vi.mocked(uploadOnboardingFile).mockImplementation(
      async (_token, file, key) => `${file.name}-${key}`,
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ error: { message: "Submission failed" } }, { status: 503 }),
        )
        .mockResolvedValue(Response.json({ status: "pending_review", version: 1 })),
    );
  });

  function setup() {
    show();
    files.forEach((label) =>
      fireEvent.change(screen.getByLabelText(label), {
        target: { files: [new File([label], "same.png", { type: "image/png" })] },
      }),
    );
    const year = screen.queryByLabelText("Year (2010 or newer)");
    if (year) fireEvent.change(year, { target: { value: "2015" } });
    const plate = screen.queryByLabelText("Plate number");
    if (plate) fireEvent.change(plate, { target: { value: "ABJ-714-KM" } });
    const nin = screen.queryByLabelText("NIN (11 digits)");
    if (nin) fireEvent.change(nin, { target: { value: "12345678901" } });
    const agreement = screen.queryByLabelText("I agree");
    if (agreement) fireEvent.click(agreement);
    return screen.getByRole("button", { name: /^Send my/ }).closest("form")!;
  }

  async function fail(form: HTMLFormElement) {
    fireEvent.submit(form);
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
  }

  it("shows which file failed to upload and which uploaded", async () => {
    vi.mocked(uploadOnboardingFile)
      .mockResolvedValueOnce("first-file")
      .mockRejectedValueOnce(new Error("A file didn't upload."))
      .mockResolvedValueOnce("third-file");
    const form = setup();
    fireEvent.submit(form);
    expect(await screen.findByRole("alert")).toHaveTextContent("A file didn't upload.");
    await waitFor(() => expect(screen.getAllByText("Uploaded")).toHaveLength(files.length - 1));
    expect(screen.getAllByText("Upload failed")).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reuses exact uploads and request identity on unchanged retry", async () => {
    const form = setup();
    await fail(form);
    fireEvent.submit(form);
    await screen.findByRole("status");
    expect(uploadOnboardingFile).toHaveBeenCalledTimes(files.length);
    expect(vi.mocked(fetch).mock.calls[1]![1]!.body).toEqual(
      vi.mocked(fetch).mock.calls[0]![1]!.body,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("rebinds uploads and submission identity after changing a file", async () => {
    const form = setup();
    await fail(form);
    fireEvent.change(screen.getByLabelText(files[0]!), {
      target: { files: [new File(["replacement"], "same.png", { type: "image/png" })] },
    });
    fireEvent.submit(form);
    await screen.findByRole("status");
    expect(uploadOnboardingFile).toHaveBeenCalledTimes(files.length + 1);
    const bodies = vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(init!.body as string));
    expect(bodies[1][field]).not.toEqual(bodies[0][field]);
    expect(bodies[1].client_request_id).not.toEqual(bodies[0].client_request_id);
    expect(
      vi.mocked(uploadOnboardingFile).mock.calls.every(([token]) => token === "first-access"),
    ).toBe(true);
  });

  it("cannot submit or cache stale uploads after a file changes in flight", async () => {
    {
      let release!: (id: string) => void;
      vi.mocked(uploadOnboardingFile).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      const form = setup();
      fireEvent.submit(form);
      await waitFor(() => expect(uploadOnboardingFile).toHaveBeenCalledTimes(files.length));
      fireEvent.change(screen.getByLabelText(files[0]!), {
        target: { files: [new File(["new"], "same.png", { type: "image/png" })] },
      });
      release("obsolete-file");
      await waitFor(() => expect(screen.getByRole("button", { name: /^Send my/ })).toBeEnabled());
      expect(fetch).not.toHaveBeenCalled();
      fireEvent.submit(form);
      await screen.findByRole("alert");
      expect(uploadOnboardingFile).toHaveBeenCalledTimes(files.length + 1);
      expect(JSON.parse(vi.mocked(fetch).mock.calls[0]![1]!.body as string)[field]).not.toBe(
        "obsolete-file",
      );
    }
  });

  it("treats a new same-content File as a replacement and retains clean siblings", async () => {
    const form = setup();
    await fail(form);
    const previous = vi.mocked(uploadOnboardingFile).mock.calls[0]!;
    fireEvent.change(screen.getByLabelText(files[0]!), {
      target: { files: [new File([files[0]!], "same.png", { type: "image/png" })] },
    });
    fireEvent.submit(form);
    await screen.findByRole("status");
    expect(uploadOnboardingFile).toHaveBeenCalledTimes(files.length + 1);
    const replacement = vi.mocked(uploadOnboardingFile).mock.calls[files.length]!;
    expect(replacement[1]).not.toBe(previous[1]);
    expect(replacement[2]).not.toBe(previous[2]);
  });

  it.each(["logout", "unmount"])("fences late upload results after %s", async (end) => {
    let release!: (id: string) => void;
    vi.mocked(uploadOnboardingFile).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const form = setup();
    fireEvent.submit(form);
    await waitFor(() => expect(uploadOnboardingFile).toHaveBeenCalledTimes(files.length));
    if (end === "logout") fireEvent(window, new Event("cardvert-driver-logout"));
    else cleanup();
    await act(async () => {
      release("late-file");
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("retries only the failed file while coalescing a sibling still running after rejection", async () => {
    let release!: (id: string) => void;
    vi.mocked(uploadOnboardingFile)
      .mockRejectedValueOnce(new Error("upload offline"))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
    const form = setup();
    fireEvent.submit(form);
    await screen.findByText("upload offline");
    fireEvent.submit(form);
    await waitFor(() => expect(uploadOnboardingFile).toHaveBeenCalledTimes(files.length + 1));
    release("continuing-sibling");
    await screen.findByText("Something went wrong. Try again.");
    expect(uploadOnboardingFile).toHaveBeenCalledTimes(files.length + 1);
    fireEvent.submit(form);
    await screen.findByRole("status");
    expect(uploadOnboardingFile).toHaveBeenCalledTimes(files.length + 1);
    const body = JSON.parse(vi.mocked(fetch).mock.calls[1]![1]!.body as string);
    expect(Object.values(body)).toContain("continuing-sibling");
  });

  it("resumes a failed scan through the real helper without recreating any received uploads", async () => {
    const real = await vi.importActual<typeof import("@/lib/files/onboarding-upload")>(
      "@/lib/files/onboarding-upload",
    );
    vi.mocked(uploadOnboardingFile).mockImplementation(real.uploadOnboardingFile);
    const original = globalThis.crypto;
    vi.stubGlobal("crypto", {
      randomUUID: () => original.randomUUID(),
      subtle: { digest: async () => new ArrayBuffer(32) },
    });
    const form = setup();
    for (const label of files) {
      const file = (screen.getByLabelText(label) as HTMLInputElement).files![0]!;
      Object.defineProperty(file, "arrayBuffer", { value: async () => new ArrayBuffer(8) });
    }
    let intents = 0;
    let firstScan = true;
    const requests = vi.fn(async (url: string) => {
      if (url === "/api/apply/onboarding/uploads") {
        intents += 1;
        return Response.json({
          upload_id: `intent-${intents}`,
          upload: { url: `https://storage/${intents}`, fields: {} },
        });
      }
      if (url.startsWith("https://storage/")) return new Response(null, { status: 204 });
      if (url.endsWith("/confirm"))
        return Response.json({ id: url.split("/").at(-2)!, scan_status: "pending" });
      if (url.endsWith("/status")) {
        if (url.includes("intent-1") && firstScan) {
          firstScan = false;
          throw new Error("Scan connection lost");
        }
        return Response.json({ scan_status: "clean" });
      }
      return Response.json({ status: "pending_review", version: 1 });
    });
    vi.stubGlobal("fetch", requests);
    fireEvent.submit(form);
    await screen.findByText("Scan connection lost");
    await waitFor(() => expect(screen.getAllByText("Uploaded")).toHaveLength(files.length - 1));
    fireEvent.submit(form);
    await screen.findByRole("status");
    const urls = requests.mock.calls.map(([url]) => url);
    expect(urls.filter((url) => url === "/api/apply/onboarding/uploads")).toHaveLength(
      files.length,
    );
    expect(urls.filter((url) => url.startsWith("https://storage/"))).toHaveLength(files.length);
    expect(urls.filter((url) => url.endsWith("/confirm"))).toHaveLength(files.length);
    expect(urls.filter((url) => url.endsWith("/status"))).toHaveLength(files.length + 1);
    expect(urls.at(-1)).toBe(
      field === "driver_license_file_id"
        ? "/api/apply/onboarding/person-payee"
        : "/api/apply/onboarding/vehicle",
    );
  });
});

describe("car year", () => {
  it("refuses a missing or pre-2010 year before any file is uploaded, then sends 2010", async () => {
    vi.mocked(uploadOnboardingFile).mockReset();
    vi.mocked(uploadOnboardingFile).mockImplementation(async (_token, file) => `${file.name}-id`);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ status: "pending_review", version: 1 })),
    );
    render(
      <UntilSent
        form={(sent) => (
          <VehicleForm accessToken="access" fleetName={null} cars={[]} onSent={sent} />
        )}
      />,
    );
    for (const label of ["Registration papers", "Insurance certificate", "Photo of the car"])
      fireEvent.change(screen.getByLabelText(label), {
        target: { files: [new File([label], `${label}.png`, { type: "image/png" })] },
      });
    fireEvent.change(screen.getByLabelText("Plate number"), { target: { value: "ABJ-714-KM" } });
    const year = screen.getByLabelText("Year (2010 or newer)");
    expect(year).toBeRequired();
    const form = screen.getByRole("button", { name: /^Send my/ }).closest("form")!;
    for (const typed of ["", "2009"]) {
      fireEvent.change(year, { target: { value: typed } });
      fireEvent.submit(form);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Cardvert accepts cars from 2010 or newer.",
      );
      expect(year).toHaveAccessibleDescription("Cardvert accepts cars from 2010 or newer.");
      expect(year).toHaveFocus();
      await waitFor(() => expect(screen.getByRole("button", { name: /^Send my/ })).toBeEnabled());
    }
    expect(uploadOnboardingFile).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();

    fireEvent.change(year, { target: { value: "2010" } });
    fireEvent.submit(form);
    await screen.findByRole("status");
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]!.body))).toMatchObject({
      year: 2010,
      make: null,
      model: null,
      color: null,
    });
  });
});

describe("plate number", () => {
  const files = ["Registration papers", "Insurance certificate", "Photo of the car"];

  it("is asked for first, before any file is uploaded", () => {
    vi.mocked(uploadOnboardingFile).mockReset();
    render(<VehicleForm accessToken="access" fleetName={null} cars={[]} onSent={vi.fn()} />);
    const plate = screen.getByLabelText("Plate number");
    fireEvent.change(plate, { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: "Send my car" }));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(plate).toHaveAccessibleDescription("Enter your plate number as it appears on the car.");
    expect(plate).toHaveFocus();
    expect(uploadOnboardingFile).not.toHaveBeenCalled();
  });

  it.each([
    ["INVALID_PLATE_NUMBER", "Enter your plate number as it appears on the car."],
    [
      "DUPLICATE_VEHICLE_PLATE",
      "A car with this plate number is already registered. Check the plate number.",
    ],
  ])("says the server's %s at the field", async (code, message) => {
    vi.mocked(uploadOnboardingFile).mockReset();
    vi.mocked(uploadOnboardingFile).mockResolvedValue("file-id");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: { code } }, { status: 409 })),
    );
    render(<VehicleForm accessToken="access" fleetName={null} cars={[]} onSent={vi.fn()} />);
    const plate = screen.getByLabelText("Plate number");
    fireEvent.change(plate, { target: { value: "ABJ-714-KM" } });
    fireEvent.change(screen.getByLabelText("Year (2010 or newer)"), { target: { value: "2015" } });
    for (const label of files)
      fireEvent.change(screen.getByLabelText(label), {
        target: { files: [new File([label], `${label}.png`, { type: "image/png" })] },
      });
    fireEvent.click(screen.getByRole("button", { name: "Send my car" }));
    await waitFor(() => expect(plate).toHaveAccessibleDescription(message));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(plate).toHaveFocus();
  });
});

describe("a car sent before", () => {
  const NOTE = "If you change your car or its papers, we check it again before you can drive.";
  const car = (id: string) => ({ vehicle_id: id, plate_number: `PLATE-${id}`, status: "rejected" });

  it("fills in the only car's plate, and clears it for a different car", () => {
    render(
      <VehicleForm accessToken="access" fleetName={null} cars={[car("A")]} onSent={vi.fn()} />,
    );
    const plate = screen.getByLabelText("Plate number");
    expect(plate).toHaveValue("PLATE-A");
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "A different car" }));
    expect(plate).toHaveValue("");
    fireEvent.click(screen.getByRole("radio", { name: "PLATE-A" }));
    expect(plate).toHaveValue("PLATE-A");
  });

  it("asks which of several cars first, then fills in its plate", () => {
    render(
      <VehicleForm
        accessToken="access"
        fleetName={null}
        cars={[car("A"), car("B")]}
        onSent={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Plate number")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Send my car" }));
    expect(screen.getByRole("group")).toContainElement(screen.getByRole("alert"));
    expect(screen.getByRole("radio", { name: "PLATE-A" })).toHaveFocus();
    fireEvent.click(screen.getByRole("radio", { name: "PLATE-B" }));
    expect(screen.getByLabelText("Plate number")).toHaveValue("PLATE-B");
  });

  it("says nothing about changing a car to someone sending their first", () => {
    render(<VehicleForm accessToken="access" fleetName={null} cars={[]} onSent={vi.fn()} />);
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

describe("vehicle upload scope", () => {
  it("replaces cached uploads when selecting another owned car, then reuses that car's retry", async () => {
    vi.mocked(uploadOnboardingFile).mockReset();
    vi.mocked(uploadOnboardingFile).mockImplementation(
      async (_token, file, key) => `${file.name}-${key}`,
    );
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempts += 1;
        return attempts < 3
          ? Response.json({ error: { message: "Submission failed" } }, { status: 503 })
          : Response.json({ status: "pending_review", version: 1, vehicle_id: "car-b" });
      }),
    );
    render(
      <UntilSent
        form={(sent) => (
          <VehicleForm
            accessToken="access"
            fleetName={null}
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
      fireEvent.change(screen.getByLabelText(label), {
        target: { files: [new File([label], `${label}.png`, { type: "image/png" })] },
      });
    fireEvent.change(screen.getByLabelText("Year (2010 or newer)"), { target: { value: "2015" } });
    fireEvent.click(screen.getByRole("radio", { name: /CAR-A/ }));
    const form = screen.getByRole("button", { name: /^Send my/ }).closest("form")!;
    const submissions = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url) === "/api/apply/onboarding/vehicle");
    fireEvent.submit(form);
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    expect(uploadOnboardingFile).toHaveBeenCalledTimes(3);
    const first = JSON.parse(String(submissions()[0]![1]!.body));
    expect(first.vehicle_id).toBe("car-a");

    fireEvent.click(screen.getByRole("radio", { name: /CAR-B/ }));
    expect(screen.queryAllByText("Uploaded")).toHaveLength(0);
    fireEvent.submit(form);
    await waitFor(() => expect(submissions()).toHaveLength(2));
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    const second = JSON.parse(String(submissions()[1]![1]!.body));
    expect(second.vehicle_id).toBe("car-b");
    expect(uploadOnboardingFile).toHaveBeenCalledTimes(6);
    for (const key of ["registration_file_id", "insurance_file_id", "vehicle_photo_file_id"])
      expect(second[key]).not.toBe(first[key]);
    for (let index = 0; index < 3; index += 1)
      expect(vi.mocked(uploadOnboardingFile).mock.calls[index + 3]![1]).toBe(
        vi.mocked(uploadOnboardingFile).mock.calls[index]![1],
      );

    fireEvent.submit(form);
    await screen.findByRole("status");
    expect(uploadOnboardingFile).toHaveBeenCalledTimes(6);
    expect(submissions()[2]![1]!.body).toBe(submissions()[1]![1]!.body);
  });
});

describe("the car form", () => {
  const show = (fleetName: string | null) =>
    render(<VehicleForm accessToken="access" fleetName={fleetName} cars={[]} onSent={vi.fn()} />);

  it("tells a fleet's driver whose name the papers carry, right above them", () => {
    const { unmount } = show("Eko Cabs");
    const rule = screen.getByText("The registration papers must be in the name of Eko Cabs.");
    expect(rule.nextElementSibling).toContainElement(screen.getByLabelText("Registration papers"));
    unmount();
    show(null);
    expect(screen.queryByText(/must be in the name of/)).toBeNull();
  });

  it("clears a part's message when that part changes, and not before", () => {
    show(null);
    const send = () => fireEvent.click(screen.getByRole("button", { name: "Send my car" }));
    send();
    expect(screen.getByRole("alert")).toHaveTextContent(/^Enter your plate number/);
    fireEvent.change(screen.getByLabelText("Colour (optional)"), { target: { value: "Red" } });
    expect(screen.getByRole("alert")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Plate number"), { target: { value: "ABJ-714-KM" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(screen.getByLabelText("Year (2010 or newer)"), { target: { value: "2015" } });
    send();
    expect(screen.getByRole("alert")).toHaveTextContent(/^Add all three files/);
    fireEvent.change(screen.getByLabelText("Insurance certificate"), {
      target: { files: [new File(["paper"], "paper.png", { type: "image/png" })] },
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
