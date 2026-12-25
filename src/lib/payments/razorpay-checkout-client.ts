"use client";

export const RAZORPAY_CHECKOUT_SCRIPT_SRC =
  "https://checkout.razorpay.com/v1/checkout.js";

export interface RazorpayPaymentSuccessResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

export interface RazorpayPaymentFailedPayload {
  error?: {
    code?: string;
    description?: string;
    source?: string;
    step?: string;
    reason?: string;
  };
}

export interface RazorpayCheckoutOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  notes?: Record<string, string>;
  theme?: {
    color?: string;
  };
  modal?: {
    ondismiss?: () => void;
    escape?: boolean;
    confirm_close?: boolean;
  };
  handler: (response: RazorpayPaymentSuccessResponse) => void | Promise<void>;
}

export interface RazorpayCheckoutInstance {
  open: () => void;
  close?: () => void;
  on?: (
    event: "payment.failed",
    handler: (payload: RazorpayPaymentFailedPayload) => void,
  ) => void;
}

export type RazorpayConstructor = new (
  options: RazorpayCheckoutOptions,
) => RazorpayCheckoutInstance;

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

export interface OnlinePaymentAvailabilityConfig {
  enabled: boolean;
  supportedCurrencies: string[];
}

export function isOnlinePaymentEligibleForService(
  config: OnlinePaymentAvailabilityConfig | undefined,
  service: { price: number; currency: string } | null | undefined,
): boolean {
  if (!config?.enabled || !service) {
    return false;
  }
  const numericPrice = Number(service.price);
  if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
    return false;
  }
  const normalizedCurrency = service.currency.trim().toUpperCase();
  return config.supportedCurrencies
    .map((c) => c.trim().toUpperCase())
    .includes(normalizedCurrency);
}

export function isPaymentHoldReusable(
  hold:
    | {
        providerOrderId: string | null;
        publicToken: string | null;
        paymentExpiresAt: string | null;
      }
    | null
    | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!hold?.providerOrderId || !hold.publicToken) {
    return false;
  }
  if (!hold.paymentExpiresAt) {
    return true;
  }
  const expiresMs = new Date(hold.paymentExpiresAt).getTime();
  return Number.isFinite(expiresMs) && expiresMs > nowMs + 15_000;
}

export function getCheckoutHoldRemainingMs(
  paymentExpiresAt: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!paymentExpiresAt) return null;
  const expiresMs = new Date(paymentExpiresAt).getTime();
  if (!Number.isFinite(expiresMs)) return null;
  return Math.max(0, expiresMs - nowMs);
}

export function formatHoldCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function buildCheckoutDraftStorageKey(businessId: string): string {
  return `slotwise:checkout-hold:${businessId}`;
}

let pendingScriptLoad: Promise<RazorpayConstructor> | null = null;

export function loadRazorpayCheckoutScript(
  scriptSrc: string = RAZORPAY_CHECKOUT_SCRIPT_SRC,
): Promise<RazorpayConstructor> {
  if (typeof window === "undefined") {
    return Promise.reject(
      new Error("Razorpay Checkout can only be initialized in a browser."),
    );
  }

  if (typeof window.Razorpay === "function") {
    return Promise.resolve(window.Razorpay);
  }

  if (pendingScriptLoad) {
    return pendingScriptLoad;
  }

  pendingScriptLoad = new Promise<RazorpayConstructor>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${scriptSrc}"]`,
    );

    const handleLoaded = () => {
      pendingScriptLoad = null;
      if (typeof window.Razorpay === "function") {
        resolve(window.Razorpay);
      } else {
        reject(
          new Error(
            "Razorpay Checkout loaded unexpectedly without initializing window.Razorpay.",
          ),
        );
      }
    };

    const handleError = () => {
      pendingScriptLoad = null;
      if (existing?.parentNode) {
        existing.parentNode.removeChild(existing);
      }
      reject(
        new Error(
          "Unable to load Razorpay Checkout. Check your network connection and try again.",
        ),
      );
    };

    if (existing) {
      existing.addEventListener("load", handleLoaded, { once: true });
      existing.addEventListener("error", handleError, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = scriptSrc;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.addEventListener("load", handleLoaded, { once: true });
    script.addEventListener("error", () => {
      pendingScriptLoad = null;
      script.remove();
      reject(
        new Error(
          "Unable to load Razorpay Checkout. Check your network connection and try again.",
        ),
      );
    });
    document.body.appendChild(script);
  });

  return pendingScriptLoad;
}
