import { DialogField, type ActionDialogProps } from "@/components/staff/action-dialog";
import type { CompanyLogin } from "@/lib/staff/companies";
import { sendInviteAction } from "./actions";

/**
 * The invite dialog for a company with no login and no invite it can still use: "Send
 * invite" when none was sent, "Send invite again" once one has expired.
 */
export function inviteDialog(
  organizationId: string,
  login: CompanyLogin,
  email: string,
): Omit<ActionDialogProps, "openOnMount" | "onClosed"> {
  const label = login.company_status === "expired" ? "Send invite again" : "Send invite";
  return {
    label,
    title: label,
    description: "The login invite goes to this email.",
    confirmLabel: "Send invite",
    variant: "secondary",
    action: sendInviteAction,
    hidden: { organization_id: organizationId },
    children: (
      <DialogField label="Email">
        <input name="email" type="email" required maxLength={254} defaultValue={email} />
      </DialogField>
    ),
  };
}
