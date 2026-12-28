import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CompanyProfileForm } from "./company-profile-form";

const company = {
  name: "Demo Advertiser Ltd",
  billing_email: "billing@example.com",
  address_country_code: "NG",
} as Parameters<typeof CompanyProfileForm>[0]["company"];

it("groups every contact field under whose it is, with the saved values", () => {
  render(<CompanyProfileForm company={company} action={vi.fn()} />);
  const names = (group: string) =>
    [
      ...screen
        .getByRole("group", { name: group })
        .querySelectorAll<HTMLInputElement>("input, select"),
    ].map((field) => field.name);
  expect(names("Company")).toEqual(["name", "industry"]);
  expect(names("Billing contact")).toEqual([
    "billing_contact_name",
    "billing_email",
    "billing_contact_phone",
    "address_line_1",
    "address_line_2",
    "address_city",
    "address_region",
    "address_postal_code",
    "address_country_code",
  ]);
  expect(names("Campaign contact")).toEqual([
    "operational_contact_name",
    "operational_contact_email",
    "operational_contact_phone",
  ]);
  expect(screen.getByLabelText("Legal or trading name")).toHaveValue("Demo Advertiser Ltd");
  const billing = within(screen.getByRole("group", { name: "Billing contact" }));
  const campaign = within(screen.getByRole("group", { name: "Campaign contact" }));
  expect(billing.getByLabelText("Email")).toHaveValue("billing@example.com");
  expect(campaign.getByLabelText("Email")).toHaveValue("");
  // A browser must not fill both groups with the same person.
  expect(billing.getByLabelText("Email")).not.toHaveAttribute(
    "autocomplete",
    campaign.getByLabelText("Email").getAttribute("autocomplete"),
  );
});

it("offers Nigeria first, then every other country, and keeps what was already set", () => {
  const { unmount } = render(<CompanyProfileForm company={company} action={vi.fn()} />);
  expect(screen.getByLabelText("Country")).toHaveValue("NG");
  expect(screen.getByLabelText("Country")).toHaveDisplayValue("Nigeria");
  const offered = within(screen.getByLabelText("Country")).getAllByRole("option");
  expect(offered.slice(0, 3).map((option) => option.textContent)).toEqual([
    "Choose a country",
    "Nigeria",
    "Afghanistan",
  ]);
  expect(offered.filter((option) => option.textContent === "Nigeria")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Country"), { target: { value: "GH" } });
  expect(screen.getByLabelText("Country")).toHaveDisplayValue("Ghana");
  unmount();
  render(
    <CompanyProfileForm company={{ ...company, address_country_code: "GH" }} action={vi.fn()} />,
  );
  expect(screen.getByLabelText("Country")).toHaveDisplayValue("Ghana");
});

it("keeps what was typed after an error, and says when it is saved", async () => {
  const action = vi
    .fn()
    .mockResolvedValueOnce({ error: "Your changes weren't saved. Try again." })
    .mockResolvedValueOnce({ saved: true });
  render(<CompanyProfileForm company={company} action={action} />);
  fireEvent.change(screen.getByLabelText("Industry"), { target: { value: "Catering" } });
  fireEvent.click(screen.getByRole("button", { name: "Save company details" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Your changes weren't saved.");
  expect(screen.getByLabelText("Industry")).toHaveValue("Catering");
  expect(action.mock.calls[0]?.[1].get("industry")).toBe("Catering");
  fireEvent.click(screen.getByRole("button", { name: "Save company details" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Company details saved.");
  expect(screen.queryByRole("alert")).toBeNull();
});
