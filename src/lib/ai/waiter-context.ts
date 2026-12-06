import { createAdminClient } from "@/lib/supabase/admin";
import { getDishChannelVisibility, getDishHalfPortion, getDishHalfPrice } from "@/lib/platform/state";
import { WAITER_SESSION_COOKIE, isWaiterSessionToken } from "@/lib/ai/waiter-session";

export type VerifiedWaiterContext = {
  sessionId: string;
  tableId: string;
  restaurantId: string;
  tableNumber: string;
  tableStatus: string;
  restaurantName: string;
  restaurantProfile: Record<string, unknown>;
  menuItems: Array<{
    id: string;
    categoryId: string | null;
    name: string;
    description: string | null;
    price: number;
    isVeg: boolean;
    isAvailable: boolean;
    isBestseller: boolean;
    ingredients: string;
    allergens: string;
    spiceLevel: string;
    hasHalfPortion: boolean;
    halfPrice: number | null;
  }>;
  categories: Array<{ id: string; name: string }>;
  activeOrder: null | {
    id: string;
    status: string;
    items: Array<{
      id: string;
      menuItemId: string;
      name: string;
      qty: number;
      unitPrice: number;
      notes: string | null;
      status: string;
      isVeg: boolean;
    }>;
  };
};

export async function loadVerifiedWaiterContext(request: Request): Promise<VerifiedWaiterContext | null> {
  const cookieHeader = request.headers.get("cookie") || "";
  const cookieValue = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${WAITER_SESSION_COOKIE}=`))
    ?.slice(WAITER_SESSION_COOKIE.length + 1);

  if (!isWaiterSessionToken(cookieValue)) return null;

  const admin = createAdminClient();
  const { data: session, error: sessionError } = await admin
    .from("table_sessions")
    .select("id, table_id, order_id, ended_at")
    .eq("session_token", cookieValue)
    .maybeSingle();

  if (sessionError || !session || session.ended_at) return null;

  const { data: expirySession, error: expiryError } = await admin
    .from("table_sessions")
    .select("expires_at")
    .eq("id", session.id)
    .maybeSingle();

  if (!expiryError && expirySession?.expires_at) {
    if (new Date(expirySession.expires_at).getTime() <= Date.now()) return null;
  }

  const { data: table, error: tableError } = await admin
    .from("restaurant_tables")
    .select("id, restaurant_id, table_number, status, qr_token_revoked_at, qr_token_expires_at")
    .eq("id", session.table_id)
    .maybeSingle();

  if (
    tableError || !table || table.qr_token_revoked_at ||
    (table.qr_token_expires_at && new Date(table.qr_token_expires_at).getTime() <= Date.now())
  ) return null;

  const [restaurantResult, categoriesResult, menuResult, orderResult] = await Promise.all([
    admin.from("restaurants").select("id, name, gstin").eq("id", table.restaurant_id).maybeSingle(),
    admin.from("menu_categories").select("id, name, sort_order").eq("restaurant_id", table.restaurant_id).order("sort_order"),
    admin.from("menu_items").select("id, category_id, name, description, price, is_veg, is_available, is_bestseller").eq("restaurant_id", table.restaurant_id).eq("is_archived", false).order("name"),
    admin.from("orders").select("id, status, order_items(id, menu_item_id, customer_name, qty, unit_price, notes, item_status, menu_items(name, is_veg))").eq("table_id", table.id).eq("status", "open").order("opened_at", { ascending: false }).limit(1).maybeSingle(),
  ]);

  if (restaurantResult.error || menuResult.error || categoriesResult.error) return null;

  let restaurantMeta: Record<string, unknown> = {};
  const gstinValue = restaurantResult.data?.gstin || "";
  if (gstinValue.startsWith("{")) {
    try {
      restaurantMeta = JSON.parse(gstinValue) as Record<string, unknown>;
    } catch {
      restaurantMeta = {};
    }
  }
  const assistantProfile = restaurantMeta.aiRestaurantProfile;
  const dishFacts = restaurantMeta.aiDishFacts;
  const profile = assistantProfile && typeof assistantProfile === "object" && !Array.isArray(assistantProfile)
    ? assistantProfile as Record<string, unknown>
    : {};
  const facts = dishFacts && typeof dishFacts === "object" && !Array.isArray(dishFacts)
    ? dishFacts as Record<string, unknown>
    : {};

  const menuItems = (menuResult.data || [])
    .filter((item) => getDishChannelVisibility(item.id) !== "online_only")
    .map((item) => {
      const rawFacts = facts[item.id];
      const verified = rawFacts && typeof rawFacts === "object" && !Array.isArray(rawFacts)
        ? rawFacts as Record<string, unknown>
        : {};
      const price = Number(item.price);
      const halfConfigured = getDishHalfPortion(item.id);
      const hasHalfPortion = halfConfigured ?? price >= 60;
      return {
        id: item.id,
        categoryId: item.category_id,
        name: item.name,
        description: item.description,
        price,
        isVeg: Boolean(item.is_veg),
        isAvailable: Boolean(item.is_available),
        isBestseller: Boolean(item.is_bestseller),
        ingredients: typeof verified.ingredients === "string" ? verified.ingredients : "",
        allergens: typeof verified.allergens === "string" ? verified.allergens : "",
        spiceLevel: typeof verified.spiceLevel === "string" ? verified.spiceLevel : "",
        hasHalfPortion,
        halfPrice: getDishHalfPrice(item.id),
      };
    });

  const active = orderResult.data;
  const orderItems = Array.isArray(active?.order_items) ? active.order_items : [];
  return {
    sessionId: session.id,
    tableId: table.id,
    restaurantId: table.restaurant_id,
    tableNumber: table.table_number,
    tableStatus: table.status,
    restaurantName: restaurantResult.data?.name || "Restaurant",
    restaurantProfile: profile,
    categories: (categoriesResult.data || []).map((category) => ({ id: category.id, name: category.name })),
    menuItems,
    activeOrder: active ? {
      id: active.id,
      status: active.status,
      items: orderItems.map((item) => {
        const joinedMenu = Array.isArray(item.menu_items) ? item.menu_items[0] : item.menu_items;
        return {
          id: item.id,
          menuItemId: item.menu_item_id,
          name: joinedMenu?.name || "Dish",
          qty: Number(item.qty),
          unitPrice: Number(item.unit_price),
          notes: item.notes,
          status: item.item_status,
          isVeg: Boolean(joinedMenu?.is_veg),
        };
      }),
    } : null,
  };
}
