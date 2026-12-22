import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const databaseState = vi.hoisted(() => ({
  table: null as Record<string, unknown> | null,
  existingSession: null as Record<string, unknown> | null,
  createdSession: null as Record<string, unknown> | null,
  insertError: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tableName: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        is: () => builder,
        gt: () => builder,
        insert: () => builder,
        maybeSingle: async () => ({
          data: tableName === "restaurant_tables" ? databaseState.table : databaseState.existingSession,
          error: null,
        }),
        single: async () => ({
          data: databaseState.insertError ? null : databaseState.createdSession,
          error: databaseState.insertError,
        }),
      };
      return builder;
    },
  }),
}));

import { POST } from "@/app/api/public/table/[token]/session/route";

function makeRequest(token: string, cookie?: string) {
  const headers = cookie ? { cookie } : undefined;
  return new NextRequest(`http://localhost/api/public/table/${token}/session`, {
    method: "POST",
    headers,
  });
}

describe("POST /api/public/table/[token]/session", () => {
  beforeEach(() => {
    databaseState.table = {
      id: "table-1",
      qr_token_revoked_at: null,
      qr_token_expires_at: null,
    };
    databaseState.existingSession = null;
    databaseState.createdSession = {
      id: "session-1",
      session_token: "0123456789abcdef0123456789abcdef",
    };
    databaseState.insertError = null;
  });

  it("rejects an invalid or revoked QR and clears any waiter cookie", async () => {
    databaseState.table = { id: "table-1", qr_token_revoked_at: "2026-12-01T00:00:00.000Z" };

    const response = await POST(
      makeRequest("invalid", "od_table_session=0123456789abcdef0123456789abcdef"),
      { params: Promise.resolve({ token: "invalid" }) },
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("reuses only a live session matching this table and cookie", async () => {
    databaseState.existingSession = { id: "session-live", session_token: "0123456789abcdef0123456789abcdef" };

    const response = await POST(
      makeRequest("valid", "od_table_session=0123456789abcdef0123456789abcdef"),
      { params: Promise.resolve({ token: "valid" }) },
    );

    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ ok: true, sessionId: "session-live" });
    expect(typeof data.chatEnabled).toBe("boolean");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("creates a new database session and issues a strict HttpOnly cookie", async () => {
    const response = await POST(makeRequest("valid"), {
      params: Promise.resolve({ token: "valid" }),
    });

    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ ok: true, sessionId: "session-1" });
    expect(typeof data.chatEnabled).toBe("boolean");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
    expect(response.headers.get("set-cookie")).toContain("SameSite=Strict");
  });
});
