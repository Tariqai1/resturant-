import { it, expect, vi, afterEach } from "vitest";
import { readFetch, unavailable, authUnavailable } from "@/lib/supabase/resilience";
afterEach(()=>{vi.unstubAllGlobals()});
it("retries transient reads once",async()=>{
  const mock=vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue(new Response("ok"));
  vi.stubGlobal("fetch",mock);
  expect((await readFetch("https://example.test/auth/v1/user")).status).toBe(200);
  expect(mock).toHaveBeenCalledTimes(2);
});
it("does not retry payments or denied requests",async()=>{
  const mock=vi.fn().mockResolvedValueOnce(new Response(null,{status:503})).mockResolvedValue(new Response(null,{status:401}));
  vi.stubGlobal("fetch",mock);
  await readFetch("https://example.test/rest/v1/rpc/service_checkout",{method:"POST"});
  await readFetch("https://example.test/auth/v1/user");
  expect(mock).toHaveBeenCalledTimes(2);
});
it("distinguishes an auth outage from a rejected session",()=>{
  expect(authUnavailable({name:"AuthRetryableFetchError",status:0})).toBe(true);
  expect(authUnavailable({status:401})).toBe(false);
  expect(unavailable().status).toBe(503);
});
