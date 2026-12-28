"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Suspense,
  use,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { PortalIcon } from "@/components/brand/portal-icon";
import { openRow } from "@/components/ui/open-row";
import { SessionLogoutButton } from "@/components/driver/logout-button";
import { ChangePasswordForm } from "@/components/auth/change-password-form";
import {
  DEPARTMENT_LABELS,
  WORKSPACES,
  departmentSources,
  itemIsCurrent,
  sumSources,
  workspaceForPath,
  type Department,
  type Workspace,
  type WorkspaceId,
  type WorkspaceItem,
} from "@/lib/staff/workspaces";
import { endTrails } from "./back-trail-recorder";
import { StaffIcon } from "./staff-icon";
import { MenuButton } from "./menu-button";

export type SourceCounts = Readonly<Record<string, number>> | undefined;

export interface StaffRailProps {
  name: string;
  departments: Department[];
  /** Ids of the workspaces this person may open, in menu order. */
  workspaceIds: WorkspaceId[];
  /** The caller's waiting counts per work source; resolves undefined when unreadable. */
  counts: Promise<SourceCounts>;
  /** The workspace this person was last in (its cookie), so a shared page keeps it. */
  remembered?: WorkspaceId;
}

/** The cookie that keeps the workspace across full page loads; ids only, no personal data. */
export const WORKSPACE_COOKIE = "staff_workspace";
/** The cookie's workspace in the browser (the phone drawer mounts after the page loads). */
function cookieWorkspace(): WorkspaceId | undefined {
  if (typeof document === "undefined") return undefined;
  const match = document.cookie.match(new RegExp(`(?:^|; )${WORKSPACE_COOKIE}=([a-z_]+)`));
  return match?.[1] as WorkspaceId | undefined;
}

/** The address value a link uses to open a shared page in a named workspace. */
export const WORKSPACE_PARAM = "in";

const TOP_LEVEL: readonly WorkspaceId[] = ["overview", "administration"];
// The cookie is only read, never watched: nothing to subscribe to.
const noSubscription = () => () => {};

function useCurrentWorkspace(
  offered: Workspace[],
  remembered: WorkspaceId | undefined,
): Workspace | undefined {
  const pathname = usePathname() ?? "";
  // Hydration uses the cookie the server rendered with, so both draw the same workspace;
  // a part mounted later (the phone drawer) reads the browser's cookie, which may be newer.
  const stored = useSyncExternalStore(
    noSubscription,
    () => cookieWorkspace() ?? remembered,
    () => remembered,
  );
  // A link that names its workspace ("?in=compliance": a page two departments share) wins.
  const asked = useSearchParams()?.get(WORKSPACE_PARAM) ?? undefined;
  const named = offered.find((workspace) => workspace.id === asked)?.id;
  const [chosen, setChosen] = useState<WorkspaceId | undefined>();
  const last = named ?? chosen ?? stored;
  const current =
    workspaceForPath(pathname, offered, last) ??
    offered.find((workspace) => workspace.id === last) ??
    offered.find((workspace) => !TOP_LEVEL.includes(workspace.id)) ??
    offered[0];
  if (current && current.id !== last) setChosen(current.id);
  useEffect(() => {
    if (!current) return;
    document.cookie = `${WORKSPACE_COOKIE}=${current.id}; path=/admin; SameSite=Lax`;
  }, [current]);
  return current;
}

function Count({ counts, sources }: { counts: Promise<SourceCounts>; sources: readonly string[] }) {
  const value = sumSources(use(counts), sources);
  if (value === undefined)
    return (
      <span className="staff-menu-count" aria-label="Waiting count unavailable">
        –
      </span>
    );
  return value ? (
    <span className="staff-menu-count" aria-label={`${value} waiting`}>
      {value}
    </span>
  ) : null;
}

type EntryLinkProps = ComponentProps<typeof Link> & {
  href: string;
  counts: Promise<SourceCounts>;
  item?: WorkspaceItem;
};

/**
 * A menu link that opens its count's own page while the count shows (Administration's number
 * counts system alerts, so it opens System); otherwise, and until counts arrive, its home.
 */
