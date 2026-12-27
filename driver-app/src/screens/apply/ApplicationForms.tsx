import { useNavigation } from "@react-navigation/native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { APPLICATION_COPY, joiningFleetText, type ContactField } from "@web/lib/apply/application-rules";
import { applicationSteps } from "@web/lib/apply/continuation";
import type { District } from "@web/lib/driver/usual-areas";
import {
  requestOnboardingAccess,
  submitApplication,
  type DriverApplicationState,
  type DriverOnboardingAccessState,
} from "../../apply/apply-data";
import { Button } from "../../components/Button";
import { UsualAreasField } from "../../components/driver/UsualAreasField";
import { Field } from "../../components/Field";
import { FormMessage } from "../../components/FormMessage";
import { Panel } from "../../components/Panel";
import { QuestionLink } from "../../components/QuestionLink";
import { Steps } from "../../components/Steps";
import { AppText } from "../../components/Text";
import { TextLink } from "../../components/TextLink";
import { useApiClients } from "../../runtime/hooks";
import { ApplyHeading } from "./ApplyHeading";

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
 * The website's `app/apply/application-forms.tsx`: step 1, the only one that says what
 * applying means and where else to go. `paste` is the app's field for the emailed link,
 * under the form and, once the application is sent, under the message.
 */
export function DriverApplicationForms({
  fleet,
  terms,
  paste,
}: {
  fleet?: JoiningFleet;
  terms: ReactNode;
  paste: ReactNode;
}) {
  const navigation = useNavigation();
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

  if (state.submitted)
    return (
      <>
        <ApplyHeading>{APPLICATION_COPY.sentTitle}</ApplyHeading>
        <Panel style={styles.first}>
          <FormMessage tone="success" text={APPLICATION_COPY.sent} />
        </Panel>
        {paste}
      </>
    );
  return (
    <>
      <ApplyHeading>Apply to drive</ApplyHeading>
      <AppText variant="muted" style={styles.intro}>
        Your car must be 2010 or newer.
      </AppText>
      {terms}
      <View style={styles.links}>
        <QuestionLink
          question="Already have a driver account?"
          title="Sign in"
          onPress={() => navigation.navigate("SignIn")}
        />
        <QuestionLink
          question="Already applied?"
          title="Get a new link"
          onPress={() => navigation.navigate("Apply", { step: "details" })}
        />
      </View>
      <Steps label="Application steps" items={applicationSteps("apply", fleet?.name ?? null)} />
      <Panel style={styles.panel}>
        {fleet ? (
          <View>
            <AppText>{joiningFleetText(fleet.name)}</AppText>
            <TextLink title={`I don’t drive for ${fleet.name}`} onPress={fleet.onLeave} />
          </View>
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
        <FormMessage contact text={state.error} />
        <Button title={pending ? "Sending…" : "Send application"} disabled={pending} onPress={() => void send()} />
      </Panel>
      {paste}
    </>
  );
}

/** The website's `NewLinkForm`, for someone who applied before; the answer takes the form's place. */
export function NewLinkForm() {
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

  if (state.done)
    return (
      <>
        <FormMessage tone="success" text={state.done} />
        <Button
          title="Use a different email"
          variant="ghost"
          onPress={() => {
            setEmail("");
            setState({});
          }}
        />
      </>
    );
  return (
    <>
      <Field
        label="Email you applied with"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        textContentType="emailAddress"
        error={state.emailError}
      />
      <FormMessage contact text={state.error} />
      <Button title={pending ? "Sending…" : "Email me a link"} disabled={pending} onPress={() => void send()} />
    </>
  );
}

const styles = StyleSheet.create({
  intro: { marginTop: 12 },
  links: { marginTop: 12, marginBottom: 20 },
  panel: { marginTop: 20, padding: 24, gap: 20 },
  /** Straight under the heading, as on the website. */
  first: { marginTop: 24, padding: 24, gap: 20 },
});
