import crypto from "node:crypto";
import { isSubscriptionBillingEnabled } from "@/schemas/server-env";
import {
  isSubscriptionSchemaMissingError,
  mapPlanRow,
} from "@/lib/subscriptions/entitlements";
import { markReferralPaidConversionIfEligible } from "@/lib/subscriptions/referrals";
import type {
  SubscriptionBillingInterval,
  SubscriptionStatus,
} from "@/types/database";
import type { Database } from "@/types/database";
import type { SupabaseClient } from "@supabase/supabase-js";

function generateInvoiceNumber(): string {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `SW-${stamp}-${suffix}`;
}

export async function startBusinessTrial(
  adminClient: SupabaseClient<Database>,
  params: {
    businessId: string;
    ownerId: string;
    planSlug?: string;
  },
): Promise<{
  started: boolean;
  reason: string;
  subscriptionId: string | null;
  trialEndsAt: string | null;
}> {
  const { data, error } = await adminClient.rpc("start_business_trial", {
    p_business_id: params.businessId,
    p_owner_id: params.ownerId,
    p_plan_slug: params.planSlug ?? "professional",
  });

  if (error) {
    throw new Error(error.message);
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row) {
    throw new Error("Unable to initialize free trial.");
  }

  return {
    started: Boolean(row.started),
    reason: String(row.reason),
    subscriptionId: row.subscription_id ?? null,
    trialEndsAt: row.trial_ends_at ?? null,
  };
}

