import type { Metadata } from "next";
import { PolicyPageShell } from "@/components/layout/policy-page-shell";

export const metadata: Metadata = {
  title: "Refund & Settlement Policy (Draft)",
  description:
    "Draft disclosure clarifying current offline-only appointment booking status, off-platform business refunds, and inactive future gateway rules.",
};

export default function RefundPolicyPage() {
  return (
    <PolicyPageShell
      title="Refund & Payment Settlement Policy (Draft)"
      subtitle="Pending review. Explains that online payments are currently disabled, how off-platform business fees are handled, and planned future gateway safeguards."
      currentPath="/refund-policy"
      statusItems={[
        { label: "In-App Payments", value: "Disabled in This Environment" },
        { label: "Escrow / Fund Holding", value: "None (Slotwise Holds No Funds)" },
        { label: "Refund Handling", value: "Handled Directly by Business" },
      ]}
    >
      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          1. Current Online Payment &amp; Refund Status
        </h2>
        <p className="text-muted-foreground">
          Online appointment payment collection and automated SaaS subscription
          charging are currently disabled on this environment. Slotwise does not
          process customer card, UPI, or wallet payments, collect booking
          deposits, or hold customer funds in escrow here.
        </p>
      </section>

      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          2. Off-Platform Payments &amp; Business Refund Terms
        </h2>
        <p className="text-muted-foreground">
          When a customer pays a participating business directly outside the
          Slotwise application (for example, in person at a clinic, salon, or
          office), any refund eligibility, deduction, or timeline is governed
          strictly by that individual business&apos;s own refund terms and
          applicable consumer law. Customers should contact the business using
          the details shown on its storefront or booking pass.
        </p>
      </section>

      <section className="space-y-3 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          3. Future Gateway-Enabled Architecture (Inactive Until Enabled)
        </h2>
        <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
          <li>
            If online payments are explicitly enabled in a future release,
            payments would settle directly into the participating business&apos;s
            connected merchant account rather than into a pooled Slotwise
            escrow balance.
          </li>
          <li>
            In that future payment mode, automated server safeguards flag
            expired-hold captures or amount mismatches for full refund review.
          </li>
          <li>
            Gateway bank settlement timelines and dispute escalation SLAs will
            be published once finalized:{" "}
            <span className="font-mono">
              [TO BE CONFIRMED: Final Merchant Refund SLA]
            </span>
            . Unresolved customer disputes will route to{" "}
            <span className="font-mono">[TO BE CONFIRMED: Support Email]</span>.
          </li>
        </ul>
      </section>
    </PolicyPageShell>
  );
}
