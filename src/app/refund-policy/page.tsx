import type { Metadata } from "next";
import { PolicyPageShell } from "@/components/layout/policy-page-shell";

export const metadata: Metadata = {
  title: "Refund & Settlement Policy (Draft)",
  description:
    "Draft disclosure explaining merchant responsibility for appointment refunds, automated mismatch/late-capture flags, and gateway settlement.",
};

export default function RefundPolicyPage() {
  return (
    <PolicyPageShell
      title="Refund & Payment Settlement Policy (Draft)"
      subtitle="Pending review. Clarifies direct settlement to businesses, refund responsibility, and gateway processing timelines."
    >
      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          1. Direct Settlement Ownership
        </h2>
        <p className="text-muted-foreground">
          When online appointment payments are enabled, customer payments settle
          directly into the participating business&apos;s connected Razorpay
          merchant account. Slotwise does not take custody of customer
          appointment funds or issue settlements on a business&apos;s behalf.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          2. Eligibility &amp; Merchant Refund Processing
        </h2>
        <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
          <li>
            Service providers determine refund eligibility for completed or
            cancelled appointments in accordance with their published storefront
            cancellation terms and applicable consumer law.
          </li>
          <li>
            If a payment is captured after a reservation hold expired or with an
            amount mismatch, Slotwise automatically cancels the unpaid slot hold
            and flags the order for full refund review.
          </li>
          <li>
            Full or partial refunds initiated by the business owner via the
            Slotwise Payments dashboard are submitted directly to Razorpay
            against the merchant&apos;s connected payment ID.
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          3. Timelines &amp; Support Escalation
        </h2>
        <p className="text-muted-foreground">
          Standard gateway bank settlement timelines apply (
          <span className="font-mono">
            [TO BE CONFIRMED: Final Merchant Refund SLA / e.g. gateway-standard
            5–7 business days subject to Razorpay &amp; issuing bank]
          </span>
          ). Unresolved customer disputes may be escalated to{" "}
          <span className="font-mono">[TO BE CONFIRMED: Support Email]</span>.
        </p>
      </section>
    </PolicyPageShell>
  );
}
