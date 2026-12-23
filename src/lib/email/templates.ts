import type { AppointmentStatus } from "@/types/database";

export type NotificationTemplateName =
  | "booking_confirmed"
  | "booking_requested"
  | "booking_accepted"
  | "booking_rejected"
  | "booking_cancelled"
  | "booking_rescheduled"
  | "appointment_reminder"
  | "owner_new_booking"
  | "owner_pending_request"
  | "owner_booking_cancelled"
  | "owner_upcoming_reminder"
  | "payment_failed"
  | "payment_refund_processed"
  | "payment_refund_failed"
  | "staff_invite";

export interface EmailRenderContext {
  appUrl: string;
  businessId?: string;
  businessName: string;
  businessSlug?: string;
  businessLogoUrl?: string | null;
  businessEmail?: string | null;
  businessPhone?: string | null;
  businessAddress?: string | null;
  bookingCode: string;
  checkinToken?: string | null;
  serviceName: string;
  priceDisplay?: string | null;
  startAt: string;
  endAt?: string | null;
  timezone: string;
  status: AppointmentStatus | string;
  customerName?: string | null;
  customerEmail?: string | null;
  customerPhone?: string | null;
  cancellationReason?: string | null;
  notes?: string | null;
  reminderWindow?: "24h" | "1h" | string;
  inviteAcceptUrl?: string | null;
  inviteRole?: string | null;
  inviteExpiresAt?: string | null;
  paymentAmountDisplay?: string | null;
  paymentFailureReason?: string | null;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatAppointmentWindow(
  startIso: string,
  endIso: string | null | undefined,
  timeZone: string,
): { dateLabel: string; timeLabel: string; tzShort: string; fullLabel: string } {
  const start = new Date(startIso);
  if (Number.isNaN(start.getTime())) {
    return {
      dateLabel: startIso,
      timeLabel: "",
      tzShort: timeZone,
      fullLabel: `${startIso} (${timeZone})`,
    };
  }

  let tz = timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(start);
  } catch {
    tz = "UTC";
  }

  const dateLabel = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(start);

  const startTime = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    minute: "2-digit",
  }).format(start);

  let timeLabel = startTime;
  if (endIso) {
    const end = new Date(endIso);
    if (!Number.isNaN(end.getTime())) {
      const endTime = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hour: "numeric",
        minute: "2-digit",
      }).format(end);
      timeLabel = `${startTime} - ${endTime}`;
    }
  }

  const tzParts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    timeZoneName: "short",
  }).formatToParts(start);
  const tzShort =
    tzParts.find((part) => part.type === "timeZoneName")?.value ?? tz;

  return {
    dateLabel,
    timeLabel,
    tzShort,
    fullLabel: `${dateLabel} at ${timeLabel} (${tz}, ${tzShort})`,
  };
}

interface TemplateCopy {
  audience: "customer" | "owner";
  badgeLabel: string;
  badgeBg: string;
  badgeFg: string;
  subject: string;
  heading: string;
  intro: string;
  ctaLabel: string;
  ctaUrl: string;
  statusText: string;
}

function getBaseAppUrl(appUrl: string): string {
  return appUrl.replace(/\/+$/, "");
}

