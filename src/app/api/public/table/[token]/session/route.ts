import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  clearWaiterSessionCookie,
  isWaiterSessionToken,
  serializeWaiterSessionCookie,
  WAITER_SESSION_COOKIE,
  WAITER_SESSION_MAX_AGE_SECONDS,
} from "@/lib/ai/waiter-session";

export const runtime = "nodejs";

type SessionRouteContext = { params: Promise<{ token: string }> };

function invalidQrResponse(request: NextRequest) {
  const response = NextResponse.json({ message: "Invalid or expired table QR code" }, { status: 404 });
  response.headers.append(
    "Set-Cookie",
    clearWaiterSessionCookie(request.nextUrl.protocol === "https:")
  );
  return response;
}

export async function POST(request: NextRequest, { params }: SessionRouteContext) {
  const { token } = await params;
  if (!token || token.length > 256) {
    return invalidQrResponse(request);
  }

  const admin = createAdminClient();
  const { data: table, error: tableError } = await admin
    .from("restaurant_tables")
    .select("id, qr_token_revoked_at, qr_token_expires_at")
    .eq("qr_token", token)
    .maybeSingle();

  if (
    tableError ||
    !table ||
    table.qr_token_revoked_at ||
    (table.qr_token_expires_at && new Date(table.qr_token_expires_at).getTime() <= Date.now())
  ) {
    return invalidQrResponse(request);
  }

  const cookieToken = request.cookies.get(WAITER_SESSION_COOKIE)?.value;
  if (isWaiterSessionToken(cookieToken)) {
    const { data: existingSession } = await admin
      .from("table_sessions")
      .select("id, session_token")
      .eq("table_id", table.id)
      .eq("session_token", cookieToken)
      .is("ended_at", null)
      .maybeSingle();

    if (existingSession) {
      const response = NextResponse.json({ ok: true, sessionId: existingSession.id, chatEnabled: Boolean(process.env.ANTHROPIC_API_KEY) });
      response.headers.set("Cache-Control", "no-store");
      return response;
    }
  }

  const expiresAt = new Date(Date.now() + WAITER_SESSION_MAX_AGE_SECONDS * 1000).toISOString();
  let sessionQuery = await admin
    .from("table_sessions")
    .insert({
      table_id: table.id,
      session_token: randomUUID().replaceAll("-", ""),
      expires_at: expiresAt,
    })
    .select("id, session_token")
    .single();

  if (sessionQuery.error && /expires_at|column/i.test(sessionQuery.error.message || "")) {
    sessionQuery = await admin
      .from("table_sessions")
      .insert({
        table_id: table.id,
        session_token: randomUUID().replaceAll("-", ""),
      })
      .select("id, session_token")
      .single();
  }

  const session = sessionQuery.data;
  const sessionError = sessionQuery.error;

  if (sessionError || !session) {
    console.error("Create waiter table session failed", { code: sessionError?.code });
    return NextResponse.json({ message: "Could not start table session" }, { status: 500 });
  }

  const response = NextResponse.json({ ok: true, sessionId: session.id, chatEnabled: Boolean(process.env.ANTHROPIC_API_KEY) });
  response.headers.set("Cache-Control", "no-store");
  response.headers.append(
    "Set-Cookie",
    serializeWaiterSessionCookie(session.session_token, request.nextUrl.protocol === "https:")
  );
  return response;
}