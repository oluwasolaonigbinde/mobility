import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { components } from "@web/lib/api/schema";
import { formatDateTime } from "@web/lib/format";
import { noticeWords, unreadBadge } from "@web/lib/notifications/notification-feed";
import { Icon } from "../components/Icon";
import { AppText } from "../components/Text";
import { useDriverLink } from "../navigation/driver-links";
import { useApiClients, useSession } from "../runtime/hooks";
import { colors, fonts, radius, text } from "../theme/tokens";
import { TAB_BAR_HEIGHT } from "../navigation/TabBar";
import { useNotificationFeed, type NotificationFeed } from "./use-notification-feed";

type NotificationItem = components["schemas"]["NotificationFeedItemRead"];

interface NotificationCenterState {
  feed: NotificationFeed;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Where the header ends, so the panel opens just under the bell. */
  setAnchorBottom: (y: number) => void;
}

const Context = createContext<NotificationCenterState | null>(null);

/**
 * The website's `NotificationCenter` as the /driver header uses it (compact bell),
 * for the app: one feed for the whole portal (each tab draws its own header, but only
 * one reads the count), and one panel. Keyed by the signed-in driver, so another
 * driver never sees the last one's notices.
 */
export function NotificationCenterProvider({ children }: { children: ReactNode }) {
  const { api } = useApiClients();
  const session = useSession();
  const [open, setOpen] = useState(false);
  const [anchorBottom, setAnchorBottom] = useState(56);
  const feed = useNotificationFeed(api, {
    enabled: session.status === "active",
    open,
  });
  const value = useMemo(() => ({ feed, open, setOpen, setAnchorBottom }), [feed, open]);
  return (
    <Context.Provider value={value}>
      {children}
      {open ? <NotificationPanel feed={feed} top={anchorBottom + 8} onClose={() => setOpen(false)} /> : null}
    </Context.Provider>
  );
}

function useNotificationCenter(): NotificationCenterState {
  const value = useContext(Context);
  if (!value) throw new Error("NotificationCenterProvider is missing");
  return value;
}

/** Tells the panel where the header ends. */
export function useNotificationAnchor(): (y: number) => void {
  return useNotificationCenter().setAnchorBottom;
}

