"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { setFeedbackStatusAction } from "./actions";

/** "Mark resolved" or "Reopen", with its sending state and what went wrong beside it. */
export function FeedbackStatusForm({ id, resolved }: { id: string; resolved: boolean }) {
  const [state, action, pending] = useActionState(setFeedbackStatusAction, {});
  return (
    <form action={action} className="mt-4 flex flex-wrap items-center gap-3">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={resolved ? "opened" : "resolved"} />
      <Button type="submit" variant={resolved ? "ghost" : "primary"} disabled={pending}>
        {pending ? "Saving…" : resolved ? "Reopen" : "Mark resolved"}
      </Button>
      <FormMessage>{pending ? undefined : state.error}</FormMessage>
    </form>
  );
}
