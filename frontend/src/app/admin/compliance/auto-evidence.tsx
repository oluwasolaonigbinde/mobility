"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActionDialog, DialogField, type StaffAction } from "@/components/staff/action-dialog";
import { EvidenceTiles, type EvidenceItem } from "@/components/staff/evidence-viewer";
import { ActionBar } from "@/components/staff/action-bar";
import { Panel, ReviewLayout } from "@/components/staff/review-layout";
import { Empty } from "@/components/staff/states";
import { loadPrivateFile } from "@/lib/staff/private-file";
import { artworkFileAction } from "./actions";

export interface AutoFile {
  key: string;
  label: string;
  fileId: string;
  /** Artwork files go through the review download; installation photos through their audited read. */
  kind: "artwork" | "installation";
}

async function signedUrl(file: AutoFile): Promise<{ url?: string; error?: string }> {
  if (file.kind === "artwork")
    return artworkFileAction({ fileId: file.fileId, use: "artwork" }).catch(() => ({
      error: "Couldn't load",
    }));
  try {
    // Bodyless by contract: the mutation boundary refuses a body on this read.
    const response = await fetch(`/api/admin/files/${file.fileId}/installation-review`, {
      method: "POST",
    });
    const body = (await response.json().catch(() => undefined)) as { url?: string } | undefined;
    return response.ok && body?.url ? { url: body.url } : { error: "Couldn't load" };
  } catch {
    return { error: "Couldn't load" };
  }
}

/** Loads files that are not secret as the page opens; each read is logged. */
function useAutoFiles(files: AutoFile[]) {
  const [state, setState] = useState<
    Record<string, { url?: string; isPdf?: boolean; error?: string }>
  >({});
  const urls = useRef<string[]>([]);

  async function load(file: AutoFile) {
    setState((current) => ({ ...current, [file.key]: {} }));
    const signed = await signedUrl(file);
    const loaded = signed.url
      ? await loadPrivateFile(signed.url)
      : { error: signed.error ?? "Couldn't load" };
    if ("url" in loaded) urls.current.push(loaded.url);
    setState((current) => ({ ...current, [file.key]: loaded }));
  }

  useEffect(() => {
    files.forEach((file) => void load(file));
    const opened = urls.current;
    return () => opened.forEach((url) => URL.revokeObjectURL(url));
    // Load once per set of files.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files.map((file) => file.fileId).join()]);

  const items: EvidenceItem[] = files.map((file) => {
    const loaded = state[file.key];
    return {
      key: file.key,
      label: file.label,
      state: loaded?.url ? "ready" : loaded?.error ? "error" : "loading",
      url: loaded?.url,
      isPdf: loaded?.isPdf,
    };
  });
  return {
    state,
    items,
    retry: (key: string) => {
      const file = files.find((item) => item.key === key);
      if (file) void load(file);
    },
    /** The file arrived but the browser can't show it, so it has not been seen. */
    unreadable: (key: string) =>
      setState((current) => ({ ...current, [key]: { error: "Can't be shown" } })),
  };
}

/** One artwork file, shown whole. */
export function ArtworkImage({ fileId, name }: { fileId: string; name: string }) {
  const { items, retry, unreadable } = useAutoFiles([
    { key: fileId, label: name, fileId, kind: "artwork" },
  ]);
  return (
    <EvidenceTiles
      label={name}
      size="full"
      items={items}
      onRetry={retry}
      onUnreadable={unreadable}
    />
  );
}

/**
 * An installation or artwork review. The images are not secret, so they load as the
 * review opens (each read is logged); Approve waits until they have all been shown.
 */
export function AutoReview({
  title,
  files,
  size,
  facts,
  decide,
}: {
  title: string;
  files: AutoFile[];
  size: "large" | "full";
  facts: ReactNode;
  /** Absent for staff who can look but not decide. */
  decide?: {
    action: StaffAction;
    id: string;
    name: string;
    approveTitle: string;
    /** Who hears about the changes. */
    sendLabel: string;
    next: string;
    /** Why it can't be approved whatever loads. */
    blocked?: string;
  };
}) {
  const { state, items, retry, unreadable } = useAutoFiles(files);
  const needed = files.map((file) => state[file.key]);
  const shown = needed.length > 0 && needed.every((file) => file?.url);
  const status = !needed.length
    ? "There is no file to approve. Ask for changes."
    : (decide?.blocked ??
      (needed.some((file) => file?.error)
        ? needed.length > 1
          ? "Some photos didn't load. Try again."
          : "The image didn't load. Try again."
        : undefined));

  return (
    <>
      <ReviewLayout
        evidence={
          <Panel title={title} plain={size === "full"}>
            {files.length ? (
              <EvidenceTiles
                label={title}
                size={size}
                items={items}
                onRetry={retry}
                onUnreadable={unreadable}
              />
            ) : (
              <Empty>No file to show.</Empty>
            )}
          </Panel>
        }
        decision={facts}
      />
      {decide ? (
        <ActionBar status={status}>
          <ActionDialog
            label="Ask for changes"
            variant="secondary"
            title="Ask for changes"
            confirmLabel={decide.sendLabel}
            action={decide.action}
            hidden={{ id: decide.id, intent: "changes", name: decide.name }}
            next={decide.next}
          >
            <DialogField label="What needs to change">
              <textarea name="reason" required maxLength={2000} />
            </DialogField>
          </ActionDialog>
          <ActionDialog
            label="Approve"
            title={decide.approveTitle}
            confirmLabel="Approve"
            action={decide.action}
            hidden={{ id: decide.id, intent: "approve", name: decide.name }}
            next={decide.next}
            disabled={!shown || Boolean(decide.blocked)}
          />
        </ActionBar>
      ) : null}
    </>
  );
}
