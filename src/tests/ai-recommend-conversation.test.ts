import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/ai/recommend/route";

const verifiedMenuItems = [
  { id: "dish-1", name: "Butter Chicken", description: "Chicken in a tomato butter gravy", price: 380, is_veg: false, is_bestseller: true, is_available: true, ai_facts: { ingredients: "chicken, tomato, dairy", allergens: "milk", spiceLevel: "medium" } },
  { id: "dish-2", name: "Paneer Tikka", description: "Grilled paneer", price: 280, is_veg: true, is_bestseller: false, is_available: true },
  { id: "dish-3", name: "Mango Shake", description: "Mango and milk", price: 160, is_veg: true, is_bestseller: false, is_available: false },
  { id: "dish-4", name: "Mango Lassi", description: "Chilled mango yogurt drink", price: 140, is_veg: true, is_bestseller: false, is_available: true },
];

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const result = table === "restaurant_tables"
        ? { data: { restaurant_id: "resto-1" }, error: null }
        : table === "restaurants"
          ? { data: { id: "resto-1", name: "Shadab Resto", gstin: JSON.stringify({ aiRestaurantProfile: {}, aiDishFacts: { "dish-1": { ingredients: "chicken, tomato, dairy", allergens: "milk", spiceLevel: "medium" } } }) }, error: null }
          : table === "menu_items"
            ? { data: verifiedMenuItems, error: null }
            : { data: [], error: null };

      const builder = {
        select() { return this; },
        eq() { return this; },
        maybeSingle() { return Promise.resolve(result); },
        then(resolve: (value: typeof result) => unknown, reject?: (reason: unknown) => unknown) {
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return builder;
    },
  }),
}));

async function sendPrompt(prompt: string) {
  const request = new NextRequest("http://localhost/api/ai/recommend", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      restaurantName: "Shadab Resto",
      tableToken: "verified-test-token",
      menuItems: [
        { id: "dish-1", name: "Butter Chicken", price: 380, is_veg: false, is_bestseller: true },
        { id: "dish-2", name: "Paneer Tikka", price: 280, is_veg: true, is_bestseller: false },
        { id: "dish-3", name: "Mango Shake", price: 160, is_veg: true, is_available: false, is_bestseller: false },
      ],
      categories: [],
    }),
  });

  const response = await POST(request);
  return response.json();
}

describe("AI waiter conversation intents", () => {
  it("responds naturally to a short greeting without pushing dish cards", async () => {
    const result = await sendPrompt("hii");

    expect(result.ok).toBe(true);
    expect(result.message).toMatch(/welcome to Shadab Resto/i);
    expect(result.message).toMatch(/what are you in the mood for/i);
    expect(result.recommendedDishIds).toEqual([]);
    expect(result.followUpSuggestions).toContain("Vegetarian options");
  });

  it("acknowledges thanks without turning it into a recommendation", async () => {
    const result = await sendPrompt("shukriya");

    expect(result.message).toMatch(/swagat hai/i);
    expect(result.recommendedDishIds).toEqual([]);
  });

  it("explains how it can help in a conversational way", async () => {
    const result = await sendPrompt("help");

    expect(result.message).toMatch(/dietary preference, or budget/i);
    expect(result.recommendedDishIds).toEqual([]);
  });

  it.each(["give me your address", "restaurant kahan hai", "send me the location"]) (
    "does not invent an address for %s",
    async (prompt) => {
      const result = await sendPrompt(prompt);

      expect(result.message).toMatch(/verified address/i);
      expect(result.handoffRequested).toBe(true);
      expect(result.recommendedDishIds).toEqual([]);
      expect(result.handoffRequested).toBe(true);
    }
  );

  it.each(["restaurant ka name kya", "restorant ka name kya", "restaurant ka naam kya hai", "what is the restaurant name"]) (
    "answers restaurant-name question %s without dish recommendations",
    async (prompt) => {
      const result = await sendPrompt(prompt);

      expect(result.message).toMatch(/Shadab Resto/);
      expect(result.recommendedDishIds).toEqual([]);
    }
  );

  it.each([
    "what time do you close",
    "restaurant ka phone number do",
    "do you have wifi",
    "do you accept UPI",
    "I have a peanut allergy, is this safe",
    "is your food halal",
  ])("answers unsupported venue or safety question %s without dish cards", async (prompt) => {
    const result = await sendPrompt(prompt);

    expect(result.handoffRequested).toBe(true);
    expect(result.recommendedDishIds).toEqual([]);
    expect(result.pairingTip).toBeNull();
    expect(result.handoffRequested).toBe(true);
  });

  it.each([
    ["butter chicken ka price kya hai", /₹380/],
    ["what is the price of butter chicken?", /Butter Chicken is ₹380/],
    ["what ingredients are in butter chicken?", /chicken, tomato, dairy/],
    ["paneer tikka veg hai?", /veg hai/i],
    ["mango shake available hai kya", /abhi available nahi hai/i],
  ])("answers menu fact from data for %s", async (prompt, expected) => {
    const result = await sendPrompt(prompt);

    expect(result.message).toMatch(expected);
    expect(result.recommendedDishIds).toEqual([]);
    expect(result.pairingTip).toBeNull();
  });

  it("does not return dishes over a stated budget", async () => {
    const result = await sendPrompt("Show me dishes under ₹100");

    expect(result.message).toMatch(/couldn't find an available dish/i);
    expect(result.recommendedDishIds).toEqual([]);
  });

  it("returns actual available bestsellers for the common plural prompt", async () => {
    const result = await sendPrompt("Top bestsellers");

    expect(result.message).toMatch(/bestseller/i);
    expect(result.recommendedDishIds).toContain("dish-1");
    expect(result.recommendedDishIds).not.toContain("dish-3");
  });

  it("returns available drinks for the common plural beverage prompt", async () => {
    const result = await sendPrompt("Popular beverages");

    expect(result.message).toMatch(/drinks currently available/i);
    expect(result.recommendedDishIds).toEqual(["dish-4"]);
    expect(result.recommendedDishIds).not.toContain("dish-3");
  });

  it.each(["not spicy", "kam teekha", "mild please"]) (
    "acknowledges a mild-spice preference for %s",
    async (prompt) => {
      const result = await sendPrompt(prompt);

      expect(result.message).toMatch(/mild/i);
      expect(result.recommendedDishIds).toEqual([]);
    }
  );

  it.each(["something cheaper", "kuch sasta", "lower budget"]) (
    "asks for a budget when the guest wants cheaper food: %s",
    async (prompt) => {
      const result = await sendPrompt(prompt);

      expect(result.message).toMatch(/budget/i);
      expect(result.recommendedDishIds).toEqual([]);
    }
  );

  it("uses Devanagari Hindi when the guest writes in Hindi", async () => {
    const result = await sendPrompt("मुझे पता बताइए");

    expect(result.message).toMatch(/पता|जगह/);
    expect(result.handoffRequested).toBe(true);
    expect(result.recommendedDishIds).toEqual([]);
  });
});
