import type { Metadata } from "next";
import { PolicyPageShell } from "@/components/layout/policy-page-shell";

export const metadata: Metadata = {
  title: "Privacy Policy (Draft)",
  description:
    "Draft disclosure describing how Slotwise processes account, appointment scheduling, notification, security, and third-party infrastructure data.",
};

export default function PrivacyPage() {
  return (
    <PolicyPageShell
      title="Privacy Policy (Draft)"
      subtitle="Pending legal review. Describes actual data collection, authentication, bookings, email notifications, third-party processors, retention, and deletion handling."
      currentPath="/privacy"
      statusItems={[
        { label: "Authentication", value: "Supabase Auth + Session Cookies" },
        { label: "Email Notifications", value: "Outbox Queue (Suppression Supported)" },
        { label: "Online Payment Collection", value: "Disabled in This Environment" },
      ]}
    >
      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          1. Data Controller &amp; Participating Businesses
        </h2>
        <p className="text-muted-foreground">
          This draft Privacy Policy applies to Slotwise (
          <span className="font-mono">[TO BE CONFIRMED: Production Domain]</span>
          ), operated by{" "}
          <span className="font-mono">
            [TO BE CONFIRMED: Legal Entity Name]
          </span>
          . When you book an appointment with a participating business, that
          business acts as an independent service provider receiving your
          booking information to schedule and deliver your appointment.
        </p>
      </section>

      <section className="space-y-3 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          2. Information Collected &amp; Operational Use
        </h2>
        <ul className="list-disc space-y-2 pl-5 text-muted-foreground">
          <li>
            <strong>Account &amp; authentication data:</strong> Full name, email
            address, optional phone number, preferred timezone, email reminder
            opt-in setting, and user/session identifiers managed via Supabase
            Auth. Strictly-necessary HTTP authentication cookies maintain
            signed-in sessions; Slotwise does not serve third-party advertising
            cookies.
          </li>
          <li>
            <strong>Appointment &amp; check-in pass data:</strong> Customer
            name, email address, phone number, selected service details,
            assigned staff member (when chosen), appointment start/end times,
            optional visit notes, booking reference code, check-in pass token,
            booking status, and any business-entered cancellation reason.
          </li>
          <li>
            <strong>Business workspace &amp; media files:</strong> Business
            contact details, address fields, category, timezone, operating
            hours, closures, services, team memberships/invitations, and
            uploaded logo or cover image files (PNG, JPEG, or WebP up to 2 MB,
            validated server-side and stored in Supabase Storage).
          </li>
          <li>
            <strong>Notifications &amp; email queue logs:</strong> Transactional
            messages (account signup/verification, password reset, staff
            invitations, booking confirmations, reschedules, cancellations, and
            reminders when enabled) queued in a database outbox alongside
            delivery status metadata. Non-production or isolated environments may
            suppress or redirect outbound emails before leaving the platform.
          </li>
          <li>
            <strong>Security, rate-limiting &amp; audit logs:</strong> Salted
            SHA-256 IP digests stored transiently in rate-limit buckets to
            mitigate automated abuse, plus workspace and platform audit log
            entries recording administrative and account actions.
          </li>
          <li>
            <strong>Payment reference metadata (inactive):</strong> Online
            customer payments are currently disabled in this environment. Where
            online payments are enabled in a future release, Slotwise stores
            gateway order, payment, currency, minor-unit amount, verification,
            and refund references only—raw card numbers, CVV, UPI PINs, or
            netbanking credentials are never collected or stored on Slotwise
            servers.
          </li>
        </ul>
      </section>

      <section className="space-y-3 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          3. Third-Party Infrastructure Providers
        </h2>
        <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
          <li>
            <strong>Supabase:</strong> PostgreSQL database hosting, user
            authentication, row-level access controls, and business media object
            storage.
          </li>
          <li>
            <strong>Vercel:</strong> Web application runtime hosting and
            scheduled maintenance jobs.
          </li>
          <li>
            <strong>Resend:</strong> Transactional email delivery service when
            outbound email delivery is enabled.
          </li>
          <li>
            <strong>Razorpay (currently disabled):</strong> Feature-flagged
            merchant payment gateway integration that remains inactive when
            online payments are turned off.
          </li>
        </ul>
      </section>

      <section className="space-y-2 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">
          4. Data Retention, User Controls &amp; Deletion Requests
        </h2>
        <p className="text-muted-foreground">
          Signed-in users may update their name, phone number, timezone, and
          appointment reminder opt-in preference from their Account settings
          page. Appointment, customer, and service records remain stored across
          business trial or plan transitions so schedules remain intact; expired
          rate-limit records are purged automatically on scheduled cleanup runs.
          Slotwise does not currently provide an automated self-service account
          deletion button in the application UI. Formal retention schedules,
          export/deletion requests, and statutory notices are handled at{" "}
          <span className="font-mono">[TO BE CONFIRMED: Support Email]</span>,{" "}
          <span className="font-mono">
            [TO BE CONFIRMED: Registered Address]
          </span>
          . Effective date:{" "}
          <span className="font-mono">[TO BE CONFIRMED: Effective Date]</span>.
        </p>
      </section>
    </PolicyPageShell>
  );
}
