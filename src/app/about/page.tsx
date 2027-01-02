import type { Metadata } from "next";
import { PolicyPageShell } from "@/components/layout/policy-page-shell";

export const metadata: Metadata = {
  title: "About Slotwise (Draft)",
  description:
    "Overview of Slotwise multi-tenant appointment scheduling, staff coordination, and current platform capabilities.",
};

export default function AboutPage() {
  return (
    <PolicyPageShell
      title="About Slotwise (Draft)"
      subtitle="Multi-tenant appointment scheduling, staff resource coordination, and storefront booking software for independent service businesses."
      currentPath="/about"
      statusItems={[
        { label: "Booking Mode", value: "Scheduling Only (No Online Charges)" },
        { label: "Online Payments", value: "Disabled in This Environment" },
        { label: "Subscription Checkout", value: "Disabled in This Environment" },
      ]}
    >
      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          1. What Slotwise Does
        </h2>
        <p className="text-muted-foreground">
          Slotwise is a Software-as-a-Service (SaaS) scheduling platform that
          helps clinics, salons, fitness studios, consultants, and local service
          providers publish verified storefronts, manage service catalogs and
          operating hours, coordinate staff calendars, prevent double-bookings
          at the database layer, and issue check-in pass references for upcoming
          appointments.
        </p>
      </section>

      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          2. Platform Role vs. Participating Businesses
        </h2>
        <p className="text-muted-foreground">
          Slotwise provides scheduling and workspace software only. Each listed
          business is an independent service provider responsible for its own
          services, appointment fulfillment, availability, pricing, cancellation
          decisions, customer support, and applicable legal or tax obligations.
        </p>
      </section>

      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          3. Payment &amp; Billing Availability
        </h2>
        <p className="text-muted-foreground">
          Online customer payment collection and automated paid SaaS
          subscription checkout are currently disabled on this environment.
          Customer appointments scheduled through public storefronts do not
          collect online card, UPI, or wallet charges through Slotwise, and
          Slotwise does not hold customer funds in escrow. Optional gateway
          integration remains inactive behind administrative feature flags.
        </p>
      </section>

      <section className="space-y-3 rounded-xl border border-border bg-card p-5">
        <h2 className="text-base font-semibold text-foreground">
          4. Operator &amp; Legal Identity Details
        </h2>
        <dl className="grid gap-3 text-xs text-muted-foreground sm:grid-cols-2">
          <div>
            <dt className="font-medium text-foreground">Legal Entity Name</dt>
            <dd className="font-mono">[TO BE CONFIRMED]</dd>
          </div>
          <div>
            <dt className="font-medium text-foreground">Production Domain</dt>
            <dd className="font-mono">[TO BE CONFIRMED]</dd>
          </div>
          <div>
            <dt className="font-medium text-foreground">Registered Address</dt>
            <dd className="font-mono">[TO BE CONFIRMED]</dd>
          </div>
          <div>
            <dt className="font-medium text-foreground">Official Support Email</dt>
            <dd className="font-mono">[TO BE CONFIRMED]</dd>
          </div>
        </dl>
      </section>
    </PolicyPageShell>
  );
}
