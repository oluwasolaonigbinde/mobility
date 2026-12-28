import { notFound } from "next/navigation";

/** Any other /fleet address, so its "Page not found" keeps the fleet's header. */
export default function MissingFleetPage() {
  notFound();
}
