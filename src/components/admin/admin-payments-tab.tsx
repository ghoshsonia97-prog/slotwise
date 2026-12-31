"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CreditCard, Loader2, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  getPaymentOrderStatusBadge,
  getPaymentRefundStatusBadge,
} from "@/lib/constants/business";
import { fetchJsonSafe } from "@/lib/http/client-fetch";

interface AdminPaymentAccount {
  id: string;
  business_id: string;
  connection_status: string;
  razorpay_account_id: string | null;
  is_live_mode: boolean;
  last_error: string | null;
  updated_at: string;
}

interface AdminAttentionOrder {
  id: string;
  business_id: string;
  provider_order_id: string | null;
  expected_amount_subunits: number;
  captured_amount_subunits: number | null;
  currency: string;
  status: string;
  refund_status: string;
  failure_reason: string | null;
  created_at: string;
}

interface AdminRefundAttempt {
  id: string;
  business_id: string;
  payment_order_id: string;
  attempt_number: number;
  provider_refund_id: string | null;
  intended_amount_subunits: number;
  currency: string;
  status: string;
  reason: string | null;
  requested_at: string;
}

interface AdminWebhookEvent {
  id: string;
  event_id: string;
  event_type: string;
  razorpay_account_id: string | null;
  processing_status: string;
  attempt_count: number;
  error_message: string | null;
  received_at: string;
}

interface AdminPaymentsPayload {
  paymentsEnabled: boolean;
  schemaReady: boolean;
  accounts: AdminPaymentAccount[];
  attentionOrders: AdminAttentionOrder[];
  refundAttempts: AdminRefundAttempt[];
  webhookEvents: AdminWebhookEvent[];
}

export function AdminPaymentsTab() {
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [paymentsEnabled, setPaymentsEnabled] = useState(false);
  const [schemaReady, setSchemaReady] = useState(false);
  const [accounts, setAccounts] = useState<AdminPaymentAccount[]>([]);
  const [attentionOrders, setAttentionOrders] = useState<AdminAttentionOrder[]>([]);
  const [refundAttempts, setRefundAttempts] = useState<AdminRefundAttempt[]>([]);
  const [webhookEvents, setWebhookEvents] = useState<AdminWebhookEvent[]>([]);

  const isMountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++requestSeqRef.current;

    setLoading(true);
    setErrorMsg(null);

    const result = await fetchJsonSafe<AdminPaymentsPayload>(
      "/api/v1/admin/payments",
      {
        signal: controller.signal,
        fallbackError:
          "Unable to load payment governance telemetry right now. Please retry.",
      },
    );

    if (!isMountedRef.current || reqId !== requestSeqRef.current) {
      return;
    }

    if (!result.ok) {
      if (result.aborted) {
        return;
      }
      setErrorMsg(result.message);
      setLoading(false);
      return;
    }

    setPaymentsEnabled(Boolean(result.data.paymentsEnabled));
    setSchemaReady(Boolean(result.data.schemaReady));
    setAccounts(result.data.accounts ?? []);
    setAttentionOrders(result.data.attentionOrders ?? []);
    setRefundAttempts(result.data.refundAttempts ?? []);
    setWebhookEvents(result.data.webhookEvents ?? []);
    setErrorMsg(null);
    setLoading(false);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    queueMicrotask(() => {
      if (isMountedRef.current) {
        void load();
      }
    });
    return () => {
      isMountedRef.current = false;
      abortRef.current?.abort();
    };
  }, [load]);

  return (
    <Card className="border-border bg-card">
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <div>
          <CardTitle className="text-lg font-semibold">
            Payment &amp; Merchant Connections
          </CardTitle>
          <CardDescription>
            Monitor merchant Razorpay Partner connection status, payment
            anomalies, and refund reconciliation without accessing merchant
            credentials.
          </CardDescription>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void load()}
          disabled={loading}
        >
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
          Refresh
        </Button>
      </CardHeader>
      <CardContent className="space-y-6">
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading payment governance telemetry...
          </div>
        ) : errorMsg ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void load()}
            >
              Retry
            </Button>
          </div>
        ) : !paymentsEnabled || !schemaReady ? (
          <EmptyState
            icon={CreditCard}
            title="Razorpay Partner payments inactive"
            description="Merchant connection and reconciliation logs will appear once payment migrations (12A/12B) and Partner credentials are activated."
          />
        ) : (
          <>
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-foreground">
                Merchant Connections ({accounts.length})
              </h3>
              {accounts.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No merchant Razorpay accounts connected yet.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-md border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Business ID</TableHead>
                        <TableHead>Razorpay Account</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Mode</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {accounts.map((acc) => (
                        <TableRow key={acc.id}>
                          <TableCell className="font-mono text-xs">
                            {acc.business_id.slice(0, 8)}
                          </TableCell>
                          <TableCell className="font-mono text-xs">
                            {acc.razorpay_account_id ?? "—"}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline">{acc.connection_status}</Badge>
                          </TableCell>
                          <TableCell className="text-xs">
                            {acc.is_live_mode ? "Live" : "Test"}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-foreground">
                Orders Requiring Attention ({attentionOrders.length})
              </h3>
              {attentionOrders.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No failed orders, amount mismatches, or pending refunds.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-md border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Order</TableHead>
                        <TableHead>Payment</TableHead>
                        <TableHead>Refund</TableHead>
                        <TableHead>Reason</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {attentionOrders.map((o) => {
                        const pBadge = getPaymentOrderStatusBadge(o.status);
                        const rBadge = getPaymentRefundStatusBadge(o.refund_status);
                        return (
                          <TableRow key={o.id}>
                            <TableCell className="font-mono text-xs">
                              {o.provider_order_id ?? o.id.slice(0, 8)}
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className={pBadge.className}>
                                {pBadge.label}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className={rBadge.className}>
                                {rBadge.label}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {o.failure_reason ?? "—"}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-foreground">
                Recent Refund Attempts ({refundAttempts.length})
              </h3>
              {refundAttempts.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No refund attempts recorded yet.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-md border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Refund</TableHead>
                        <TableHead>Attempt</TableHead>
                        <TableHead>Amount</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {refundAttempts.map((r) => {
                        const rBadge = getPaymentRefundStatusBadge(r.status);
                        return (
                          <TableRow key={r.id}>
                            <TableCell className="font-mono text-xs">
                              {r.provider_refund_id ?? r.payment_order_id.slice(0, 8)}
                            </TableCell>
                            <TableCell className="text-xs tabular-nums">
                              #{r.attempt_number}
                            </TableCell>
                            <TableCell className="text-xs tabular-nums">
                              {(r.intended_amount_subunits / 100).toFixed(2)} {r.currency}
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className={rBadge.className}>
                                {rBadge.label}
                              </Badge>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-foreground">
                Webhook Events ({webhookEvents.length})
              </h3>
              {webhookEvents.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No webhook deliveries logged yet.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-md border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Event ID</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Attempts</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {webhookEvents.map((ev) => (
                        <TableRow key={ev.id}>
                          <TableCell className="font-mono text-xs">
                            {ev.event_id}
                          </TableCell>
                          <TableCell className="font-mono text-xs">
                            {ev.event_type}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline">{ev.processing_status}</Badge>
                          </TableCell>
                          <TableCell className="text-xs tabular-nums">
                            {ev.attempt_count}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
