import { useFocusEffect, useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { CAR_STEP_DETAIL, paidToText } from "@web/lib/apply/application-rules";
import {
  APPLICATION_REVIEW_COPY,
  detailsCopy,
  isApplicationStep,
  type ApplicationContinuation,
} from "@web/lib/apply/continuation";
import { PAY_DAY } from "@web/lib/driver/weekly-pay";
import { continueApplication, readJoiningFleet, type ApplicationCar } from "../apply/apply-data";
import {
  APPLY_LINK_COPY,
  onApplicationLink,
  pastedLinkProblem,
  takeApplicationLink,
  type ApplicationLink,
} from "../apply/application-link";
import { Field } from "../components/Field";
import { Panel } from "../components/Panel";
import { Steps } from "../components/Steps";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import type { RootStackParamList } from "../navigation/types";
import { useApiClients, useEmailLinks } from "../runtime/hooks";
import { APPLICATION_LINK } from "../session/link-parser";
import { colors, text } from "../theme/tokens";
import { DriverApplicationForms, NewCodePanel, type JoiningFleet } from "./apply/ApplicationForms";
import { LeaveFleet } from "./apply/LeaveFleet";
import { PersonPayeeForm } from "./apply/PersonPayeeForm";
import { VehicleForm } from "./apply/VehicleForm";
import { Screen } from "./Screen";

/**
 * The website's /apply page (`app/apply/page.tsx`): "Apply to drive", the sign-in link
 * for existing drivers, and the application journey.
 */
export function ApplyScreen() {
  const navigation = useNavigation();
  const route = useRoute<RouteProp<RootStackParamList, "Apply">>();
  const code = route.params?.fleet;
  const joining = useJoiningFleet(code);
  const withoutFleet = () => navigation.navigate("Apply", { fleet: undefined });
  return (
    <Screen variant="standalone">
      <AppText variant="title">Apply to drive</AppText>
      <AppText variant="muted" style={styles.intro}>
        Tell us about yourself and your car. We’ll guide you through the checks.
      </AppText>
      <AppText style={styles.intro}>
        There is no waiting list. We accept you once your details, documents and car pass our checks. Pay starts only once a campaign is running on your car. {PAY_DAY}
      </AppText>
      <TextLink
        title="Already have a driver account? Sign in"
        onPress={() => navigation.navigate("SignIn")}
        style={styles.signIn}
        textStyle={styles.signInText}
      />
      {code && !joining ? (
        <Panel style={styles.panel}>
          <AppText role="status">Opening your joining link…</AppText>
        </Panel>
      ) : joining && "problem" in joining ? (
        <Panel style={styles.panel}>
          <AppText role="alert">{joining.problem}</AppText>
          <TextLink title="Apply without a fleet" onPress={withoutFleet} />
        </Panel>
      ) : (
        <ApplicationJourney
          requestedStep={route.params?.step}
          fleet={joining && { ...joining, onLeave: withoutFleet }}
        />
      )}
    </Screen>
  );
}

/** The fleet of the joining link that was opened, once read, or why it can't be used. */
function useJoiningFleet(code: string | undefined) {
  const { publicApi } = useApiClients();
  const [read, setRead] = useState<{ code: string; result: { name: string } | { problem: string } }>();
  useEffect(() => {
    if (!code) return;
    let current = true;
    void readJoiningFleet(publicApi, code).then((result) => {
      if (current) setRead({ code, result });
    });
    return () => {
      current = false;
    };
  }, [publicApi, code]);
  if (!code || read?.code !== code) return undefined;
  return "name" in read.result ? { code, name: read.result.name } : read.result;
}

type Continuation = Omit<ApplicationContinuation, "expires_at"> & {
  token: string;
  cars: ApplicationCar[];
  generation: number;
};

/**
 * The website's `app/apply/application-journey.tsx`. The link from the email is pasted
 * ("Paste the link from your email") or handed over by an App Link; only its token is
 * kept, in this screen's memory, and sent only in the request bodies. A newer link
 * replaces the one in use and the older answer is ignored; the link is forgotten when
 * it expires, and everything (the token, the forms and what they hold) goes when the
 * applicant leaves Apply.
 */
export function ApplicationJourney({ requestedStep, fleet }: { requestedStep?: string; fleet?: JoiningFleet }) {
  const { publicApi } = useApiClients();
  const [current, setCurrent] = useState<Continuation>();
  const [checking, setChecking] = useState(isApplicationStep(requestedStep));
  const [failed, setFailed] = useState(false);
  const [linkNeeded, setLinkNeeded] = useState(false);
  const link = useRef<ApplicationLink | null>(null);
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const continueLink = useCallback(
    async (next: ApplicationLink | null, replace: boolean) => {
      if (next || replace) link.current = next;
      const selected = ++generation.current;
      controller.current?.abort();
      clearTimeout(expiry.current);
      setCurrent(undefined);
      const token = link.current?.token;
      if (!token || link.current?.invalid) {
        const invalid = Boolean(link.current?.invalid);
        setChecking(false);
        setFailed(invalid);
        // A missing link can be replaced through the same mailbox recovery flow.
        setLinkNeeded(!invalid && isApplicationStep(requestedStep));
        return;
      }
      const abort = new AbortController();
      controller.current = abort;
      setChecking(true);
      setFailed(false);
      setLinkNeeded(false);
      try {
        const { continuation, cars } = await continueApplication(publicApi, token, abort.signal);
        const { expires_at: expiresAt, ...data } = continuation;
        if (generation.current !== selected || abort.signal.aborted) return;
        if (Date.parse(expiresAt) <= Date.now()) throw new Error("unavailable");
        setCurrent({ ...data, token, cars, generation: selected });
        setChecking(false);
        expiry.current = setTimeout(
          () => {
            link.current = null;
            setCurrent(undefined);
            setFailed(true);
          },
          Math.max(0, Date.parse(expiresAt) - Date.now()),
        );
      } catch {
        if (generation.current !== selected || abort.signal.aborted) return;
        setChecking(false);
        setFailed(true);
      }
    },
    [publicApi, requestedStep],
  );

  useEffect(() => {
    void continueLink(takeApplicationLink(), false);
    const off = onApplicationLink(() => void continueLink(takeApplicationLink(), true));
    return () => {
      off();
      generation.current += 1;
      controller.current?.abort();
      clearTimeout(expiry.current);
    };
  }, [continueLink]);
  // Leaving Apply forgets the link and everything typed with it.
  useFocusEffect(
    useCallback(
      () => () => {
        link.current = null;
        generation.current += 1;
        controller.current?.abort();
        clearTimeout(expiry.current);
        setCurrent(undefined);
      },
      [],
    ),
  );

  const paste = <PasteLink onLink={(next) => void continueLink(next, true)} />;
  // After a part is sent, the same link is asked where the applicant is now.
  const onSent = () => void continueLink(null, false);
  const step = current?.step ?? "apply";
  return (
    <>
      <View style={styles.steps}>
        <Steps
          label="Application steps"
          items={[
            { key: "apply", title: "Apply", detail: "Your contact details", current: step === "apply" },
            {
              key: "details",
              title: "Your details",
              detail: detailsCopy(current?.fleet_name ?? fleet?.name ?? null).title,
              current: step === "details",
            },
            { key: "car", title: "Your car", detail: CAR_STEP_DETAIL, current: step === "car" },
          ]}
        />
      </View>
      {checking ? (
        <Panel style={styles.panel}>
          <AppText role="status">Opening your application…</AppText>
        </Panel>
      ) : current ? (
        current.step === "review" ? (
          <Panel style={styles.panel}>
            <AppText variant="h2">{APPLICATION_REVIEW_COPY.title}</AppText>
            <AppText role="status" style={styles.body}>
              {APPLICATION_REVIEW_COPY.body}
            </AppText>
          </Panel>
        ) : (
          <>
            {current.fleet_name || current.step === "details" ? (
              <Panel style={styles.panel}>
                <AppText>{paidToText(current.fleet_name)}</AppText>
                {current.can_leave_fleet ? (
                  <LeaveFleet
                    key={current.generation}
                    accessToken={current.token}
                    fleetName={current.fleet_name!}
                    onLeft={onSent}
                  />
                ) : null}
              </Panel>
            ) : null}
            {current.changes_reason ? (
              <Panel style={styles.panel}>
                <AppText variant="h2">Please make a change</AppText>
                <AppText style={styles.body}>{current.changes_reason}</AppText>
              </Panel>
            ) : null}
            {current.step === "details" ? (
              <PersonPayeeForm
                key={current.generation}
                accessToken={current.token}
                fleetName={current.fleet_name}
                onSent={onSent}
              />
            ) : (
              <VehicleForm key={current.generation} accessToken={current.token} cars={current.cars} onSent={onSent} />
            )}
          </>
        )
      ) : failed ? (
        <Panel style={styles.panel}>
          <AppText role="alert">
            This application link isn’t available. Open the link in your latest email, or ask for a new one below.
          </AppText>
          <SetupLinkNote />
          {paste}
          <NewCodePanel />
        </Panel>
      ) : linkNeeded ? (
        <Panel style={styles.panel}>
          {paste}
          <NewCodePanel />
          <SetupLinkNote />
        </Panel>
      ) : (
        <DriverApplicationForms fleet={fleet} between={<Panel style={styles.panel}>{paste}</Panel>} />
      )}
    </>
  );
}

/**
 * The website's note for approved applicants. In the app the set-up link from that
 * email is pasted on the account setup screen, so the note also opens it.
 */
function SetupLinkNote() {
  const navigation = useNavigation();
  return (
    <>
      <AppText variant="muted" style={styles.note}>
        If you’ve been approved, check your email for your account set-up link.
      </AppText>
      <TextLink title="Set up your driver account" onPress={() => navigation.navigate("AccountSetup")} />
    </>
  );
}

/**
 * App only: "Paste the link from your email". The pasted text is read once through the
 * shared link parser (https, this website, `/apply`, the `application_access_token`
 * fragment), the clipboard is cleared if it still holds the link, and the field is
 * emptied: only the token goes on, in memory.
 */
function PasteLink({ onLink }: { onLink: (link: ApplicationLink) => void }) {
  const links = useEmailLinks();
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState<string>();
  const attempt = useRef(0);
  async function paste(text: string) {
    const selected = ++attempt.current;
    setValue(text);
    setProblem(undefined);
    if (!text.trim()) return;
    const result = await links.read(text, APPLICATION_LINK);
    if (selected !== attempt.current) return;
    if (result.ok) {
      setValue("");
      onLink({ token: result.token, invalid: false });
      return;
    }
    const message = pastedLinkProblem(result.problem);
    if (message) setProblem(message);
    else {
      // The right page with no usable token: an unavailable link, as the website shows it.
      setValue("");
      onLink({ token: null, invalid: true });
    }
  }
  return (
    <View style={styles.paste}>
      <Field
        label={APPLY_LINK_COPY.pasteAction}
        value={value}
        onChangeText={(text) => void paste(text)}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        textContentType="URL"
        importantForAutofill="no"
        placeholder="https://"
        error={problem}
      />
      <AppText variant="muted">{APPLY_LINK_COPY.pasteHint}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  intro: { marginTop: 12 },
  signIn: { alignSelf: "flex-start", marginTop: 16 },
  signInText: { ...text.sm, color: colors.green, textDecorationLine: "underline" },
  steps: { marginTop: 32 },
  panel: { marginTop: 20, padding: 24 },
  body: { marginTop: 8 },
  note: { marginTop: 8 },
  paste: { marginTop: 16, gap: 8 },
});
