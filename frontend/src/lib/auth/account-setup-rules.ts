// Driver account setup wording (`app/driver-account-setup`); the password rules are the reset
// form's (`password-rules.ts`). The website and the driver app share both.

export const ACCOUNT_SETUP_COPY = {
  linkIncomplete: "This link is incomplete. Ask Terrax Media for a new account setup email.",
  linkInvalid:
    "This link has expired or was already used. If you've set your password, sign in. If not, contact Terrax Media.",
  done: "Your account is ready. Sign in with your new password.",
} as const;
