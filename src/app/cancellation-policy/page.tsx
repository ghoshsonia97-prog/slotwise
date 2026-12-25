import type { Metadata } from "next";
import { PolicyPageShell } from "@/components/layout/policy-page-shell";

export const metadata: Metadata = {
  title: "Cancellation Policy (Draft)",
  description:
    "Draft disclosure of appointment cancellation windows, unpaid checkout hold expiration, and SaaS subscription cancellations.",
};

export default function CancellationPolicyPage() {
  return (
    <PolicyPageShell
      title="Cancellation Policy (Draft)"
      subtitle="Pending review. Explains customer appointment cancellations, temporary payment hold expiry, and business SaaS plan cancellations."
    >
      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          1. Customer Appointment Cancellations
        </h2>
        <p className="text-muted-foreground">
          Each participating business sets its own cancellation cutoff window
          (configured in business settings and visible on the booking storefront
          where applicable). Customers can cancel eligible upcoming bookings
          within the permitted cutoff window from their account bookings page.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          2. Unpaid Online Checkout Hold Expiration
        </h2>
        <p className="text-muted-foreground">
          If an online payment checkout is started and not completed before the
          temporary reservation hold window expires (default 10 minutes), the
          unpaid slot reservation is automatically cancelled so the time slot is
          released for other customers. No confirmed booking is issued without
          verified capture.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          3. Business SaaS Subscription Cancellations
        </h2>
        <p className="text-muted-foreground">
          Business owners may cancel pending upgrade requests or scheduled SaaS
          plan renewals at any time from the Billing section of their dashboard.
          Cancelled accounts retain existing appointment, service, and customer
          history under the free Starter tier subject to{" "}
          <span className="font-mono">
            [TO BE CONFIRMED: Commercial Subscription Terms]
          </span>
          .
        </p>
      </section>
    </PolicyPageShell>
  );
}
