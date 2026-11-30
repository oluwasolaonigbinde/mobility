import { StyleSheet, View } from "react-native";
import { lifetimeEarnedLines, profileHistoryTiles } from "@web/lib/driver/earnings-views";
import { Notice } from "../components/Notice";
import { Panel } from "../components/Panel";
import { LoadingBlocks } from "../components/Skeleton";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { loadProfileHistory } from "../earnings/earnings-data";
import { useAppConfig } from "../navigation/AppConfigContext";
import { openWebsitePage } from "../navigation/web-links";
import { useApiClients, useSession } from "../runtime/hooks";
import { colors, fonts, text } from "../theme/tokens";
import { APP_COPY } from "./app-copy";
import { Screen } from "./Screen";
import { SignOutButton } from "./SignOutButton";
import { useFreshWhileOnline, useLoad, useReloadOnFocus } from "./use-load";

/**
 * Profile (contract §11 item 16): the website's heading, who is signed in, the
 * website Profile page's "Your history" (stage 3: job, paid-trip and car counts from
 * the server's totals, and lifetime earnings), a link to the rest of the profile on
 * the website until PR4 ports it, and the website's Sign out, guarded as the app's
 * SignOutButton is.
 */
export function ProfileScreen() {
  const session = useSession();
  const { api } = useApiClients();
  const { websiteBaseUrl } = useAppConfig();
  const active = session.status === "active";
  const { result: loaded, reloading, reload } = useLoad(
    async () => {
      const [{ data }, history] = await Promise.all([api.GET("/api/v1/me"), loadProfileHistory(api)]);
      if (!data) throw new Error("No answer from Cardvert");
      return { name: data.user.full_name, email: data.user.email, history };
    },
    { enabled: active },
  );
  const result = useFreshWhileOnline(loaded, reload);
  useReloadOnFocus(reload);

  return (
    <Screen onRefresh={active ? reload : undefined} refreshing={reloading}>
      <AppText variant="h1">Profile</AppText>
      {!active ? null : result.state === "loading" ? (
        <LoadingBlocks />
      ) : result.state === "error" ? (
        <Notice
          title="Current profile is unavailable"
          detail="We couldn't load your profile. Try again shortly."
          onRetry={reload}
        />
      ) : (
        <>
          {result.data.history.jobs === null || result.data.history.paidTrips === null ? (
            <Notice
              title="Profile history unavailable"
              detail="We couldn't load your job and trip counts."
              onRetry={reload}
            />
          ) : null}
          <Panel style={styles.identity}>
            <AppText variant="h3">{result.data.name || result.data.email}</AppText>
            {result.data.name ? <AppText variant="muted">{result.data.email}</AppText> : null}
          </Panel>
          <AppText variant="h2" style={styles.historyTitle}>
            Your history
          </AppText>
          <View style={styles.tiles}>
            {profileHistoryTiles(result.data.history).map((tile) => (
              <Panel key={tile.label} testID={`history-${tile.label}`} style={styles.tile}>
                <AppText style={styles.tileLabel}>{tile.label}</AppText>
                <AppText variant="h1" style={styles.tileValue}>
                  {tile.value}
                </AppText>
              </Panel>
            ))}
          </View>
          {lifetimeEarnedLines(result.data.history.lifetime).map((line) => (
            <AppText key={line.currency} variant="muted" style={styles.earned}>
              {line.text}
            </AppText>
          ))}
        </>
      )}
      <View style={styles.actions}>
        <TextLink
          title={APP_COPY.profileOnWebsite}
          role="link"
          onPress={() => void openWebsitePage(websiteBaseUrl, "profile")}
        />
        <SignOutButton />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  identity: { gap: 4 },
  historyTitle: { ...text.lg, marginBottom: -4 },
  tiles: { flexDirection: "row", gap: 12 },
  tile: { flex: 1, padding: 14, alignItems: "center" },
  tileLabel: { fontSize: 13, lineHeight: 18, fontFamily: fonts.sans, color: colors.faint, textAlign: "center" },
  tileValue: { marginTop: 4, textAlign: "center" },
  earned: { marginTop: -4 },
  actions: { gap: 16, alignItems: "center" },
});