function EntryLink({ counts, item, ...props }: EntryLinkProps) {
  if (!item?.countHref) return <Link {...props} />;
  return (
    <Suspense fallback={<Link {...props} />}>
      <CountedLink counts={counts} item={item} {...props} />
    </Suspense>
  );
}

function CountedLink({ counts, item, href, ...props }: EntryLinkProps & { item: WorkspaceItem }) {
  const value = sumSources(use(counts), item.sources ?? []);
  return <Link {...props} href={value && item.countHref ? item.countHref : href} />;
}

function MenuCount(props: { counts: Promise<SourceCounts>; sources: readonly string[] }) {
  if (!props.sources.length) return null;
  return (
    <Suspense fallback={null}>
      <Count {...props} />
    </Suspense>
  );
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (
    (parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")
  ).toUpperCase();
}

function roleLine(departments: Department[]) {
  if (departments.includes("super_admin")) return DEPARTMENT_LABELS.super_admin;
  if (!departments.length) return "No department";
  return departments.map((department) => DEPARTMENT_LABELS[department]).join(", ");
}

/** Everything inside the green rail; rendered in the desktop rail and in the phone drawer. */
export function RailContent({
  name,
  departments,
  workspaceIds,
  counts,
  remembered,
  onPasswordChange,
  closeButton,
}: StaffRailProps & { onPasswordChange: () => void; closeButton?: ReactNode }) {
  const pathname = usePathname() ?? "";
  const offered = WORKSPACES.filter((workspace) => workspaceIds.includes(workspace.id));
  const current = useCurrentWorkspace(offered, remembered);
  const topLevel = !current || TOP_LEVEL.includes(current.id) || offered.length === 0;
  const multiple = offered.length > 1;
  const homeItem = (workspace: Workspace) =>
    workspace.items.find((item) => item.href === workspace.home);
  // A department's number is the sum of its menu items' numbers, here and in the switcher.
  const destination = departmentSources;

  return (
    <div className="staff-rail-inner">
      <div className="flex items-center">
        <Link href={offered[0]?.home ?? "/admin"} className="staff-brand">
          <Image src="/brand/terrax/terrax-mark-white.png" alt="" width={38} height={30} />
          <span>
            <span className="staff-brand-name">Cardvert</span>
            <span className="staff-brand-by">Terrax Media</span>
          </span>
        </Link>
        {closeButton}
      </div>

      {current && !topLevel ? (
        <div className="staff-switcher-wrap">
          {multiple ? (
            <MenuButton
              label="Workspaces"
              buttonClassName="staff-switcher"
              menuClassName="staff-switcher-menu"
              buttonLabel={
                <>
                  <span className="staff-switcher-icon">
                    <StaffIcon name={current.icon} className="size-[18px]" />
                  </span>
                  <span className="staff-switcher-name">
                    <span className="sr-only">Workspace: </span>
                    {current.label}
                  </span>
                  <PortalIcon name="chevrons" className="staff-switcher-chevrons size-4" />
                </>
              }
            >
              {(close) =>
                offered.map((workspace) => (
                  <EntryLink
                    key={workspace.id}
                    counts={counts}
                    item={homeItem(workspace)}
                    role="menuitem"
                    tabIndex={-1}
                    href={workspace.home}
                    aria-current={workspace.id === current.id ? "page" : undefined}
                    className="staff-switcher-option"
                    onClick={close}
                  >
                    <StaffIcon name={workspace.icon} className="size-[18px]" />
                    {workspace.label}
                    <Suspense fallback={null}>
                      <OptionCount counts={counts} sources={destination(workspace)} />
                    </Suspense>
                  </EntryLink>
                ))
              }
            </MenuButton>
          ) : (
            <div className="staff-switcher staff-switcher-static">
              <span className="staff-switcher-icon">
                <StaffIcon name={current.icon} className="size-[18px]" />
              </span>
              <span className="staff-switcher-name">{current.label}</span>
            </div>
          )}
        </div>
      ) : null}

      <nav aria-label="Staff menu" className="staff-menu">
        {topLevel
          ? offered.map((workspace, index) => (
              <div key={workspace.id} className="contents">
                {index > 0 &&
                (workspace.id === "administration" || offered[index - 1]?.id === "overview") ? (
                  <div className="staff-menu-rule" role="presentation" />
                ) : null}
                <EntryLink
                  counts={counts}
                  item={homeItem(workspace)}
                  href={workspace.home}
                  className="staff-menu-item"
                  aria-current={
                    current?.id === workspace.id &&
                    (workspace.id !== "overview" || pathname === "/admin")
                      ? "page"
                      : undefined
                  }
                >
                  <StaffIcon name={workspace.icon} />
                  <span className="staff-menu-label">{workspace.label}</span>
                  <MenuCount counts={counts} sources={destination(workspace)} />
                </EntryLink>
              </div>
            ))
          : current?.items.map((item) => (
              <EntryLink
                key={item.href}
                counts={counts}
                item={item}
                href={item.href}
                className="staff-menu-item"
                aria-current={itemIsCurrent(item, pathname) ? "page" : undefined}
              >
                <StaffIcon name={item.icon} />
                <span className="staff-menu-label">{item.label}</span>
                <MenuCount counts={counts} sources={item.sources ?? []} />
              </EntryLink>
            ))}
      </nav>

      <div className="staff-me">
        <MenuButton
          label="Account"
          buttonClassName="staff-me-button"
          menuClassName="staff-account-menu"
          buttonLabel={
            <>
              <span className="staff-avatar" aria-hidden="true">
                {initials(name)}
              </span>
              <span className="staff-me-text">
                <span className="staff-me-name">{name}</span>
                <span className="staff-me-role">{roleLine(departments)}</span>
              </span>
              <PortalIcon name="chevrons" className="staff-switcher-chevrons size-4" />
            </>
          }
        >
          {(close) => (
            <>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  close();
                  onPasswordChange();
                }}
              >
                <PortalIcon name="key" className="size-[18px]" />
                Change password
              </button>
              <AccountSignOut />
            </>
          )}
        </MenuButton>
      </div>
    </div>
  );
}

