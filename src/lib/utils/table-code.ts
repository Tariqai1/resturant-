import { hash } from "fast-sha256";

/**
 * Computes a deterministic, human-friendly 4-digit code (1000 - 9999)
 * from a table's QR token. Because it is deterministic, it stays 100% constant
 * as long as the QR token does not change, meaning restaurant standees never expire daily.
 */
export function getTableAccessCode(qrToken: string): string {
  if (!qrToken) return "0000";
  const bytes = hash(new TextEncoder().encode(qrToken));
  const prefix = (bytes[0] << 16) | (bytes[1] << 8) | bytes[2];
  const num = (prefix % 9000) + 1000;
  return num.toString();
}
