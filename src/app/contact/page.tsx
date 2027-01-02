import type { Metadata } from "next";
import { PolicyPageShell } from "@/components/layout/policy-page-shell";

export const metadata: Metadata = {
  title: "Contact & Support (Draft)",
  description:
    "Platform support channels, booking inquiry routing, and unconfirmed operator contact placeholders.",
};

export default function ContactPage() {
  return (
    <PolicyPageShell
      title="Contact & Support (Draft)"
      subtitle="Contact responsibilities between participating service businesses and Slotwise platform operations."
      currentPath="/contact"
      statusItems={[
        { label: "Booking Changes", value: "Contact Storefront Business" },
        { label: "Web Contact Form", value: "Not Active on This Page" },
        { label: "Operator Details", value: "Pending Owner Confirmation" },
      ]}
    >
      <section className="space-y-3 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          1. Platform Operator Contact Details (Draft)
        </h2>
        <p className="text-xs text-muted-foreground">
          Verified corporate registration, phone, address, and support mailbox
          details are intentionally withheld until confirmed by the platform
          owner. This page does not include an active web contact submission
          form.
        </p>
        <dl className="grid gap-3 text-sm text-muted-foreground sm:grid-cols-2">
          <div>
            <dt className="text-xs font-medium text-foreground">
              Official Business / Legal Entity Name
            </dt>
            <dd className="font-mono">[TO BE CONFIRMED]</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-foreground">
              Official Support Email
            </dt>
            <dd className="font-mono">[TO BE CONFIRMED]</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-foreground">
              Support Phone Number
            </dt>
            <dd className="font-mono">[TO BE CONFIRMED]</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-foreground">
              Operating Hours
            </dt>
            <dd className="font-mono">[TO BE CONFIRMED]</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-xs font-medium text-foreground">
              Registered Business Address
            </dt>
            <dd className="font-mono">[TO BE CONFIRMED]</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-xs font-medium text-foreground">
              Grievance Officer / Compliance Contact
            </dt>
            <dd className="font-mono">[TO BE CONFIRMED]</dd>
          </div>
        </dl>
      </section>

      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          2. Appointment &amp; Service-Specific Inquiries
        </h2>
        <p className="text-muted-foreground">
          For questions about appointment timing, rescheduling, cancellations,
          service delivery, or off-platform payments for a specific booking,
          customers should contact the respective service business directly
          using the phone number, email, or address displayed on that
          business&apos;s public storefront page and booking confirmation pass.
        </p>
      </section>

      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          3. Platform &amp; Workspace Inquiries
        </h2>
        <p className="text-muted-foreground">
          Business owners seeking help with business verification onboarding,
          workspace settings, or provisional tier evaluations will use the
          verified support channel listed above once operator contact details
          are finalized. Commercial subscription billing and online payment
          processing remain disabled.
        </p>
      </section>
    </PolicyPageShell>
  );
}
