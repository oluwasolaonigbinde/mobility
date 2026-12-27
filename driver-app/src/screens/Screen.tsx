import type { ReactNode, Ref } from "react";
import { RefreshControl, ScrollView, StyleSheet, View, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "../theme/tokens";

/**
 * The web `<main>` well. `portal`: the driver portal's 16px sides, 20px top and 16 gap.
 * `standalone`: the sign-in, account and application pages, a column at most 384 wide
 * (`max-w-sm`) with 24px padding, on their own with no portal header. Like the website's
 * AuthPage it starts at the top, so an error or a done message never moves the heading.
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
        standalone ? { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 } : null,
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
  standalone: { paddingHorizontal: 24 },
  column: { width: "100%", maxWidth: 384, alignSelf: "center" },
});
