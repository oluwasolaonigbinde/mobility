import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DetailsToSend } from "@/lib/apply/continuation";
import { PersonPayeeForm } from "./person-payee-form";

const ACCESS_TOKEN = "application-access-capability-secret";

describe("PersonPayeeForm", () => {
  beforeEach(() => {
    vi.stubGlobal("crypto", {
      randomUUID: vi.fn(() => "00000000-0000-4000-8000-0000000000aa"),
      subtle: { digest: vi.fn(async () => new Uint8Array(32).buffer) },
    });
    let upload = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/apply/onboarding/banks")
          return Response.json([{ code: "058", name: "GTBank" }]);
        if (url === "/api/apply/onboarding/account-name")
          return Response.json({
            outcome: "unavailable",
            bank_check_receipt: "fallback-receipt",
          });
        if (url === "/api/apply/onboarding/uploads") {
          upload += 1;
          return Response.json({
            upload_id: `00000000-0000-4000-8000-00000000000${upload}`,
            upload: {
              url: `https://storage.test/${upload}`,
              fields: { key: `private-${upload}` },
            },
          });
        }
        if (url.startsWith("https://storage.test/")) return new Response(null, { status: 204 });
        if (url.includes("/confirm")) {
          return Response.json({
            id: `00000000-0000-4000-8000-00000000001${upload}`,
            scan_status: "pending",
          });
        }
        if (url.includes("/status")) {
          return Response.json({ id: "safe-file", scan_status: "clean" });
        }
        if (url === "/api/apply/onboarding/person-payee") {
          return Response.json({
            status: "pending_review",
            version: 1,
            masked_nin: "*******8901",
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
  });

  it("uploads two private files and records consent, waits for clean scans and never echoes identity", async () => {
    const onSent = vi.fn();
    render(
      <PersonPayeeForm accessToken={ACCESS_TOKEN} fleetName={null} toSend={null} onSent={onSent} />,
    );
    expect(screen.queryByLabelText("Signed agreement")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Code from your email")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Read the full agreement" })).toHaveAttribute(
      "href",
      "/apply/agreement/2",
    );
    fireEvent.change(screen.getByLabelText("NIN (11 digits)"), {
      target: { value: "12345678901" },
    });
    fireEvent.change(screen.getByLabelText("Account number (10 digits)"), {
      target: { value: "0123456789" },
    });
    await screen.findByRole("option", { name: "GTBank" });
    fireEvent.change(screen.getByLabelText("Bank"), {
      target: { value: "058" },
    });
    fireEvent.change(await screen.findByLabelText("Name on bank account"), {
      target: { value: "Test Driver" },
    });
    fireEvent.click(screen.getByLabelText("I agree"));
    fireEvent.change(screen.getByLabelText("Driving licence"), {
      target: {
        files: [new File(["licence"], "licence.png", { type: "image/png" })],
      },
    });
    fireEvent.change(screen.getByLabelText("Photo of you"), {
      target: {
        files: [new File(["photo"], "photo.png", { type: "image/png" })],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send my details" }));

    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/email you when/)).toBeNull();
    expect(screen.queryByText(/\*{7}8901/)).not.toBeInTheDocument();
    expect(screen.queryByText("12345678901")).not.toBeInTheDocument();
    expect(screen.queryByText("0123456789")).not.toBeInTheDocument();
    const calls = vi.mocked(fetch).mock.calls;
    const mutationBodies = calls
      .map(([, init]) => (typeof init?.body === "string" ? JSON.parse(init.body) : null))
      .filter(Boolean);
    expect(mutationBodies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          application_access_token: ACCESS_TOKEN,
          agreement_version: "2",
          agreement_accepted: true,
          bank_check_receipt: "fallback-receipt",
        }),
      ]),
    );
    expect(mutationBodies.some((body) => "application_reference" in body)).toBe(false);
  });

  it("asks a fleet's driver for no bank details and sends none", async () => {
    const onSent = vi.fn();
    render(
      <PersonPayeeForm
        accessToken={ACCESS_TOKEN}
        fleetName="Eko Cabs"
        toSend={null}
        onSent={onSent}
      />,
    );
    expect(screen.getByRole("heading", { name: "Your ID" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Bank details" })).toBeNull();
    fireEvent.change(screen.getByLabelText("NIN (11 digits)"), {
      target: { value: "12345678901" },
    });
    for (const label of ["Driving licence", "Photo of you"])
      fireEvent.change(screen.getByLabelText(label), {
        target: { files: [new File([label], "paper.png", { type: "image/png" })] },
      });
    fireEvent.click(screen.getByLabelText("I agree"));
    fireEvent.click(screen.getByRole("button", { name: "Send my details" }));
    await waitFor(() => expect(onSent).toHaveBeenCalled());
    const sent = vi
      .mocked(fetch)
      .mock.calls.find(([url]) => url === "/api/apply/onboarding/person-payee")!;
    const body = JSON.parse(String(sent[1]!.body));
    expect(Object.keys(body).filter((key) => /bank|account/.test(key))).toEqual([]);
  });

  it("hides the NIN until its eye is pressed, and never asks the browser to save it", () => {
    render(
      <PersonPayeeForm
        accessToken={ACCESS_TOKEN}
        fleetName={null}
        toSend={null}
        onSent={vi.fn()}
      />,
    );
    const nin = screen.getByLabelText("NIN (11 digits)");
    expect(nin).toHaveAttribute("type", "password");
    expect(nin).toHaveAttribute("autocomplete", "off");
    fireEvent.click(screen.getByRole("button", { name: "Show NIN" }));
    expect(nin).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Hide NIN" })).toBeInTheDocument();
  });

  it("says the first thing wrong, from the top down, and goes to it", async () => {
    render(
      <PersonPayeeForm
        accessToken={ACCESS_TOKEN}
        fleetName={null}
        toSend={null}
        onSent={vi.fn()}
      />,
    );
    await screen.findByRole("option", { name: "GTBank" });
    const send = () => fireEvent.click(screen.getByRole("button", { name: "Send my details" }));
    const nin = screen.getByLabelText("NIN (11 digits)");
    fireEvent.change(nin, { target: { value: "1234567890" } });
    send();
    expect(screen.getByRole("alert")).toHaveTextContent("Your NIN has 11 digits. Type it again.");
    expect(nin).toHaveAccessibleDescription("Your NIN has 11 digits. Type it again.");
    expect(nin).toHaveFocus();

    fireEvent.change(nin, { target: { value: "12345678901" } });
    send();
    expect(screen.getByRole("alert")).toHaveTextContent(/^Choose your bank/);
    expect(screen.getByLabelText("Bank")).toHaveFocus();
    fireEvent.change(screen.getByLabelText("Bank"), { target: { value: "058" } });
    send();
    expect(screen.getByLabelText("Account number (10 digits)")).toHaveFocus();
    fireEvent.change(screen.getByLabelText("Account number (10 digits)"), {
      target: { value: "0123456789" },
    });
    fireEvent.change(await screen.findByLabelText("Name on bank account"), {
      target: { value: "Test Driver" },
    });

    send();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Add your driving licence and a photo of you.",
    );
    expect(screen.getByLabelText("Driving licence")).toHaveFocus();
    for (const label of ["Driving licence", "Photo of you"])
      fireEvent.change(screen.getByLabelText(label), {
        target: { files: [new File([label], "paper.png", { type: "image/png" })] },
      });
    send();
    expect(screen.getByRole("alert")).toHaveTextContent("Read and agree to the driver agreement.");
    expect(screen.getByLabelText("I agree")).toHaveFocus();
    expect(
      vi.mocked(fetch).mock.calls.some(([url]) => /upload|person-payee/.test(String(url))),
    ).toBe(false);
  });

  it.each([
    [{ documents: ["driver_photo"], nin: false, bank: false, agreement: false }, ["Photo of you"]],
    [
      { documents: ["driver_license"], nin: false, bank: false, agreement: true },
      ["Driving licence", "I agree"],
    ],
    [{ documents: [], nin: true, bank: false, agreement: false }, ["NIN (11 digits)"]],
    [{ documents: [], nin: false, bank: true, agreement: false }, ["Bank"]],
  ] as [DetailsToSend, string[]][])("asks only for what staff ticked: %o", (toSend, asked) => {
    render(
      <PersonPayeeForm
        accessToken={ACCESS_TOKEN}
        fleetName={null}
        toSend={toSend}
        onSent={vi.fn()}
      />,
    );
    expect(
      screen.getByText("Send only what we ask for here. We keep the rest as you sent it."),
    ).toBeInTheDocument();
    for (const label of ["NIN (11 digits)", "Bank", "Driving licence", "Photo of you", "I agree"])
      expect(Boolean(screen.queryByLabelText(label)), label).toBe(asked.includes(label));
  });

  it("sends only the photo when only the photo was asked for", async () => {
    const onSent = vi.fn();
    render(
      <PersonPayeeForm
        accessToken={ACCESS_TOKEN}
        fleetName={null}
        toSend={{ documents: ["driver_photo"], nin: false, bank: false, agreement: false }}
        onSent={onSent}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Send my details" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Add a photo of you.");
    fireEvent.change(screen.getByLabelText("Photo of you"), {
      target: { files: [new File(["photo"], "photo.png", { type: "image/png" })] },
    });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send my details" }));
    await waitFor(() => expect(onSent).toHaveBeenCalled());
    const sent = vi
      .mocked(fetch)
      .mock.calls.find(([url]) => url === "/api/apply/onboarding/person-payee")!;
    expect(Object.keys(JSON.parse(String(sent[1]!.body))).sort()).toEqual([
      "application_access_token",
      "client_request_id",
      "driver_photo_file_id",
    ]);
  });

  it("clears a part's message when that part changes, and not before", async () => {
    render(
      <PersonPayeeForm
        accessToken={ACCESS_TOKEN}
        fleetName={null}
        toSend={null}
        onSent={vi.fn()}
      />,
    );
    await screen.findByRole("option", { name: "GTBank" });
    const send = () => fireEvent.click(screen.getByRole("button", { name: "Send my details" }));
    const nin = screen.getByLabelText("NIN (11 digits)");
    send();
    fireEvent.click(screen.getByLabelText("I agree"));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    fireEvent.change(nin, { target: { value: "12345678901" } });
    expect(screen.queryByRole("alert")).toBeNull();
    send();
    expect(screen.getByRole("alert")).toHaveTextContent(/^Choose your bank/);
    fireEvent.change(screen.getByLabelText("Bank"), { target: { value: "058" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
