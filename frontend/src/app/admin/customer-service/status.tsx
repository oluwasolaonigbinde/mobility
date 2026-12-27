import { Chip, type ChipTone } from "@/components/staff/chips";
import { staffConversationStatus } from "@/lib/complaints/labels";
import { outcomeWords } from "./contact";
import { isOpenTask, type InboxRow } from "./sources";

type Word = "Open" | "Waiting" | "Closed";
export const STATUS_TONE: Record<Word, ChipTone> = {
  Open: "quiet",
  Waiting: "gold",
  Closed: "quiet",
};
const REVIEW: Record<string, string> = {
  open: "In review",
  confirmed: "Problem confirmed",
  dismissed: "Cleared",
};

/**
 * Where a row stands, in the same three words for every kind of work: Open (Customer
 * Service's to act on), Waiting (on Operations or the customer) or Closed, with a short note.
 */
export function rowStatus(item: InboxRow): { word: Word; note?: string } {
  switch (item.kind) {
    case "complaint":
      return staffConversationStatus(item.row);
    case "dispute": {
      const row = item.row;
      if (row.status === "replied") return { word: "Closed", note: "Replied" };
      const review = row.flag_status ? REVIEW[row.flag_status] : undefined;
      const note = [review, row.flag_reason_label].filter(Boolean).join(" · ");
      return { word: "Open", note: note || undefined };
    }
    case "contact":
      return isOpenTask(item.row)
        ? { word: "Open" }
        : { word: "Closed", note: outcomeWords(item.row.completion_outcome) };
    case "enquiry":
      if (item.row.status === "added") return { word: "Closed", note: "Added as a company" };
      return { word: item.row.status === "closed" ? "Closed" : "Open" };
  }
}

/** The status chip with its note underneath. */
export function RowStatus({ item }: { item: InboxRow }) {
  const { word, note } = rowStatus(item);
  // Open and Closed are the list's own state: a phone row leaves the word out.
  const hidden = STATUS_TONE[word] === "quiet" ? "max-sm:hidden" : "";
  return (
    <span className={`grid justify-items-start gap-1 ${note ? "" : hidden}`}>
      <span className={hidden}>
        <Chip tone={STATUS_TONE[word]}>{word}</Chip>
      </span>
      {note ? <span className="staff-sub">{note}</span> : null}
    </span>
  );
}
