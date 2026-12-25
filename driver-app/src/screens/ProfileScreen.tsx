import { useNavigation } from "@react-navigation/native";
import { StyleSheet, View } from "react-native";
import { lifetimeEarnedLines, profileHistoryTiles } from "@web/lib/driver/earnings-views";
import {
  ACCOUNT_LABELS,
  accountTone,
  paintingLines,
  vehicleBadge,
  vehicleDescription,
  workBlockLine,
} from "@web/lib/driver/profile-views";
import { Notice } from "../components/Notice";
import { Panel } from "../components/Panel";
import { LoadingBlocks } from "../components/Skeleton";
import { StatusChip } from "../components/StatusChip";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { loadProfile, type LoadedProfile } from "../profile/profile-data";
import { useApiClients, useSession } from "../runtime/hooks";
import { colors, fonts, text } from "../theme/tokens";
import { DocumentRenewals } from "./profile/DocumentRenewals";
import { PhoneVerification } from "./profile/PhoneVerification";
import { ProfileDetailsForm } from "./profile/ProfileDetailsForm";
import { Screen } from "./Screen";
import { SignOutButton } from "./SignOutButton";
import { useFreshWhileOnline, useLoad, useReloadOnFocus } from "./use-load";

/**
 * The website's driver Profile (`driver/(portal)/profile/page.tsx`): who is signed in
 * and the account's status, "Your history", "Your details" with Change password,
 * "Your documents" and their renewals, the phone number and its verification, "Your
 * cars", and Sign out. Everything is hidden while offline and read again once back,
 * as the website's FreshDriverAuthority does.
 */
export function ProfileScreen() {
  const session = useSession();
  const { api } = useApiClients();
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
          <Notice
            title="Current profile hidden while offline"
            detail="Reconnect to see your profile."
            onRetry={reload}
          />
        ) : (
          <Notice
            title="Current profile is unavailable"
            detail="We couldn't load your profile. Try again shortly."
            onRetry={reload}
          />
        )
      ) : (
        <ProfileContent {...result.data} reload={reload} />
      )}
      <View style={styles.actions}>
        <SignOutButton />
      </View>
    </Screen>
  );
}

function ProfileContent({ profile, history, reload }: LoadedProfile & { reload: () => void }) {
  const navigation = useNavigation();
  // D221: an Active driver whose documents or car lapsed stays Active; this line says why.
  const blockLine =
    profile?.onboarding_status === "active" ? workBlockLine(profile.work_blocks) : null;
  return (
    <>
      {history.jobs === null || history.paidTrips === null ? (
        <Notice
          title="Profile history unavailable"
          detail="We couldn't load your job and trip counts."
          onRetry={reload}
        />
      ) : null}
      {!profile ? (
        <Panel style={styles.empty}>
          <AppText variant="label" style={styles.center}>
            No driver profile yet
          </AppText>
          <AppText style={styles.emptyDetail}>Your application is still being reviewed.</AppText>
        </Panel>
      ) : (
        <>
          <Panel style={styles.identity}>
            <View style={styles.identityText}>
              <AppText style={styles.name}>{profile.full_name}</AppText>
              <AppText variant="muted">{profile.email}</AppText>
              {blockLine ? <AppText style={styles.blockLine}>{blockLine}</AppText> : null}
            </View>
            <StatusChip
              tone={accountTone(profile.onboarding_status)}
              label={ACCOUNT_LABELS[profile.onboarding_status] ?? "Unknown"}
            />
          </Panel>

          <AppText variant="h2" style={styles.historyTitle}>
            Your history
          </AppText>
          <View style={styles.tiles}>
            {profileHistoryTiles(history).map((tile) => (
              <Panel key={tile.label} testID={`history-${tile.label}`} style={styles.tile}>
                <AppText style={styles.tileLabel}>{tile.label}</AppText>
                <AppText variant="h1" style={styles.tileValue}>
                  {tile.value}
                </AppText>
              </Panel>
            ))}
          </View>
          {lifetimeEarnedLines(history.lifetime).map((line) => (
            <AppText key={line.currency} variant="muted" style={styles.earned}>
              {line.text}
            </AppText>
          ))}
          {paintingLines(profile.painting).map((line) => (
            <AppText key={line} variant="muted" style={styles.earned}>
              {line}
            </AppText>
          ))}

          <Panel>
            <AppText variant="h2" style={styles.panelTitle}>
              Your details
            </AppText>
            <TextLink
              title="Change password"
              onPress={() => navigation.navigate("ChangePassword")}
              style={styles.changePassword}
              textStyle={styles.changePasswordText}
            />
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

          <DocumentRenewals driverId={profile.user_id} fleetName={profile.fleet_name} onChanged={reload} />
          <PhoneVerification savedPhone={profile.phone ?? ""} onChanged={reload} />

          <Panel style={styles.cars}>
            <View style={styles.carsHeader}>
              <AppText variant="h2" style={styles.carsTitle}>
                Your cars
                {history.cars > history.vehicles.length
                  ? ` · showing ${history.vehicles.length} of ${history.cars}`
                  : ""}
              </AppText>
            </View>
            {history.vehicles.length === 0 ? (
              <AppText variant="muted" style={styles.noCars}>
                No cars yet. Terrax Media adds your car once it is approved.
              </AppText>
            ) : (
              history.vehicles.map((vehicle, index) => (
                <View key={vehicle.id} style={[styles.car, index > 0 ? styles.carDivider : null]}>
                  <View style={styles.identityText}>
                    <AppText variant="small">{vehicle.plate_number}</AppText>
                    <AppText variant="muted">{vehicleDescription(vehicle)}</AppText>
                  </View>
                  <StatusChip {...vehicleBadge(vehicle)} />
                </View>
              ))
            )}
          </Panel>
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  empty: { padding: 24, alignItems: "center" },
  center: { textAlign: "center" },
  emptyDetail: { ...text.xs, marginTop: 4, color: colors.muted, fontFamily: fonts.sans, textAlign: "center" },
  identity: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  identityText: { flexShrink: 1, gap: 2 },
  name: { ...text.base, fontFamily: fonts.sansMedium, color: colors.ink },
  blockLine: { ...text.sm, marginTop: 6, fontFamily: fonts.sans, color: colors.coral },
  historyTitle: { ...text.lg, marginBottom: -4 },
  tiles: { flexDirection: "row", gap: 12 },
  tile: { flex: 1, padding: 14, alignItems: "center" },
  tileLabel: { fontSize: 13, lineHeight: 18, fontFamily: fonts.sans, color: colors.faint, textAlign: "center" },
  tileValue: { marginTop: 4, textAlign: "center" },
  earned: { marginTop: -4 },
  panelTitle: { ...text.lg, marginBottom: 16 },
  changePassword: { alignSelf: "flex-start", marginBottom: 16 },
  changePasswordText: { color: colors.green, textDecorationLine: "underline" },
  cars: { padding: 0, overflow: "hidden" },
  carsHeader: { paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.edge },
  carsTitle: { ...text.lg },
  noCars: { paddingHorizontal: 20, paddingVertical: 32, textAlign: "center" },
  car: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  carDivider: { borderTopWidth: 1, borderTopColor: "rgba(214, 222, 211, 0.6)" },
  actions: { gap: 16, alignItems: "center" },
});
