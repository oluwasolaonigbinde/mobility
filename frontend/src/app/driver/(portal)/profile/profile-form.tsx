"use client";

import { startTransition, useActionState } from "react";
import { updateProfileAction, type DriverActionState } from "@/app/driver/actions";
import { UsualAreasField } from "@/components/driver/usual-areas-field";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import type { District } from "@/lib/driver/usual-areas";

const initialState: DriverActionState = {};

export function ProfileForm({
  defaults,
}: {
  defaults: { license_number: string; usual_areas: District[]; country_code: string };
}) {
  const [state, formAction, pending] = useActionState(updateProfileAction, initialState);

  return (
    <form
      action={formAction}
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        // Submitting by hand stops React emptying the form when the save is refused.
        // `action` stays so the form still posts, never a GET, before the script loads.
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => formAction(data));
      }}
    >
      <Field
        label="Licence number"
        name="license_number"
        defaultValue={defaults.license_number}
        placeholder="e.g. ABJ-DL-042931"
        autoComplete="off"
      />
      <UsualAreasField chosen={defaults.usual_areas} />
      <input type="hidden" name="country_code" value={defaults.country_code || "NG"} />
      {state.error ? (
        <p role="alert" className="text-coral text-xs">
          {state.error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="h-12 w-full">
        {pending ? "Saving…" : "Save details"}
      </Button>
    </form>
  );
}
