import { useEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { joiningFleetText, type ContactField } from "@web/lib/apply/application-rules";
import type { District } from "@web/lib/driver/usual-areas";
import {
  requestOnboardingAccess,
  submitApplication,
  type DriverApplicationState,
  type DriverOnboardingAccessState,
} from "../../apply/apply-data";
import { Button } from "../../components/Button";
import { Disclosure } from "../../components/Disclosure";
import { UsualAreasField } from "../../components/driver/UsualAreasField";
import { Field } from "../../components/Field";
import { Panel } from "../../components/Panel";
import { AppText } from "../../components/Text";
import { TextLink } from "../../components/TextLink";
import { useApiClients } from "../../runtime/hooks";
import { colors, text } from "../../theme/tokens";

function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

const EMPTY = { full_name: "", email: "", phone: "", usual_areas: [] as District[] };

/** The fleet whose joining link was opened, and how to apply without it. */
export type JoiningFleet = { code: string; name: string; onLeave: () => void };

/**
 * The website's `app/apply/application-forms.tsx`: "Your contact details", then the
 * "Check your application or get a new link" disclosure. `between` is the app's paste
 * field for the email link, shown between the two.
 */
export function DriverApplicationForms({ fleet, between }: { fleet?: JoiningFleet; between?: ReactNode }) {
  const { publicApi } = useApiClients();
  const mounted = useMounted();
  const [values, setValues] = useState(EMPTY);
  const [state, setState] = useState<DriverApplicationState>({});
  const [pending, setPending] = useState(false);
  const set = (name: ContactField) => (value: string) => setValues((current) => ({ ...current, [name]: value }));

  async function send() {
    if (pending) return;
    setPending(true);
    try {
      const next = await submitApplication(publicApi, { ...values, country_code: "NG", fleet_code: fleet?.code });
      if (!mounted.current) return;
      setState(next);
      // As the website's form does, a failed send shows what was typed again.
      if (next.values) setValues((current) => ({ ...current, ...next.values }));
    } finally {
      if (mounted.current) setPending(false);
    }
  }

  return (
    <>
      <Panel style={styles.panel}>
        <AppText variant="h1">Your contact details</AppText>
        {state.submitted ? (
          <AppText role="status" style={styles.done}>
            Thanks — we’ve got your application. Check your email for a link to the next step.
          </AppText>
        ) : (
          <View style={styles.form}>
            {fleet ? (
              <>
                <AppText>{joiningFleetText(fleet.name)}</AppText>
                <TextLink title={`I don’t drive for ${fleet.name}`} onPress={fleet.onLeave} />
              </>
            ) : null}
            <Field
              label="Full name"
              value={values.full_name}
              onChangeText={set("full_name")}
              autoComplete="name"
              textContentType="name"
              error={state.fieldErrors?.full_name}
            />
            <Field
              label="Email"
              value={values.email}
              onChangeText={set("email")}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              textContentType="emailAddress"
              error={state.fieldErrors?.email}
            />
            <Field
              label="Phone (optional)"
              value={values.phone}
              onChangeText={set("phone")}
              keyboardType="phone-pad"
              autoComplete="tel"
              textContentType="telephoneNumber"
              error={state.fieldErrors?.phone}
            />
            <UsualAreasField
              chosen={values.usual_areas}
              onChange={(usual_areas) => setValues((current) => ({ ...current, usual_areas }))}
              error={state.fieldErrors?.usual_areas}
            />
            {state.error ? (
              <AppText role="alert" style={styles.error}>
                {state.error}
              </AppText>
            ) : null}
            <Button title={pending ? "Sending…" : "Send application"} disabled={pending} onPress={() => void send()} />
          </View>
        )}
      </Panel>
      {between}
      <Disclosure
        summary={<AppText style={styles.summary}>Check your application or get a new link</AppText>}
        style={styles.disclosure}
      >
        <NewCodePanel />
      </Disclosure>
    </>
  );
}

/** The website's `NewCodePanel`: "Continue your application" by email. */
export function NewCodePanel() {
  const { publicApi } = useApiClients();
  const mounted = useMounted();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<DriverOnboardingAccessState>({});
  const [pending, setPending] = useState(false);

  async function send() {
    if (pending) return;
    setPending(true);
    try {
      const next = await requestOnboardingAccess(publicApi, email);
      if (!mounted.current) return;
      setState(next);
      if (next.email !== undefined) setEmail(next.email);
    } finally {
      if (mounted.current) setPending(false);
    }
  }

  return (
    <View style={styles.code}>
      <AppText variant="h2">Continue your application</AppText>
      <AppText variant="muted" style={styles.intro}>
        Enter the email you applied with. We’ll send a link to your current step if your application is still open.
      </AppText>
      <View style={styles.form}>
        <Field
          label="Email you applied with"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="emailAddress"
        />
        <Button
          title={pending ? "Sending…" : "Email me a link"}
          variant="ghost"
          disabled={pending}
          onPress={() => void send()}
        />
        {state.error ? (
          <AppText role="alert" style={styles.error}>
            {state.error}
          </AppText>
        ) : null}
        {state.done ? (
          <AppText role="status" style={styles.done}>
            {state.done}
          </AppText>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { marginTop: 20, padding: 24 },
  form: { marginTop: 20, gap: 16 },
  error: { ...text.sm, color: colors.coral },
  done: { ...text.sm, color: colors.green, marginTop: 16 },
  disclosure: { marginTop: 20, borderWidth: 1, borderColor: colors.edge, borderRadius: 12, paddingHorizontal: 20 },
  summary: { ...text.sm, color: colors.green },
  code: { marginTop: 20, marginBottom: 20 },
  intro: { marginTop: 8 },
});
