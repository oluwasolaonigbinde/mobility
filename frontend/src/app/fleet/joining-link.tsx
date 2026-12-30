"use client";

import { useRef, useState, useSyncExternalStore, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { OWN_FLEET_PAPERS_TEXT } from "@/lib/apply/application-rules";
import { newJoiningLinkAction } from "./actions";

const never = () => () => {};

/**
 * The link a fleet's drivers apply with, beside the list's heading. What came of it goes on a
 * line of its own, so the buttons stay where they are; the link shows only when it can't be copied.
 */
export function JoiningLink({
  code,
  quiet,
}: {
  code: string;
  /** Something else on the page is the main thing to do. */
  quiet: boolean;
}) {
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
      setSaid("We couldn't copy it. Select the link and copy it.");
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
        <Button
          type="button"
          variant={quiet ? "ghost" : "primary"}
          onClick={copy}
          className="max-sm:flex-1"
        >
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
      <p className="text-muted w-full text-sm">{OWN_FLEET_PAPERS_TEXT}</p>
      {said ? (
        <div className="w-full text-sm">
          <p role="status" className="text-muted">
            {said}
          </p>
          {showLink ? <p className="mt-1 break-all select-all">{link}</p> : null}
        </div>
      ) : null}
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
    </>
  );
}
