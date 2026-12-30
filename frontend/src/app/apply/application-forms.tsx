"use client";
import Link from "next/link";
import { useActionState, useState } from "react";
import { AuthLink } from "@/components/auth/auth-page";
import { UsualAreasField } from "@/components/driver/usual-areas-field";
import { Button } from "@/components/ui/button";
import { ContactText } from "@/components/ui/contact-text";
import { Field } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { Panel } from "@/components/ui/panel";
import { Steps } from "@/components/ui/steps";
import { useFocusFirstError } from "@/components/ui/use-focus-first-error";
import { useStandingAnswer } from "@/components/ui/use-standing-answer";
import {
  APPLICATION_COPY,
  applicationSentText,
  joiningFleetText,
} from "@/lib/apply/application-rules";
import { applicationSteps } from "@/lib/apply/continuation";
import {
  submitDriverApplicationAction,
  requestDriverOnboardingAccessAction,
  type DriverApplicationState,
  type DriverOnboardingAccessState,
} from "./actions";
import { ApplyHeading } from "./apply-heading";

/** The fleet whose joining link was opened. */
export type JoiningFleet = { code: string; name: string };

/** Step 1, the only one that says where else to go. */
export function DriverApplicationForms({ fleet }: { fleet?: JoiningFleet }) {
  const [state, action, pending] = useActionState(
    submitDriverApplicationAction,
    {} as DriverApplicationState,
  );
  const form = useFocusFirstError(state);
  const { said, onChange } = useStandingAnswer(state);
  /** The answer already read, once the person chose to use a different email. */
  const [left, setLeft] = useState<DriverApplicationState>();
  if (state.sentTo && state !== left)
    return (
      <>
        <ApplyHeading>{APPLICATION_COPY.sentTitle}</ApplyHeading>
        <Panel className="mt-6 p-6">
          <div data-feedback-private>
            <FormMessage tone="success" className="wrap-anywhere">
              {applicationSentText(state.sentTo)}
            </FormMessage>
          </div>
          <p className="text-muted mt-4 text-sm">
            {APPLICATION_COPY.nothingYet}{" "}
            <Link href="/apply?step=details" className="underline">
              {APPLICATION_COPY.newLink}
            </Link>
            .
          </p>
          <Button
            type="button"
            variant="ghost"
            className="mt-4 w-full"
            onClick={() => setLeft(state)}
          >
            {APPLICATION_COPY.otherEmail}
          </Button>
        </Panel>
      </>
    );
  return (
    <>
      <ApplyHeading>Apply to drive</ApplyHeading>
      <p className="text-muted mt-3 text-sm">Your car must be 2010 or newer.</p>
      <div className="mt-6">
        <Steps label="Application steps" items={applicationSteps("apply", fleet?.name ?? null)} />
      </div>
      <Panel className="mt-5 p-6">
        <h2 className="sr-only">Your contact details</h2>
        {fleet ? (
          <div className="mb-3">
            <p className="text-ink">{joiningFleetText(fleet.name)}</p>
            <a
              href="/apply"
              className="text-green inline-flex min-h-11 items-center text-sm underline"
            >
              I don’t drive for {fleet.name}
            </a>
          </div>
        ) : null}
        <form ref={form} action={action} onChange={onChange} className="grid gap-5" noValidate>
          {fleet ? <input type="hidden" name="fleet_code" value={fleet.code} /> : null}
          <Field
            label="Full name"
            name="full_name"
            autoComplete="name"
            defaultValue={state.values?.full_name}
            required
            error={said(state.fieldErrors?.full_name, "full_name")}
          />
          <Field
            label="Email"
            name="email"
            type="email"
            autoComplete="email"
            defaultValue={state.values?.email}
            autoFocus={Boolean(left)}
            required
            error={said(state.fieldErrors?.email, "email")}
          />
          <Field
            label="Phone (optional)"
            name="phone"
            type="tel"
            autoComplete="tel"
            defaultValue={state.values?.phone}
            error={said(state.fieldErrors?.phone, "phone")}
          />
          <UsualAreasField
            chosen={state.values?.usual_areas}
            error={said(state.fieldErrors?.usual_areas, "usual_areas")}
          />
          <input type="hidden" name="country_code" value="NG" />
          <FormMessage>
            {said(state.error) ? <ContactText>{state.error}</ContactText> : null}
          </FormMessage>
          <Button type="submit" disabled={pending}>
            {pending ? "Sending…" : "Send application"}
          </Button>
        </form>
      </Panel>
      <div className="text-muted mt-5 text-center text-sm">
        <AuthLink href="/login" question="Already have a driver account?">
          Sign in
        </AuthLink>
        <AuthLink href="/apply?step=details" question="Already applied?">
          Get a new link
        </AuthLink>
        {fleet ? null : (
          <AuthLink href="/register" question="Not what you need?">
            See every way to register
          </AuthLink>
        )}
      </div>
    </>
  );
}

/** "Email me a link", for someone who applied before; the answer takes the form's place. */
export function NewLinkForm() {
  const [state, action, pending] = useActionState(
    requestDriverOnboardingAccessAction,
    {} as DriverOnboardingAccessState,
  );
  const { said, onChange } = useStandingAnswer(state);
  if (state.done)
    return (
      <div className="grid gap-5">
        <FormMessage tone="success">{state.done}</FormMessage>
        {/* A full page load, so the form starts again. */}
        <form action="/apply">
          <input type="hidden" name="step" value="details" />
          <Button type="submit" variant="ghost" className="w-full">
            {APPLICATION_COPY.otherEmail}
          </Button>
        </form>
      </div>
    );
  return (
    <form action={action} onChange={onChange} className="grid gap-5" noValidate>
      <Field
        label="Email you applied with"
        name="email"
        type="email"
        autoComplete="email"
        defaultValue={state.email}
        required
        error={said(state.emailError, "email")}
      />
      <FormMessage>
        {said(state.error) ? <ContactText>{state.error}</ContactText> : null}
      </FormMessage>
      <Button type="submit" disabled={pending}>
        {pending ? "Sending…" : "Email me a link"}
      </Button>
    </form>
  );
}
