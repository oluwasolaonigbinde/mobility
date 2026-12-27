"use client";

import { useRef, useState, useSyncExternalStore, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { newJoiningLinkAction } from "./actions";

const never = () => () => {};

/** The link a fleet's drivers apply with. It is shown only when it can't be copied. */
export function JoiningLink({ code }: { code: string }) {
  // The address people opened this page on; the server's own render leaves it out.
  const origin = useSyncExternalStore(
    never,
    () => window.location.origin,
    () => "",
  );
  const link = `${origin}/apply?fleet=${code}`;
  const [said, setSaid] = useState<string>();
  const [showLink, setShowLink] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const trigger = useRef<HTMLButtonElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setShowLink(false);
      setSaid("Link copied.");
    } catch {
      setShowLink(true);
      setSaid("We couldn't copy it. Press and hold the link to copy it.");
    }
  }

  return (
    <div className="max-sm:w-full">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={copy} className="max-sm:flex-1">
          Copy joining link
        </Button>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          onClick={() => {
            setError(undefined);
            setOpen(true);
          }}
        >
          New link
        </Button>
      </div>
      {said ? (
        <p role="status" className="text-muted mt-2 text-sm">
          {said}
        </p>
      ) : null}
      {showLink ? <p className="mt-1 text-sm break-all">{link}</p> : null}
      <ConfirmationDialog
        open={open}
        onOpenChange={setOpen}
        title="Make a new joining link?"
        description="The old link stops working at once. Drivers who have already applied stay in your fleet."
        cancelLabel="Keep this link"
        confirmLabel="Make new link"
        returnFocusRef={trigger}
        pending={pending}
        error={error}
        onConfirm={() =>
          startTransition(async () => {
            const result = await newJoiningLinkAction();
            if (result.error) {
              setError(result.error);
              return;
            }
            setOpen(false);
            setShowLink(false);
            setSaid("New link made. The old one no longer works.");
          })
        }
      />
    </div>
  );
}
