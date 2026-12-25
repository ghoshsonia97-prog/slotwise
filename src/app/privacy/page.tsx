import type { Metadata } from "next";
import { PolicyPageShell } from "@/components/layout/policy-page-shell";

export const metadata: Metadata = {
  title: "Privacy Policy (Draft)",
  description:
    "Draft disclosure describing how Slotwise processes account, appointment scheduling, and payment gateway reference data.",
};

export default function PrivacyPage() {
  return (
    <PolicyPageShell
      title="Privacy Policy (Draft)"
      subtitle="Pending legal review. Explains how Slotwise handles customer booking data, business workspace data, and payment verification metadata."
    >
      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          1. Data Controller &amp; Applicability
        </h2>
        <p className="text-muted-foreground">
          This draft Privacy Policy applies to Slotwise (
          <span className="font-mono">[TO BE CONFIRMED: Production Domain]</span>
          ), operated by{" "}
          <span className="font-mono">
            [TO BE CONFIRMED: Legal Entity Name]
          </span>
          . For appointment records booked with a participating business, that
          business is an independent service provider receiving your booking
          information to fulfill your appointment.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          2. Information Collected
        </h2>
        <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
          <li>
            <strong>Account details:</strong> Email address, display name, and
            authentication identifiers managed via Supabase Auth.
          </li>
          <li>
            <strong>Booking details:</strong> Customer name, email, phone
            number, selected service, appointment time, and optional notes
            shared with the chosen service business.
          </li>
          <li>
            <strong>Payment reference metadata:</strong> Where online payment is
            enabled, Slotwise stores Razorpay order IDs, payment IDs, currency,
            amount in minor units, verification source, and refund status. Raw
            card numbers, UPI PINs, or netbanking passwords are never collected
            or stored on Slotwise servers.
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          3. Payment Gateway Processing (Razorpay)
        </h2>
        <p className="text-muted-foreground">
          Customer online payments are processed through Razorpay checkout
          scripts directly to the connected business&apos;s authorized Razorpay
          account. Business OAuth tokens used for order and refund API calls
          are stored encrypted server-side and never exposed to browsers.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          4. Data Retention, Security &amp; Contact
        </h2>
        <p className="text-muted-foreground">
          Data retention schedules, deletion requests, and statutory notices
          under applicable law are handled at{" "}
          <span className="font-mono">[TO BE CONFIRMED: Support Email]</span>,{" "}
          <span className="font-mono">
            [TO BE CONFIRMED: Registered Address]
          </span>
          . Legal review deadline:{" "}
          <span className="font-mono">[TO BE CONFIRMED: Effective Date]</span>.
        </p>
      </section>
    </PolicyPageShell>
  );
}
