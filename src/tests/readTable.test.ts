import { afterEach, expect, it, vi } from "vitest";
import { readTable } from "@/lib/readTable";
afterEach(() => { vi.unstubAllGlobals(); });
it("recovers a reset table read once", async () => {
  const get = vi.fn().mockRejectedValueOnce(new TypeError("reset")).mockResolvedValue(Response.json({items:[]}));
  vi.stubGlobal("fetch",get);
  expect(await readTable("/api/public/table/test")).toEqual({items:[]});
  expect(get).toHaveBeenCalledTimes(2);
});
it("shows invalid table errors without replay", async () => {
  const get = vi.fn().mockResolvedValue(Response.json({message:"Invalid table"},{status:404}));
  vi.stubGlobal("fetch",get);
  await expect(readTable("/api/public/table/test")).rejects.toThrow("Invalid table");
  expect(get).toHaveBeenCalledTimes(1);
});
