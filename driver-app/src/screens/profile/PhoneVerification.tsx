import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import {
  canCheckPhone,
  challengeExpiryTime,
  previousCodeClosed,
  shownCodeIsStale,
  withIssuedChallenge,
  type DriverContact,
  type PhoneChallenge,
} from "@web/lib/driver/profile-views";
import { Button } from "../../components/Button";
import { Field } from "../../components/Field";
import { FormMessage } from "../../components/FormMessage";
import { Panel } from "../../components/Panel";
import { AppText } from "../../components/Text";
import { TextLink } from "../../components/TextLink";
import { readContact, requestPhoneCode, savePhone } from "../../profile/profile-data";
import { useApiClients } from "../../runtime/hooks";
import { colors, figure, fonts, text } from "../../theme/tokens";

/**
 * The website's `profile/phone-verification.tsx`: save the number, ask for a code,
 * show it with Terrax Media's number until it expires, is hidden, the app leaves the
 * screen (as the website hides it when the tab is hidden) or a status check shows it
 * is used up, and check the status. Keyed by the saved number, as on the website; a
 * save or a status check reloads the Profile (`onChanged`), as `router.refresh` does.
 */
export function PhoneVerification({ savedPhone, onChanged }: { savedPhone: string; onChanged: () => void }) {
  return <PhoneVerificationForPhone key={savedPhone} savedPhone={savedPhone} onChanged={onChanged} />;
}

