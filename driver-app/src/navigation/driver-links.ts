import { useNavigation } from "@react-navigation/native";
import { useCallback } from "react";
import { Linking } from "react-native";
import { log } from "../log/logger";
import { useAppConfig } from "./AppConfigContext";
import { websitePathUrl } from "./web-links";

/**
 * Opens a web driver link (`/driver/...`) the way the app can: the pages ported so far
 * open natively, everything else opens on the website (contract §11 item 16).
 */
export function useDriverLink(): (href: string) => void {
  const navigation = useNavigation();
  const { websiteBaseUrl } = useAppConfig();
  return useCallback(
    (href: string) => {
      const path = href.split("#")[0]?.split("?")[0] ?? "";
      if (path === "/driver") navigation.navigate("Portal", { screen: "Home" });
      else if (path === "/driver/track") navigation.navigate("Portal", { screen: "Track" });
      else if (path === "/driver/capabilities") navigation.navigate("PhoneCheck");
      else {
        try {
          void Linking.openURL(websitePathUrl(websiteBaseUrl, href));
        } catch {
          log.warn("link_refused");
        }
      }
    },
    [navigation, websiteBaseUrl],
  );
}
