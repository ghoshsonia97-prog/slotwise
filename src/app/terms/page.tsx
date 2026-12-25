import type { Metadata } from "next";
import { PolicyPageShell } from "@/components/layout/policy-page-shell";

export const metadata: Metadata = {
  title: "Terms & Conditions (Draft)",
  description:
    "Draft terms governing use of Slotwise SaaS scheduling software by businesses and appointment bookings by customers.",
};

export default function TermsPage() {
  return (
    <PolicyPageShell
      title="Terms & Conditions (Draft)"
      subtitle="Pending legal review. Defines the SaaS relationship between Slotwise, participating businesses, and end customers."
    >
      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          1. Scope &amp; Operator Information
        </h2>
        <p className="text-muted-foreground">
          Slotwise is operated by{" "}
          <span className="font-mono">
            [TO BE CONFIRMED: Legal Entity Name]
          </span>{" "}
          at{" "}
          <span className="font-mono">[TO BE CONFIRMED: Production Domain]</span>
          , registered at{" "}
          <span className="font-mono">
            [TO BE CONFIRMED: Registered Address]
          </span>
          . Governing law and jurisdiction:{" "}
          <span className="font-mono">
            [TO BE CONFIRMED: Governing Law / Jurisdiction]
          </span>
          .
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          2. SaaS Platform Role &amp; Merchant Responsibility
        </h2>
        <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
          <li>
            Slotwise provides appointment scheduling, virtual queue tracking,
            and software tooling only.
          </li>
          <li>
            Each participating business independently delivers its services, sets
            service prices, enforces its cancellation cutoff policy, and settles
            customer appointments directly.
          </li>
          <li>
            Businesses that enable online payments must maintain an active,
            KYC-compliant merchant account with Razorpay and authorize
            Slotwise solely as a permitted software/OAuth integration.
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          3. Booking Verification &amp; Payment Holds
        </h2>
        <p className="text-muted-foreground">
          When online payment is required for a service, Slotwise places a
          time-limited reservation hold while Razorpay Checkout completes. An
          appointment is confirmed only after server-side payment signature and
          captured-amount verification succeed within the active hold window.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          4. SaaS Subscription Terms
        </h2>
        <p className="text-muted-foreground">
          Platform subscription plans displayed on Staging Pricing are
          provisional (
          <span className="font-mono">
            [TO BE CONFIRMED: Final Approved Plan Pricing &amp; Taxes]
          </span>
          ). Online SaaS subscription checkout remains disabled until commercial
          billing launch.
        </p>
      </section>
    </PolicyPageShell>
  );
}