function buildTemplateCopy(
  templateName: NotificationTemplateName,
  ctx: EmailRenderContext,
  when: ReturnType<typeof formatAppointmentWindow>,
): TemplateCopy {
  const baseUrl = getBaseAppUrl(ctx.appUrl);
  const hasPass = Boolean(ctx.checkinToken);
  const passUrl = ctx.checkinToken
    ? `${baseUrl}/bookings/${ctx.checkinToken}`
    : ctx.businessSlug
      ? `${baseUrl}/b/${ctx.businessSlug}`
      : baseUrl;
  const ownerAppointmentsUrl = ctx.businessId
    ? `${baseUrl}/dashboard/${ctx.businessId}/appointments`
    : `${baseUrl}/dashboard`;
  const customerGreeting = ctx.customerName
    ? `Hi ${ctx.customerName},`
    : "Hello,";

  switch (templateName) {
    case "booking_confirmed":
      return {
        audience: "customer",
        badgeLabel: "Confirmed",
        badgeBg: "#ECFDF5",
        badgeFg: "#065F46",
        subject: `Booking confirmed: ${ctx.serviceName} at ${ctx.businessName} (${ctx.bookingCode})`,
        heading: "Your appointment is confirmed",
        intro: `${customerGreeting} your booking with ${ctx.businessName} is confirmed for ${when.dateLabel} at ${when.timeLabel}.`,
        ctaLabel: hasPass ? "View Booking Pass" : "View Business Page",
        ctaUrl: passUrl,
        statusText: "Confirmed",
      };

    case "booking_requested":
      return {
        audience: "customer",
        badgeLabel: "Pending Approval",
        badgeBg: "#FFFBEB",
        badgeFg: "#92400E",
        subject: `Booking request received: ${ctx.serviceName} at ${ctx.businessName} (${ctx.bookingCode})`,
        heading: "We received your booking request",
        intro: `${customerGreeting} your request at ${ctx.businessName} has been reserved and is awaiting business confirmation.`,
        ctaLabel: hasPass ? "View Booking Pass" : "View Business Page",
        ctaUrl: passUrl,
        statusText: "Pending Request",
      };

    case "booking_accepted":
      return {
        audience: "customer",
        badgeLabel: "Accepted & Confirmed",
        badgeBg: "#EEF2FF",
        badgeFg: "#3730A3",
        subject: `Booking accepted: ${ctx.serviceName} at ${ctx.businessName} (${ctx.bookingCode})`,
        heading: "Your booking request was accepted",
        intro: `${customerGreeting} ${ctx.businessName} accepted your appointment request. Your reservation is now confirmed.`,
        ctaLabel: hasPass ? "Open Booking Pass" : "View Business Page",
        ctaUrl: passUrl,
        statusText: "Confirmed",
      };

    case "booking_rejected":
      return {
        audience: "customer",
        badgeLabel: "Request Declined",
        badgeBg: "#FEF2F2",
        badgeFg: "#991B1B",
        subject: `Booking request declined: ${ctx.serviceName} at ${ctx.businessName} (${ctx.bookingCode})`,
        heading: "Booking request could not be accommodated",
        intro: `${customerGreeting} ${ctx.businessName} was unable to accept your booking request for ${when.dateLabel} at ${when.timeLabel}.`,
        ctaLabel: "Browse Other Times",
        ctaUrl: ctx.businessSlug ? `${baseUrl}/b/${ctx.businessSlug}` : passUrl,
        statusText: "Declined",
      };

    case "booking_cancelled":
      return {
        audience: "customer",
        badgeLabel: "Cancelled",
        badgeBg: "#FEF2F2",
        badgeFg: "#991B1B",
        subject: `Appointment cancelled: ${ctx.serviceName} at ${ctx.businessName} (${ctx.bookingCode})`,
        heading: "Your appointment was cancelled",
        intro: `${customerGreeting} your scheduled appointment at ${ctx.businessName} has been cancelled.`,
        ctaLabel: hasPass ? "View Booking Details" : "View Business Page",
        ctaUrl: passUrl,
        statusText: "Cancelled",
      };

    case "booking_rescheduled":
      return {
        audience: "customer",
        badgeLabel: "Rescheduled",
        badgeBg: "#EEF2FF",
        badgeFg: "#3730A3",
        subject: `Appointment rescheduled: ${ctx.serviceName} at ${ctx.businessName} (${ctx.bookingCode})`,
        heading: "Your appointment time was updated",
        intro: `${customerGreeting} your booking at ${ctx.businessName} is now scheduled for ${when.dateLabel} at ${when.timeLabel}.`,
        ctaLabel: hasPass ? "View Updated Pass" : "View Business Page",
        ctaUrl: passUrl,
        statusText: "Confirmed",
      };

    case "appointment_reminder": {
      const windowText =
        ctx.reminderWindow === "1h" ? "in 1 hour" : "in 24 hours";
      return {
        audience: "customer",
        badgeLabel:
          ctx.reminderWindow === "1h" ? "1-Hour Reminder" : "24-Hour Reminder",
        badgeBg: "#EEF2FF",
        badgeFg: "#3730A3",
        subject: `Reminder: ${ctx.serviceName} at ${ctx.businessName} ${windowText} (${ctx.bookingCode})`,
        heading: `Upcoming appointment ${windowText}`,
        intro: `${customerGreeting} this is a reminder for your upcoming visit to ${ctx.businessName}.`,
        ctaLabel: hasPass ? "Open Check-In Pass" : "View Business Page",
        ctaUrl: passUrl,
        statusText: "Confirmed",
      };
    }

    case "owner_pending_request":
      return {
        audience: "owner",
        badgeLabel: "Approval Required",
        badgeBg: "#FFFBEB",
        badgeFg: "#92400E",
        subject: `Action required: New booking request ${ctx.bookingCode} (${ctx.serviceName})`,
        heading: "A pending booking requires your approval",
        intro: `${ctx.customerName ?? "A customer"} requested ${ctx.serviceName} at ${ctx.businessName}. Review and accept or decline this request in your dashboard.`,
        ctaLabel: "Review in Dashboard",
        ctaUrl: ownerAppointmentsUrl,
        statusText: "Pending Request",
      };

    case "owner_new_booking":
      return {
        audience: "owner",
        badgeLabel: "New Booking",
        badgeBg: "#ECFDF5",
        badgeFg: "#065F46",
        subject: `New booking ${ctx.bookingCode}: ${ctx.serviceName} — ${ctx.businessName}`,
        heading: "New confirmed appointment",
        intro: `${ctx.customerName ?? "A customer"} booked ${ctx.serviceName} at ${ctx.businessName}.`,
        ctaLabel: "View in Dashboard",
        ctaUrl: ownerAppointmentsUrl,
        statusText: "Confirmed",
      };

    case "owner_booking_cancelled":
      return {
        audience: "owner",
        badgeLabel: "Booking Cancelled",
        badgeBg: "#FEF2F2",
        badgeFg: "#991B1B",
        subject: `Appointment cancelled ${ctx.bookingCode}: ${ctx.serviceName} — ${ctx.businessName}`,
        heading: "An appointment was cancelled",
        intro: `Reservation ${ctx.bookingCode} for ${ctx.serviceName} at ${ctx.businessName} has been marked as cancelled.`,
        ctaLabel: "View Appointments",
        ctaUrl: ownerAppointmentsUrl,
        statusText: "Cancelled",
      };

    case "owner_upcoming_reminder": {
      const windowText =
        ctx.reminderWindow === "1h" ? "within 1 hour" : "within 24 hours";
      return {
        audience: "owner",
        badgeLabel: "Upcoming Visit",
        badgeBg: "#EEF2FF",
        badgeFg: "#3730A3",
        subject: `Upcoming appointment ${windowText}: ${ctx.serviceName} (${ctx.bookingCode})`,
        heading: `Scheduled appointment starts ${windowText}`,
        intro: `Reminder for ${ctx.businessName}: ${ctx.customerName ?? "Customer"} is scheduled for ${ctx.serviceName}.`,
        ctaLabel: "Open Appointments",
        ctaUrl: ownerAppointmentsUrl,
        statusText: "Confirmed",
      };
    }

    case "payment_failed":
      return {
        audience: "customer",
        badgeLabel: "Payment Attention",
        badgeBg: "#FEF2F2",
        badgeFg: "#991B1B",
        subject: `Payment issue for ${ctx.serviceName} at ${ctx.businessName} (${ctx.bookingCode})`,
        heading: "Payment could not confirm your booking",
        intro:
          ctx.paymentFailureReason ??
          `${customerGreeting} your payment for ${ctx.serviceName} at ${ctx.businessName} could not be applied to your booking hold.`,
        ctaLabel: "Browse Available Times",
        ctaUrl: ctx.businessSlug ? `${baseUrl}/b/${ctx.businessSlug}` : baseUrl,
        statusText: "Payment Failed / Refunded",
      };

    case "payment_refund_processed":
      return {
        audience: "customer",
        badgeLabel: "Refund Processed",
        badgeBg: "#ECFDF5",
        badgeFg: "#065F46",
        subject: `Refund processed for ${ctx.bookingCode} — ${ctx.businessName}`,
        heading: "Your refund has been processed",
        intro: `${customerGreeting} a refund${ctx.paymentAmountDisplay ? ` of ${ctx.paymentAmountDisplay}` : ""} for reservation ${ctx.bookingCode} with ${ctx.businessName} has been processed.`,
        ctaLabel: "View My Account",
        ctaUrl: `${baseUrl}/account`,
        statusText: "Refund Processed",
      };

    case "payment_refund_failed":
      return {
        audience: "owner",
        badgeLabel: "Refund Failed",
        badgeBg: "#FEF2F2",
        badgeFg: "#991B1B",
        subject: `Action required: Refund failed for ${ctx.bookingCode} (${ctx.businessName})`,
        heading: "A merchant refund attempt failed",
        intro:
          ctx.paymentFailureReason ??
          `A Razorpay refund attempt for ${ctx.bookingCode} failed and requires merchant review.`,
        ctaLabel: "Review Payments",
        ctaUrl: ctx.businessId
          ? `${baseUrl}/dashboard/${ctx.businessId}/settings`
          : `${baseUrl}/dashboard`,
        statusText: "Refund Failed",
      };

    case "staff_invite": {
      const roleLabel = ctx.inviteRole === "owner" ? "Owner" : "Staff";
      return {
        audience: "customer",
        badgeLabel: `${roleLabel} Invitation`,
        badgeBg: "#ECFDF5",
        badgeFg: "#065F46",
        subject: `You're invited to join ${ctx.businessName} on Slotwise`,
        heading: `Join ${ctx.businessName} on Slotwise`,
        intro: `You have been invited to join ${ctx.businessName} as a ${roleLabel.toLowerCase()} team member.${ctx.inviteExpiresAt ? ` This invitation expires on ${ctx.inviteExpiresAt}.` : ""}`,
        ctaLabel: "Accept Invitation",
        ctaUrl: ctx.inviteAcceptUrl || `${baseUrl}/invites/accept`,
        statusText: `${roleLabel} Invitation`,
      };
    }
  }
}

