import type { Metadata } from "next";
import { WorkspaceHome } from "@/components/staff/workspace-home";

export const metadata: Metadata = { title: "Customer Service" };

export default function CustomerServiceHome({
  searchParams,
}: {
  searchParams: Promise<{ source?: string; offset?: string }>;
}) {
  return <WorkspaceHome id="customer_service" searchParams={searchParams} />;
}
