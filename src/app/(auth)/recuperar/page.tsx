import { isEmailSimulated } from "@/modules/notifications/infrastructure/registry";
import { ForgotPasswordForm } from "../forms";

export const metadata = { title: "Recuperar a password" };

export default function ForgotPasswordPage() {
  return <ForgotPasswordForm simulated={isEmailSimulated()} />;
}
