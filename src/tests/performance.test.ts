import { expect, it, vi } from "vitest";
import { catalog, invalidateCatalog } from "../lib/catalog";
import { menuImage } from "../lib/menuImage";

it("coalesces catalog reads within one restaurant and expires entries", async () => {
  vi.useFakeTimers();
  try {
    const load = vi.fn(async (): Promise<[{error:null},{error:null}]> => [{error:null},{error:null}]);
    await Promise.all([catalog("a",load), catalog("a",load), catalog("b",load)]);
    expect(load).toHaveBeenCalledTimes(2);
    invalidateCatalog("a");
    await catalog("a",load);
    vi.advanceTimersByTime(5001);
    await catalog("b",load);
    expect(load).toHaveBeenCalledTimes(4);
  } finally {vi.useRealTimers();}
});

it("discards failed reads",async()=>{
  const load = vi.fn(async (): Promise<[{error:string},{error:null}]> => [{error:"offline"},{error:null}]);
  await catalog("failed",load);
  await catalog("failed",load);
  expect(load).toHaveBeenCalledTimes(2);
});

it("limits image size while leaving signed URLs intact",()=>{
  expect(menuImage("https://res.cloudinary.com/shop/image/upload/v123/d.jpg")).toContain("w_480/");
  const signed="https://images.unsplash.com/d.jpg?s=x";
  expect(menuImage(signed)).toBe(signed);
  expect(menuImage("https://images.unsplash.com/d.jpg?w=240")).toContain("w=240");
});
