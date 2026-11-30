import {
  NavigationContainer,
  DefaultTheme,
  createNavigationContainerRef,
  type Theme,
} from "@react-navigation/native";
import { useFonts } from "expo-font";
import { StatusBar } from "expo-status-bar";
import { useMemo } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { readAppConfig } from "./config/app-config";
import { setTempFileSystem } from "./jobs/temp-files";
import { AppLinks } from "./navigation/app-links";
import { AppConfigProvider } from "./navigation/AppConfigContext";
import { RootNavigator } from "./navigation/RootNavigator";
import { expoTempFiles } from "./platform/files";
import { RuntimeProvider } from "./runtime/hooks";
import { appFonts } from "./theme/fonts";
import { colors } from "./theme/tokens";
import type { RootStackParamList } from "./navigation/types";

// Temporary photos and artwork live in the app's cache folders (src/jobs/temp-files.ts).
setTempFileSystem(expoTempFiles);

const navigationTheme: Theme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    primary: colors.amber,
    background: colors.bg,
    card: colors.panel,
    text: colors.ink,
    border: colors.edge,
    notification: colors.amber,
  },
};

const navigationRef = createNavigationContainerRef<RootStackParamList>();

export default function App() {
  const config = useMemo(() => readAppConfig(), []);
  const [fontsLoaded] = useFonts(appFonts);
  if (!fontsLoaded) return null;
  return (
    <SafeAreaProvider>
      <AppConfigProvider value={config}>
        {/* Starts the session and trip engine, and re-checks both when the app comes on screen. */}
        <RuntimeProvider>
          <NavigationContainer ref={navigationRef} theme={navigationTheme}>
            <StatusBar style="dark" />
            {/* Emailed /apply and /driver-account-setup links, once App Links are on. */}
            <AppLinks navigation={navigationRef} />
            {/* Sign in, the forced password change or the portal, by session status. */}
            <RootNavigator />
          </NavigationContainer>
        </RuntimeProvider>
      </AppConfigProvider>
    </SafeAreaProvider>
  );
}
