import { Chip } from "@/components/staff/chips";
import { staffConversationStatus } from "@/lib/complaints/labels";
import { outcomeWords } from "./contact";
import { isOpenTask, type InboxRow } from "./sources";

type Word = "Open" | "Waiting" | "Closed";
const REVIEW: Record<string, string> = {
  open: "In review",
  confirmed: "Problem confirmed",
  dismissed: "Cleared",
};

/**
 * Where a row stands, in the same three words for every kind of work: Open (Customer
 * Service's to act on), Waiting (on Operations or the customer, which `label` says) or
 * Closed, with short notes, one fact each.
 */
export function rowStatus(item: InboxRow): { word: Word; label: string; notes: string[] } {
  const says = (word: "Open" | "Closed", ...notes: (string | null | undefined)[]) => ({
    word,
    label: word,
    notes: notes.filter((note): note is string => Boolean(note)),
  });
  switch (item.kind) {
    case "complaint":
      return { ...staffConversationStatus(item.row), notes: [] };
    case "dispute": {
      const row = item.row;
      if (row.status === "replied") return says("Closed", "Replied");
      return says("Open", row.flag_status && REVIEW[row.flag_status], row.flag_reason_label);
    }
    case "contact":
      return isOpenTask(item.row)
        ? says("Open")
        : says("Closed", outcomeWords(item.row.completion_outcome));
    case "enquiry":
      if (item.row.status === "added") return says("Closed", "Added as a company");
      return says(item.row.status === "closed" ? "Closed" : "Open");
  }
}

/** The status in a list, with its notes underneath. `mixed` when the list holds every status. */
export function RowStatus({ item, mixed = false }: { item: InboxRow; mixed?: boolean }) {
  const { word, label, notes } = rowStatus(item);
  const quiet = word !== "Waiting";
  // Open and Closed are what the list was filtered to: a phone row leaves them out.
  const said = quiet && !mixed;
  return (
    <span
      className={`grid justify-items-start gap-0.5 ${said && !notes.length ? "max-sm:hidden" : ""}`}
    >
      <span className={said ? "max-sm:hidden" : undefined}>
        <Chip tone={quiet ? "quiet" : "gold"}>{label}</Chip>
      </span>
      {notes.map((note) => (
        <span key={note} className="staff-sub">
          {note}
        </span>
      ))}
    </span>
  );
}

/** Beside the title of an opened item: nothing while it is Open. */
export function TitleStatus({ word, label }: { word: Word; label: string }) {
  return word === "Open" ? null : (
    <Chip tone={word === "Waiting" ? "gold" : undefined}>{label}</Chip>
  );
}
