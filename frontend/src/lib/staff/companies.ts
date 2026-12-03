import type { components } from "@/lib/api/schema";
import { shortDay } from "./format";

export type CompanyLogin = components["schemas"]["CompanyLoginRead"];

/** A company's login in staff words: "Active", "Invited until Sat 5 Dec", "Invite expired", "None". */
export function loginWords(login: CompanyLogin): string {
  switch (login.status) {
    case "active":
      return "Active";
    case "invited": {
      const until = shortDay(login.invite_expires_at);
      return until ? `Invited until ${until}` : "Invited";
    }
    case "expired":
      return "Invite expired";
    case "suspended":
      return "Suspended";
    default:
      return "None";
  }
}
