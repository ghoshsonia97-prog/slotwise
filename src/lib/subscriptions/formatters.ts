/**
 * Client-safe subscription formatting helpers.
 *
 * Kept strictly free of server-only modules (such as `@/schemas/server-env`)
 * so client components can import formatting helpers without bundling server code.
 */
export function formatInrSubunits(
  amountSubunits: number,
  currency: string = "INR",
): string {
  const major = amountSubunits / 100;
  if (currency.toUpperCase() === "INR") {
    return `₹${major.toLocaleString("en-IN", {
      minimumFractionDigits: major % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    })}`;
  }
  return `${major.toFixed(2)} ${currency.toUpperCase()}`;
}
