"use client";

import { useEffect, useState } from "react";
import {
  IndianRupee,
  Repeat,
  TrendingUp,
  UserPlus,
  Wrench,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { formatInrSubunits } from "@/lib/subscriptions/formatters";
import type { BusinessEnhancedAnalytics } from "@/lib/subscriptions/types";

interface EnhancedAnalyticsSectionProps {
  analytics: BusinessEnhancedAnalytics;
  isOwner?: boolean;
}

export function EnhancedAnalyticsSection({
  analytics,
  isOwner = true,
}: EnhancedAnalyticsSectionProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    Promise.resolve().then(() => setMounted(true));
  }, []);

  const rev = isOwner ? analytics.revenue : null;
  const showFinancials = Boolean(isOwner && rev);
  const hasTrends = analytics.monthlyTrends.some((m) => m.total > 0);
  const revenueChartData = rev
    ? rev.monthlyRevenueTrends.map((m) => ({
        label: m.label,
        Booked: Number((m.bookedSubunits / 100).toFixed(2)),
        Collected: Number((m.collectedSubunits / 100).toFixed(2)),
        Refunded: Number((m.refundedSubunits / 100).toFixed(2)),
      }))
    : [];

  return (
    <div className="space-y-6">
      {/* Customer Insights & Strictly Separated Revenue Row */}
      <div
        className={`grid gap-4 ${
          showFinancials ? "sm:grid-cols-2 lg:grid-cols-3" : ""
        }`}
      >
        <Card className="border-border bg-card">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardDescription className="text-xs font-medium">
              Customer Insights
            </CardDescription>
            <UserPlus className="h-4 w-4 text-primary" aria-hidden="true" />
          </CardHeader>
          <CardContent>
            <div className="flex items-baseline gap-4">
              <div>
                <p className="text-2xl font-semibold tabular-nums text-foreground">
                  {analytics.newCustomers}
                </p>
                <p className="text-[11px] text-muted-foreground">Single-visit</p>
              </div>
              <div className="border-l border-border pl-4">
                <p className="flex items-center gap-1 text-2xl font-semibold tabular-nums text-primary">
                  <Repeat className="h-4 w-4" aria-hidden="true" />
                  {analytics.repeatCustomers}
                </p>
                <p className="text-[11px] text-muted-foreground">Repeat customers</p>
              </div>
            </div>
          </CardContent>
        </Card>

        {rev && (
          <>
            <Card className="border-border bg-card">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardDescription className="text-xs font-medium">
                  Booked Appointment Value
                </CardDescription>
                <TrendingUp className="h-4 w-4 text-primary" aria-hidden="true" />
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-semibold tabular-nums text-foreground">
                  {formatInrSubunits(rev.bookedRevenueSubunits, rev.currency)}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Service price total on non-cancelled bookings (includes Pay at Venue)
                </p>
              </CardContent>
            </Card>

            <Card className="border-border bg-card">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardDescription className="text-xs font-medium">
                  Verified Collected vs. Refunded
                </CardDescription>
                <IndianRupee className="h-4 w-4 text-primary" aria-hidden="true" />
              </CardHeader>
              <CardContent>
                <div className="flex items-baseline justify-between gap-2">
                  <div>
                    <p className="text-xl font-semibold tabular-nums text-foreground">
                      {formatInrSubunits(rev.collectedRevenueSubunits, rev.currency)}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Collected ({rev.successfulPaymentsCount})
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-base font-semibold tabular-nums text-destructive">
                      {formatInrSubunits(rev.refundedRevenueSubunits, rev.currency)}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Refunded ({rev.refundedPaymentsCount})
                    </p>
                  </div>
                </div>
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  Uncollected / Pay-at-Venue:{" "}
                  <span className="font-medium text-foreground tabular-nums">
                    {formatInrSubunits(rev.outstandingRevenueSubunits, rev.currency)}
                  </span>
                </p>
              </CardContent>
            </Card>
          </>
        )}
      </div>

      {/* Charts & Service Popularity */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="border-border bg-card lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-lg font-semibold">
                {showFinancials
                  ? "6-Month Booking & Revenue Trends"
                  : "6-Month Appointment Volume Trends"}
              </CardTitle>
              <CardDescription>
                {showFinancials
                  ? "Compares monthly appointment volume alongside booked vs. verified collected revenue."
                  : "Monthly completed and cancelled appointment volume across recent months."}
              </CardDescription>
            </div>
            {rev && (
              <Badge variant="outline" className="text-[11px]">
                {rev.currency}
              </Badge>
            )}
          </CardHeader>
          <CardContent className="space-y-6">
            {!hasTrends ? (
              <EmptyState
                icon={TrendingUp}
                title="No multi-month trend data yet"
                description={
                  showFinancials
                    ? "Completed bookings and verified payment captures will chart here over time."
                    : "Completed and cancelled appointments will chart here over time."
                }
              />
            ) : !mounted ? (
              <div className="h-56 w-full animate-pulse rounded-lg bg-muted/50" />
            ) : (
              <div className={`grid gap-6 ${showFinancials ? "md:grid-cols-2" : ""}`}>
                <div className="h-56 w-full">
                  <p className="mb-2 text-xs font-medium text-muted-foreground">
                    Appointment Volume
                  </p>
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <BarChart
                      data={analytics.monthlyTrends}
                      margin={{ top: 4, right: 4, left: -20, bottom: 0 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke="var(--border)"
                      />
                      <XAxis
                        dataKey="label"
                        tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "var(--card)",
                          borderColor: "var(--border)",
                          borderRadius: "0.5rem",
                          fontSize: "12px",
                          color: "var(--foreground)",
                        }}
                      />
                      <Bar
                        dataKey="completed"
                        name="Completed"
                        fill="var(--chart-1)"
                        radius={[3, 3, 0, 0]}
                      />
                      <Bar
                        dataKey="cancelled"
                        name="Cancelled"
                        fill="var(--chart-4)"
                        radius={[3, 3, 0, 0]}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                {showFinancials && (
                  <div className="h-56 w-full">
                    <p className="mb-2 text-xs font-medium text-muted-foreground">
                      Booked vs. Collected Revenue
                    </p>
                    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                      <LineChart
                        data={revenueChartData}
                        margin={{ top: 4, right: 4, left: -10, bottom: 0 }}
                      >
                        <CartesianGrid
                          strokeDasharray="3 3"
                          vertical={false}
                          stroke="var(--border)"
                        />
                        <XAxis
                          dataKey="label"
                          tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: "var(--card)",
                            borderColor: "var(--border)",
                            borderRadius: "0.5rem",
                            fontSize: "12px",
                            color: "var(--foreground)",
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: "11px" }} />
                        <Line
                          type="monotone"
                          dataKey="Booked"
                          stroke="var(--chart-2)"
                          strokeWidth={2}
                        />
                        <Line
                          type="monotone"
                          dataKey="Collected"
                          stroke="var(--chart-1)"
                          strokeWidth={2}
                        />
                        <Line
                          type="monotone"
                          dataKey="Refunded"
                          stroke="var(--destructive)"
                          strokeWidth={2}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg font-semibold">
              <Wrench className="h-4 w-4 text-primary" />
              Service Popularity
            </CardTitle>
            <CardDescription>
              Top booked services from real appointment history.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {analytics.servicePopularity.length === 0 ? (
              <EmptyState
                icon={Wrench}
                title="No bookings recorded yet"
                description="Your most requested services will rank here as bookings arrive."
              />
            ) : (
              <ul className="space-y-3">
                {analytics.servicePopularity.map((svc) => (
                  <li
                    key={svc.serviceName}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-muted/20 px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        {svc.serviceName}
                      </p>
                      <p className="text-muted-foreground">
                        {svc.bookings} booked · {svc.completed} completed
                      </p>
                    </div>
                    {showFinancials && typeof svc.bookedAmountSubunits === "number" && (
                      <span className="shrink-0 font-semibold tabular-nums text-foreground">
                        {formatInrSubunits(
                          svc.bookedAmountSubunits,
                          svc.currency ?? rev?.currency ?? "INR",
                        )}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