export function renderAuthVerificationEmail(params: {
  appUrl: string;
  actionUrl: string;
  fullName?: string | null;
}): RenderedEmail {
  const greeting = params.fullName?.trim() ? `Hi ${params.fullName.trim()},` : "Hello,";
  const safeUrl = escapeHtml(params.actionUrl);
  const subject = "Verify your Slotwise email address";
  const html = `<!DOCTYPE html><html lang="en"><body style="margin:0;padding:24px;background:#F7F5EF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;color:#1C1917;"><div style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E7E5E4;border-radius:12px;padding:28px;"><p style="margin:0 0 8px 0;font-size:13px;font-weight:700;color:#1B4332;">Slotwise</p><h1 style="margin:0 0 12px 0;font-size:20px;">Verify your email address</h1><p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:#44403C;">${escapeHtml(greeting)} confirm your email address to activate your Slotwise account and register or manage businesses.</p><a href="${safeUrl}" style="display:inline-block;background:#1B4332;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;padding:11px 20px;border-radius:8px;">Verify Email</a><p style="margin:18px 0 0 0;font-size:12px;color:#78716C;word-break:break-all;">Direct link: ${safeUrl}</p></div></body></html>`;
  const text = `Slotwise — Verify your email address\n\n${greeting} open the link below to verify your Slotwise account:\n${params.actionUrl}`;
  return { subject, html, text };
}

