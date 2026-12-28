import { Fragment } from "react";
import { COMPANY, CONTACT } from "@/lib/marketing/site";

/**
 * A message for someone signed out, who has no Help page: "Terrax Media" in it is a mail link.
 * Only for messages that name Terrax Media as who to ask.
 */
export function ContactText({ children }: { children?: string }) {
  return children?.split(COMPANY).map((part, index) => (
    <Fragment key={index}>
      {index ? (
        <a href={`mailto:${CONTACT.email}`} className="underline">
          {COMPANY}
        </a>
      ) : null}
      {part}
    </Fragment>
  ));
}
