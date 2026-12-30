import { useNavigation } from "@react-navigation/native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View, type TextInputInstance, type ViewInstance } from "react-native";
import {
  APPLICATION_COPY,
  applicationSentText,
  CONTACT_FIELDS,
  joiningFleetText,
} from "@web/lib/apply/application-rules";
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
import { useShowPart } from "../Screen";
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
 * The website's `app/apply/application-forms.tsx`: step 1, the only one that says where
 * else to go. `paste` draws the app's field for the emailed link,
 * under the form and, once the application is sent, under the message.
 */
export function DriverApplicationForms({
  fleet,
  paste,
}: {
  fleet?: JoiningFleet;
  paste: (sent: boolean) => ReactNode;
}) {
  const navigation = useNavigation();
  const { publicApi } = useApiClients();
  const mounted = useMounted();
  const [values, setValues] = useState(EMPTY);
  const [state, setState] = useState<DriverApplicationState>({});
  const [pending, setPending] = useState(false);
  /** Sending again from a different email: the cursor starts there. */
  const [again, setAgain] = useState(false);
  const showPart = useShowPart();
  const inputs = {
    full_name: useRef<TextInputInstance>(null),
    email: useRef<TextInputInstance>(null),
    phone: useRef<TextInputInstance>(null),
  };
  const areas = useRef<ViewInstance>(null);
  /** The field's own message goes with the change, and so does the answer to the last send. */
  const set =
    <N extends keyof typeof EMPTY>(name: N) =>
    (value: (typeof EMPTY)[N]) => {
      setValues((current) => ({ ...current, [name]: value }));
      setState(({ fieldErrors }) => ({ fieldErrors: { ...fieldErrors, [name]: undefined } }));
    };

  const newLink = () => navigation.navigate("Apply", { step: "details" });

  async function send() {
    if (pending) return;
    setPending(true);
    try {
      const next = await submitApplication(publicApi, { ...values, country_code: "NG", fleet_code: fleet?.code });
      if (!mounted.current) return;
      setState(next);
      // As the website's form does, a failed send shows what was typed again.
      if (next.values) setValues((current) => ({ ...current, ...next.values }));
      // The first thing wrong may be far above the button: go to it.
      const wrong = CONTACT_FIELDS.find((name) => next.fieldErrors?.[name]);
      if (wrong) {
        showPart(inputs[wrong].current);
        inputs[wrong].current?.focus();
      } else if (next.fieldErrors?.usual_areas) showPart(areas.current);
    } finally {
      if (mounted.current) setPending(false);
    }
  }

  if (state.sentTo)
    return (
      <>
        <ApplyHeading>{APPLICATION_COPY.sentTitle}</ApplyHeading>
        <Panel style={styles.first}>
          <FormMessage tone="success" text={applicationSentText(state.sentTo)} />
          <AppText variant="muted">
            {APPLICATION_COPY.nothingYet}{" "}
            <AppText variant="muted" role="link" onPress={newLink} style={styles.link}>
              {APPLICATION_COPY.newLink}
            </AppText>
            .
          </AppText>
          <Button
            title={APPLICATION_COPY.otherEmail}
            variant="ghost"
            onPress={() => {
              // Only the address was wrong: the rest stays as typed.
              set("email")("");
              setAgain(true);
              setState({});
            }}
          />
        </Panel>
        {paste(true)}
      </>
    );
  return (
    <>
      <ApplyHeading>Apply to drive</ApplyHeading>
      <AppText variant="muted" style={styles.intro}>
        Your car must be 2010 or newer.
      </AppText>
      <View style={styles.steps}>
        <Steps label="Application steps" items={applicationSteps("apply", fleet?.name ?? null)} />
      </View>
      <Panel style={styles.panel}>
        {fleet ? (
          <View>
            <AppText>{joiningFleetText(fleet.name)}</AppText>
            <TextLink title={`I don’t drive for ${fleet.name}`} onPress={fleet.onLeave} />
          </View>
        ) : null}
        <Field
          ref={inputs.full_name}
          label="Full name"
          value={values.full_name}
          onChangeText={set("full_name")}
          autoComplete="name"
          textContentType="name"
          error={state.fieldErrors?.full_name}
        />
        <Field
          ref={inputs.email}
          label="Email"
          value={values.email}
          onChangeText={set("email")}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="emailAddress"
          autoFocus={again}
          error={state.fieldErrors?.email}
        />
        <Field
          ref={inputs.phone}
          label="Phone (optional)"
          value={values.phone}
          onChangeText={set("phone")}
          keyboardType="phone-pad"
          autoComplete="tel"
          textContentType="telephoneNumber"
          error={state.fieldErrors?.phone}
        />
        <View ref={areas} collapsable={false}>
          <UsualAreasField
            chosen={values.usual_areas}
            onChange={set("usual_areas")}
            error={state.fieldErrors?.usual_areas}
          />
        </View>
        <FormMessage contact text={state.error} />
        <Button title={pending ? "Sending…" : "Send application"} disabled={pending} onPress={() => void send()} />
      </Panel>
      {paste(false)}
      <View style={styles.links}>
        <QuestionLink
          question="Already have a driver account?"
          title="Sign in"
          onPress={() => navigation.navigate("SignIn")}
        />
        <QuestionLink question="Already applied?" title="Get a new link" onPress={newLink} />
      </View>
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
          title={APPLICATION_COPY.otherEmail}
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
        onChangeText={(value) => {
          setEmail(value);
          setState({});
        }}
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
  link: { textDecorationLine: "underline" },
  links: { marginTop: 20 },
  steps: { marginTop: 24 },
  panel: { marginTop: 20, padding: 24, gap: 20 },
  /** Straight under the heading, as on the website. */
  first: { marginTop: 24, padding: 24, gap: 20 },
});
