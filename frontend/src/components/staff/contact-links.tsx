/** An email that may wrap before its "@" only, so a narrow column never breaks it anywhere else. */
export function EmailText({ address }: { address: string }) {
  const at = address.indexOf("@");
  return at > 0 ? (
    <span>
      {address.slice(0, at)}
      <wbr />
      {address.slice(at)}
    </span>
  ) : (
    address
  );
}

/** An email that opens a message to it. */
export function MailLink({ address }: { address: string }) {
  return (
    <a href={`mailto:${address}`} className="staff-link">
      <EmailText address={address} />
    </a>
  );
}

/** A phone number that calls it. */
export function PhoneLink({ number }: { number: string }) {
  return (
    <a href={`tel:${number.replace(/[\s()-]/g, "")}`} className="staff-num staff-link">
      {number}
    </a>
  );
}
