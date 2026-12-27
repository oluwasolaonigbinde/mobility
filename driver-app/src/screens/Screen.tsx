import { createContext, useCallback, useContext, useImperativeHandle, useRef, type ReactNode, type Ref } from "react";
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type HostInstance,
  type ScrollViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "../theme/tokens";

type ShowPart = (part: HostInstance | null) => void;
const ShowPartContext = createContext<ShowPart>(() => undefined);

/**
 * Moves the page so a part of it is a little above the middle, with what stands over it still in
 * sight: a form uses it to go to the message about what is wrong, as focus does on the website.
 */
export const useShowPart = (): ShowPart => useContext(ShowPartContext);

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
  const { height } = useWindowDimensions();
  const scroll = useRef<ScrollViewInstance>(null);
  useImperativeHandle(scrollRef, () => scroll.current!);
  const showPart = useCallback<ShowPart>(
    (part) => {
      const page = scroll.current?.getInnerViewRef();
      if (part && page)
        part.measureLayout(page, (_x, y) => scroll.current?.scrollTo({ y: Math.max(0, y - height * 0.45), animated: true }));
    },
    [height],
  );
  const standalone = variant === "standalone";
  return (
    <ScrollView
      ref={scroll}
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
      <ShowPartContext value={showPart}>
        {standalone ? <View style={styles.column}>{children}</View> : children}
      </ShowPartContext>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: 16, paddingTop: 20, paddingBottom: 24, gap: 16 },
  standalone: { paddingHorizontal: 24 },
  column: { width: "100%", maxWidth: 384, alignSelf: "center" },
});