function PhoneVerificationForPhone({ savedPhone, onChanged }: { savedPhone: string; onChanged: () => void }) {
  const { api } = useApiClients();
  const [phone, setPhone] = useState(savedPhone);
  const [contact, setContact] = useState<DriverContact>();
  const [challenge, setChallenge] = useState<PhoneChallenge>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [changing, setChanging] = useState(!savedPhone);
  const requestEpoch = useRef(0);
  const contactRead = useRef(0);
  const sending = useRef(false);

  useEffect(() => {
    let active = true;
    const read = ++contactRead.current;
    readContact(api)
      .then((data) => {
        if (active && read === contactRead.current) setContact(data);
      })
      .catch(() => {
        if (active) setError("Couldn't load your phone status. Refresh to try again.");
      });
    return () => {
      active = false;
    };
  }, [api, savedPhone]);
  useEffect(
    () => () => {
      requestEpoch.current += 1;
    },
    [],
  );
  // The code is hidden once the app leaves the screen or goes to the background.
  const hide = useCallback(() => {
    requestEpoch.current += 1;
    setChallenge(undefined);
  }, []);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") hide();
    });
    return () => subscription.remove();
  }, [hide]);
  useFocusEffect(useCallback(() => hide, [hide]));
  useEffect(() => {
    if (!challenge) return;
    const deadline = new Date(challenge.expires_at).getTime();
    const timer = setTimeout(
      () => {
        setChallenge(undefined);
        setExpired(true);
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [challenge]);

  async function checkStatus() {
    const read = ++contactRead.current;
    setError("");
    try {
      const next = await readContact(api);
      if (read !== contactRead.current) return;
      setContact(next);
      if (shownCodeIsStale(next, challenge?.id)) {
        requestEpoch.current += 1;
        setChallenge(undefined);
      }
      onChanged();
    } catch {
      setError("Couldn't check your phone status. Try again.");
    }
  }
  async function save() {
    if (sending.current) return;
    sending.current = true;
    requestEpoch.current += 1;
    contactRead.current += 1;
    setBusy(true);
    setError("");
    setChallenge(undefined);
    setExpired(false);
    try {
      await savePhone(api, phone);
      setContact(await readContact(api));
      setChanging(false);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save your number. Try again.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function requestCode() {
    if (sending.current) return;
    sending.current = true;
    const epoch = requestEpoch.current;
    setBusy(true);
    setError("");
    setExpired(false);
    try {
      const issued = await requestPhoneCode(api);
      if (epoch === requestEpoch.current) {
        setChallenge(issued);
        setContact((current) => withIssuedChallenge(current, issued));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't get a code. Try again.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const verified = contact?.phone?.verified;
  return (
    <Panel>
      <AppText variant="h2" style={text.lg}>
        Phone number
      </AppText>
      {changing ? (
        <View style={styles.form}>
          <Field
            label="Your phone number, including country code"
            value={phone}
            onChangeText={setPhone}
            keyboardType="phone-pad"
            autoComplete="tel"
            textContentType="telephoneNumber"
            hint={
              !savedPhone && contact?.verification_available ? "Save your number before verifying it." : undefined
            }
          />
          <Button title={busy ? "Saving…" : "Save phone number"} disabled={busy} onPress={() => void save()} />
          {savedPhone ? (
            <Button
              title="Cancel"
              variant="ghost"
              disabled={busy}
              onPress={() => {
                setPhone(savedPhone);
                setChanging(false);
              }}
            />
          ) : null}
        </View>
      ) : (
        <View style={styles.saved}>
          <View style={styles.number}>
            <AppText style={styles.digitsSaved}>{savedPhone}</AppText>
            {contact ? (
              <AppText variant="muted" style={verified ? styles.verified : null}>
                {verified ? "Verified" : "Not verified"}
              </AppText>
            ) : error ? null : (
              <AppText variant="muted">Checking phone status…</AppText>
            )}
          </View>
          <TextLink
            title="Change"
            role="button"
            accessibilityLabel="Change phone number"
            disabled={busy}
            onPress={() => setChanging(true)}
          />
        </View>
      )}
      {expired || previousCodeClosed(contact) ? (
        <AppText variant="muted" style={styles.line}>
          Your previous code can no longer be used. Request another code.
        </AppText>
      ) : null}
      {!changing && contact?.verification_available && !verified ? (
        <Button title="Verify my phone" disabled={busy} onPress={() => void requestCode()} style={styles.line} />
      ) : null}
      {challenge ? (
        <View role="status" style={styles.code}>
          <AppText style={styles.digits}>{challenge.code}</AppText>
          <AppText variant="small" style={styles.line}>
            Send this code by WhatsApp or SMS to Terrax Media&apos;s number:{" "}
            <AppText style={styles.strong}>{challenge.terrax_number}</AppText>
          </AppText>
          <AppText variant="muted" style={styles.expiry}>
            Send it from your saved number. This code expires at {challengeExpiryTime(challenge.expires_at)} Nigeria
            time (WAT). Terrax Media will record your message to verify your phone.
          </AppText>
          <Button
            title="Hide code"
            variant="ghost"
            onPress={() => {
              hide();
              onChanged();
            }}
            style={styles.line}
          />
        </View>
      ) : null}
      {contact && canCheckPhone(contact) ? (
        <TextLink
          title="Check verification status"
          role="button"
          onPress={() => void checkStatus()}
          style={styles.check}
        />
      ) : null}
      {error ? (
        <View style={styles.line}>
          <FormMessage text={error} />
        </View>
      ) : null}
    </Panel>
  );
}

const styles = StyleSheet.create({
  form: { marginTop: 16, gap: 12 },
  line: { marginTop: 12 },
  saved: { marginTop: 12, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  number: { flexShrink: 1 },
  digitsSaved: { ...text.base, ...figure, color: colors.ink },
  verified: { color: colors.green },
  code: { marginTop: 16, borderTopWidth: 1, borderTopColor: colors.edge, paddingTop: 16 },
  digits: { fontSize: 30, lineHeight: 36, letterSpacing: 6, fontFamily: "monospace", color: colors.ink },
  strong: { ...text.sm, fontFamily: fonts.sansSemibold, color: colors.ink },
  expiry: { marginTop: 8 },
  check: { marginTop: 4, alignSelf: "flex-start" },
});
