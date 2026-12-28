import type { ChipTone } from "@/components/staff/chips";
import type { components } from "@/lib/api/schema";
import { shortDay } from "./format";

export type CompanyLogin = components["schemas"]["CompanyLoginRead"];
export type CompanyStatus = CompanyLogin["company_status"];

/**
 * The one status word staff see for a company, in the list, the record header and the
 * Customer Service pane alike. The server decides it: the company's own state first
 * (Suspended, Disabled), then its login (Active, Invite sent, Invite expired, No invite sent).
 * Each reads as a fact; the action beside it (Send invite) is the instruction.
 */
export const COMPANY_STATUS: Record<CompanyStatus, { label: string; tone?: ChipTone }> = {
  active: { label: "Active", tone: "quiet" },
  invited: { label: "Invite sent", tone: "gold" },
  expired: { label: "Invite expired", tone: "gold" },
  none: { label: "No invite sent", tone: "gold" },
  suspended: { label: "Suspended", tone: "red" },
  disabled: { label: "Disabled" },
};

export function companyStatus(login: CompanyLogin): { label: string; tone?: ChipTone } {
  return COMPANY_STATUS[login.company_status] ?? { label: "Other" };
}

/**
 * The invite's day, shown under its status: "Valid until Sat 5 Dec" while a sent invite can be
 * used, "Expired Sat 5 Dec" once it ran out; otherwise nothing.
 */
export function inviteEnds(login: CompanyLogin): string | undefined {
  if (login.company_status !== "invited" && login.company_status !== "expired") return undefined;
  const day = shortDay(login.invite_expires_at);
  if (!day) return undefined;
  return login.company_status === "invited" ? `Valid until ${day}` : `Expired ${day}`;
}

/** The status in one line of text: "Invite sent until Sat 5 Dec", "Invite expired Sat 1 Dec". */
export function companyStatusText(login: CompanyLogin): string {
  const label = companyStatus(login).label;
  const day = shortDay(login.invite_expires_at);
  if (!day) return label;
  if (login.company_status === "invited") return `${label} until ${day}`;
  if (login.company_status === "expired") return `${label} ${day}`;
  return label;
}
