// Installs crypto.subtle.digest before any shared web module can call it.
import "./src/shims/install-crypto";
// Defines the background location task at load, so it also runs with no screen open.
import "./src/tracking/location-task";
import { registerRootComponent } from "expo";
import App from "./src/App";

registerRootComponent(App);
