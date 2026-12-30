import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApplicationBankDetails, checkedBankDetails } from "./application-bank-details";
import { BankPicker } from "./bank-picker";

const banks = [
  { code: "999992", name: "OPay" },
  { code: "50515", name: "Moniepoint" },
  { code: "058", name: "GTBank" },
  { code: "035", name: "Wema Bank" },
];
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("/banks")
        ? Response.json(banks)
        : Response.json({
            outcome: "resolved",
            account_name: "TEST DRIVER",
            bank_check_receipt: "signed-check",
          }),
    ),
  );
});

async function fill() {
  await screen.findByRole("option", { name: "OPay" });
  fireEvent.change(screen.getByLabelText("Bank"), {
    target: { value: "999992" },
  });
  fireEvent.change(screen.getByLabelText("Account number (10 digits)"), {
    target: { value: "0123456789" },
  });
}

it("recovers a failed bank list fetch with the same picker", async () => {
  vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
  render(<BankPicker />);
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Bank")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("option", { name: "OPay" });
  expect(screen.getByLabelText("Bank")).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("retries an account check failure without granting manual entry", async () => {
  let checks = 0;
  vi.mocked(fetch).mockImplementation(async (url) => {
    if (String(url).endsWith("/banks")) return Response.json(banks);
    if (++checks === 1)
      return Response.json({ error: { message: "Try again later" } }, { status: 503 });
    return Response.json({
      outcome: "resolved",
      account_name: "TEST DRIVER",
      bank_check_receipt: "retry-check",
    });
  });
  render(<ApplicationBankDetails accessToken="private-code" onChanged={vi.fn()} />);
  await fill();
  await screen.findByRole("alert");
  expect(screen.queryByLabelText("Name on bank account")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("TEST DRIVER");
  expect(checks).toBe(2);
});

it("searches the full shared list and keeps popular banks first", async () => {
  render(<BankPicker />);
  await screen.findByRole("option", { name: "OPay" });
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
    "Choose your bank",
    "OPay",
    "Moniepoint",
    "GTBank",
    "Wema Bank",
  ]);
  fireEvent.change(screen.getByLabelText("Search banks"), {
    target: { value: "wema" },
  });
  expect(screen.queryByRole("option", { name: "OPay" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Bank"), { target: { value: "035" } });
  expect(screen.getByLabelText("Bank")).toHaveValue("035");
  fireEvent.change(screen.getByLabelText("Search banks"), {
    target: { value: "missing" },
  });
  expect(screen.getByRole("status")).toHaveTextContent("No banks found");
});

it("shows the resolved name and binds confirmation until an account edit", async () => {
  const { container } = render(
    <ApplicationBankDetails accessToken="private-code" onChanged={vi.fn()} />,
  );
  await fill();
  await screen.findByText("TEST DRIVER");
  expect(screen.queryByLabelText("Name on bank account")).toBeNull();
  expect(
    container.querySelector<HTMLInputElement>("input[name=account_name_confirmed]")!.value,
  ).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "This is me" }));
  expect(
    container.querySelector<HTMLInputElement>("input[name=account_name_confirmed]")!.value,
  ).toBe("true");
  // Once answered, only the button gives way to the answer.
  expect(screen.getAllByRole("status").map((line) => line.textContent)).toEqual([
    "Account name TEST DRIVER",
    "Confirmed",
  ]);
  expect(screen.queryByRole("button", { name: "This is me" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Account number (10 digits)"), {
    target: { value: "012345678" },
  });
  expect(screen.queryByText("TEST DRIVER")).toBeNull();
  expect(container.querySelector<HTMLInputElement>("input[name=bank_check_receipt]")!.value).toBe(
    "",
  );
});

it("offers typed name only after the server reports unavailable", async () => {
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).endsWith("/banks")
      ? Response.json(banks)
      : Response.json({
          outcome: "unavailable",
          bank_check_receipt: "fallback",
        }),
  );
  render(<ApplicationBankDetails accessToken="private-code" onChanged={vi.fn()} />);
  await fill();
  expect(await screen.findByLabelText("Name on bank account")).toBeRequired();
  expect(screen.queryByRole("button", { name: "This is me" })).toBeNull();
});

