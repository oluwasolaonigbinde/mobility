import type { Metadata } from "next";
import { WorkspaceHome } from "@/components/staff/workspace-home";

export const metadata: Metadata = { title: "Operations" };

export default function OperationsHome({
  searchParams,
}: {
  searchParams: Promise<{ source?: string; offset?: string }>;
}) {
  return <WorkspaceHome id="operations" searchParams={searchParams} />;
}
