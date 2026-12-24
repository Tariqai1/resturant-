import { afterEach, expect, it, vi } from "vitest";
import { readDashboard } from "@/lib/read-dashboard";

afterEach(() => {vi.unstubAllGlobals();vi.useRealTimers()});

it("bounds a stalled read and retries it once", async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockImplementationOnce((_url, init) =>
    new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("Timeout"))))
  ).mockResolvedValueOnce(new Response("ok"));
  vi.stubGlobal("fetch", request);
  const result = readDashboard("/api/menu");
  await vi.advanceTimersByTimeAsync(10000);
  expect((await result).ok).toBe(true);
  expect(request).toHaveBeenCalledTimes(2);
});

it("never retries access denials", async () => {
  const request = vi.fn().mockResolvedValue(new Response(null,{status:403}));
  vi.stubGlobal("fetch",request);
  expect((await readDashboard("/api/dashboard")).status).toBe(403);
  expect(request).toHaveBeenCalledTimes(1);
});

it("returns the second failure without an endless retry loop", async () => {
  const request = vi.fn().mockResolvedValue(new Response(null,{status:503}));
  vi.stubGlobal("fetch",request);
  expect((await readDashboard("/api/menu")).status).toBe(503);
  expect(request).toHaveBeenCalledTimes(2);
});

it("also times out when the body stalls after HTTP 200", async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockImplementationOnce((_url, init) =>
    new Response(new ReadableStream({
      start(stream) {
        init.signal.addEventListener("abort", () => stream.error(new Error("Timeout")));
      }
    }))
  ).mockResolvedValueOnce(Response.json({ recovered: true }));
  vi.stubGlobal("fetch", request);
  const result = readDashboard("/api/dashboard");
  await vi.advanceTimersByTimeAsync(10000);
  expect(await (await result).json()).toEqual({ recovered: true });
  expect(request).toHaveBeenCalledTimes(2);
});
