"use client";

import { startTransition, useActionState, useState } from "react";
import { updateProfileAction, type DriverActionState } from "@/app/driver/actions";
import { UsualAreasField } from "@/components/driver/usual-areas-field";
import { Button } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { Field } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { areaNames, USUAL_AREAS_LABEL, type District } from "@/lib/driver/usual-areas";

const initialState: DriverActionState = {};

export function ProfileForm({
  defaults,
}: {
  defaults: { license_number: string; usual_areas: District[]; country_code: string };
}) {
  const [state, formAction, pending] = useActionState(updateProfileAction, initialState);
  const [edited, setEdited] = useState(false);
  // A driver with no area can't be offered a job, so the boxes are there at once.
  const [choosing, setChoosing] = useState(!defaults.usual_areas.length);

  return (
    <form
      action={formAction}
      className="flex flex-col gap-4"
      onChange={() => setEdited(true)}
      onSubmit={(event) => {
        // Submitting by hand stops React emptying the form when the save is refused.
        // `action` stays so the form still posts, never a GET, before the script loads.
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        setEdited(false);
        startTransition(() => formAction(data));
      }}
    >
      <Field
        label="Licence number"
        name="license_number"
        defaultValue={defaults.license_number}
        autoComplete="off"
      />
      {choosing ? null : (
        <div className="flex items-start justify-between gap-3 text-sm">
          <div>
            <p className="font-medium">{USUAL_AREAS_LABEL}</p>
            <p className="mt-1">{areaNames(defaults.usual_areas)}</p>
          </div>
          <button
            type="button"
            aria-label="Change usual areas"
            onClick={() => setChoosing(true)}
            className="text-green -my-3 min-h-11 shrink-0 font-medium"
          >
            Change
          </button>
        </div>
      )}
      {/* Always in the form: the areas are saved with the licence number. */}
      <div hidden={!choosing}>
        <UsualAreasField chosen={defaults.usual_areas} />
      </div>
      <input type="hidden" name="country_code" value={defaults.country_code || "NG"} />
      <FormMessage>{state.error}</FormMessage>
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Saving…" : "Save details"}
      </Button>
      {state.saved && !pending && !edited ? <Done>Saved</Done> : null}
    </form>
  );
}
