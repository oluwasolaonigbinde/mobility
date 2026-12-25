"use client";

import { useRef, useState, useSyncExternalStore, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { Panel } from "@/components/ui/panel";
import { newJoiningLinkAction } from "./actions";

const never = () => () => {};

export function JoiningLink({ code }: { code: string }) {
  // The address people opened this page on; the server's own render leaves it out.
  const origin = useSyncExternalStore(
    never,
    () => window.location.origin,
    () => "",
  );
  const link = `${origin}/apply?fleet=${code}`;
  const [said, setSaid] = useState<string>();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const trigger = useRef<HTMLButtonElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setSaid("Link copied.");
    } catch {
      setSaid("We couldn't copy it. Press and hold the link to copy it.");
    }
  }

  return (
    <Panel className="p-6">
      <h2 className="font-display text-xl font-semibold">Invite your drivers</h2>
      <p className="mt-2">
        Give your drivers this link. Each one applies on their own phone and passes our checks.
      </p>
      <p className="border-edge bg-raised mt-4 rounded-lg border px-3 py-3 text-sm break-all">
        {link}
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button type="button" onClick={copy}>
          Copy link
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
        <p role="status" className="text-muted mt-3 text-sm">
          {said}
        </p>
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
            setSaid("This is your new link. The old one no longer works.");
          })
        }
      />
    </Panel>
  );
}
