import { useNavigation } from "@react-navigation/native";
import { useRef } from "react";
import { StyleSheet, View, type HostInstance } from "react-native";
import {
  ACCOUNT_CLOSED_NOTE,
  ACCOUNT_LABELS,
  accountClosed,
  documentsLink,
  paintingLines,
  papersFirst,
  workBlockLine,
} from "@web/lib/driver/profile-views";
import { Notice } from "../components/Notice";
import { Panel } from "../components/Panel";
import { LoadingBlocks } from "../components/Skeleton";
import { StatusChip } from "../components/StatusChip";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { useDriverLink } from "../navigation/driver-links";
import { loadProfile, type LoadedProfile } from "../profile/profile-data";
import { useApiClients, useSession } from "../runtime/hooks";
import { colors, fonts, text } from "../theme/tokens";
import { DocumentRenewals } from "./profile/DocumentRenewals";
import { PhoneVerification } from "./profile/PhoneVerification";
import { ProfileDetailsForm } from "./profile/ProfileDetailsForm";
import { Screen, useShowPart } from "./Screen";
import { SignOutButton } from "./SignOutButton";
import { useFreshWhileOnline, useLoad, useReloadOnFocus } from "./use-load";

/**
 * The website's driver Profile (`driver/(portal)/profile/page.tsx`): who is signed in
 * and what keeps them from work, "Your details", the phone number and its verification,
 * the driver's documents and cars (first when something is due), then Change password
 * and Sign out. Everything is hidden while offline and read again once back, as the
 * website's FreshDriverAuthority does.
 */
export function ProfileScreen() {
  const session = useSession();
  const { api } = useApiClients();
  const navigation = useNavigation();
  const active = session.status === "active";
  const { result: loaded, reloading, reload } = useLoad(() => loadProfile(api), {
    enabled: active,
    key: session.driverId,
  });
  const result = useFreshWhileOnline(loaded, reload);
  useReloadOnFocus(reload);

  return (
    <Screen onRefresh={active ? reload : undefined} refreshing={reloading}>
      <AppText variant="h1">Profile</AppText>
      {!active ? null : result.state === "loading" ? (
        <LoadingBlocks />
      ) : result.state === "error" ? (
        result.offline ? (
          <Notice title="You're offline" detail="Reconnect to see your profile." onRetry={reload} />
        ) : (
          <Notice title="Your profile couldn't be loaded" detail="Try again shortly." onRetry={reload} />
        )
      ) : (
        <ProfileContent {...result.data} reload={reload} />
      )}
      <View style={styles.actions}>
        {active ? <TextLink title="Change password" onPress={() => navigation.navigate("ChangePassword")} /> : null}
        <SignOutButton style={styles.signOut} />
      </View>
    </Screen>
  );
}

function ProfileContent({ profile, cars, reload }: LoadedProfile & { reload: () => void }) {
  const openLink = useDriverLink();
  const showPart = useShowPart();
  const documentsPart = useRef<HostInstance>(null);
  if (!profile)
    return (
      <Panel style={styles.empty}>
        <AppText variant="label" style={styles.center}>
          No driver profile yet
        </AppText>
        <AppText variant="muted" style={styles.center}>
          Your application is still being reviewed.
        </AppText>
      </Panel>
    );
  const active = profile.onboarding_status === "active";
  const closed = accountClosed(profile.onboarding_status);
  // D221: an Active driver whose documents or car lapsed stays Active; this line says why.
  const blockLine = active ? workBlockLine(profile.work_blocks) : null;
  const sendLink = documentsLink(profile.work_blocks);
  const documentsFirst = !closed && papersFirst(profile.work_blocks);
  const documents = (
    <View ref={documentsPart} style={styles.documents}>
      <DocumentRenewals
        driverId={profile.user_id}
        fleetName={profile.fleet_name}
        vehicles={cars.items}
        carCount={cars.total}
        closed={closed}
        onChanged={reload}
      />
    </View>
  );
  return (
    <>
      <Panel>
        <View style={styles.identity}>
          <View style={styles.identityText}>
            <AppText style={styles.name}>{profile.full_name}</AppText>
            <AppText variant="muted">{profile.email}</AppText>
          </View>
          {active ? null : (
            <StatusChip
              tone={closed ? "coral" : "amber"}
              label={ACCOUNT_LABELS[profile.onboarding_status] ?? "Unknown"}
            />
          )}
        </View>
        {closed ? (
          <>
            <AppText style={styles.problem}>{ACCOUNT_CLOSED_NOTE}</AppText>
            <TextLink title="Contact Terrax Media" onPress={() => openLink("/driver/help")} style={styles.link} />
          </>
        ) : null}
        {blockLine ? (
          <>
            <AppText style={styles.problem}>{blockLine}</AppText>
            {sendLink ? (
              <TextLink
                title={sendLink}
                onPress={() => showPart(documentsPart.current)}
                style={styles.link}
              />
            ) : null}
          </>
        ) : null}
        <View style={styles.painting}>
          {paintingLines(profile.painting).map((line) => (
            <AppText key={line} variant="muted">
              {line}
            </AppText>
          ))}
        </View>
      </Panel>

      {documentsFirst ? documents : null}
      <Panel>
        <AppText variant="h2" style={styles.panelTitle}>
          Your details
        </AppText>
        <ProfileDetailsForm
          key={profile.user_id}
          defaults={{
            license_number: profile.license_number ?? "",
            usual_areas: profile.usual_areas,
            country_code: profile.country_code ?? "",
          }}
          onSaved={reload}
        />
      </Panel>
      <PhoneVerification savedPhone={profile.phone ?? ""} onChanged={reload} />
      {documentsFirst ? null : documents}
    </>
  );
}

const styles = StyleSheet.create({
  empty: { padding: 24, gap: 4, alignItems: "center" },
  center: { textAlign: "center" },
  identity: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  identityText: { flexShrink: 1, gap: 2 },
  name: { ...text.base, fontFamily: fonts.sansMedium, color: colors.ink },
  problem: { ...text.sm, marginTop: 12, fontFamily: fonts.sans, color: colors.coral },
  link: { alignSelf: "flex-start" },
  painting: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.edge },
  documents: { gap: 16 },
  panelTitle: { ...text.lg, marginBottom: 16 },
  actions: { alignItems: "flex-start" },
  signOut: { alignItems: "flex-start" },
});
