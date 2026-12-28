"use client";

import { useActionState } from "react";
import {
  submitCampaignEnquiry,
  type CampaignEnquiryState,
  type EnquiryField,
} from "@/app/campaign-enquiry-actions";
import { useFocusFirstError } from "@/components/ui/use-focus-first-error";
import { CONTACT, CTA } from "@/lib/marketing/site";

// OWNER — REQ-070, REQ-406: questions on-site; a company registers itself at /register.
const fields: {
  name: EnquiryField;
  label: string;
  max: number;
  type?: string;
  optional?: boolean;
}[] = [
  { name: "company", label: "Company", max: 160, type: "text" },
  { name: "contact_name", label: "Contact name", max: 160, type: "text" },
  { name: "email", label: "Email address", max: 254, type: "email" },
  { name: "phone", label: "Phone number (optional)", max: 32, type: "tel", optional: true },
  { name: "brief", label: "Your question", max: 2000 },
];

export function CampaignEnquiry() {
  const [state, action, pending] = useActionState<CampaignEnquiryState, FormData>(
    submitCampaignEnquiry,
    {},
  );
  const form = useFocusFirstError(state);
  return (
    <section id="contact" aria-labelledby="campaign-enquiry-title">
      <div className="mx-auto max-w-3xl px-5 py-14 md:px-8 md:py-20">
        <h2 id="campaign-enquiry-title" className="font-terrax-display text-3xl font-extrabold">
          {CTA.enquiry}
        </h2>
        {state.submitted ? (
          <p role="status" className="border-terrax-green mt-6 rounded-xl border p-5">
            Your question has been sent to Terrax Media. Our team will reply using the contact
            details you provided.
          </p>
        ) : (
          <form
            ref={form}
            action={action}
            aria-busy={pending}
            className="mt-6 space-y-5"
            noValidate
          >
            {fields.map((field) => {
              const id = `enquiry-${field.name}`;
              const error = state.fieldErrors?.[field.name];
              const props = {
                id,
                name: field.name,
                required: !field.optional,
                maxLength: field.max,
                defaultValue: state.values?.[field.name] ?? "",
                "aria-invalid": error ? true : undefined,
                "aria-describedby": error ? `${id}-error` : undefined,
                className:
                  "border-terrax-ink/25 bg-terrax-card mt-2 block w-full rounded-lg border px-4 py-3",
              };
              return (
                <div key={field.name}>
                  <label htmlFor={id} className="text-sm font-semibold">
                    {field.label}
                  </label>
                  {field.type ? (
                    <input {...props} type={field.type} />
                  ) : (
                    <textarea {...props} rows={5} />
                  )}
                  {error ? (
                    <p
                      id={`${id}-error`}
                      role="alert"
                      className="text-terrax-crimson-ink mt-1 text-sm"
                    >
                      {error}
                    </p>
                  ) : null}
                </div>
              );
            })}
            <p className="text-terrax-ink-soft text-sm">
              Terrax Media uses these details to respond to your enquiry. This does not create an
              account or launch a campaign.
            </p>
            {state.error ? (
              <p role="alert" className="text-terrax-crimson-ink">
                {state.error}
              </p>
            ) : null}
            <button
              disabled={pending}
              className="bg-terrax-ink text-terrax-card rounded-full px-6 py-3 font-semibold disabled:opacity-60"
            >
              {pending ? "Sending…" : "Send question"}
            </button>
          </form>
        )}
        {state.submitted ? null : (
          <p className="text-terrax-ink-soft mt-6 text-sm break-words">
            Prefer email?{" "}
            <a className="underline underline-offset-4" href={`mailto:${CONTACT.email}`}>
              {CONTACT.email}
            </a>
          </p>
        )}
      </div>
    </section>
  );
}
