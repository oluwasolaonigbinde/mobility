import type { Metadata } from "next";
import { WorkspaceHome } from "@/components/staff/workspace-home";

export const metadata: Metadata = { title: "Compliance" };

export default function ComplianceHome({
  searchParams,
}: {
  searchParams: Promise<{ source?: string; offset?: string }>;
}) {
  return <WorkspaceHome id="compliance" searchParams={searchParams} />;
}