export function renderPasswordResetEmail(params: {
  appUrl: string;
  actionUrl: string;
}): RenderedEmail {
  const safeUrl = escapeHtml(params.actionUrl);
  const subject = "Reset your Slotwise password";
  const html = `<!DOCTYPE html><html lang="en"><body style="margin:0;padding:24px;background:#F7F5EF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;color:#1C1917;"><div style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E7E5E4;border-radius:12px;padding:28px;"><p style="margin:0 0 8px 0;font-size:13px;font-weight:700;color:#1B4332;">Slotwise</p><h1 style="margin:0 0 12px 0;font-size:20px;">Reset your password</h1><p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:#44403C;">We received a request to reset your Slotwise password. Use the secure button below to choose a new password. If you did not request this, you can safely ignore this email.</p><a href="${safeUrl}" style="display:inline-block;background:#1B4332;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;padding:11px 20px;border-radius:8px;">Reset Password</a><p style="margin:18px 0 0 0;font-size:12px;color:#78716C;word-break:break-all;">Direct link: ${safeUrl}</p></div></body></html>`;
  const text = `Slotwise — Reset your password\n\nOpen the secure link below to set a new password:\n${params.actionUrl}`;
  return { subject, html, text };
}

export function renderNotificationEmail(
  templateName: NotificationTemplateName,
  ctx: EmailRenderContext,
): RenderedEmail {
  const when = formatAppointmentWindow(ctx.startAt, ctx.endAt, ctx.timezone);
  const copy = buildTemplateCopy(templateName, ctx, when);
  const businessInitial = escapeHtml(
    ctx.businessName.trim().slice(0, 1).toUpperCase() || "S",
  );

  const logoBlock = ctx.businessLogoUrl
    ? `<img src="${escapeHtml(ctx.businessLogoUrl)}" alt="${escapeHtml(ctx.businessName)} logo" width="40" height="40" style="display:block;width:40px;height:40px;border-radius:8px;object-fit:cover;border:1px solid #E2E8F0;" />`
    : `<div style="width:40px;height:40px;border-radius:8px;background-color:#EEF2FF;border:1px solid #C7D2FE;color:#4338CA;font-size:16px;font-weight:700;line-height:40px;text-align:center;">${businessInitial}</div>`;

  const contactItems: string[] = [];
  if (copy.audience === "customer") {
    if (ctx.businessPhone) contactItems.push(`Phone: ${ctx.businessPhone}`);
    if (ctx.businessEmail) contactItems.push(`Email: ${ctx.businessEmail}`);
    if (ctx.businessAddress) contactItems.push(`Address: ${ctx.businessAddress}`);
  } else {
    if (ctx.customerName) contactItems.push(`Customer: ${ctx.customerName}`);
    if (ctx.customerEmail) contactItems.push(`Customer Email: ${ctx.customerEmail}`);
    if (ctx.customerPhone) contactItems.push(`Customer Phone: ${ctx.customerPhone}`);
  }

  const reasonBlockHtml = ctx.cancellationReason
    ? `<tr>
         <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;color:#64748B;width:140px;vertical-align:top;">Reason</td>
         <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;color:#991B1B;font-weight:500;">${escapeHtml(ctx.cancellationReason)}</td>
       </tr>`
    : "";

  const priceBlockHtml = ctx.priceDisplay
    ? `<tr>
         <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;color:#64748B;width:140px;vertical-align:top;">Price</td>
         <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;color:#0F172A;font-weight:500;">${escapeHtml(ctx.priceDisplay)}</td>
       </tr>`
    : "";

  const notesBlockHtml = ctx.notes
    ? `<tr>
         <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;color:#64748B;width:140px;vertical-align:top;">Notes</td>
         <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;color:#0F172A;">${escapeHtml(ctx.notes)}</td>
       </tr>`
    : "";

  const contactBlockHtml =
    contactItems.length > 0
      ? `<div style="margin-top:20px;padding:14px 16px;background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:10px;">
           <p style="margin:0 0 6px 0;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;color:#64748B;">
             ${copy.audience === "customer" ? "Business Contact Details" : "Customer Contact Details"}
           </p>
           ${contactItems
             .map(
               (item) =>
                 `<p style="margin:3px 0;font-size:13px;color:#334155;line-height:1.45;">${escapeHtml(item)}</p>`,
             )
             .join("")}
         </div>`
      : "";

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1.0" />
    <title>${escapeHtml(copy.subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#FAFAF9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif;color:#0F172A;">
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background-color:#FAFAF9;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:14px;overflow:hidden;">
            <tr>
              <td style="padding:20px 24px;border-bottom:1px solid #F1F5F9;background-color:#FFFFFF;">
                <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
                  <tr>
                    <td style="vertical-align:middle;">
                      <span style="font-size:15px;font-weight:700;letter-spacing:-0.02em;color:#0F172A;">Slotwise</span>
                      <span style="font-size:12px;color:#64748B;margin-left:8px;">Appointment Notifications</span>
                    </td>
                    <td align="right" style="vertical-align:middle;">
                      <span style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:${copy.badgeBg};color:${copy.badgeFg};font-size:12px;font-weight:600;">
                        ${escapeHtml(copy.badgeLabel)}
                      </span>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <tr>
              <td style="padding:24px;">
                <table role="presentation" cellpadding="0" cellspacing="0" style="margin-bottom:16px;">
                  <tr>
                    <td style="vertical-align:middle;padding-right:12px;">${logoBlock}</td>
                    <td style="vertical-align:middle;">
                      <p style="margin:0;font-size:13px;font-weight:600;color:#475569;">${escapeHtml(ctx.businessName)}</p>
                      <p style="margin:2px 0 0 0;font-size:12px;color:#64748B;">Reference: <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#0F172A;font-weight:600;">${escapeHtml(ctx.bookingCode)}</span></p>
                    </td>
                  </tr>
                </table>

                <h1 style="margin:0 0 10px 0;font-size:21px;line-height:1.3;font-weight:700;letter-spacing:-0.02em;color:#0F172A;">
                  ${escapeHtml(copy.heading)}
                </h1>
                <p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:#475569;">
                  ${escapeHtml(copy.intro)}
                </p>

                <div style="border:1px solid #E2E8F0;border-radius:10px;padding:16px;background-color:#FFFFFF;">
                  <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
                    <tr>
                      <td style="padding:0 0 10px 0;font-size:13px;color:#64748B;width:140px;vertical-align:top;">Booking Reference</td>
                      <td style="padding:0 0 10px 0;font-size:14px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:700;color:#4338CA;">${escapeHtml(ctx.bookingCode)}</td>
                    </tr>
                    <tr>
                      <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;color:#64748B;width:140px;vertical-align:top;">Status</td>
                      <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;font-weight:600;color:#0F172A;">${escapeHtml(copy.statusText)}</td>
                    </tr>
                    <tr>
                      <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;color:#64748B;width:140px;vertical-align:top;">Service</td>
                      <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;font-weight:600;color:#0F172A;">${escapeHtml(ctx.serviceName)}</td>
                    </tr>
                    <tr>
                      <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;color:#64748B;width:140px;vertical-align:top;">Date</td>
                      <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;font-weight:600;color:#0F172A;">${escapeHtml(when.dateLabel)}</td>
                    </tr>
                    <tr>
                      <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;color:#64748B;width:140px;vertical-align:top;">Time</td>
                      <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;font-weight:600;color:#0F172A;">${escapeHtml(when.timeLabel)}</td>
                    </tr>
                    <tr>
                      <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;color:#64748B;width:140px;vertical-align:top;">Business Timezone</td>
                      <td style="padding:10px 0;border-top:1px solid #F1F5F9;font-size:13px;color:#0F172A;">${escapeHtml(ctx.timezone)} (${escapeHtml(when.tzShort)})</td>
                    </tr>
                    ${priceBlockHtml}
                    ${notesBlockHtml}
                    ${reasonBlockHtml}
                  </table>
                </div>

                ${contactBlockHtml}

                <div style="margin-top:24px;">
                  <a href="${escapeHtml(copy.ctaUrl)}" style="display:inline-block;background-color:#4338CA;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;padding:11px 20px;border-radius:8px;">
                    ${escapeHtml(copy.ctaLabel)}
                  </a>
                </div>
                <p style="margin:14px 0 0 0;font-size:12px;color:#64748B;word-break:break-all;">
                  Direct link: <a href="${escapeHtml(copy.ctaUrl)}" style="color:#4338CA;">${escapeHtml(copy.ctaUrl)}</a>
                </p>
              </td>
            </tr>

            <tr>
              <td style="padding:16px 24px;border-top:1px solid #F1F5F9;background-color:#FAFAF9;font-size:12px;color:#64748B;line-height:1.5;">
                Sent by Slotwise on behalf of ${escapeHtml(ctx.businessName)}. All appointment times are shown in the business timezone (${escapeHtml(ctx.timezone)}).
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const textLines = [
    `Slotwise — ${ctx.businessName}`,
    ``,
    copy.heading,
    copy.intro,
    ``,
    `Booking Reference: ${ctx.bookingCode}`,
    `Status: ${copy.statusText}`,
    `Service: ${ctx.serviceName}`,
    `Date: ${when.dateLabel}`,
    `Time: ${when.timeLabel}`,
    `Business Timezone: ${ctx.timezone} (${when.tzShort})`,
    ...(ctx.priceDisplay ? [`Price: ${ctx.priceDisplay}`] : []),
    ...(ctx.notes ? [`Notes: ${ctx.notes}`] : []),
    ...(ctx.cancellationReason
      ? [`Reason: ${ctx.cancellationReason}`]
      : []),
    ...(contactItems.length > 0 ? [``, ...contactItems] : []),
    ``,
    `${copy.ctaLabel}: ${copy.ctaUrl}`,
  ];

  return {
    subject: copy.subject,
    html,
    text: textLines.join("\n"),
  };
}