function OptionCount(props: { counts: Promise<SourceCounts>; sources: readonly string[] }) {
  const value = props.sources.length ? sumSources(use(props.counts), props.sources) : undefined;
  return value ? (
    <span className="staff-count" aria-label={`${value} waiting`}>
      {value}
    </span>
  ) : null;
}

function AccountSignOut() {
  // SessionLogoutButton renders its own form and button; the menu role is added here.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const button = ref.current?.querySelector("button");
    button?.setAttribute("role", "menuitem");
    button?.setAttribute("tabindex", "-1");
  }, []);
  return (
    <div ref={ref} className="contents">
      <SessionLogoutButton
        label={
          <>
            <PortalIcon name="signout" className="size-[18px]" />
            Sign out
          </>
        }
        // Signing out forgets this tab's Back trail and records no more of it.
        onSignedOut={endTrails}
      />
    </div>
  );
}

/**
 * The staff frame: green rail (desktop), top bar with the phone drawer trigger, the
 * drawer itself, the change-password dialog and the content column. Server parts
 * (search, notices, date, page) arrive as nodes.
 */
export function StaffFrame({
  rail,
  search,
  notices,
  today,
  children,
}: {
  rail: StaffRailProps;
  search: ReactNode;
  notices: ReactNode;
  today: ReactNode;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "";
  // The rail's own current workspace, named on a phone above a title that doesn't say it
  // ("Inbox" under Customer Service); not where the title is the workspace ("Overview").
  const where = useCurrentWorkspace(
    WORKSPACES.filter((workspace) => rail.workspaceIds.includes(workspace.id)),
    rail.remembered,
  );
  const namedByTitle = where?.items.some(
    (item) => item.label === where.label && itemIsCurrent(item, pathname),
  );
  const drawer = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const passwordDialog = useRef<HTMLDialogElement>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    drawer.current?.close?.();
  }, [pathname]);
  useEffect(() => {
    const wide = window.matchMedia?.("(min-width: 1024px)");
    if (!wide) return;
    const resize = () => {
      if (wide.matches) drawer.current?.close?.();
    };
    wide.addEventListener("change", resize);
    return () => wide.removeEventListener("change", resize);
  }, []);
  useEffect(() => {
    if (passwordOpen) passwordDialog.current?.showModal?.();
  }, [passwordOpen]);

  const openPassword = () => {
    const fromDrawer = Boolean(drawer.current?.open);
    returnFocus.current = fromDrawer
      ? trigger.current
      : document.querySelector<HTMLElement>(".staff-rail .staff-me-button");
    if (fromDrawer) drawer.current?.close?.();
    setPasswordOpen(true);
  };

  return (
    <div className="staff-app">
      <a href="#main" className="staff-skip">
        Skip to content
      </a>
      <aside className="staff-rail" aria-label="Workspace">
        <RailContent {...rail} onPasswordChange={openPassword} />
      </aside>
      <div className="staff-main-col">
        <header className="staff-topbar">
          <div className="staff-topbar-inner">
            <button
              ref={trigger}
              type="button"
              className="staff-icon-button staff-mobile-only"
              aria-label="Open menu"
              aria-haspopup="dialog"
              aria-controls="staff-drawer"
              onClick={() => {
                drawer.current?.showModal?.();
                drawerClose.current?.focus();
              }}
            >
              <PortalIcon name="menu" className="size-5" />
            </button>
            <Link
              href={WORKSPACES.find((w) => rail.workspaceIds.includes(w.id))?.home ?? "/admin"}
              className="staff-mobile-brand staff-mobile-only"
            >
              <Image src="/brand/terrax/terrax-mark.jpg" alt="" width={28} height={22} />
              Cardvert
            </Link>
            <div className="staff-search" role="search">
              <PortalIcon name="search" />
              {search}
            </div>
            <div className="staff-topbar-end">
              {notices}
              {today}
            </div>
          </div>
        </header>
        <main
          id="main"
          tabIndex={-1}
          className="staff-content focus:outline-none"
          onClick={openRow}
          onAuxClick={openRow}
        >
          {where && !namedByTitle ? <p className="staff-where">{where.label}</p> : null}
          {children}
        </main>
      </div>

      <dialog
        ref={drawer}
        id="staff-drawer"
        aria-label="Menu"
        className="staff-drawer"
        onClose={() => {
          if (!passwordDialog.current?.open) trigger.current?.focus();
        }}
        onClick={(event) => {
          // The backdrop, or a link: one to the page already open changes no path.
          if (event.target === drawer.current || (event.target as Element).closest?.("a[href]"))
            drawer.current?.close();
        }}
      >
        <RailContent
          {...rail}
          onPasswordChange={openPassword}
          closeButton={
            <button
              ref={drawerClose}
              type="button"
              className="staff-drawer-close"
              aria-label="Close menu"
              onClick={() => drawer.current?.close()}
            >
              <PortalIcon name="close" className="size-5" />
            </button>
          }
        />
      </dialog>

      {passwordOpen ? (
        <dialog
          ref={passwordDialog}
          aria-labelledby="staff-password-title"
          className="text-ink fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-[var(--color-edge)] bg-white p-6 shadow-xl backdrop:bg-black/35"
          onClose={() => {
            setPasswordOpen(false);
            returnFocus.current?.focus();
          }}
          onClick={(event) => {
            if (event.target === passwordDialog.current) passwordDialog.current?.close();
          }}
        >
          <div className="mb-5 flex items-center justify-between gap-3">
            <h2 id="staff-password-title" className="font-display text-lg font-semibold">
              Change password
            </h2>
            <button
              type="button"
              className="staff-icon-button"
              aria-label="Close"
              onClick={() => passwordDialog.current?.close()}
            >
              <PortalIcon name="close" className="size-5" />
            </button>
          </div>
          <ChangePasswordForm />
        </dialog>
      ) : null}
    </div>
  );
}