it.each([
  ["BANK_CHECK_INVALID", 422, "Check your bank and account number again."],
  ["BANK_CHECK_LIMITED", 429, "Too many bank checks. Wait a few minutes."],
  ["BANK_CHECK_LIMITED", 503, "Too many bank checks. Wait a few minutes."],
])("does not offer typed name after %s (%s)", async (code, status, message) => {
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).endsWith("/banks")
      ? Response.json(banks)
      : Response.json({ error: { code, message: "untrusted backend detail" } }, { status }),
  );
  render(<ApplicationBankDetails accessToken="private-code" onChanged={vi.fn()} />);
  await fill();
  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(screen.queryByLabelText("Name on bank account")).toBeNull();
});

it("discards an in-flight name result after the bank or access code changes", async () => {
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).endsWith("/banks")
      ? Response.json(banks)
      : new Promise((resolve) => {
          finish = resolve;
        }),
  );
  const { rerender } = render(
    <ApplicationBankDetails accessToken="first-code" onChanged={vi.fn()} />,
  );
  await fill();
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  rerender(<ApplicationBankDetails accessToken="second-code" onChanged={vi.fn()} />);
  finish(
    Response.json({
      outcome: "resolved",
      account_name: "STALE DRIVER",
      bank_check_receipt: "stale",
    }),
  );
  await waitFor(() => expect(screen.queryByText(/STALE DRIVER/)).toBeNull());
});

function search(text: string) {
  fireEvent.change(screen.getByLabelText("Search banks"), { target: { value: text } });
}

it("chooses the only bank left while typing, and clears it when the text stops matching", async () => {
  const onBank = vi.fn();
  const onEdit = vi.fn();
  render(
    <form onChange={onEdit}>
      <BankPicker onBank={onBank} />
    </form>,
  );
  await screen.findByRole("option", { name: "OPay" });
  search("m");
  expect(screen.getByLabelText("Bank")).toHaveValue("");
  // A search that changes no answer isn't an edit to the form.
  expect(onEdit).not.toHaveBeenCalled();
  search("mo");
  expect(screen.getByLabelText("Bank")).toHaveValue("50515");
  expect(onBank).toHaveBeenLastCalledWith("50515");
  expect(onEdit).toHaveBeenCalledOnce();
  search("missing");
  expect(screen.getByLabelText("Bank")).toHaveValue("");
  expect(onBank).toHaveBeenLastCalledWith("");
  search("");
  expect(screen.getByLabelText("Bank")).toHaveValue("");
});

it("never replaces a bank the person picked", async () => {
  render(<BankPicker />);
  await screen.findByRole("option", { name: "OPay" });
  fireEvent.change(screen.getByLabelText("Bank"), { target: { value: "058" } });
  search("mo");
  expect(screen.getByLabelText("Bank")).toHaveValue("058");
});

it("says what the bank details still need, one step at a time", () => {
  const details: Record<string, string> = {};
  const problem = (change: Record<string, string>) => {
    Object.assign(details, change);
    const form = new FormData();
    for (const [name, value] of Object.entries(details)) form.set(name, value);
    try {
      return checkedBankDetails(form);
    } catch (error) {
      return (error as Error).message;
    }
  };
  const both = "Choose your bank and enter your 10-digit account number.";
  expect(problem({})).toBe(both);
  expect(problem({ bank_code: "058", account_number: "012345678" })).toBe(both);
  expect(problem({ account_number: "0123456789" })).toBe("Wait while we check the account name.");
  expect(problem({ bank_check_outcome: "failed" })).toBe(
    "The account name isn't checked yet. Tap Try again.",
  );
  expect(problem({ bank_check_outcome: "unavailable", bank_check_receipt: "signed" })).toBe(
    "Enter the name on your bank account.",
  );
  expect(problem({ bank_check_outcome: "resolved", account_name: "ADA" })).toBe(
    "Confirm the account name.",
  );
  expect(problem({ account_name_confirmed: "true" })).toEqual({
    bank_code: "058",
    account_number: "0123456789",
    account_name: "ADA",
    bank_check_receipt: "signed",
    account_name_confirmed: true,
  });
});