/** The header's bell: its accessible name carries the unread count, and the badge shows it. */
export function NotificationBell() {
  const { feed, open, setOpen } = useNotificationCenter();
  const badge = unreadBadge(feed.unread);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Notifications${feed.unread > 0 ? `, ${feed.unread} unread` : ""}`}
      accessibilityState={{ expanded: open }}
      onPress={() => setOpen(!open)}
      style={styles.bell}
    >
      <Icon name="bell" color={colors.muted} />
      {badge ? (
        <View style={styles.badge}>
          <AppText style={styles.badgeText}>{badge}</AppText>
        </View>
      ) : null}
    </Pressable>
  );
}

function ErrorWithRetry({ message, online, onRetry }: { message: string; online: boolean; onRetry: () => void }) {
  return (
    <View role="alert" accessibilityLiveRegion="polite" style={styles.mutationError}>
      <AppText style={styles.mutationErrorText}>{message}</AppText>
      <Pressable
        accessibilityRole="button"
        disabled={!online}
        onPress={onRetry}
        style={styles.retry}
      >
        <AppText style={[styles.mutationErrorText, styles.underline]}>Try again</AppText>
      </Pressable>
    </View>
  );
}

function NotificationRow({
  notification,
  onRead,
  onOpen,
}: {
  notification: NotificationItem;
  onRead: (id: string) => void;
  onOpen: (href: string) => void;
}) {
  const { title, campaign } = noticeWords(notification);
  const words = (
    <>
      <AppText variant="label">{title}</AppText>
      {campaign ? <AppText variant="small">{campaign}</AppText> : null}
      <AppText variant="muted" style={styles.itemBody}>
        {notification.body}
      </AppText>
      <AppText style={styles.time}>{formatDateTime(notification.created_at)}</AppText>
    </>
  );
  return (
    <View role="listitem" style={styles.item}>
      {notification.action_url ? (
        <Pressable
          accessibilityRole="link"
          onPress={() => {
            // A notice that was opened has been read.
            if (!notification.read_at) onRead(notification.id);
            onOpen(notification.action_url!);
          }}
          style={[styles.itemText, styles.itemLink]}
        >
          <View style={styles.itemText}>{words}</View>
          <Icon name="right" color={colors.muted} />
        </Pressable>
      ) : (
        <View style={styles.itemText}>{words}</View>
      )}
      {notification.read_at ? null : (
        <Pressable
          accessibilityRole="button"
          onPress={() => onRead(notification.id)}
          style={styles.markRead}
        >
          <AppText style={styles.link}>Mark read</AppText>
        </Pressable>
      )}
    </View>
  );
}

/**
 * The website's panel under the bell: Mark all read, close, the unread notices, paging,
 * and the same loading, error, offline and empty lines. The phone's Back button closes it too.
 */
function NotificationPanel({ feed, top, onClose }: { feed: NotificationFeed; top: number; onClose: () => void }) {
  const openLink = useDriverLink();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const width = Math.min(384, window.width - 32);
  const items = feed.items;
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
      <View
        role="region"
        accessibilityLabel="Notifications"
        style={[
          styles.panel,
          {
            top,
            width,
            maxHeight: window.height - top - TAB_BAR_HEIGHT - insets.bottom - 8,
          },
        ]}
      >
        <View style={styles.panelHeader}>
          <AppText style={styles.panelTitle}>Notifications</AppText>
          <View style={styles.panelActions}>
            {feed.unread > 0 || feed.markAllPending ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: !feed.online || feed.markAllPending }}
                disabled={!feed.online || feed.markAllPending}
                onPress={feed.markAllRead}
                style={styles.textButton}
              >
                <AppText style={[styles.link, !feed.online || feed.markAllPending ? styles.faint : null]}>
                  Mark all read
                </AppText>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close notification panel"
              onPress={onClose}
              style={styles.close}
            >
              <Icon name="close" color={colors.muted} />
            </Pressable>
          </View>
        </View>
        <ScrollView style={styles.scroll}>
          {feed.markReadFailed ? (
            <ErrorWithRetry
              message="Couldn't mark it read."
              online={feed.online}
              onRetry={feed.retryMarkRead}
            />
          ) : null}
          {feed.markAllFailed ? (
            <ErrorWithRetry
              message="Couldn't mark them read."
              online={feed.online}
              onRetry={feed.markAllRead}
            />
          ) : null}
          {!feed.online ? (
            <AppText role="alert" variant="small" style={styles.line}>
              You&apos;re offline. Reconnect to see your notifications.
            </AppText>
          ) : feed.list.state === "error" ? (
            <View style={styles.line}>
              <AppText role="alert" variant="small">
                Your notifications couldn&apos;t be loaded.
              </AppText>
              <Pressable
                accessibilityRole="button"
                onPress={feed.reloadList}
                style={styles.textButton}
              >
                <AppText style={styles.link}>Try again</AppText>
              </Pressable>
            </View>
          ) : !items || (!items.length && feed.unread > 0) ? (
            // An empty list beside a badge is still catching up: never "none" yet.
            <AppText variant="muted" style={styles.line}>
              Loading notifications…
            </AppText>
          ) : !items.length ? (
            <AppText variant="muted" style={styles.line}>
              No new notifications.
            </AppText>
          ) : null}
          {items?.length ? (
            <>
              <View role="list" style={styles.list}>
                {items.map((notification, index) => (
                  <View key={notification.id} style={index > 0 ? styles.divider : null}>
                    <NotificationRow
                      notification={notification}
                      onRead={feed.markRead}
                      onOpen={(href) => {
                        onClose();
                        openLink(href);
                      }}
                    />
                  </View>
                ))}
              </View>
              {feed.hasMore ? (
                <View style={styles.footer}>
                  <AppText style={styles.footerText}>Mark all read includes older ones</AppText>
                  <Pressable
                    accessibilityRole="button"
                    disabled={!feed.online || feed.loadingMore}
                    onPress={feed.loadMore}
                    style={styles.textButton}
                  >
                    <AppText style={[styles.link, !feed.online || feed.loadingMore ? styles.faint : null]}>
                      {feed.loadingMore ? "Loading…" : "Show older"}
                    </AppText>
                  </Pressable>
                </View>
              ) : null}
            </>
          ) : null}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  // At least 44 points to touch, as every control in the app.
  bell: { minHeight: 44, minWidth: 44, paddingHorizontal: 8, borderRadius: 4, flexDirection: "row", alignItems: "center", justifyContent: "center" },
  badge: {
    marginLeft: 6,
    minWidth: 16,
    paddingHorizontal: 4,
    borderRadius: radius.full,
    backgroundColor: colors.amber,
    alignItems: "center",
  },
  badgeText: {
    fontSize: 10,
    lineHeight: 15,
    fontFamily: fonts.sansSemibold,
    color: colors.bg,
  },
  panel: {
    position: "absolute",
    right: 16,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.edge,
    backgroundColor: colors.panel,
    padding: 16,
    elevation: 12,
    shadowColor: "#000",
    shadowOpacity: 0.15,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
  },
  panelHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  panelTitle: {
    ...text.base,
    fontFamily: fonts.sansSemibold,
    color: colors.ink,
  },
  panelActions: { flexDirection: "row", alignItems: "center", gap: 12 },
  textButton: { minHeight: 44, justifyContent: "center" },
  close: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 4,
  },
  scroll: { flexGrow: 0 },
  mutationError: {
    marginTop: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: "rgba(176, 32, 48, 0.4)",
    backgroundColor: "rgba(176, 32, 48, 0.1)",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  mutationErrorText: {
    ...text.sm,
    flexShrink: 1,
    fontFamily: fonts.sans,
    color: colors.coral,
  },
  retry: { minHeight: 44, justifyContent: "center" },
  underline: { textDecorationLine: "underline" },
  line: { paddingVertical: 16 },
  list: { marginTop: 8 },
  divider: { borderTopWidth: 1, borderTopColor: colors.edge },
  item: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 12,
  },
  itemText: { flex: 1 },
  itemLink: { flexDirection: "row", alignItems: "center", gap: 8 },
  markRead: { minHeight: 44, marginVertical: -12, justifyContent: "center" },
  itemBody: { marginTop: 4 },
  link: { ...text.sm, fontFamily: fonts.sansMedium, color: colors.amber },
  faint: { color: colors.faint },
  time: {
    ...text.xs,
    marginTop: 6,
    fontFamily: fonts.sans,
    color: colors.faint,
  },
  footer: {
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.edge,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  footerText: {
    ...text.xs,
    flexShrink: 1,
    fontFamily: fonts.sans,
    color: colors.faint,
  },
});
