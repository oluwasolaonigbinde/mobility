"use server";

import { redirect, unstable_rethrow } from "next/navigation";
import { headers } from "next/headers";
import { createLoginApiClient } from "@/lib/api/client";
import { setSessionCookie } from "@/lib/auth/session";
import { changePasswordPath, roleHome } from "@/lib/auth/current-user";
import { loginClientIpHeader } from "@/lib/auth/client-ip";
import { SIGN_IN_COPY, credentialsSchema, signInFailureMessage } from "@/lib/auth/sign-in-rules";
import { env } from "@/lib/env";
import { demoLoginRoleSchema, type DemoLoginRole } from "./demo-role";

export interface LoginState {
  email?: string;
  error?: string;
  fieldErrors?: Partial<Record<"email" | "password", string>>;
}

/** The page someone was signed out of, with its filters, if it is in their own area. */
function safeReturn(from: FormDataEntryValue | null, home: string) {
  if (typeof from !== "string") return home;
  const [path = ""] = from.split("?");
  if (!path.startsWith("/") || path.startsWith("//") || /[%\\\s]/.test(path) || path.includes(".."))
    return home;
  if (path !== home && !path.startsWith(`${home}/`)) return home;
  // The proxy sends the address as the browser wrote it: plain characters only.
  return /^[!-~]*$/.test(from.slice(path.length)) ? from : path;
}

export async function demoLoginAction(
  role: DemoLoginRole,
  _prev: LoginState,
  _formData: FormData,
): Promise<LoginState> {
  void _prev;
  const parsedRole = demoLoginRoleSchema.safeParse(role);
  if (!parsedRole.success) return { error: "Sign-in is unavailable." };

  const config = env();
  const credentialsByRole = {
    advertiser: {
      email: config.DEMO_LOGIN_ADVERTISER_EMAIL,
      password: config.DEMO_LOGIN_ADVERTISER_PASSWORD,
    },
    driver: {
      email: config.DEMO_LOGIN_DRIVER_EMAIL,
      password: config.DEMO_LOGIN_DRIVER_PASSWORD,
    },
    admin: {
      email: config.DEMO_LOGIN_ADMIN_EMAIL,
      password: config.DEMO_LOGIN_ADMIN_PASSWORD,
    },
  } satisfies Record<DemoLoginRole, { email?: string; password?: string }>;
  const selected = credentialsByRole[parsedRole.data];
  if (!config.DEMO_LOGIN_ENABLED || !selected.email || !selected.password) {
    return { error: "Sign-in is unavailable." };
  }

  const credentials = new FormData();
  credentials.set("email", selected.email);
  credentials.set("password", selected.password);
  const from = _formData.get("from");
  if (typeof from === "string") credentials.set("from", from);
  // The configured demo email is never echoed back to the browser.
  return signIn(credentials);
}

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const state = await signIn(formData);
  // Keep the typed email after a failed attempt; the password is never returned.
  const email = formData.get("email");
  return typeof email === "string" ? { ...state, email: email.slice(0, 320) } : state;
}

async function signIn(formData: FormData): Promise<LoginState> {
  const parsed = credentialsSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) {
    const flat = parsed.error.flatten().fieldErrors;
    return {
      fieldErrors: {
        email: flat.email?.[0],
        password: flat.password?.[0],
      },
    };
  }

  let home: string;
  try {
    const clientIp = loginClientIpHeader(
      await headers(),
      env().LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER,
    );
    const api = createLoginApiClient(clientIp);
    const { data } = await api.POST("/api/v1/auth/login", { body: parsed.data });
    if (!data) {
      return { error: SIGN_IN_COPY.signInUnavailable };
    }
    await setSessionCookie(data.access_token, data.expires_in);
    home = data.user.must_change_password
      ? changePasswordPath(data.user.role)
      : safeReturn(formData.get("from"), roleHome(data.user.role));
  } catch (error) {
    unstable_rethrow(error);
    return { error: signInFailureMessage(error) };
  }
  redirect(home);
}
