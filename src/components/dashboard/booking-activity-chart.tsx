"use client";

import { useEffect, useState } from "react";
import { BarChart3 } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";

export interface ActivityDayPoint {
  date: string;
  label: string;
  active: number;
  completed: number;
  cancelled: number;
}

interface BookingActivityChartProps {
  data: ActivityDayPoint[];
  timezone: string;
}

export function BookingActivityChart({
  data,
  timezone,
}: BookingActivityChartProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    Promise.resolve().then(() => setMounted(true));
  }, []);

  const totalCount = data.reduce(
    (sum, d) => sum + d.active + d.completed + d.cancelled,
    0,
  );

  return (
    <Card className="border-border bg-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg font-semibold">
          <BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" />
          Booking Activity (Last 14 Days)
        </CardTitle>
        <CardDescription>
          Real appointment counts grouped by scheduled date in {timezone}.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {totalCount === 0 ? (
          <EmptyState
            icon={BarChart3}
            title="No booking activity in the last 14 days"
            description="As customers book appointments, daily scheduled, completed, and cancelled counts will chart here automatically."
          />
        ) : !mounted ? (
          <div className="h-60 w-full animate-pulse rounded-lg bg-muted/50" />
        ) : (
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <BarChart
                data={data}
                margin={{ top: 8, right: 8, left: -20, bottom: 0 }}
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
                  dataKey="active"
                  name="Scheduled"
                  stackId="a"
                  fill="var(--chart-1)"
                  radius={[0, 0, 0, 0]}
                />
                <Bar
                  dataKey="completed"
                  name="Completed"
                  stackId="a"
                  fill="var(--chart-3)"
                  radius={[4, 4, 0, 0]}
                />
                <Bar
                  dataKey="cancelled"
                  name="Cancelled"
                  stackId="a"
                  fill="var(--chart-4)"
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
