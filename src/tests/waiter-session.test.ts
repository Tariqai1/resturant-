import { describe, expect, it } from "vitest";
import {
  clearWaiterSessionCookie,
  isWaiterSessionToken,
  serializeWaiterSessionCookie,
  WAITER_SESSION_COOKIE,
  WAITER_SESSION_MAX_AGE_SECONDS,
} from "@/lib/ai/waiter-session";

describe("waiter session cookie", () => {
  it("accepts only opaque hexadecimal session tokens", () => {
    expect(isWaiterSessionToken("0123456789abcdef0123456789abcdef")).toBe(true);
    expect(isWaiterSessionToken("short")).toBe(false);
    expect(isWaiterSessionToken("0123456789abcdef0123456789abcdeg")).toBe(false);
    expect(isWaiterSessionToken(null)).toBe(false);
  });

  it("serializes a strict HttpOnly cookie and enables Secure in production", () => {
    const cookie = serializeWaiterSessionCookie("a".repeat(32), true);

    expect(cookie).toContain(`${WAITER_SESSION_COOKIE}=${"a".repeat(32)}`);
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain(`Max-Age=${WAITER_SESSION_MAX_AGE_SECONDS}`);
    expect(cookie).toContain("Secure");
  });

  it("does not add Secure to a local development cookie and clears it consistently", () => {
    expect(serializeWaiterSessionCookie("b".repeat(32), false)).not.toContain("Secure");

    const cleared = clearWaiterSessionCookie(false);
    expect(cleared).toContain(`${WAITER_SESSION_COOKIE}=`);
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("HttpOnly");
  });

  it("rejects malformed tokens before they can become cookie values", () => {
    expect(() => serializeWaiterSessionCookie("bad; Path=/", false)).toThrow("Invalid table session token");
  });
});