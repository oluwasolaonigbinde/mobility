import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AppState } from "react-native";
import type { ApiClient } from "../api/client";
import type { EngineState } from "../engine/sync-engine";
import type { EmailLinkKind, EmailLinkResult } from "../session/link-parser";
import type { PasswordResetFlow, ResetFlowState } from "../session/password-reset";
import type { SessionState } from "../session/session";
import { getAppRuntime } from "./app-runtime";
import type { DriverRuntime } from "./runtime";

/**
 * How the screens reach the session and the trip engine. They never touch the queue,
 * the token or the location task directly.
 */

const RuntimeContext = createContext<DriverRuntime | null>(null);

/**
 * Starts the runtime and re-checks the session and the trip each time the app comes
 * on screen. Tests pass their own `runtime`; the app uses the single shared one.
 */
export function RuntimeProvider({
  runtime,
  children,
}: {
  runtime?: DriverRuntime;
  children: ReactNode;
}) {
  const value = useMemo(() => runtime ?? getAppRuntime(), [runtime]);
  useEffect(() => {
    const onScreen = () => void value.foreground().catch(() => undefined);
    if (AppState.currentState === "active") onScreen();
    else void value.start().catch(() => undefined);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") onScreen();
    });
    return () => subscription.remove();
  }, [value]);
  return <RuntimeContext.Provider value={value}>{children}</RuntimeContext.Provider>;
}

export function useDriverRuntime(): DriverRuntime {
  const runtime = useContext(RuntimeContext);
  if (!runtime) throw new Error("RuntimeProvider is missing");
  return runtime;
}

/**
 * The API clients for screens that read data (Home, Track) or call before sign-in
 * (Forgot password). `api` carries the driver's bearer; `publicApi` never does.
 */
export function useApiClients(): { api: ApiClient; publicApi: ApiClient } {
  const runtime = useDriverRuntime();
  return useMemo(
    () => ({ api: runtime.session.api, publicApi: runtime.session.publicApi }),
    [runtime],
  );
}

/** The session: status (`loading`, `signed_out`, `active`, `must_change_password`, `lapsed`) and actions. */
export function useSession(): SessionState & {
  login: DriverRuntime["login"];
  confirmAccountSwitch: DriverRuntime["confirmAccountSwitch"];
  cancelAccountSwitch: () => Promise<void>;
  logout: DriverRuntime["logout"];
  changePassword: DriverRuntime["changePassword"];
} {
  const runtime = useDriverRuntime();
  const { session } = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot);
  return useMemo(
    () => ({
      ...session,
      login: (email, password) => runtime.login(email, password),
      confirmAccountSwitch: () => runtime.confirmAccountSwitch(),
      cancelAccountSwitch: () => runtime.session.cancelAccountSwitch(),
      logout: () => runtime.logout(),
      changePassword: (input) => runtime.changePassword(input),
    }),
    [runtime, session],
  );
}

export interface TripActions {
  start(assignmentId: string): Promise<void>;
  resume(): Promise<void>;
  requestEnd(): Promise<void>;
  confirmEnd(): Promise<void>;
  cancelEnd(): Promise<void>;
  dismissNotice(id: string): Promise<void>;
}

/** The trip engine's state (null while signed out with nothing on the phone) and actions. */
export function useTrip(): { state: EngineState | null } & TripActions {
  const runtime = useDriverRuntime();
  const { engine } = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot);
  return useMemo(() => {
    const run = (action: (target: NonNullable<ReturnType<DriverRuntime["getEngine"]>>) => Promise<void>) =>
      async () => {
        const target = runtime.getEngine();
        if (target) await action(target);
      };
    return {
      state: engine,
      start: (assignmentId) => run((target) => target.start(assignmentId))(),
      resume: run((target) => target.resume()),
      requestEnd: run((target) => target.requestEnd()),
      confirmEnd: run((target) => target.confirmEnd()),
      cancelEnd: run((target) => target.cancelEnd()),
      dismissNotice: (id) => run((target) => target.dismissNotice(id))(),
    };
  }, [engine, runtime]);
}

/** The reset-password screen's flow; the pasted link's token dies with the screen. */
export function usePasswordReset(): { state: ResetFlowState; flow: PasswordResetFlow } {
  const runtime = useDriverRuntime();
  const flow = useMemo(() => runtime.createPasswordResetFlow(), [runtime]);
  useEffect(() => () => flow.clear(), [flow]);
  const state = useSyncExternalStore(
    (listener) => flow.subscribe(listener),
    () => flow.getState(),
    () => flow.getState(),
  );
  return { state, flow };
}

/** Reads a pasted email link (`DriverRuntime.readEmailLink`); the caller keeps only the token. */
export function useEmailLinks(): { read(text: string, kind: EmailLinkKind): Promise<EmailLinkResult> } {
  const runtime = useDriverRuntime();
  return useMemo(() => ({ read: (text, kind) => runtime.readEmailLink(text, kind) }), [runtime]);
}
