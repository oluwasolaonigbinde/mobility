"use client";

import { useState } from "react";
import { ChangePasswordForm } from "@/components/auth/change-password-form";
import { Button } from "@/components/ui/button";

/** The password form, behind a button: it is rarely needed. */
export function ChangePassword() {
  const [open, setOpen] = useState(false);
  return open ? (
    <div className="max-w-sm">
      <h3 className="mb-4 font-semibold">Change password</h3>
      <ChangePasswordForm />
    </div>
  ) : (
    <Button variant="ghost" onClick={() => setOpen(true)}>
      Change password
    </Button>
  );
}
