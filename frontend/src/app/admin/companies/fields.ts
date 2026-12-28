/**
 * The company profile as staff edit it, in the words the company sees on its own profile.
 * `billing` fields need advertisers.billing_details (Finance); the rest need
 * advertisers.manage (Customer Service). The server checks the same.
 */
export const COMPANY_FIELDS = [
  { name: "name", label: "Company name", billing: false, kind: "text", max: 255 },
  { name: "industry", label: "Industry", billing: false, kind: "text", max: 120 },
  {
    name: "operational_contact_name",
    label: "Campaign contact",
    billing: false,
    kind: "text",
    max: 255,
  },
  {
    name: "operational_contact_email",
    label: "Campaign contact email",
    billing: false,
    kind: "email",
    max: 254,
  },
  {
    name: "operational_contact_phone",
    label: "Campaign contact phone",
    billing: false,
    kind: "tel",
    max: 40,
  },
  { name: "billing_contact_name", label: "Billing contact", billing: true, kind: "text", max: 255 },
  {
    name: "billing_email",
    label: "Billing email",
    billing: true,
    kind: "email",
    max: 254,
  },
  {
    name: "billing_contact_phone",
    label: "Billing phone",
    billing: true,
    kind: "tel",
    max: 40,
  },
  { name: "address_line_1", label: "Address line 1", billing: true, kind: "text", max: 255 },
  { name: "address_line_2", label: "Address line 2", billing: true, kind: "text", max: 255 },
  { name: "address_city", label: "City", billing: true, kind: "text", max: 120 },
  { name: "address_region", label: "State or region", billing: true, kind: "text", max: 120 },
  { name: "address_postal_code", label: "Postal code", billing: true, kind: "text", max: 20 },
  { name: "address_country_code", label: "Country", billing: true, kind: "country", max: 2 },
  { name: "profile_notes", label: "Notes", billing: false, kind: "textarea", max: 2000 },
] as const;

export type CompanyField = (typeof COMPANY_FIELDS)[number];
