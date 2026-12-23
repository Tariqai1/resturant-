export function reportGstin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (value.startsWith("{")) {
    try {
      value = JSON.parse(value).gstin_number;
    } catch {
      return null;
    }
  }
  if (typeof value !== "string") return null;
  const gstin = value.trim().toUpperCase();
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/.test(gstin) ? gstin : null;
}
