import { describe, expect, it } from "vitest";
import { quickReply } from "@/lib/ai/guest-guide";
import type { MenuItem } from "@/components/table/TableTypes";

const menu = [
  {name:"Lassi",price:120,is_available:true,is_veg:true,is_bestseller:true},
  {name:"Chicken",price:150,is_available:true,is_veg:false,is_bestseller:true},
  {name:"Naan",price:200,is_available:true,is_veg:true},
  {name:"Sold out",price:60,is_available:false,is_veg:true},
] as MenuItem[];

describe("Dining assistant", () => {
  it.each(["Peanut allergy", "Mujhe allergy hai", "मुझे एलर्जी है", "My order is late", "galat order"])("offers staff help for %s", q => {
    const reply = quickReply(q, menu);
    expect(reply?.handoffRequested).toBe(true);
    expect(reply?.dishes).toBeUndefined();
    expect(reply?.text).not.toContain("😊");
  });
  it("checks availability, dietary preference and strict price ceiling", () => {
    expect(quickReply("Veg under ₹200",menu)?.dishes).toEqual([menu[0]]);
    expect(quickReply("Non-veg up to ₹150",menu)?.dishes).toEqual([menu[1]]);
    expect(quickReply("Veg under ₹60",menu)?.dishes).toBeUndefined();
  });
  it("respects preferences for surprise picks", () => {
    expect(quickReply("Surprise me",menu,{diet:"veg",maxBudget:150})?.dishes).toEqual([menu[0]]);
    expect(quickReply("Top bestsellers",menu,{spice:"mild"})?.dishes).toBeUndefined();
  });
  it("leaves complex questions for verified menu lookup", () => {
    expect(quickReply("Is Lassi available?", menu)).toBeUndefined();
  });
  it("responds in the guest's language", () => {
    expect(quickReply("नमस्ते",menu)?.text).toContain("आप");
    expect(quickReply("shukriya",menu)?.text).toContain("Aap");
  });
});
