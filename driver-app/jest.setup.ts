// Same startup as the app: the digest shim is in place before shared modules run.
import "./src/shims/install-crypto";

// expo-network has no native module under Jest: tests report the connection with
// `setNetwork` from __tests__/helpers/network.ts.
jest.mock("expo-network", () => jest.requireActual("./__tests__/helpers/network").networkModule);
