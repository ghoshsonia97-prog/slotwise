import type { Metadata } from "next";
import { PolicyPageShell } from "@/components/layout/policy-page-shell";

export const metadata: Metadata = {
  title: "About Slotwise (Draft)",
  description:
    "Overview of Slotwise multi-tenant appointment scheduling, queue management, and direct merchant payment architecture.",
};

export default function AboutPage() {
  return (
    <PolicyPageShell
      title="About Slotwise (Draft)"
      subtitle="Multi-tenant appointment scheduling, staff resource coordination, and virtual queue management software for independent service businesses."
    >
      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          1. What Slotwise Is
        </h2>
        <p className="text-muted-foreground">
          Slotwise is a Software-as-a-Service (SaaS) scheduling and queue
          management platform that helps clinics, salons, fitness studios,
          consultants, and local service providers accept online bookings,
          manage staff calendars, prevent double-bookings, and operate check-in
          queues.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          2. Platform Role vs. Participating Businesses
        </h2>
        <p className="text-muted-foreground">
          Slotwise provides scheduling software only. Each listed business is an
          independent service provider responsible for its own services,
          appointment fulfillment, pricing, customer support, and applicable
          taxes.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          3. Payment Architecture Overview
        </h2>
        <p className="text-muted-foreground">
          Where online payments are enabled, participating businesses connect
          their own authorized Razorpay merchant accounts via OAuth. Customer
          booking payments flow directly to the connected business merchant
          account; Slotwise does not pool or hold customer funds in escrow.
        </p>
      </section>

      <section className="space-y-2 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-semibold text-foreground">
          Operator &amp; Legal Identity Details
        </h2>
        <dl className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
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
