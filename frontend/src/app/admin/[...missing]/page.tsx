import { notFound } from "next/navigation";

/** Any staff address no page answers: the not-found page with the menu, not the public one. */
export default function MissingStaffPage() {
  notFound();
}
