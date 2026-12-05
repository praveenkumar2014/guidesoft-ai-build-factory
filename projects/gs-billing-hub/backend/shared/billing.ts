export type GatewayType = "razorpay" | "paypal";
export type BillingCurrency = "INR" | "USD" | "EUR" | "GBP" | "SGD" | "AUD";
export type BillingInterval = "monthly" | "quarterly" | "yearly";

export type InvoiceStatus =
  | "draft"
  | "pending"
  | "authorized"
  | "paid"
  | "failed"
  | "refunded"
  | "void";

export type SubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "paused"
  | "canceled";

export interface TaxComponent {
  label: string;
  rateBps: number;
  amountCents: number;
}

export interface TaxAndRoutingResult {
  gateway: GatewayType;
  gatewayReason: string;
  currency: BillingCurrency;
  subtotalCents: number;
  taxRateBps: number;
  taxAmountCents: number;
  totalCents: number;
  taxType: string;
  breakdown: TaxComponent[];
}

const EU_COUNTRIES = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR",
  "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
  "PL", "PT", "RO", "SK", "SI", "ES", "SE"
]);

export function routePaymentGateway(params: {
  billingCountry: string;
  currency?: string;
  gatewayOverride?: GatewayType;
}): { gateway: GatewayType; reason: string; overridden: boolean } {
  const country = params.billingCountry.trim().toUpperCase();
  const currency = (params.currency ?? "").trim().toUpperCase();

  if (params.gatewayOverride) {
    return {
      gateway: params.gatewayOverride,
      reason: `Admin override to ${params.gatewayOverride.toUpperCase()} for ${country}`,
      overridden: true
    };
  }

  if (country === "IN" || currency === "INR") {
    return {
      gateway: "razorpay",
      reason: country === "IN"
        ? "Domestic India billing (IN) routed to Razorpay (UPI/Cards/NetBanking)"
        : "INR currency routed to Razorpay India settlement rail",
      overridden: false
    };
  }

  return {
    gateway: "paypal",
    reason: `International billing (${country}) routed to PayPal Commerce`,
    overridden: false
  };
}

export function resolveDefaultCurrency(billingCountry: string, requestedCurrency?: BillingCurrency): BillingCurrency {
  if (requestedCurrency) return requestedCurrency;
  const country = billingCountry.trim().toUpperCase();
  if (country === "IN") return "INR";
  if (country === "GB") return "GBP";
  if (country === "SG") return "SGD";
  if (country === "AU") return "AUD";
  if (EU_COUNTRIES.has(country)) return "EUR";
  return "USD";
}

