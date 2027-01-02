import type { Metadata } from "next";
import { PolicyPageShell } from "@/components/layout/policy-page-shell";

export const metadata: Metadata = {
  title: "Cancellation Policy (Draft)",
  description:
    "Draft disclosure of how appointment cancellations, inactive payment hold rules, and workspace plan request cancellations work on Slotwise.",
};

export default function CancellationPolicyPage() {
  return (
    <PolicyPageShell
      title="Cancellation Policy (Draft)"
      subtitle="Pending review. Clarifies how customers request appointment cancellations, current payment hold status, and workspace plan request cancellations."
      currentPath="/cancellation-policy"
      statusItems={[
        { label: "Customer Cancel Flow", value: "Contact Business Directly" },
        { label: "Self-Service Cancel", value: "Not Available in /account" },
        { label: "Checkout Payment Holds", value: "Inactive (Payments Disabled)" },
      ]}
    >
      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          1. Customer Appointment Cancellations
        </h2>
        <p className="text-muted-foreground">
          Each participating business sets its own advisory cancellation cutoff
          preference in workspace settings and publishes contact information on
          its storefront page and booking check-in pass. Slotwise does not
          currently provide a self-service booking cancellation button in the
          customer account view or on public booking pass pages. To cancel or
          reschedule an upcoming appointment, customers should contact the
          service business directly so an authorized owner or staff member can
          update the appointment status.
        </p>
        <p className="text-xs text-muted-foreground">
          Standardized customer cancellation notice requirements remain{" "}
          <span className="font-mono">
            [TO BE CONFIRMED: Platform-Wide Cancellation Standards, If Any]
          </span>
          .
        </p>
      </section>

      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          2. Temporary Online Checkout Hold Rules (Currently Inactive)
        </h2>
        <p className="text-muted-foreground">
          Online appointment payment collection is currently disabled on this
          environment, so no unpaid payment holds are created during booking. If
          online checkout is enabled in a future release, unfinished{" "}
          <span className="font-mono">pending_payment</span> reservations expire
          automatically after the configured hold window (default 10 minutes) so
          unconfirmed time slots return to availability.
        </p>
      </section>

      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          3. Business Workspace Plan &amp; Request Cancellations
        </h2>
        <p className="text-muted-foreground">
          Commercial SaaS subscription billing is currently disabled. Business
          owners can still cancel pending manual upgrade requests, open pending
          invoices, or scheduled tier changes from the Billing &amp; Plan page
          of their dashboard. Cancelled workspaces return to or remain on the
          free Starter tier without deleting existing appointment, service, or
          customer records, subject to{" "}
          <span className="font-mono">
            [TO BE CONFIRMED: Commercial Subscription Terms]
          </span>
          .
        </p>
      </section>
    </PolicyPageShell>
  );
}
