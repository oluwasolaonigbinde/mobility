import type { ChipTone } from "@/components/staff/chips";
import type { components } from "@/lib/api/schema";
import { shortDay } from "./format";

export type CompanyLogin = components["schemas"]["CompanyLoginRead"];
export type CompanyStatus = CompanyLogin["company_status"];

/**
 * The one status word staff see for a company, in the list, the record header and the
 * Customer Service pane alike. The server decides it: the company's own state first
 * (Suspended, Disabled), then its login (Active, Invite sent, Invite expired, Invite needed).
 */
export const COMPANY_STATUS: Record<CompanyStatus, { label: string; tone?: ChipTone }> = {
  active: { label: "Active", tone: "green" },
  invited: { label: "Invite sent", tone: "gold" },
  expired: { label: "Invite expired", tone: "gold" },
  none: { label: "Invite needed", tone: "gold" },
  suspended: { label: "Suspended", tone: "red" },
  disabled: { label: "Disabled" },
};

export function companyStatus(login: CompanyLogin): { label: string; tone?: ChipTone } {
  return COMPANY_STATUS[login.company_status] ?? { label: "Other" };
}

/** "Until Sat 5 Dec": the day a sent invite ends, shown with Invite sent; otherwise nothing. */
export function inviteEnds(login: CompanyLogin): string | undefined {
  if (login.company_status !== "invited") return undefined;
  const until = shortDay(login.invite_expires_at);
  return until ? `Until ${until}` : undefined;
}

/** The status in one line of text: "Invite sent until Sat 5 Dec", "Active". */
export function companyStatusText(login: CompanyLogin): string {
  const ends = inviteEnds(login);
  return ends ? `${companyStatus(login).label} u${ends.slice(1)}` : companyStatus(login).label;
}
