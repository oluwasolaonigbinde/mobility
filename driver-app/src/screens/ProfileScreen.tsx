import { StyleSheet, View } from "react-native";
import { Notice } from "../components/Notice";
import { Panel } from "../components/Panel";
import { LoadingBlocks } from "../components/Skeleton";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { useAppConfig } from "../navigation/AppConfigContext";
import { openWebsitePage } from "../navigation/web-links";
import { useApiClients, useSession } from "../runtime/hooks";
import { APP_COPY } from "./app-copy";
import { useReloadOnFocus } from "./HomeScreen";
import { Screen } from "./Screen";
import { SignOutButton } from "./SignOutButton";
import { useLoad } from "./use-load";

/**
 * Profile in PR1 (contract §11 item 16): the website's heading, who is signed in, a
 * link to the full profile on the website until PR4 ports it, and the website's
 * Sign out, guarded as the app's SignOutButton is.
 */
export function ProfileScreen() {
  const session = useSession();
  const { api } = useApiClients();
  const { websiteBaseUrl } = useAppConfig();
  const active = session.status === "active";
  const { result, reloading, reload } = useLoad(
    async () => {
      const { data } = await api.GET("/api/v1/me");
      if (!data) throw new Error("No answer from Cardvert");
      return { name: data.user.full_name, email: data.user.email };
    },
    { enabled: active },
  );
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
        <Panel style={styles.identity}>
          <AppText variant="h3">{result.data.name || result.data.email}</AppText>
          {result.data.name ? <AppText variant="muted">{result.data.email}</AppText> : null}
        </Panel>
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
  actions: { gap: 16, alignItems: "center" },
});
