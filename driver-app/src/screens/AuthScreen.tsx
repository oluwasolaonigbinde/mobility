import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { BrandWordmark } from "../components/BrandWordmark";
import { Panel } from "../components/Panel";
import { AppText } from "../components/Text";
import { Screen } from "./Screen";

/** The website's `components/auth/auth-page.tsx`: the brand, the heading, the form and where else to go. */
export function AuthScreen({
  title,
  intro,
  links,
  children,
}: {
  title: string;
  /** Only what someone would get wrong without it. */
  intro?: string;
  /** Under the form: other pages this driver may want instead. */
  links?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Screen variant="standalone">
      <BrandWordmark />
      <AppText variant="title" style={styles.title}>
        {title}
      </AppText>
      {intro ? (
        <AppText variant="muted" style={styles.intro}>
          {intro}
        </AppText>
      ) : null}
      <Panel style={styles.panel}>{children}</Panel>
      {links ? <View style={styles.links}>{links}</View> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { marginTop: 24 },
  intro: { marginTop: 12 },
  panel: { marginTop: 24, padding: 24, gap: 20 },
  links: { marginTop: 20, alignItems: "center" },
});
