import type { Metadata } from "next";
import { PolicyPageShell } from "@/components/layout/policy-page-shell";

export const metadata: Metadata = {
  title: "Terms & Conditions (Draft)",
  description:
    "Draft terms governing use of Slotwise scheduling software by participating businesses and appointment bookings by customers.",
};

export default function TermsPage() {
  return (
    <PolicyPageShell
      title="Terms & Conditions (Draft)"
      subtitle="Pending legal review. Defines the software relationship between Slotwise, participating businesses, and end customers."
      currentPath="/terms"
      statusItems={[
        { label: "Platform Role", value: "Scheduling Software Only" },
        { label: "Online Payments", value: "Currently Disabled" },
        { label: "Commercial Billing", value: "Currently Disabled" },
      ]}
    >
      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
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

      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          2. SaaS Platform Role &amp; Business Responsibility
        </h2>
        <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
          <li>
            Slotwise provides appointment scheduling, business verification
            onboarding, calendar coordination, check-in pass links, and
            notification tooling.
          </li>
          <li>
            Each participating business independently delivers its services, sets
            listed service fees, communicates its cancellation window, confirms
            or updates appointments, and resolves customer inquiries.
          </li>
          <li>
            If online payment collection is enabled in a future release,
            participating businesses electing to collect online payments would
            be required to maintain an active, compliant merchant account and
            valid OAuth authorization.
          </li>
        </ul>
      </section>

      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          3. Appointment Bookings &amp; Payment Status
        </h2>
        <p className="text-muted-foreground">
          Online appointment payment collection is currently disabled on this
          environment. Customer bookings made on public storefronts create
          scheduling reservations directly without in-app online card or UPI
          payment processing. Confirmation depends on each business&apos;s
          booking configuration (automatic confirmation or owner/staff approval).
        </p>
      </section>

      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          4. Workspace Plans &amp; Provisional Pricing
        </h2>
        <p className="text-muted-foreground">
          Tier capabilities shown on the Slotwise Pricing page reflect
          workspace feature allowances while commercial pricing remains{" "}
          <span className="font-mono">
            [TO BE CONFIRMED: Final Approved Plan Pricing &amp; Taxes]
          </span>
          . Automated SaaS subscription billing and online payment collection
          are currently disabled; choosing a non-free tier logs or pre-selects a
          manual plan request rather than completing a subscription purchase or
          charging any card. Eligible approved workspaces start on the free
          Starter tier with one 14-day Professional evaluation trial per owner
          account.
        </p>
      </section>
    </PolicyPageShell>
  );
}
