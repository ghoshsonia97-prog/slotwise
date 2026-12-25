import type { Metadata } from "next";
import { PolicyPageShell } from "@/components/layout/policy-page-shell";

export const metadata: Metadata = {
  title: "Contact & Support (Draft)",
  description:
    "Platform support channels, merchant billing assistance, and customer booking support responsibility disclosures.",
};

export default function ContactPage() {
  return (
    <PolicyPageShell
      title="Contact & Support (Draft)"
      subtitle="Support contact channels and responsibility boundaries between Slotwise platform operations and participating service businesses."
    >
      <section className="space-y-3 rounded-lg border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          Platform Operator Contact Details (Draft)
        </h2>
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

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          Appointment &amp; Service-Specific Inquiries
        </h2>
        <p className="text-muted-foreground">
          For questions regarding appointment timing, rescheduling, service
          quality, or service-fee refunds for a specific booking, customers
          should contact the respective service business directly using the
          contact details displayed on that business&apos;s public storefront page
          and booking confirmation pass.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          Platform &amp; Merchant Onboarding Inquiries
        </h2>
        <p className="text-muted-foreground">
          Business owners seeking assistance with workspace billing, SaaS
          subscription plans, or payment account connectivity will use the
          verified support channel above once production onboarding is finalized.
        </p>
      </section>
    </PolicyPageShell>
  );
}
