import { randomUUID } from "node:crypto";
import type { Tool } from "@anthropic-ai/sdk/resources/messages";
import type { VerifiedWaiterContext } from "@/lib/ai/waiter-context";
import { getDishHalfPortion } from "@/lib/platform/state";

export const WAITER_TOOLS: Tool[] = [
  { name: "search_menu", description: "Find currently available verified dishes by name, category, dietary preference, or budget.", input_schema: { type: "object", properties: { query: { type: "string", maxLength: 120 }, category: { type: "string", maxLength: 80 }, vegetarian: { type: "boolean" }, maxPrice: { type: "number", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 8 } }, required: [] } },
  { name: "add_to_cart", description: "Add an available dish to the guest's cart. This does not place an order.", input_schema: { type: "object", properties: { itemId: { type: "string", minLength: 1 }, quantity: { type: "integer", minimum: 1, maximum: 10 }, portion: { type: "string", enum: ["full", "half"] }, notes: { type: "string", maxLength: 160 } }, required: ["itemId"] } },
  { name: "remove_from_cart", description: "Remove a dish quantity from the guest's cart, not from an already placed order.", input_schema: { type: "object", properties: { itemId: { type: "string", minLength: 1 }, quantity: { type: "integer", minimum: 1, maximum: 10 }, portion: { type: "string", enum: ["full", "half"] } }, required: ["itemId"] } },
  { name: "get_bill", description: "Read the current open table order and calculate its item subtotal.", input_schema: { type: "object", properties: {}, required: [] } },
  { name: "get_order_status", description: "Read the current open order's kitchen status for this verified table.", input_schema: { type: "object", properties: {}, required: [] } },
  { name: "place_order", description: "Submit all cart items with server-verified prices. Call only after explicit guest confirmation in their latest message.", input_schema: { type: "object", properties: {}, required: [] } },
  { name: "call_staff", description: "Create a persistent staff request for this table.", input_schema: { type: "object", properties: { type: { type: "string", enum: ["waiter", "water", "bill", "clean", "cutlery", "condiments", "chair", "ac", "custom"] }, note: { type: "string", maxLength: 160 } }, required: ["type"] } },
];

export type WaiterCart = Record<string, { qty: number; notes?: string; portion?: "half" | "full"; dishId?: string }>;
export type WaiterUiEvent =
  | { type: "cart_add"; itemId: string; quantity: number; portion: "half" | "full"; notes?: string }
  | { type: "cart_remove"; itemId: string; quantity: number; portion: "half" | "full" }
  | { type: "bill"; tableNumber: string; subtotal: number; items: Array<{ name: string; qty: number; amount: number; status: string }> }
  | { type: "order_placed"; orderId: string; itemCount: number }
  | { type: "staff_called"; requestId: string; requestType: string };
export type WaiterToolResult = { content: string; uiEvent?: WaiterUiEvent };

type ToolEnvironment = {
  admin: ReturnType<typeof import("@/lib/supabase/admin").createAdminClient>;
  context: VerifiedWaiterContext;
  cart: WaiterCart;
  requestId: string;
  latestUserMessage: string;
};

type ToolInput = Record<string, unknown>;
const asObject = (value: unknown): ToolInput => value && typeof value === "object" && !Array.isArray(value) ? value as ToolInput : {};
const asText = (value: unknown, limit: number) => typeof value === "string" ? value.trim().slice(0, limit) : "";
const quantity = (value: unknown) => Number.isInteger(value) ? Math.max(1, Math.min(10, Number(value))) : 1;
const cartKey = (id: string, portion: "half" | "full") => `${id}__${portion}`;

function explicitConfirmation(message: string): boolean {
  const normalized = message.trim().toLowerCase().replace(/[.!?\s]+$/g, "");
  return /^(yes|yes please|confirm|confirmed|place (the )?order|order now|go ahead|haan|ha|han|ji haan|order confirm|kar do|bhej do|pakka|bilkul)( please)?$/i.test(normalized);
}

function allowsHalf(item: VerifiedWaiterContext["menuItems"][number]): boolean {
  const configured = getDishHalfPortion(item.id);
  if (configured !== null) return configured;
  if (item.price < 60) return false;
  const name = item.name.toLowerCase();
  if (["water", "coke", "pepsi", "soda", "beverage", "sprite", "thums up", "papad"].some((term) => name.includes(term))) return false;
  return !["roti", "tandoori roti", "butter roti", "plain roti", "garlic naan", "butter naan", "plain naan"].includes(name);
}

