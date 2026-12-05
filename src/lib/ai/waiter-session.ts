export const WAITER_SESSION_COOKIE = "od_table_session";
export const WAITER_SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;

export function isWaiterSessionToken(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32,128}$/i.test(value);
}

export function serializeWaiterSessionCookie(token: string, secure: boolean): string {
  if (!isWaiterSessionToken(token)) {
    throw new Error("Invalid table session token");
  }

  const secureAttribute = secure ? "; Secure" : "";
  return `${WAITER_SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${WAITER_SESSION_MAX_AGE_SECONDS}${secureAttribute}`;
}

export function clearWaiterSessionCookie(secure: boolean): string {
  const secureAttribute = secure ? "; Secure" : "";
  return `${WAITER_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureAttribute}`;
}