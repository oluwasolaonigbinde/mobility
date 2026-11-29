import type { NavigatorScreenParams } from "@react-navigation/native";

export type TabParamList = {
  Home: undefined;
  /** `assignmentId`: show only that job, as the website's `?assignment_id=` does. */
  Jobs: { assignmentId?: string } | undefined;
  Track: undefined;
  Earnings: undefined;
  Profile: undefined;
};

/**
 * Root stack. Which of these exist at any moment depends on the session status
 * (RootNavigator): signed out sees the sign-in screens, a forced password change sees
 * only Change password, and a signed-in driver sees the portal and its pages.
 */
export type RootStackParamList = {
  Splash: undefined;
  SignIn: undefined;
  ForgotPassword: undefined;
  ResetPassword: undefined;
  ChangePassword: undefined;
  Portal: NavigatorScreenParams<TabParamList> | undefined;
  PhoneCheck: undefined;
  TrackingSetup: undefined;
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace ReactNavigation {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface RootParamList extends RootStackParamList {}
  }
}
