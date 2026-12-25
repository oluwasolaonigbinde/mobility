import type { NavigationContainerRefWithCurrent } from "@react-navigation/native";
import { useEffect, useState } from "react";
import { Linking } from "react-native";
import { handOverApplicationLink, takeApplicationLink } from "../apply/application-link";
import { useSession } from "../runtime/hooks";
import { handOverAccountSetupLink, takeAccountSetupLink } from "../session/account-setup";
import { ACCOUNT_SETUP_LINK, APPLICATION_LINK, parseEmailLink, type EmailLinkKind } from "../session/link-parser";
import { useAppConfig } from "./AppConfigContext";
import type { RootStackParamList } from "./types";

/**
 * Android App Links (contract P13, §11 item 14): an emailed `/apply` or
 * `/driver-account-setup` link opened on the phone. They are emitted only once a
 * stable signing key exists (app.config.ts); until then no link arrives here and the
 * links are pasted. `/reset-password` is never one (staff and advertiser reset emails
 * use the same address). An opened link goes through the same parser as a pasted
 * one; only its token is handed to the screen, in memory, and the link is forgotten.
 */

export type AppLinkTarget = { screen: "Apply"; step?: "details" | "car"; fleet?: string } | { screen: "AccountSetup" };

const KINDS: readonly { kind: EmailLinkKind; screen: AppLinkTarget["screen"] }[] = [
  { kind: APPLICATION_LINK, screen: "Apply" },
  { kind: ACCOUNT_SETUP_LINK, screen: "AccountSetup" },
];

/**
 * Hands an opened link's token over and says which screen shows it; null for any
 * other address. A link to the right page with no usable token opens that page as
 * an unavailable link, as the website shows it.
 */
export function openAppLink(url: string, websiteBaseUrl: string): AppLinkTarget | null {
  for (const { kind, screen } of KINDS) {
    const result = parseEmailLink(url, websiteBaseUrl, kind);
    if (!result.ok && result.problem !== "incomplete") continue;
    const token = result.ok ? result.token : null;
    if (screen === "AccountSetup") {
      handOverAccountSetupLink(token);
      return { screen };
    }
    // A fleet's joining link carries no token: it starts a new application.
    const fleet = token ? undefined : /[?&]fleet=([\w-]+)(?=$|[&#])/.exec(url)?.[1];
    if (fleet) return { screen, fleet };
    handOverApplicationLink(token);
    // `?step=` is only ever a hint ("details" or "car"), never authority.
    const step = /[?&]step=(details|car)(?=$|[&#])/.exec(url.split("#", 1)[0] ?? "")?.[1] as
      | "details"
      | "car"
      | undefined;
    return step ? { screen, step } : { screen };
  }
  return null;
}

function forget(target: AppLinkTarget): void {
  if (target.screen === "Apply") takeApplicationLink();
  else takeAccountSetupLink();
}

// The link that launched the app is read once per process: Android keeps returning
// it, and it must not be used again after the screen has taken it.
let initialLinkRead = false;

/** Test hook: lets each test start as a freshly launched app. */
export function resetInitialAppLink(): void {
  initialLinkRead = false;
}

/**
 * Listens for opened links and shows each on its screen once the session allows it.
 * Apply and account setup exist only while signed out (RootNavigator); a link
 * that arrives while a driver is signed in is dropped, token and all.
 */
export function AppLinks({ navigation }: { navigation: NavigationContainerRefWithCurrent<RootStackParamList> }) {
  const { websiteBaseUrl } = useAppConfig();
  const session = useSession();
  const [pending, setPending] = useState<AppLinkTarget | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let active = true;
    const open = (url: string | null | undefined) => {
      if (!active || !url) return;
      const target = openAppLink(url, websiteBaseUrl);
      if (target) setPending(target);
    };
    if (!initialLinkRead) {
      initialLinkRead = true;
      Linking.getInitialURL().then(open, () => undefined);
    }
    const subscription = Linking.addEventListener("url", ({ url }) => open(url));
    return () => {
      active = false;
      subscription.remove();
    };
  }, [websiteBaseUrl]);

  // Re-checks once the navigator has (re)built its screens for the session.
  useEffect(() => navigation.addListener("state", () => setTick((value) => value + 1)), [navigation]);

  useEffect(() => {
    if (!pending || session.status === "loading" || !navigation.isReady()) return;
    const routeNames = navigation.getRootState()?.routeNames ?? [];
    if (routeNames.includes(pending.screen)) {
      if (pending.screen === "Apply")
        navigation.navigate("Apply", { step: pending.step, fleet: pending.fleet });
      else navigation.navigate("AccountSetup");
    } else forget(pending);
    setPending(null);
  }, [navigation, pending, session.status, tick]);

  return null;
}
