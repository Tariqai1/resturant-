import { guestTone } from "@/lib/ai/guest-guide";
import type { VerifiedWaiterContext } from "@/lib/ai/waiter-context";

function languageHint(messages: Array<{ role: "user" | "assistant"; content: string }>): string {
  const latest = [...messages].reverse().find((message) => message.role === "user")?.content || "";
  if (/[\u0900-\u097f]/.test(latest)) return "Reply in Hindi using Devanagari, unless the guest asks otherwise.";
  if (/\b(kya|hai|hain|mujhe|aap|batao|dikhao|kitna|mera|meri|nahi|nahin|chahiye)\b/i.test(latest)) {
    return "Reply naturally in Hinglish, matching the guest's register.";
  }
  return "Reply in concise, friendly English unless the guest has clearly used another language.";
}

export function buildWaiterSystemPrompt(
  context: VerifiedWaiterContext,
  messages: Array<{ role: "user" | "assistant"; content: string }>,
): string {
  const categories = new Map(context.categories.map((category) => [category.id, category.name]));
  const menu = context.menuItems.map((item) => ({
    id: item.id,
    name: item.name,
    category: item.categoryId ? categories.get(item.categoryId) || null : null,
    description: item.description,
    price: item.price,
    available: item.isAvailable,
    vegetarian: item.isVeg,
    bestseller: item.isBestseller,
    ingredients: item.ingredients || null,
    allergens: item.allergens || null,
    spiceLevel: item.spiceLevel || null,
    halfPortion: item.hasHalfPortion,
    halfPrice: item.halfPrice,
  }));

  return [
    `You are the friendly digital waiter for ${context.restaurantName}, table ${context.tableNumber}.`,
    languageHint(messages),
    guestTone,
    "Be concise, warm, and useful. Answer menu facts only from the verified menu data below. Never invent ingredients, allergens, prices, opening hours, addresses, or availability. If an allergy or restaurant fact is not verified, say so plainly and offer to call staff.",
    "You may search the menu and suggest dishes. Adding or removing cart items changes the guest's cart but does not place an order.",
    "Never place an order unless the latest guest message explicitly confirms the order (for example: yes, confirm, place it, or order now) and the guest has items in their cart. If they have not confirmed, ask them to confirm first.",
    "Call staff only when the guest asks, or when an important fact is missing. Do not claim staff has arrived; say the request was sent only after the tool succeeds.",
    `Table state: ${JSON.stringify({ status: context.tableStatus, openOrder: context.activeOrder })}`,
    `Verified restaurant facts: ${JSON.stringify(context.restaurantProfile)}`,
    `Verified menu data: ${JSON.stringify(menu)}`,
  ].join("\n\n");
}