export async function changeBusinessSubscriptionPlan(
  adminClient: SupabaseClient<Database>,
  params: {
    businessId: string;
    ownerId: string;
    actorId: string;
    planSlug: string;
    billingInterval: SubscriptionBillingInterval;
  },
): Promise<{
  outcome:
    | "activated_free"
    | "downgrade_scheduled"
    | "pending_payment_verification";
  status: SubscriptionStatus;
  invoiceId: string | null;
  invoiceNumber: string | null;
  reusedInvoice?: boolean;
  billingEnabled: boolean;
}> {
  const billingEnabled = isSubscriptionBillingEnabled();
  const candidateInvoiceNumber = generateInvoiceNumber();

  // Reject inactive or hidden (is_public = false) plans on Owner-facing plan change requests
  if (typeof adminClient.from === "function") {
    const { data: catalogPlan } = await adminClient
      .from("subscription_plans")
      .select("id, is_active, is_public")
      .eq("slug", params.planSlug)
      .maybeSingle();

    if (
      catalogPlan &&
      (catalogPlan.is_active === false || catalogPlan.is_public === false)
    ) {
      throw new Error(
        "PLAN_NOT_FOUND: Requested subscription plan is unavailable.",
      );
    }
  }

  const { data: rpcData, error: rpcErr } = await adminClient.rpc(
    "request_subscription_plan_change",
    {
      p_business_id: params.businessId,
      p_actor_id: params.actorId,
      p_plan_slug: params.planSlug,
      p_billing_interval: params.billingInterval,
      p_invoice_number: candidateInvoiceNumber,
      p_billing_enabled: billingEnabled,
    },
  );

  if (!rpcErr) {
    const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    if (!row) {
      throw new Error("PLAN_CHANGE_FAILED: Empty subscription response.");
    }
    return {
      outcome: row.outcome as
        | "activated_free"
        | "downgrade_scheduled"
        | "pending_payment_verification",
      status: row.status as SubscriptionStatus,
      invoiceId: row.invoice_id ?? null,
      invoiceNumber: row.invoice_number ?? null,
      reusedInvoice: Boolean(row.reused_invoice),
      billingEnabled,
    };
  }

  // Only fall back on missing RPC error code (pre-migration environments)
  if (rpcErr.code !== "42883" && rpcErr.code !== "PGRST202") {
    throw new Error(rpcErr.message);
  }

  const { data: planRow, error: planErr } = await adminClient
    .from("subscription_plans")
    .select("*")
    .eq("slug", params.planSlug)
    .eq("is_active", true)
    .eq("is_public", true)
    .maybeSingle();

  if (planErr || !planRow) {
    throw new Error("PLAN_NOT_FOUND: Requested subscription plan is unavailable.");
  }

  const targetPlan = mapPlanRow(planRow);
  const priceSubunits =
    params.billingInterval === "annual"
      ? targetPlan.annual_price_subunits
      : targetPlan.monthly_price_subunits;

  const { data: subRow, error: subErr } = await adminClient
    .from("business_subscriptions")
    .select("*")
    .eq("business_id", params.businessId)
    .maybeSingle();

  if (subErr || !subRow) {
    throw new Error("SUBSCRIPTION_NOT_FOUND: Business subscription record missing.");
  }

  const nowIso = new Date().toISOString();

  // Free Starter plan is immediately active with zero payment required
  if (priceSubunits === 0) {
    if (
      subRow.status === "active" &&
      subRow.plan_id !== targetPlan.id &&
      subRow.current_period_end &&
      new Date(subRow.current_period_end).getTime() > Date.now()
    ) {
      await adminClient
        .from("business_subscriptions")
        .update({
          pending_plan_id: targetPlan.id,
          cancel_at_period_end: true,
          cancelled_at: nowIso,
        })
        .eq("id", subRow.id);

      const { data: openInvs } = await adminClient
        .from("subscription_invoices")
        .select("id")
        .eq("business_id", params.businessId)
        .eq("subscription_id", subRow.id)
        .eq("status", "open");
      for (const openInv of openInvs ?? []) {
        await adminClient
          .from("subscription_invoices")
          .update({ status: "void" })
          .eq("id", openInv.id);
      }

      await adminClient.from("audit_logs").insert({
        business_id: params.businessId,
        actor_id: params.actorId,
        action: "subscription.downgrade_scheduled",
        target_type: "business_subscription",
        target_id: subRow.id,
        metadata: {
          previousPlanId: subRow.plan_id,
          targetPlanSlug: targetPlan.slug,
          effectiveAt: subRow.current_period_end,
        },
      });

      return {
        outcome: "downgrade_scheduled",
        status: subRow.status,
        invoiceId: null,
        invoiceNumber: null,
        reusedInvoice: false,
        billingEnabled,
      };
    }

    await adminClient
      .from("business_subscriptions")
      .update({
        plan_id: targetPlan.id,
        pending_plan_id: null,
        billing_interval: params.billingInterval,
        status: "active",
        cancel_at_period_end: false,
        cancelled_at: null,
        expired_at: null,
      })
      .eq("id", subRow.id);

    const { data: openInvs } = await adminClient
      .from("subscription_invoices")
      .select("id")
      .eq("business_id", params.businessId)
      .eq("subscription_id", subRow.id)
      .eq("status", "open");
    for (const openInv of openInvs ?? []) {
      await adminClient
        .from("subscription_invoices")
        .update({ status: "void" })
        .eq("id", openInv.id);
    }

    await adminClient.from("audit_logs").insert({
      business_id: params.businessId,
      actor_id: params.actorId,
      action: "subscription.plan_changed_free",
      target_type: "business_subscription",
      target_id: subRow.id,
      metadata: {
        previousPlanId: subRow.plan_id,
        newPlanSlug: targetPlan.slug,
      },
    });

    return {
      outcome: "activated_free",
      status: "active",
      invoiceId: null,
      invoiceNumber: null,
      reusedInvoice: false,
      billingEnabled,
    };
  }

  const nextStatus: SubscriptionStatus =
    subRow.status === "trialing" || subRow.status === "active"
      ? subRow.status
      : "incomplete";

  // Reuse an already-open invoice for the same plan, interval, and price before inserting
  const { data: existingInvoice } = await adminClient
    .from("subscription_invoices")
    .select("id, invoice_number")
    .eq("business_id", params.businessId)
    .eq("subscription_id", subRow.id)
    .eq("plan_id", targetPlan.id)
    .eq("billing_interval", params.billingInterval)
    .eq("amount_subunits", priceSubunits)
    .eq("status", "open")
    .order("issued_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  let resolvedInvoiceId = existingInvoice?.id ?? null;
  let resolvedInvoiceNumber = existingInvoice?.invoice_number ?? null;
  const reusedInvoice = Boolean(existingInvoice);

  if (!reusedInvoice) {
    // Insert invoice BEFORE mutating subscription or closing older open invoices
    const { data: invoiceRow, error: invErr } = await adminClient
      .from("subscription_invoices")
      .insert({
        invoice_number: candidateInvoiceNumber,
        business_id: params.businessId,
        subscription_id: subRow.id,
        plan_id: targetPlan.id,
        billing_interval: params.billingInterval,
        amount_subunits: priceSubunits,
        currency: targetPlan.currency,
        status: "open",
        metadata: {
          requestedBy: params.actorId,
          billingEnabled,
          note: billingEnabled
            ? "Awaiting Razorpay subscription payment verification"
            : "Subscription gateway disabled pending Razorpay Partner approval",
        },
      })
      .select("id, invoice_number")
      .single();

    if (invErr || !invoiceRow) {
      throw new Error(
        `INVOICE_CREATE_FAILED: Unable to create pending invoice (${invErr?.message ?? "unknown"}).`,
      );
    }
    resolvedInvoiceId = invoiceRow.id;
    resolvedInvoiceNumber = invoiceRow.invoice_number;

    const { data: openInvs } = await adminClient
      .from("subscription_invoices")
      .select("id")
      .eq("business_id", params.businessId)
      .eq("subscription_id", subRow.id)
      .eq("status", "open");
    for (const openInv of openInvs ?? []) {
      if (openInv.id !== resolvedInvoiceId) {
        await adminClient
          .from("subscription_invoices")
          .update({ status: "void" })
          .eq("id", openInv.id);
      }
    }
  }

  const { error: subUpdErr } = await adminClient
    .from("business_subscriptions")
    .update({
      pending_plan_id: targetPlan.id,
      status: nextStatus,
    })
    .eq("id", subRow.id);

  if (subUpdErr) {
    throw new Error(subUpdErr.message);
  }

  if (!reusedInvoice) {
    await adminClient.from("audit_logs").insert({
      business_id: params.businessId,
      actor_id: params.actorId,
      action: "subscription.upgrade_requested",
      target_type: "business_subscription",
      target_id: subRow.id,
      metadata: {
        targetPlanSlug: targetPlan.slug,
        billingInterval: params.billingInterval,
        amountSubunits: priceSubunits,
        invoiceId: resolvedInvoiceId,
        invoiceNumber: resolvedInvoiceNumber,
        billingEnabled,
      },
    });
  }

  return {
    outcome: "pending_payment_verification",
    status: nextStatus,
    invoiceId: resolvedInvoiceId,
    invoiceNumber: resolvedInvoiceNumber,
    reusedInvoice,
    billingEnabled,
  };
}

async function voidUnpaidOpenInvoices(
  adminClient: SupabaseClient<Database>,
  params: {
    businessId: string;
    actorId: string;
    reason: string;
  },
): Promise<void> {
  const openRes = await adminClient
    .from("subscription_invoices")
    .select("id, paid_at, provider_invoice_id, metadata")
    .eq("business_id", params.businessId)
    .eq("status", "open")
    .limit(20);

  const openRows = Array.isArray(openRes?.data) ? openRes.data : [];
  if (openRows.length === 0) return;

  const nowIso = new Date().toISOString();
  for (const inv of openRows) {
    if (inv.paid_at !== null || inv.provider_invoice_id) {
      continue;
    }
    const baseMeta =
      inv.metadata &&
      typeof inv.metadata === "object" &&
      !Array.isArray(inv.metadata)
        ? (inv.metadata as Record<string, unknown>)
        : {};
    await adminClient
      .from("subscription_invoices")
      .update({
        status: "void",
        metadata: {
          ...baseMeta,
          voidedBy: params.actorId,
          voidedAt: nowIso,
          voidReason: params.reason,
        } as Database["public"]["Tables"]["subscription_invoices"]["Update"]["metadata"],
      })
      .eq("id", inv.id)
      .eq("business_id", params.businessId)
      .eq("status", "open");
  }
}

export async function cancelBusinessSubscription(
  adminClient: SupabaseClient<Database>,
  params: {
    businessId: string;
    actorId: string;
    immediate?: boolean;
    reason?: string;
  },
): Promise<{ status: SubscriptionStatus; cancelAtPeriodEnd: boolean }> {
  const { data: subRow, error: subErr } = await adminClient
    .from("business_subscriptions")
    .select("*")
    .eq("business_id", params.businessId)
    .maybeSingle();

  if (subErr || !subRow) {
    throw new Error("SUBSCRIPTION_NOT_FOUND: Business subscription record missing.");
  }

  const nowIso = new Date().toISOString();
  const hasFuturePaidPeriod =
    (subRow.status === "active" ||
      (subRow.status === "cancelled" && Boolean(subRow.cancel_at_period_end))) &&
    Boolean(subRow.current_period_end) &&
    new Date(subRow.current_period_end!).getTime() > Date.now() &&
    !params.immediate;

  const nextStatus: SubscriptionStatus = "cancelled";
  const alreadyCancelledAtSameState =
    subRow.status === "cancelled" &&
    Boolean(subRow.cancel_at_period_end) === hasFuturePaidPeriod &&
    subRow.pending_plan_id === null;

  await voidUnpaidOpenInvoices(adminClient, {
    businessId: params.businessId,
    actorId: params.actorId,
    reason: params.reason ?? "Subscription cancelled by business owner",
  });

  if (alreadyCancelledAtSameState) {
    return { status: "cancelled", cancelAtPeriodEnd: hasFuturePaidPeriod };
  }

  const { data: starterPlan } = await adminClient
    .from("subscription_plans")
    .select("id")
    .eq("slug", "starter")
    .maybeSingle();

  await adminClient
    .from("business_subscriptions")
    .update({
      status: nextStatus,
      cancel_at_period_end: hasFuturePaidPeriod,
      cancelled_at: subRow.cancelled_at ?? nowIso,
      pending_plan_id: null,
      ...(!hasFuturePaidPeriod && starterPlan ? { plan_id: starterPlan.id } : {}),
    })
    .eq("id", subRow.id);

  await adminClient.from("audit_logs").insert({
    business_id: params.businessId,
    actor_id: params.actorId,
    action: "subscription.cancelled",
    target_type: "business_subscription",
    target_id: subRow.id,
    metadata: {
      previousStatus: subRow.status,
      previousPlanId: subRow.plan_id,
      cancelAtPeriodEnd: hasFuturePaidPeriod,
      reason: params.reason ?? null,
    },
  });

  return { status: nextStatus, cancelAtPeriodEnd: hasFuturePaidPeriod };
}

export async function reactivateBusinessSubscription(
  adminClient: SupabaseClient<Database>,
  params: {
    businessId: string;
    actorId: string;
  },
): Promise<{ reactivated: boolean; status: SubscriptionStatus }> {
  const { data: subRow, error: subErr } = await adminClient
    .from("business_subscriptions")
    .select("*")
    .eq("business_id", params.businessId)
    .maybeSingle();

  if (subErr || !subRow) {
    throw new Error("SUBSCRIPTION_NOT_FOUND: Business subscription record missing.");
  }

  const nowMs = Date.now();
  const stillInPaidPeriod =
    subRow.status === "cancelled" &&
    subRow.cancel_at_period_end &&
    Boolean(subRow.current_period_end) &&
    new Date(subRow.current_period_end!).getTime() > nowMs;

  if (stillInPaidPeriod) {
    await adminClient
      .from("business_subscriptions")
      .update({
        status: "active",
        cancel_at_period_end: false,
        cancelled_at: null,
        pending_plan_id: null,
      })
      .eq("id", subRow.id);

    await adminClient.from("audit_logs").insert({
      business_id: params.businessId,
      actor_id: params.actorId,
      action: "subscription.reactivated",
      target_type: "business_subscription",
      target_id: subRow.id,
      metadata: { previousStatus: subRow.status, restoredStatus: "active" },
    });

    return { reactivated: true, status: "active" };
  }

  const { data: starterPlan } = await adminClient
    .from("subscription_plans")
    .select("id")
    .eq("slug", "starter")
    .maybeSingle();

  if (
    (subRow.status === "cancelled" || subRow.status === "expired") &&
    starterPlan
  ) {
    await adminClient
      .from("business_subscriptions")
      .update({
        plan_id: starterPlan.id,
        pending_plan_id: null,
        status: "active",
        cancel_at_period_end: false,
        cancelled_at: null,
        expired_at: null,
      })
      .eq("id", subRow.id);

    await adminClient.from("audit_logs").insert({
      business_id: params.businessId,
      actor_id: params.actorId,
      action: "subscription.reactivated_starter",
      target_type: "business_subscription",
      target_id: subRow.id,
      metadata: { previousStatus: subRow.status, restoredStatus: "active" },
    });

    return { reactivated: true, status: "active" };
  }

  return { reactivated: false, status: subRow.status };
}

export async function adminOverrideBusinessSubscription(
  adminClient: SupabaseClient<Database>,
  params: {
    businessId: string;
    adminUserId: string;
    planSlug: string;
    billingInterval: SubscriptionBillingInterval;
    status: SubscriptionStatus;
    periodDays: number;
    reason: string;
  },
): Promise<{ subscriptionId: string; status: SubscriptionStatus; planSlug: string }> {
  const [{ data: planRow, error: planErr }, { data: prevSub, error: subErr }] =
    await Promise.all([
      adminClient
        .from("subscription_plans")
        .select("*")
        .eq("slug", params.planSlug)
        .eq("is_active", true)
        .maybeSingle(),
      adminClient
        .from("business_subscriptions")
        .select("*")
        .eq("business_id", params.businessId)
        .maybeSingle(),
    ]);

  if (planErr || !planRow) {
    throw new Error("PLAN_NOT_FOUND: Target subscription plan not found.");
  }
  if (subErr || !prevSub) {
    throw new Error("SUBSCRIPTION_NOT_FOUND: Subscription record not found.");
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const periodEndIso = new Date(
    now.getTime() + params.periodDays * 24 * 60 * 60 * 1000,
  ).toISOString();

  const updatePayload: Database["public"]["Tables"]["business_subscriptions"]["Update"] =
    {
      plan_id: planRow.id,
      pending_plan_id: null,
      billing_interval: params.billingInterval,
      status: params.status,
      provider: "manual_admin",
      admin_notes: params.reason,
      last_override_by: params.adminUserId,
      last_override_at: nowIso,
      cancel_at_period_end: false,
      ...(params.status === "active"
        ? {
            current_period_start: nowIso,
            current_period_end: periodEndIso,
            cancelled_at: null,
            expired_at: null,
          }
        : {}),
      ...(params.status === "trialing"
        ? {
            trial_starts_at: nowIso,
            trial_ends_at: periodEndIso,
            expired_at: null,
          }
        : {}),
      ...(params.status === "expired" ? { expired_at: nowIso } : {}),
      ...(params.status === "cancelled" ? { cancelled_at: nowIso } : {}),
    };

  const { error: updErr } = await adminClient
    .from("business_subscriptions")
    .update(updatePayload)
    .eq("id", prevSub.id);

  if (updErr) {
    throw new Error(updErr.message);
  }

  if (
    params.status === "active" ||
    params.status === "cancelled" ||
    params.status === "expired"
  ) {
    await voidUnpaidOpenInvoices(adminClient, {
      businessId: params.businessId,
      actorId: params.adminUserId,
      reason: `Resolved by admin subscription override (${params.status}: ${planRow.slug})`,
    });
  }

  await adminClient.from("audit_logs").insert({
    business_id: params.businessId,
    actor_id: params.adminUserId,
    action: "admin.subscription_override",
    target_type: "business_subscription",
    target_id: prevSub.id,
    metadata: {
      adminId: params.adminUserId,
      reason: params.reason,
      overriddenAt: nowIso,
      previousState: {
        planId: prevSub.plan_id,
        status: prevSub.status,
        billingInterval: prevSub.billing_interval,
        currentPeriodEnd: prevSub.current_period_end,
      },
      newState: {
        planId: planRow.id,
        planSlug: planRow.slug,
        status: params.status,
        billingInterval: params.billingInterval,
        periodEnd: periodEndIso,
      },
    },
  });

  if (params.status === "active" && planRow.monthly_price_subunits > 0) {
    await markReferralPaidConversionIfEligible(adminClient, params.businessId);
  }

  return {
    subscriptionId: prevSub.id,
    status: params.status,
    planSlug: planRow.slug,
  };
}

export async function expireBusinessSubscriptionsSafely(
  adminClient: SupabaseClient<Database>,
  limit: number = 200,
): Promise<number> {
  const { data, error } = await adminClient.rpc(
    "expire_business_trials_and_subscriptions",
    { p_limit: limit },
  );
  if (error) {
    if (isSubscriptionSchemaMissingError(error)) {
      return 0;
    }
    console.error(
      "[subscriptions/cron] expire_business_trials_and_subscriptions failed:",
      error.message,
    );
    return 0;
  }
  return typeof data === "number" ? data : 0;
}

export async function cancelPendingSubscriptionInvoice(
  adminClient: SupabaseClient<Database>,
  params: {
    businessId: string;
    invoiceId: string;
    actorId: string;
    reason?: string;
  },
): Promise<{
  invoiceId: string;
  invoiceNumber: string;
  status: "void";
}> {
  if (typeof adminClient.rpc === "function") {
    const { data: rpcData, error: rpcErr } = await adminClient.rpc(
      "cancel_pending_subscription_invoice",
      {
        p_business_id: params.businessId,
        p_invoice_id: params.invoiceId,
        p_actor_id: params.actorId,
        p_reason: params.reason ?? null,
      },
    );

    if (!rpcErr) {
      const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      if (!row) {
        throw new Error(
          "INVOICE_CANCEL_FAILED: Empty invoice cancellation response.",
        );
      }
      if (row.status_code >= 400 || row.outcome !== "cancelled") {
        throw new Error(
          row.message || "INVOICE_CANCEL_FAILED: Unable to cancel invoice.",
        );
      }
      if (!row.invoice_id || !row.invoice_number) {
        throw new Error(
          "INVOICE_CANCEL_FAILED: Incomplete invoice cancellation response.",
        );
      }
      return {
        invoiceId: row.invoice_id,
        invoiceNumber: row.invoice_number,
        status: "void",
      };
    }

    // Only fall back to legacy PostgREST mutations when the RPC is not yet deployed
    if (rpcErr.code !== "42883" && rpcErr.code !== "PGRST202") {
      throw new Error(
        `INVOICE_CANCEL_FAILED: Unable to cancel invoice (${rpcErr.message}).`,
      );
    }
  }

  const { data: invoice, error: invErr } = await adminClient
    .from("subscription_invoices")
    .select(
      "id, invoice_number, business_id, subscription_id, plan_id, status, paid_at, provider_invoice_id, metadata",
    )
    .eq("id", params.invoiceId)
    .eq("business_id", params.businessId)
    .maybeSingle();

  if (invErr || !invoice) {
    throw new Error("INVOICE_NOT_FOUND: Subscription invoice not found.");
  }

  if (invoice.status !== "open" || invoice.paid_at !== null) {
    throw new Error(
      "INVOICE_INELIGIBLE: Only unpaid open subscription requests can be cancelled.",
    );
  }

  if (invoice.provider_invoice_id) {
    throw new Error(
      "INVOICE_INELIGIBLE: This invoice is linked to a gateway invoice and requires support assistance to void.",
    );
  }

  const { data: attempts, error: attemptsErr } = await adminClient
    .from("subscription_payment_attempts")
    .select("id, status")
    .eq("invoice_id", invoice.id)
    .eq("business_id", params.businessId)
    .in("status", ["initiated", "pending", "captured"])
    .limit(1);

  if (attemptsErr) {
    throw new Error(
      "INVOICE_CHECK_FAILED: Unable to verify payment attempts before cancelling.",
    );
  }

  if (attempts && attempts.length > 0) {
    throw new Error(
      "INVOICE_HAS_ACTIVE_PAYMENT: A payment attempt is already pending or captured for this invoice. Please contact support.",
    );
  }

  const nowIso = new Date().toISOString();
  const baseMeta =
    invoice.metadata &&
    typeof invoice.metadata === "object" &&
    !Array.isArray(invoice.metadata)
      ? (invoice.metadata as Record<string, unknown>)
      : {};

  const { data: voided, error: voidErr } = await adminClient
    .from("subscription_invoices")
    .update({
      status: "void",
      metadata: {
        ...baseMeta,
        cancelledBy: params.actorId,
        cancelledAt: nowIso,
        cancellationReason: params.reason ?? "Cancelled by business owner",
      } as Database["public"]["Tables"]["subscription_invoices"]["Update"]["metadata"],
    })
    .eq("id", invoice.id)
    .eq("business_id", params.businessId)
    .eq("status", "open")
    .is("paid_at", null)
    .is("provider_invoice_id", null)
    .select("id, invoice_number, status")
    .maybeSingle();

  if (voidErr) {
    throw new Error(
      `INVOICE_CANCEL_FAILED: Unable to cancel invoice (${voidErr.message}).`,
    );
  }

  if (!voided) {
    throw new Error(
      "INVOICE_STATE_CHANGED: Invoice status changed before cancellation could complete.",
    );
  }

  const { data: subRow } = await adminClient
    .from("business_subscriptions")
    .select("id, plan_id, pending_plan_id, status")
    .eq("id", invoice.subscription_id)
    .eq("business_id", params.businessId)
    .maybeSingle();

  if (subRow && subRow.pending_plan_id === invoice.plan_id) {
    const { data: remainingOpen } = await adminClient
      .from("subscription_invoices")
      .select("id")
      .eq("business_id", params.businessId)
      .eq("subscription_id", subRow.id)
      .eq("status", "open")
      .limit(1)
      .maybeSingle();

    if (!remainingOpen) {
      let nextSubStatus: SubscriptionStatus = subRow.status;
      if (subRow.status === "incomplete") {
        const { data: currentPlan } = await adminClient
          .from("subscription_plans")
          .select("monthly_price_subunits")
          .eq("id", subRow.plan_id)
          .maybeSingle();
        nextSubStatus =
          currentPlan && Number(currentPlan.monthly_price_subunits) === 0
            ? "active"
            : "expired";
      }

      await adminClient
        .from("business_subscriptions")
        .update({
          pending_plan_id: null,
          status: nextSubStatus,
        })
        .eq("id", subRow.id)
        .eq("business_id", params.businessId);
    }
  }

  await adminClient.from("audit_logs").insert({
    business_id: params.businessId,
    actor_id: params.actorId,
    action: "subscription.invoice_cancelled",
    target_type: "subscription_invoice",
    target_id: voided.id,
    metadata: {
      invoiceId: voided.id,
      invoiceNumber: voided.invoice_number,
      previousStatus: invoice.status,
      newStatus: "void",
      reason: params.reason ?? null,
    },
  });

  return {
    invoiceId: voided.id,
    invoiceNumber: voided.invoice_number,
    status: "void",
  };
}