export async function executeWaiterTool(name: string, rawInput: unknown, env: ToolEnvironment): Promise<WaiterToolResult> {
  const input = asObject(rawInput);
  const { context, cart, admin } = env;
  const fail = (message: string) => ({ content: JSON.stringify({ ok: false, message }) });

  if (name === "search_menu") {
    const query = asText(input.query, 120).toLowerCase();
    const category = asText(input.category, 80).toLowerCase();
    const vegetarian = typeof input.vegetarian === "boolean" ? input.vegetarian : null;
    const maxPrice = typeof input.maxPrice === "number" && Number.isFinite(input.maxPrice) ? input.maxPrice : null;
    const limit = Math.max(1, Math.min(8, quantity(input.limit || 6)));
    const categories = new Map(context.categories.map((row) => [row.id, row.name.toLowerCase()]));
    const dishes = context.menuItems.filter((item) => {
      if (!item.isAvailable || (vegetarian !== null && vegetarian !== item.isVeg)) return false;
      if (maxPrice !== null && item.price > maxPrice) return false;
      if (category && !(categories.get(item.categoryId || "") || "").includes(category)) return false;
      return !query || `${item.name} ${item.description || ""}`.toLowerCase().includes(query);
    }).slice(0, limit).map((item) => ({
      id: item.id, name: item.name, category: item.categoryId ? categories.get(item.categoryId) || null : null,
      price: item.price, vegetarian: item.isVeg, bestseller: item.isBestseller, description: item.description,
      ingredients: item.ingredients || null, allergens: item.allergens || null, spiceLevel: item.spiceLevel || null,
      halfPortion: item.hasHalfPortion, halfPrice: item.halfPrice,
    }));
    return { content: JSON.stringify({ dishes }) };
  }

  if (name === "add_to_cart" || name === "remove_from_cart") {
    const itemId = asText(input.itemId, 80);
    const item = context.menuItems.find((candidate) => candidate.id === itemId && candidate.isAvailable);
    if (!item) return fail("That dish is not currently available.");
    const portion = input.portion === "half" ? "half" : "full";
    if (portion === "half" && !allowsHalf(item)) return fail("Half portions are not available for that dish.");
    const count = quantity(input.quantity);
    const key = cartKey(itemId, portion);
    if (name === "add_to_cart") {
      const notes = asText(input.notes, 160);
      cart[key] = { ...cart[key], dishId: itemId, portion, qty: Math.min(30, (cart[key]?.qty || 0) + count), notes: notes || cart[key]?.notes || "" };
      return { content: JSON.stringify({ ok: true, dish: item.name, quantity: count, portion }), uiEvent: { type: "cart_add", itemId, quantity: count, portion, ...(notes ? { notes } : {}) } };
    }
    const current = cart[key]?.qty || 0;
    const removed = Math.min(current, count);
    if (removed) {
      cart[key] = { ...cart[key], dishId: itemId, portion, qty: current - removed };
      if (cart[key].qty === 0) delete cart[key];
    }
    return { content: JSON.stringify({ ok: removed > 0, dish: item.name, removed, portion }), ...(removed ? { uiEvent: { type: "cart_remove", itemId, quantity: removed, portion } } : {}) };
  }

  if (name === "get_bill" || name === "get_order_status") {
    const order = context.activeOrder;
    if (!order || order.items.length === 0) return { content: JSON.stringify({ hasActiveOrder: false }) };
    const items = order.items.map((item) => ({ name: item.name, qty: item.qty, amount: item.qty * item.unitPrice, status: item.status }));
    const subtotal = items.reduce((sum, item) => sum + item.amount, 0);
    return {
      content: JSON.stringify({ hasActiveOrder: true, tableNumber: context.tableNumber, orderStatus: order.status, subtotal, items }),
      ...(name === "get_bill" ? { uiEvent: { type: "bill", tableNumber: context.tableNumber, subtotal, items } } : {}),
    };
  }

  if (name === "place_order") {
    if (!explicitConfirmation(env.latestUserMessage)) return { content: JSON.stringify({ ok: false, needsConfirmation: true }) };
    if (!/^[a-z0-9-]{8,128}$/i.test(env.requestId)) return fail("Order confirmation expired. Please confirm again.");
    const items = Object.entries(cart).map(([key, value]) => {
      const itemId = value.dishId || key.replace(/__(half|full)$/, "");
      const portion = value.portion || (key.endsWith("__half") ? "half" : "full");
      const dish = context.menuItems.find((candidate) => candidate.id === itemId && candidate.isAvailable);
      if (!dish || (portion === "half" && !allowsHalf(dish))) return null;
      return { menu_item_id: dish.id, qty: Math.max(1, Math.min(30, quantity(value.qty))), portion, notes: asText(value.notes, 200) };
    }).filter((item): item is NonNullable<typeof item> => Boolean(item));
    if (!items.length) return { content: JSON.stringify({ ok: false, emptyCart: true }) };
    const { data, error } = await admin.rpc("submit_waiter_order", {
      p_table_session_id: context.sessionId, p_idempotency_key: env.requestId,
      p_customer_name: null, p_items: items,
    });
    if (error || !data?.[0]?.order_id) {
      console.error("Waiter order submission failed", { code: error?.code });
      return fail("The order could not be placed. Please retry or ask staff.");
    }
    const orderId = data[0].order_id as string;
    return { content: JSON.stringify({ ok: true, orderId, replayed: Boolean(data[0].replayed), itemCount: items.length }), uiEvent: { type: "order_placed", orderId, itemCount: items.length } };
  }

  if (name === "call_staff") {
    const types = ["waiter", "water", "bill", "clean", "cutlery", "condiments", "chair", "ac", "custom"];
    const askedType = asText(input.type, 24);
    const type = types.includes(askedType) ? askedType : "waiter";
    const requestId = randomUUID();
    const { error } = await admin.from("waiter_service_requests").insert({
      id: requestId,
      table_session_id: context.sessionId,
      restaurant_id: context.restaurantId,
      table_id: context.tableId,
      type,
      custom_note: asText(input.note, 160) || null,
      status: "active",
    });
    if (error) {
      console.error("Persist waiter request failed", { code: error.code });
      return fail("The staff request could not be sent.");
    }
    return { content: JSON.stringify({ ok: true, requestId, type, tableNumber: context.tableNumber }), uiEvent: { type: "staff_called", requestId, requestType: type } };
  }

  return fail("Unknown tool.");
}
