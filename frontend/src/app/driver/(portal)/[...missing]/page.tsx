import { notFound } from "next/navigation";

/** Any other /driver address, so its "Page not found" keeps the driver's header and tabs. */
export default function MissingDriverPage() {
  notFound();
}
