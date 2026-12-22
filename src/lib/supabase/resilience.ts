import { NextResponse } from "next/server";

export function authUnavailable(error?: { name?: string; status?: number } | null) {
  return error?.name === "AuthRetryableFetchError" || error?.status === 429 ||
    (error?.status ?? 0) >= 500;
}

export function unavailable() {
  return NextResponse.json({message:"Service temporarily unavailable. Please retry."},
    {status:503,headers:{"Retry-After":"3","Cache-Control":"no-store"}});
}

// Only retry idempotent reads. Never replay an RPC, token refresh or payment.
export const readFetch: typeof fetch = async (input, init) => {
  const req = input instanceof Request ? input : undefined;
  const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
  const path = new URL(req?.url ?? String(input)).pathname;
  if (method !== "GET" || !(path === "/auth/v1/user" || /^\/rest\/v1\/\w+$/.test(path))) {
    return fetch(input, init);
  }
  const parent = init?.signal ?? req?.signal;
  for (let attempt = 0; ; attempt++) {
    const deadline = AbortSignal.timeout(4000);
    const signal = parent ? AbortSignal.any([parent,deadline]) : deadline;
    try {
      const response = await fetch(input, {...init,signal});
      if (attempt || ![502,503,504].includes(response.status) || response.headers.has("Retry-After")) return response;
      await response.body?.cancel();
    } catch (error) {
      if (attempt || parent?.aborted || !(deadline.aborted || error instanceof TypeError)) throw error;
    }
    await new Promise(resolve=>setTimeout(resolve,100+Math.random()*150));
    parent?.throwIfAborted();
  }
};
