import { describe, expect, it, vi } from "vitest";
import { executeWaiterTool } from "@/lib/ai/waiter-tools";
import type { VerifiedWaiterContext } from "@/lib/ai/waiter-context";

const context: VerifiedWaiterContext = {
  sessionId: "00000000-0000-0000-0000-000000000001",
  tableId: "table-1",
  restaurantId: "restaurant-1",
  tableNumber: "12",
  tableStatus: "empty",
  restaurantName: "Test Kitchen",
  restaurantProfile: {},
  menuItems: [{
    id: "dish-1", categoryId: null, name: "Paneer Tikka", description: "Grilled paneer",
    price: 300, isVeg: true, isAvailable: true, isBestseller: true,
    ingredients: "Paneer, tomato", allergens: "Milk", spiceLevel: "medium",
    hasHalfPortion: true, halfPrice: 180,
  }],
  categories: [],
  activeOrder: null,
};

describe("waiter tool dispatcher", () => {
  it("does not add unavailable dishes", async () => {
    const unavailableContext = { ...context, menuItems: [{ ...context.menuItems[0], isAvailable: false }] };
    const result = await executeWaiterTool("add_to_cart", { itemId: "dish-1", quantity: 1 }, {
      admin: {} as never,
      context: unavailableContext,
      cart: {},
      requestId: "request-0001",
      latestUserMessage: "add it",
    });
    expect(JSON.parse(result.content).ok).toBe(false);
  });

  it("requires explicit confirmation before calling the order RPC", async () => {
    const rpc = vi.fn();
    const cart = { "dish-1__full": { dishId: "dish-1", portion: "full" as const, qty: 1 } };
    const result = await executeWaiterTool("place_order", {}, {
      admin: { rpc } as never,
      context,
      cart,
      requestId: "request-0001",
      latestUserMessage: "please add it",
    });
    expect(JSON.parse(result.content).needsConfirmation).toBe(true);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("uses the verified menu price and cart quantity after confirmation", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ order_id: "order-1", replayed: false }], error: null });
    const cart = { "dish-1__full": { dishId: "dish-1", portion: "full" as const, qty: 2 } };
    const result = await executeWaiterTool("place_order", {}, {
      admin: { rpc } as never,
      context,
      cart,
      requestId: "request-0001",
      latestUserMessage: "confirm",
    });
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc.mock.calls[0][1].p_items[0].portion).toBe("full");
    expect(rpc.mock.calls[0][1].p_items[0].qty).toBe(2);
    expect(JSON.parse(result.content).ok).toBe(true);
  });
});
