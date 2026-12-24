import { initializeClientMonitoring } from "@/lib/client-monitoring";
import { captureApplicationLink } from "@/lib/apply/application-link";
import {
  advertiserInviteLink,
  driverAccountSetupLink,
  passwordResetLink,
  registrationLink,
} from "@/lib/auth/invite-link";

if (
  captureApplicationLink() &&
  advertiserInviteLink.capture() &&
  registrationLink.capture() &&
  passwordResetLink.capture() &&
  driverAccountSetupLink.capture()
)
  void initializeClientMonitoring();
