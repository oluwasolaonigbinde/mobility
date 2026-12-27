"use client";

import { startTransition, useActionState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { Field, SelectField } from "@/components/ui/field";
import type { CompanyProfile } from "@/lib/advertiser/company-profile";
import { COUNTRIES } from "@/lib/countries";

export type CompanyUpdateState = { saved?: boolean; error?: string };

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="grid min-w-0 grid-cols-1 gap-5 md:grid-cols-2">
      <legend className="mb-3 font-semibold">{title}</legend>
      {children}
    </fieldset>
  );
}

/** The company's own details, in three groups whose title says whose name, email and phone. */
export function CompanyProfileForm({
  company,
  action,
}: {
  company: CompanyProfile;
  action: (state: CompanyUpdateState, formData: FormData) => Promise<CompanyUpdateState>;
}) {
  const [state, save, saving] = useActionState(action, {});
  const country = company.address_country_code?.toUpperCase() ?? "";
  return (
    // Sent by hand, not by the form's action, so what was typed stays after an error.
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => save(data));
      }}
      className="space-y-8"
    >
      <Group title="Company">
        <Field
          name="name"
          label="Legal or trading name"
          autoComplete="organization"
          defaultValue={company.name}
          required
        />
        <Field name="industry" label="Industry" defaultValue={company.industry ?? ""} />
      </Group>
      <Group title="Billing contact">
        <Field
          name="billing_contact_name"
          label="Name"
          autoComplete="section-billing billing name"
          defaultValue={company.billing_contact_name ?? ""}
        />
        <Field
          name="billing_email"
          label="Email"
          type="email"
          autoComplete="section-billing billing email"
          defaultValue={company.billing_email ?? ""}
        />
        <Field
          name="billing_contact_phone"
          label="Phone"
          autoComplete="section-billing billing tel"
          defaultValue={company.billing_contact_phone ?? ""}
        />
        <Field
          name="address_line_1"
          label="Address line 1"
          autoComplete="section-billing billing address-line1"
          defaultValue={company.address_line_1 ?? ""}
        />
        <Field
          name="address_line_2"
          label="Address line 2"
          autoComplete="section-billing billing address-line2"
          defaultValue={company.address_line_2 ?? ""}
        />
        <Field
          name="address_city"
          label="City"
          autoComplete="section-billing billing address-level2"
          defaultValue={company.address_city ?? ""}
        />
        <Field
          name="address_region"
          label="State or region"
          autoComplete="section-billing billing address-level1"
          defaultValue={company.address_region ?? ""}
        />
        <Field
          name="address_postal_code"
          label="Postal code"
          autoComplete="section-billing billing postal-code"
          defaultValue={company.address_postal_code ?? ""}
        />
        <SelectField
          name="address_country_code"
          label="Country"
          autoComplete="section-billing billing country"
          defaultValue={country}
        >
          <option value="">Choose a country</option>
          <option value="NG">Nigeria</option>
          {Object.entries(COUNTRIES).map(([code, name]) =>
            code === "NG" ? null : (
              <option key={code} value={code}>
                {name}
              </option>
            ),
          )}
          {/* A saved code that is no country's stays as it is. */}
          {country && !COUNTRIES[country] ? <option value={country}>{country}</option> : null}
        </SelectField>
      </Group>
      <Group title="Campaign contact">
        <Field
          name="operational_contact_name"
          label="Name"
          autoComplete="section-campaign name"
          defaultValue={company.operational_contact_name ?? ""}
        />
        <Field
          name="operational_contact_email"
          label="Email"
          type="email"
          autoComplete="section-campaign email"
          defaultValue={company.operational_contact_email ?? ""}
        />
        <Field
          name="operational_contact_phone"
          label="Phone"
          autoComplete="section-campaign tel"
          defaultValue={company.operational_contact_phone ?? ""}
        />
      </Group>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save company details"}
        </Button>
        {saving ? null : state.error ? (
          <p role="alert" className="text-coral text-sm">
            {state.error}
          </p>
        ) : state.saved ? (
          <Done>Company details saved.</Done>
        ) : null}
      </div>
    </form>
  );
}
