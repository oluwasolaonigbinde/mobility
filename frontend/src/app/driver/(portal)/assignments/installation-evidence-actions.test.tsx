import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  upload: vi.fn(),
  postJson: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("@/lib/files/installation-evidence-upload", () => ({
  uploadInstallationImage: mocks.upload,
  postJson: mocks.postJson,
}));

import type { DriverAssignment } from "@/lib/driver/assignments";
import { START_TRIP } from "@/lib/driver/campaign-journey";
import { InstallationEvidenceActions } from "./installation-evidence-actions";

const ASSIGNMENT_ID = "00000000-0000-4000-8000-000000000001";
const job = (over: object = {}) =>
  ({ id: ASSIGNMENT_ID, car_design: null, new_design: null, ...over }) as DriverAssignment;
const task = { line: "Take one photo of each side of the car.", afterFitting: false };

describe("InstallationEvidenceActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const values = new Map<string, string>();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        clear: () => values.clear(),
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });
    window.localStorage.setItem(
      "cardvert-installation-device-id",
      "00000000-0000-4000-8000-000000000002",
    );
  });

  it("uploads every configured view before submitting one bound revision", async () => {
    const user = userEvent.setup();
    mocks.upload.mockResolvedValueOnce("front-file").mockResolvedValueOnce("close-file");
    mocks.postJson.mockResolvedValue({ id: "submission" });
    const { container } = render(
      <InstallationEvidenceActions
        drive={null}
        a={job()}
        requiredViews={["front", "close_up"]}
        task={task}
      />,
    );
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    await user.upload(inputs[0]!, new File(["front"], "front.png", { type: "image/png" }));
    await user.upload(inputs[1]!, new File(["close"], "close.png", { type: "image/png" }));
    await user.click(screen.getByRole("button", { name: "Send installation photos" }));

    await waitFor(() => expect(mocks.postJson).toHaveBeenCalledTimes(1));
    expect(mocks.upload).toHaveBeenCalledTimes(2);
    expect(mocks.postJson).toHaveBeenCalledWith(
      `/api/driver/assignments/${ASSIGNMENT_ID}/installation-evidence`,
      expect.objectContaining({
        device_id: "00000000-0000-4000-8000-000000000002",
        photos: [
          { view: "front", stored_file_id: "front-file" },
          { view: "close_up", stored_file_id: "close-file" },
        ],
      }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Photos sent to Terrax Media for review.",
    );
  });

  it("waits behind one button until the car is fitted", async () => {
    const user = userEvent.setup();
    render(
      <InstallationEvidenceActions
        drive={null}
        a={job()}
        requiredViews={["front"]}
        task={{ ...task, afterFitting: true }}
      />,
    );
    expect(screen.queryByText(task.line)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Send photos after the fitting" }));
    expect(screen.getByText(task.line)).toBeVisible();
    expect(screen.getByRole("button", { name: "Send installation photos" })).toBeVisible();
  });

  it("keeps one main button: an open photo form comes before the trip", async () => {
    const user = userEvent.setup();
    render(
      <InstallationEvidenceActions
        a={job()}
        requiredViews={["front"]}
        task={{ ...task, afterFitting: true }}
        drive={START_TRIP}
      />,
    );
    const start = () => screen.getByRole("link", { name: "Start trip" });
    expect(start()).toHaveAttribute("href", "/driver/track");
    expect(start()).toHaveClass("bg-amber");
    await user.click(screen.getByRole("button", { name: "Send photos after the fitting" }));
    expect(start()).not.toHaveClass("bg-amber");
    expect(screen.getByRole("button", { name: "Send installation photos" })).toHaveClass(
      "bg-amber",
    );
  });

  it("names only the missing views before any upload", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <InstallationEvidenceActions
        drive={null}
        a={job()}
        requiredViews={["front", "back", "close_up"]}
        task={task}
      />,
    );
    await user.upload(
      container.querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(["front"], "front.png", { type: "image/png" }),
    );
    await user.click(screen.getByRole("button", { name: "Send installation photos" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Back");
    expect(alert).toHaveTextContent("Close");
    expect(alert).not.toHaveTextContent("Front");
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.postJson).not.toHaveBeenCalled();
  });

  it("shows nothing while no photos are asked for", () => {
    const { container } = render(
      <InstallationEvidenceActions
        drive={null}
        a={job()}
        requiredViews={["front", "back"]}
        task={null}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows a refusal as plain text before the photos", () => {
    const line = "Your photos weren't approved: <strong>Retake the close-up.</strong>";
    const { container } = render(
      <InstallationEvidenceActions
        drive={null}
        a={job()}
        requiredViews={["front"]}
        task={{ line, afterFitting: false }}
      />,
    );
    const message = screen.getByText(line);
    expect(message).toBeVisible();
    expect(container.querySelector("strong")).toBeNull();
    expect(
      message.compareDocumentPosition(container.querySelector('input[type="file"]')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

it("asks which design is in the photos, with no answer chosen, and sends the answer", async () => {
  const user = userEvent.setup();
  vi.clearAllMocks();
  mocks.upload.mockResolvedValue("front-file");
  mocks.postJson.mockResolvedValue({ id: "submission" });
  const { container } = render(
    <InstallationEvidenceActions
      drive={null}
      a={job({
        car_design: { id: "old", creative_type: "image" },
        new_design: { id: "new", creative_type: "image" },
      })}
      requiredViews={["front"]}
      task={task}
    />,
  );
  const question = screen.getByRole("group", {
    name: "Which design is on your car in these photos?",
  });
  const answers = within(question).getAllByRole("radio");
  expect(answers).toHaveLength(2);
  for (const answer of answers) expect(answer).not.toBeChecked();
  await user.upload(
    container.querySelector<HTMLInputElement>('input[type="file"]')!,
    new File(["front"], "front.png", { type: "image/png" }),
  );
  await user.click(screen.getByRole("button", { name: "Send installation photos" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Choose which design is on your car in these photos.",
  );
  expect(mocks.upload).not.toHaveBeenCalled();

  await user.click(screen.getByRole("radio", { name: "The new design" }));
  await user.click(screen.getByRole("button", { name: "Send installation photos" }));
  await waitFor(() =>
    expect(mocks.postJson).toHaveBeenCalledWith(
      `/api/driver/assignments/${ASSIGNMENT_ID}/installation-evidence`,
      expect.objectContaining({ creative_id: "new" }),
    ),
  );
});

it("starts empty again after sending", async () => {
  const user = userEvent.setup();
  vi.clearAllMocks();
  mocks.upload.mockResolvedValue("front-file");
  mocks.postJson.mockResolvedValue({ id: "submission" });
  const { container } = render(
    <InstallationEvidenceActions drive={null} a={job()} requiredViews={["front"]} task={task} />,
  );
  await user.upload(
    container.querySelector<HTMLInputElement>('input[type="file"]')!,
    new File(["front"], "front.png", { type: "image/png" }),
  );
  await user.click(screen.getByRole("button", { name: "Send installation photos" }));
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Photos sent to Terrax Media for review.",
  );
  expect(screen.queryByText("front.png")).toBeNull();
  expect(screen.queryByText("Uploaded")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Send installation photos" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Add these photos before sending");
  expect(mocks.postJson).toHaveBeenCalledOnce();
});

it("uses an answer only while its question shows and the job still has that design", async () => {
  const user = userEvent.setup();
  vi.clearAllMocks();
  mocks.upload.mockResolvedValue("front-file");
  mocks.postJson.mockResolvedValue({ id: "submission" });
  const design = (id: string) => ({ id, creative_type: "image" });
  const photos = (car: string, next: string | null) => (
    <InstallationEvidenceActions
      drive={null}
      a={job({ car_design: design(car), new_design: next && design(next) })}
      requiredViews={["front"]}
      task={task}
    />
  );
  const { container, rerender } = render(photos("a", "b"));
  await user.click(screen.getByRole("radio", { name: "The old design" }));
  await user.upload(
    container.querySelector<HTMLInputElement>('input[type="file"]')!,
    new File(["front"], "front.png", { type: "image/png" }),
  );

  rerender(photos("b", "c"));
  for (const answer of screen.getAllByRole("radio")) expect(answer).not.toBeChecked();
  await user.click(screen.getByRole("button", { name: "Send installation photos" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Choose which design");
  expect(mocks.postJson).not.toHaveBeenCalled();

  rerender(photos("b", null));
  expect(screen.queryByRole("radio")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Send installation photos" }));
  await waitFor(() => expect(mocks.postJson).toHaveBeenCalledOnce());
  expect(mocks.postJson.mock.calls[0]![1]).toMatchObject({ creative_id: undefined });
});
