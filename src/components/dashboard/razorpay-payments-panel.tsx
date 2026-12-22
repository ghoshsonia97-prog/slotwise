"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CreditCard,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Unlink,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import {
  getPaymentOrderStatusBadge,
  getPaymentRefundStatusBadge,
} from "@/lib/constants/business";
import type { BusinessStatus } from "@/types/database";

interface PaymentAccountView {
  id: string;
  business_id: string;
  connection_status: "disconnected" | "connected" | "revoked" | "error";
  razorpay_account_id: string | null;
  supported_currencies: string[];
  is_live_mode: boolean;
  connected_at: string | null;
  last_error: string | null;
}

interface PaymentOrderView {
  id: string;
  appointment_id: string;
  provider_order_id: string | null;
  provider_payment_id: string | null;
  expected_amount_subunits: number;
  captured_amount_subunits: number | null;
  currency: string;
  captured_currency: string | null;
  status: string;
  refund_status: string;
  refund_amount_subunits: number | null;
  created_at: string;
}

interface PaymentsSummary {
  totalOrders: number;
  capturedCount: number;
  pendingCount: number;
  failedCount: number;
  refundAttentionCount: number;
  capturedByCurrency: Array<{ currency: string; amountSubunits: number }>;
}

interface RazorpayPaymentsPanelProps {
  businessId: string;
  businessStatus: BusinessStatus;
  isOwner: boolean;
}

function formatSubunits(amountSubunits: number | null, currency: string): string {
  if (amountSubunits === null || !Number.isFinite(amountSubunits)) return "—";
  return `${(amountSubunits / 100).toFixed(2)} ${currency}`;
}