export function calculateTaxAndRouting(params: {
  subtotalCents: number;
  billingCountry: string;
  billingState?: string;
  currency?: BillingCurrency;
  taxExempt?: boolean;
  gatewayOverride?: GatewayType;
  merchantState?: string;
}): TaxAndRoutingResult {
  const country = params.billingCountry.trim().toUpperCase();
  const state = (params.billingState ?? "").trim().toUpperCase();
  const merchantState = (params.merchantState ?? process.env.MERCHANT_HOME_STATE ?? "KA").trim().toUpperCase();
  const currency = resolveDefaultCurrency(country, params.currency);
  const routing = routePaymentGateway({
    billingCountry: country,
    currency,
    gatewayOverride: params.gatewayOverride
  });

  const subtotalCents = Math.max(0, Math.round(params.subtotalCents));

  if (params.taxExempt) {
    return {
      gateway: routing.gateway,
      gatewayReason: routing.reason,
      currency,
      subtotalCents,
      taxRateBps: 0,
      taxAmountCents: 0,
      totalCents: subtotalCents,
      taxType: "EXEMPT",
      breakdown: [{ label: "Tax Exempt (Certificate on file)", rateBps: 0, amountCents: 0 }]
    };
  }

  if (country === "IN") {
    const rateBps = 1800; // 18% GST
    const taxAmountCents = Math.round((subtotalCents * rateBps) / 10000);
    if (state && state === merchantState) {
      const cgst = Math.floor(taxAmountCents / 2);
      const sgst = taxAmountCents - cgst;
      return {
        gateway: routing.gateway,
        gatewayReason: routing.reason,
        currency,
        subtotalCents,
        taxRateBps: rateBps,
        taxAmountCents,
        totalCents: subtotalCents + taxAmountCents,
        taxType: "GST_INTRA",
        breakdown: [
          { label: `CGST (${merchantState} Intra-state 9%)`, rateBps: 900, amountCents: cgst },
          { label: `SGST (${merchantState} Intra-state 9%)`, rateBps: 900, amountCents: sgst }
        ]
      };
    }

    return {
      gateway: routing.gateway,
      gatewayReason: routing.reason,
      currency,
      subtotalCents,
      taxRateBps: rateBps,
      taxAmountCents,
      totalCents: subtotalCents + taxAmountCents,
      taxType: "GST_INTER",
      breakdown: [
        { label: `IGST (Inter-state 18%${state ? ` · ${state}` : ""})`, rateBps: 1800, amountCents: taxAmountCents }
      ]
    };
  }

  if (EU_COUNTRIES.has(country)) {
    const rateBps = 2000;
    const taxAmountCents = Math.round((subtotalCents * rateBps) / 10000);
    return {
      gateway: routing.gateway,
      gatewayReason: routing.reason,
      currency,
      subtotalCents,
      taxRateBps: rateBps,
      taxAmountCents,
      totalCents: subtotalCents + taxAmountCents,
      taxType: "EU_VAT",
      breakdown: [{ label: `EU VAT (${country} 20%)`, rateBps, amountCents: taxAmountCents }]
    };
  }

  if (country === "GB") {
    const rateBps = 2000;
    const taxAmountCents = Math.round((subtotalCents * rateBps) / 10000);
    return {
      gateway: routing.gateway,
      gatewayReason: routing.reason,
      currency,
      subtotalCents,
      taxRateBps: rateBps,
      taxAmountCents,
      totalCents: subtotalCents + taxAmountCents,
      taxType: "UK_VAT",
      breakdown: [{ label: "UK VAT (20%)", rateBps, amountCents: taxAmountCents }]
    };
  }

  if (country === "SG") {
    const rateBps = 900;
    const taxAmountCents = Math.round((subtotalCents * rateBps) / 10000);
    return {
      gateway: routing.gateway,
      gatewayReason: routing.reason,
      currency,
      subtotalCents,
      taxRateBps: rateBps,
      taxAmountCents,
      totalCents: subtotalCents + taxAmountCents,
      taxType: "SG_GST",
      breakdown: [{ label: "Singapore GST (9%)", rateBps, amountCents: taxAmountCents }]
    };
  }

  if (country === "AU") {
    const rateBps = 1000;
    const taxAmountCents = Math.round((subtotalCents * rateBps) / 10000);
    return {
      gateway: routing.gateway,
      gatewayReason: routing.reason,
      currency,
      subtotalCents,
      taxRateBps: rateBps,
      taxAmountCents,
      totalCents: subtotalCents + taxAmountCents,
      taxType: "AU_GST",
      breakdown: [{ label: "Australia GST (10%)", rateBps, amountCents: taxAmountCents }]
    };
  }

  return {
    gateway: routing.gateway,
    gatewayReason: routing.reason,
    currency,
    subtotalCents,
    taxRateBps: 0,
    taxAmountCents: 0,
    totalCents: subtotalCents,
    taxType: "EXPORT_ZERO_RATED",
    breakdown: [{ label: `Zero-rated SaaS Export (${country})`, rateBps: 0, amountCents: 0 }]
  };
}

export const INVOICE_TRANSITIONS: Record<InvoiceStatus, InvoiceStatus[]> = {
  draft: ["pending", "void"],
  pending: ["authorized", "paid", "failed", "void"],
  authorized: ["paid", "failed", "void"],
  paid: ["refunded"],
  failed: ["pending", "void"],
  refunded: [],
  void: []
};

export const SUBSCRIPTION_TRANSITIONS: Record<SubscriptionStatus, SubscriptionStatus[]> = {
  trialing: ["active", "past_due", "canceled"],
  active: ["past_due", "paused", "canceled"],
  past_due: ["active", "paused", "canceled"],
  paused: ["active", "canceled"],
  canceled: []
};

export function canTransitionInvoice(from: InvoiceStatus, to: InvoiceStatus): boolean {
  if (from === to) return false;
  return INVOICE_TRANSITIONS[from]?.includes(to) ?? false;
}

export function canTransitionSubscription(from: SubscriptionStatus, to: SubscriptionStatus): boolean {
  if (from === to) return false;
  return SUBSCRIPTION_TRANSITIONS[from]?.includes(to) ?? false;
}

export function computePeriodEnd(startIso: string, interval: BillingInterval, trialDays = 0): string {
  const dt = new Date(startIso);
  if (trialDays > 0) {
    dt.setUTCDate(dt.getUTCDate() + trialDays);
    return dt.toISOString();
  }
  if (interval === "monthly") {
    dt.setUTCMonth(dt.getUTCMonth() + 1);
  } else if (interval === "quarterly") {
    dt.setUTCMonth(dt.getUTCMonth() + 3);
  } else {
    dt.setUTCFullYear(dt.getUTCFullYear() + 1);
  }
  return dt.toISOString();
}
