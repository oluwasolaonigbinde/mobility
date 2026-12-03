"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";

export interface EvidenceItem {
  key: string;
  label: string;
  /** hidden: not shown yet; the tile names the document only. */
  state: "hidden" | "loading" | "ready" | "error";
  /** A same-page blob: URL once ready. */
  url?: string;
  isPdf?: boolean;
  /** A short fact under the name ("Expires 14 Mar 2029"). */
  note?: ReactNode;
  /** An input read off this document (its expiry date), under the tile. */
  field?: ReactNode;
}

/**
 * Document and photo tiles. A ready image opens the full-screen viewer (zoom, rotate,
 * previous and next, keyboard ← → + − Esc); a PDF opens on its own, since the page
 * may not embed files.
 */
export function EvidenceTiles({
  items,
  onRetry,
  onUnreadable,
  label,
  size,
}: {
  items: EvidenceItem[];
  onRetry?: (key: string) => void;
  /** A loaded image the browser could not draw. */
  onUnreadable?: (key: string) => void;
  label: string;
  /** large: bigger tiles for photos. full: one file at the column's width, uncaptioned. */
  size?: "large" | "full";
}) {
  const [opened, setOpened] = useState<number>();
  const images = items.filter((item) => item.state === "ready" && item.url && !item.isPdf);
  return (
    <>
      <ul className="staff-tiles" aria-label={label} data-size={size}>
        {items.map((item) => (
          <li key={item.key} className="staff-tile" data-state={item.state}>
            <Tile
              item={item}
              captioned={size !== "full"}
              onOpen={() => setOpened(images.findIndex((image) => image.key === item.key))}
              onRetry={onRetry ? () => onRetry(item.key) : undefined}
              onUnreadable={onUnreadable ? () => onUnreadable(item.key) : undefined}
            />
            {item.field}
          </li>
        ))}
      </ul>
      {opened !== undefined && images[opened] ? (
        <Viewer items={images} start={opened} onClose={() => setOpened(undefined)} />
      ) : null}
    </>
  );
}

function Tile({
  item,
  captioned,
  onOpen,
  onRetry,
  onUnreadable,
}: {
  item: EvidenceItem;
  captioned: boolean;
  onOpen: () => void;
  onRetry?: () => void;
  onUnreadable?: () => void;
}) {
  const caption = captioned ? (
    <span className="staff-tile-caption">
      <span className="staff-tile-name">{item.label}</span>
      {item.note ? <span className="staff-tile-note">{item.note}</span> : null}
    </span>
  ) : null;
  if (item.state === "ready" && item.url && item.isPdf)
    return (
      <a
        href={item.url}
        target="_blank"
        rel="noopener noreferrer"
        className="staff-tile-body"
        data-feedback-private
      >
        <span className="staff-tile-frame" data-kind="pdf">
          <PortalIcon name="document" className="size-7" />
          <span className="staff-tile-open">Open PDF</span>
        </span>
        {caption}
      </a>
    );
  if (item.state === "ready" && item.url)
    return (
      <button
        type="button"
        className="staff-tile-body"
        onClick={onOpen}
        aria-label={`Open ${item.label}`}
      >
        <span className="staff-tile-frame" data-feedback-private>
          {/* eslint-disable-next-line @next/next/no-img-element -- private blob: evidence cannot use the image optimizer */}
          <img src={item.url} alt="" onError={onUnreadable} />
          <span className="staff-tile-zoom" aria-hidden="true">
            <PortalIcon name="expand" className="size-4" />
          </span>
        </span>
        {caption}
      </button>
    );
  return (
    <div className="staff-tile-body">
      <span className="staff-tile-frame" data-kind={item.state}>
        {item.state === "loading" ? (
          <span className="staff-skeleton absolute inset-0 rounded-none" />
        ) : item.state === "error" ? (
          <span className="staff-tile-failed">
            Couldn&apos;t load
            {onRetry ? (
              <button type="button" className="staff-link" onClick={onRetry}>
                Try again
              </button>
            ) : null}
          </span>
        ) : (
          <PortalIcon name="image" className="size-7" />
        )}
      </span>
      {caption}
    </div>
  );
}

function Viewer({
  items,
  start,
  onClose,
}: {
  items: EvidenceItem[];
  start: number;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(start);
  const [zoom, setZoom] = useState(1);
  const [turn, setTurn] = useState(0);
  const item = items[index] ?? items[0]!;

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) {
      if (typeof node.showModal === "function") node.showModal();
      else node.setAttribute("open", "");
    }
  }, []);

  function go(step: number) {
    setIndex((value) => (value + step + items.length) % items.length);
    setZoom(1);
    setTurn(0);
  }
  const zoomBy = (step: number) =>
    setZoom((value) => Math.min(4, Math.max(0.5, Math.round((value + step) * 4) / 4)));

  return (
    <dialog
      ref={dialog}
      className="staff-viewer"
      aria-label={item.label}
      onClose={onClose}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight" && items.length > 1) go(1);
        else if (event.key === "ArrowLeft" && items.length > 1) go(-1);
        else if (event.key === "+" || event.key === "=") zoomBy(0.25);
        else if (event.key === "-") zoomBy(-0.25);
        else return;
        event.preventDefault();
      }}
    >
      <div className="staff-viewer-bar">
        <p className="staff-viewer-title">
          {item.label}
          {items.length > 1 ? (
            <span className="tabular">
              {index + 1} of {items.length}
            </span>
          ) : null}
        </p>
        <div className="staff-viewer-tools">
          <button type="button" aria-label="Zoom out" onClick={() => zoomBy(-0.25)}>
            <PortalIcon name="zoomOut" className="size-5" />
          </button>
          <button
            type="button"
            className="tabular staff-viewer-zoom"
            aria-label="Fit to screen"
            onClick={() => setZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" aria-label="Zoom in" onClick={() => zoomBy(0.25)}>
            <PortalIcon name="zoomIn" className="size-5" />
          </button>
          <button type="button" aria-label="Rotate" onClick={() => setTurn((value) => value + 90)}>
            <PortalIcon name="rotate" className="size-5" />
          </button>
          {items.length > 1 ? (
            <>
              <button type="button" aria-label="Previous" onClick={() => go(-1)}>
                <PortalIcon name="left" className="size-5" />
              </button>
              <button type="button" aria-label="Next" onClick={() => go(1)}>
                <PortalIcon name="right" className="size-5" />
              </button>
            </>
          ) : null}
          <form method="dialog">
            <button type="submit" aria-label="Close" autoFocus>
              <PortalIcon name="close" className="size-5" />
            </button>
          </form>
        </div>
      </div>
      <div className="staff-viewer-stage" data-feedback-private>
        {/* eslint-disable-next-line @next/next/no-img-element -- private blob: evidence cannot use the image optimizer */}
        <img
          src={item.url}
          alt={item.label}
          style={{ transform: `scale(${zoom}) rotate(${turn}deg)` }}
        />
      </div>
    </dialog>
  );
}