export function RazorpayPaymentsPanel({
  businessId,
  businessStatus,
  isOwner,
}: RazorpayPaymentsPanelProps) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [paymentsEnabled, setPaymentsEnabled] = useState(false);
  const [schemaReady, setSchemaReady] = useState(false);
  const [account, setAccount] = useState<PaymentAccountView | null>(null);
  const [orders, setOrders] = useState<PaymentOrderView[]>([]);
  const [summary, setSummary] = useState<PaymentsSummary | null>(null);
  const [statusFilter, setStatusFilter] = useState<
    "all" | "paid" | "pending" | "failed"
  >("all");
  const [actionLoading, setActionLoading] = useState(false);
  const [refundTarget, setRefundTarget] = useState<PaymentOrderView | null>(null);
  const [refundReason, setRefundReason] = useState("");
  const [refundAmountMajor, setRefundAmountMajor] = useState("");

  const loadPayments = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/v1/businesses/${businessId}/payments?status=${statusFilter}`,
        { cache: "no-store" },
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.data) {
        setPaymentsEnabled(Boolean(json.data.paymentsEnabled));
        setSchemaReady(Boolean(json.data.schemaReady));
        setAccount(json.data.account ?? null);
        setOrders(json.data.orders ?? []);
        setSummary(json.data.summary ?? null);
      }
    } finally {
      setLoading(false);
    }
  }, [businessId, statusFilter]);

  useEffect(() => {
    let active = true;
    fetch(
      `/api/v1/businesses/${businessId}/payments?status=${statusFilter}`,
      { cache: "no-store" },
    )
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!active) return;
        if (res.ok && json?.data) {
          setPaymentsEnabled(Boolean(json.data.paymentsEnabled));
          setSchemaReady(Boolean(json.data.schemaReady));
          setAccount(json.data.account ?? null);
          setOrders(json.data.orders ?? []);
          setSummary(json.data.summary ?? null);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [businessId, statusFilter]);

  async function handleConnect() {
    setActionLoading(true);
    try {
      const res = await fetch(
        `/api/v1/businesses/${businessId}/payments/oauth/connect`,
        { cache: "no-store" },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.data?.authorizeUrl) {
        toast({
          title: "Connection unavailable",
          description:
            json?.error?.message ?? "Unable to start Razorpay connection.",
          variant: "error",
        });
        return;
      }
      window.location.assign(json.data.authorizeUrl);
    } finally {
      setActionLoading(false);
    }
  }

  async function handleDisconnect() {
    setActionLoading(true);
    try {
      const res = await fetch(
        `/api/v1/businesses/${businessId}/payments/oauth/disconnect`,
        { method: "POST" },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast({
          title: "Disconnect failed",
          description:
            json?.error?.message ?? "Unable to disconnect Razorpay account.",
          variant: "error",
        });
        return;
      }
      toast({
        title: "Razorpay disconnected",
        description: "Merchant OAuth credentials were revoked and cleared.",
        variant: "success",
      });
      await loadPayments();
    } finally {
      setActionLoading(false);
    }
  }

  async function handleIssueRefund() {
    if (!refundTarget) return;
    setActionLoading(true);
    try {
      let amountSubunits: number | undefined;
      if (refundAmountMajor.trim().length > 0) {
        const numeric = Number(refundAmountMajor.trim());
        if (!Number.isFinite(numeric) || numeric <= 0) {
          toast({
            title: "Invalid refund amount",
            description: "Enter a positive numeric amount or leave blank for remaining balance.",
            variant: "error",
          });
          return;
        }
        amountSubunits = Math.round(numeric * 100);
      }

      const res = await fetch(
        `/api/v1/businesses/${businessId}/payments/${refundTarget.id}/refund`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reason: refundReason.trim(),
            ...(amountSubunits !== undefined ? { amountSubunits } : {}),
          }),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast({
          title: "Refund request failed",
          description: json?.error?.message ?? "Unable to submit refund.",
          variant: "error",
        });
        return;
      }

      toast({
        title: "Refund submitted",
        description: `Status: ${json?.data?.refund?.outcome ?? "recorded"}`,
        variant: "success",
      });
      setRefundTarget(null);
      setRefundReason("");
      setRefundAmountMajor("");
      await loadPayments();
    } finally {
      setActionLoading(false);
    }
  }

  const isConnected = account?.connection_status === "connected";
  const needsReconnect =
    account?.connection_status === "revoked" ||
    account?.connection_status === "error";

  return (
    <Card className="border-border bg-card">
      <CardHeader className="flex flex-col gap-2 border-b border-border/70 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2 text-lg font-semibold">
            <CreditCard className="h-4 w-4 text-primary" aria-hidden="true" />
            Direct Merchant Payments (Razorpay Partner)
          </CardTitle>
          <CardDescription>
            Connect your own Razorpay merchant account so customer payments
            settle directly to you.
          </CardDescription>
        </div>
        <Badge
          variant="outline"
          className={
            !paymentsEnabled || !schemaReady
              ? "border-border bg-muted text-muted-foreground"
              : isConnected
                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                : "border-amber-200 bg-amber-50 text-amber-800"
          }
        >
          {!paymentsEnabled || !schemaReady
            ? "Pending Activation"
            : isConnected
              ? account?.is_live_mode
                ? "Connected (Live)"
                : "Connected (Test)"
              : needsReconnect
                ? "Reconnect Required"
                : "Not Connected"}
        </Badge>
      </CardHeader>

      <CardContent className="space-y-5 pt-5">
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading payment status...
          </div>
        ) : !paymentsEnabled || !schemaReady ? (
          <div className="rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
            <p className="font-medium text-foreground">
              Online payments are not active on this environment yet.
            </p>
            <p className="mt-1 text-xs">
              Razorpay Partner OAuth and paid checkout will unlock automatically
              once payment database migrations and partner credentials are
              enabled. Free bookings continue operating normally.
            </p>
          </div>
        ) : (
          <>
            {isOwner && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/80 bg-muted/20 p-4">
                <div className="space-y-1 text-xs">
                  <p className="flex items-center gap-1.5 font-medium text-foreground">
                    <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                    Merchant Account:{" "}
                    <span className="font-mono">
                      {account?.razorpay_account_id ?? "Unlinked"}
                    </span>
                  </p>
                  {account?.last_error && (
                    <p className="text-destructive">{account.last_error}</p>
                  )}
                  {summary && summary.capturedByCurrency.length > 0 && (
                    <p className="text-muted-foreground">
                      Net captured:{" "}
                      {summary.capturedByCurrency
                        .map((c) => formatSubunits(c.amountSubunits, c.currency))
                        .join(" · ")}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  {(!isConnected || needsReconnect) &&
                    businessStatus === "active" && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={handleConnect}
                        disabled={actionLoading}
                      >
                        <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                        {needsReconnect
                          ? "Reconnect Razorpay"
                          : "Connect Razorpay"}
                      </Button>
                    )}
                  {isConnected && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleDisconnect}
                      disabled={actionLoading}
                    >
                      <Unlink className="mr-1.5 h-3.5 w-3.5" />
                      Disconnect
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => void loadPayments()}
                    disabled={actionLoading}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span className="sr-only">Refresh</span>
                  </Button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              {(["all", "paid", "pending", "failed"] as const).map((tab) => (
                <Button
                  key={tab}
                  type="button"
                  size="sm"
                  variant={statusFilter === tab ? "default" : "outline"}
                  onClick={() => setStatusFilter(tab)}
                >
                  {tab === "all"
                    ? `All (${summary?.totalOrders ?? 0})`
                    : tab === "paid"
                      ? `Paid (${summary?.capturedCount ?? 0})`
                      : tab === "pending"
                        ? `Pending (${summary?.pendingCount ?? 0})`
                        : `Failed / Attention (${summary?.failedCount ?? 0})`}
                </Button>
              ))}
            </div>

            {orders.length === 0 ? (
              <EmptyState
                icon={CreditCard}
                title="No payment records"
                description="Payment orders and refund history for online bookings will appear here."
              />
            ) : (
              <div className="overflow-x-auto rounded-md border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Order</TableHead>
                      <TableHead>Amount</TableHead>
                      <TableHead>Payment</TableHead>
                      <TableHead>Refund</TableHead>
                      {isOwner && <TableHead className="text-right">Action</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {orders.map((order) => {
                      const payBadge = getPaymentOrderStatusBadge(order.status);
                      const refBadge = getPaymentRefundStatusBadge(
                        order.refund_status,
                      );
                      const canRefund =
                        isOwner &&
                        (order.status === "captured" ||
                          order.status === "amount_mismatch" ||
                          order.status === "late_payment_refund_required") &&
                        order.refund_status !== "refund_processed";
                      return (
                        <TableRow key={order.id}>
                          <TableCell className="font-mono text-xs">
                            {order.provider_order_id ?? order.id.slice(0, 8)}
                          </TableCell>
                          <TableCell className="text-sm tabular-nums">
                            {formatSubunits(
                              order.captured_amount_subunits ??
                                order.expected_amount_subunits,
                              order.captured_currency ?? order.currency,
                            )}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className={payBadge.className}>
                              {payBadge.label}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className={refBadge.className}>
                              {refBadge.label}
                            </Badge>
                          </TableCell>
                          {isOwner && (
                            <TableCell className="text-right">
                              {canRefund ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => setRefundTarget(order)}
                                >
                                  <RotateCcw className="mr-1 h-3 w-3" />
                                  Refund
                                </Button>
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  —
                                </span>
                              )}
                            </TableCell>
                          )}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </>
        )}
      </CardContent>

      <Dialog
        open={Boolean(refundTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setRefundTarget(null);
            setRefundReason("");
            setRefundAmountMajor("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Issue Merchant Refund</DialogTitle>
            <DialogDescription>
              Submit a full or partial refund through Razorpay for order{" "}
              <span className="font-mono text-xs">
                {refundTarget?.provider_order_id ?? refundTarget?.id}
              </span>
              .
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="refund-amount">
                Amount in {refundTarget?.currency ?? "INR"} (leave blank for full
                remaining balance)
              </Label>
              <Input
                id="refund-amount"
                type="number"
                step="0.01"
                min="1"
                value={refundAmountMajor}
                onChange={(e) => setRefundAmountMajor(e.target.value)}
                placeholder="Full remaining captured balance"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="refund-reason">Reason</Label>
              <Input
                id="refund-reason"
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="Customer cancellation or service adjustment"
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setRefundTarget(null)}
              disabled={actionLoading}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleIssueRefund}
              disabled={actionLoading || refundReason.trim().length < 3}
            >
              {actionLoading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Submitting...
                </>
              ) : (
                "Confirm Refund"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
