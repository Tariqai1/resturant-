/**
 * Unified Formatting Utilities for Order Desk
 */

/**
 * Format any numeric value as Indian Rupee currency (e.g. ₹450, ₹1,250.00)
 */
export function formatCurrency(
  amount: number | string | null | undefined,
  options?: { showDecimals?: boolean; fallback?: string }
): string {
  const { showDecimals = false, fallback = "₹0" } = options || {};
  if (amount === null || amount === undefined || amount === "") return fallback;
  const num = typeof amount === "string" ? parseFloat(amount) : amount;
  if (isNaN(num)) return fallback;

  if (showDecimals) {
    return `₹${num.toLocaleString("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  return `₹${Math.round(num).toLocaleString("en-IN")}`;
}

/**
 * Format date string or Date object in Indian standard format
 */
export function formatDate(
  date: string | number | Date | null | undefined,
  options?: Intl.DateTimeFormatOptions
): string {
  if (!date) return "";
  const d = typeof date === "object" ? date : new Date(date);
  if (isNaN(d.getTime())) return "";

  const defaultOpts: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    year: "numeric",
  };

  return d.toLocaleDateString("en-IN", options || defaultOpts);
}

/**
 * Format time string or Date object in Indian standard 12-hour format
 */
export function formatTime(
  date: string | number | Date | null | undefined,
  options?: Intl.DateTimeFormatOptions
): string {
  if (!date) return "";
  const d = typeof date === "object" ? date : new Date(date);
  if (isNaN(d.getTime())) return "";

  const defaultOpts: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  };

  return d.toLocaleTimeString("en-IN", options || defaultOpts);
}

/**
 * Relative order date formatting: "Today 2:30 PM", "Yesterday 8:15 PM", or "23 Nov 2:30 PM"
 */
export function formatRelativeDate(dateStr: string | number | Date | null | undefined): string {
  if (!dateStr) return "";
  const d = typeof dateStr === "object" ? dateStr : new Date(dateStr);
  if (isNaN(d.getTime())) return "";

  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });

  if (diffDays === 0) return `Today ${time}`;
  if (diffDays === 1) return `Yesterday ${time}`;
  return `${d.toLocaleDateString("en-IN", { day: "numeric", month: "short" })} ${time}`;
}

/**
 * Extract 2-letter uppercase initials from full name (e.g. "Rahul Sharma" -> "RS")
 */
export function getInitials(name?: string | null): string {
  if (!name || typeof name !== "string") return "ST";
  return (
    name
      .trim()
      .split(/\s+/)
      .map((part) => part[0])
      .slice(0, 2)
      .join("")
      .toUpperCase() || "ST"
  );
}
