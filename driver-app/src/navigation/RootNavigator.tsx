import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useSession, useTrip } from "../runtime/hooks";
import { AccountSetupScreen } from "../screens/AccountSetupScreen";
import { ApplyScreen } from "../screens/ApplyScreen";
import { ChangePasswordScreen } from "../screens/ChangePasswordScreen";
import { ForgotPasswordScreen } from "../screens/ForgotPasswordScreen";
import { PhoneCheckScreen } from "../screens/PhoneCheckScreen";
import { ResetPasswordScreen } from "../screens/ResetPasswordScreen";
import { SignInScreen } from "../screens/SignInScreen";
import { SplashScreen } from "../screens/SplashScreen";
import { TrackingSetupScreen } from "../screens/TrackingSetupScreen";
import { DriverPortal } from "./DriverPortal";
import type { RootStackParamList } from "./types";

const Stack = createNativeStackNavigator<RootStackParamList>();

/** Pages opened from the portal, with a back button, as the web's own pages. */
const pageOptions = { headerShown: true, headerBackTitle: "Back", headerShadowVisible: false } as const;

/**
 * Which screens exist depends only on the session (contract P4, P5):
 * - `loading`: a splash while the saved session is read.
 * - `must_change_password`: Change password and nothing else.
 * - `active`: the driver portal and its pages, Change password among them.
 * - `lapsed` during a trip: the portal stays, with Track, and Sign in is one tap away.
 * - otherwise (signed out, or lapsed with no trip, or not a driver): Sign in, with
 *   Forgot and Reset password, the application journey (Apply) and account setup
 *   beside it.
 */
export function RootNavigator() {
  const session = useSession();
  const { state: trip } = useTrip();
  const recording = session.status === "lapsed" && session.lapseReason !== "not_driver" && !!trip?.trip;
  const signIn = (
    <>
      <Stack.Screen name="SignIn" component={SignInScreen} />
      <Stack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
      <Stack.Screen name="ResetPassword" component={ResetPasswordScreen} />
      <Stack.Screen name="Apply" component={ApplyScreen} />
      <Stack.Screen name="AccountSetup" component={AccountSetupScreen} />
    </>
  );
  const portal = (
    <>
      <Stack.Screen name="Portal" component={DriverPortal} />
      <Stack.Screen name="PhoneCheck" component={PhoneCheckScreen} options={{ ...pageOptions, title: "Phone settings check" }} />
      <Stack.Screen
        name="TrackingSetup"
        component={TrackingSetupScreen}
        options={{ ...pageOptions, title: "Set up tracking" }}
      />
      {/* Profile's "Change password": the website's standalone page, with its own "Back to
          Profile". Its own key, so the forced change's screen never carries over into the portal. */}
      <Stack.Screen name="ChangePassword" navigationKey="portal" component={ChangePasswordScreen} />
    </>
  );

  let screens;
  if (session.status === "loading") screens = <Stack.Screen name="Splash" component={SplashScreen} />;
  else if (session.status === "must_change_password")
    screens = <Stack.Screen name="ChangePassword" navigationKey="forced" component={ChangePasswordScreen} />;
  else if (session.status === "active") screens = portal;
  else if (recording)
    screens = (
      <>
        {portal}
        <Stack.Group screenOptions={{ presentation: "modal" }}>{signIn}</Stack.Group>
      </>
    );
  else screens = signIn;

  return <Stack.Navigator screenOptions={{ headerShown: false }}>{screens}</Stack.Navigator>;
}
