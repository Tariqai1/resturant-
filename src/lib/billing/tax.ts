/**
 * Unified GST / Tax Calculation Engine for Order Desk
 * Standard Restaurant GST Slab: 5% (2.5% CGST + 2.5% SGST)
 */

export interface GstCalculationResult {
  subtotal: number;
  rate: number;
  cgstRate: number;
  sgstRate: number;
  cgst: number;
  sgst: number;
  taxAmount: number;
  grandTotal: number;
}

/**
 * Calculate CGST, SGST, Total Tax and Grand Total with consistent 2-decimal precision
 * @param subtotal - The taxable order amount after discounts
 * @param rate - Total GST rate (default 0.05 for 5%)
 */
export function calculateGst(subtotal: number, rate = 0.05): GstCalculationResult {
  const safeSubtotal = Math.max(0, Number(subtotal) || 0);
  const halfRate = rate / 2;

  // Exact 2-decimal rounding
  const cgst = Math.round(safeSubtotal * halfRate * 100) / 100;
  const sgst = Math.round(safeSubtotal * halfRate * 100) / 100;
  const taxAmount = Math.round((cgst + sgst) * 100) / 100;
  const grandTotal = Math.round((safeSubtotal + taxAmount) * 100) / 100;

  return {
    subtotal: safeSubtotal,
    rate,
    cgstRate: halfRate,
    sgstRate: halfRate,
    cgst,
    sgst,
    taxAmount,
    grandTotal,
  };
}
