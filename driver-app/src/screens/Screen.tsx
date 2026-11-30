import type { ReactNode, Ref } from "react";
import { RefreshControl, ScrollView, StyleSheet, View, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "../theme/tokens";

/**
 * The web `<main>` well. `portal`: the driver portal's 16px sides, 20px top and 16 gap.
 * `standalone`: the sign-in and account pages, a centred column at most 384 wide
 * (`max-w-sm`) with 24px padding, on their own with no portal header.
 */
export function Screen({
  children,
  variant = "portal",
  refreshing,
  onRefresh,
  scrollRef,
}: {
  children: ReactNode;
  variant?: "portal" | "standalone";
  refreshing?: boolean;
  onRefresh?: () => void;
  /** For a page that scrolls to a part of itself (the website's `#anchor` links). */
  scrollRef?: Ref<ScrollViewInstance>;
}) {
  const insets = useSafeAreaInsets();
  const standalone = variant === "standalone";
  return (
    <ScrollView
      ref={scrollRef}
      style={styles.scroll}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[
        standalone ? styles.standalone : styles.content,
        standalone ? { paddingTop: Math.max(insets.top, 24), paddingBottom: Math.max(insets.bottom, 24) } : null,
      ]}
      refreshControl={
        onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} colors={[colors.amber]} /> : undefined
      }
    >
      {standalone ? <View style={styles.column}>{children}</View> : children}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: 16, paddingTop: 20, paddingBottom: 24, gap: 16 },
  standalone: { flexGrow: 1, justifyContent: "center", paddingHorizontal: 24 },
  column: { width: "100%", maxWidth: 384, alignSelf: "center" },
});
