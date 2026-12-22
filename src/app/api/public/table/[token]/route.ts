import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getRestaurantTheme, getRestaurantFeatures, getOrderPrepTime, getRestaurantOfferConfig, getRestaurantBranding, getRestaurantUpsellConfig, isTableAwaitingApproval, getDishHalfPortion, getDishChannelVisibility, getDishGalleryImages, getDeliverySettings } from "@/lib/platform/state";
import { getDishHalfPrice } from "@/lib/platform/state";


export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params;
    if (!token) {
      return NextResponse.json({ message: "Table token is required" }, { status: 400 });
    }

    const { searchParams } = new URL(request.url);
    const isStatusOnly = searchParams.get("poll") === "status";

    const admin = createAdminClient();

    // Embed only the active order on polls. A full scan also loads this restaurant's catalog.
    const orderFields = "id,status,opened_at,table_session_id,order_items(id,menu_item_id,customer_name,qty,unit_price,notes,item_status,created_at,menu_items(name,is_veg))";
    const tableFields = `id,restaurant_id,table_number,status,qr_token_expires_at,qr_token_revoked_at,orders!table_id(${orderFields})` as const;
    const fullFields = `${tableFields},restaurants!restaurant_id(id,name,gstin,menu_categories(id,name,sort_order),menu_items(id,category_id,name,description,price,is_veg,is_available,is_bestseller,photo_url))` as const;
    const requestTable = isStatusOnly
      ? admin.from("restaurant_tables").select(tableFields)
      : admin.from("restaurant_tables").select(fullFields)
          .order("sort_order",{referencedTable:"restaurants.menu_categories"})
          .order("name",{referencedTable:"restaurants.menu_items"});
    const {data:table,error:tableError}=await requestTable
      .eq("qr_token",token)
      .is("qr_token_revoked_at",null)
      .eq("orders.status","open")
      .order("opened_at",{referencedTable:"orders",ascending:false})
      .limit(1,{referencedTable:"orders"})
      .maybeSingle();
    if (tableError) return NextResponse.json({message:"Unable to load table"},{status:503});
    if (
      !table ||
      table.qr_token_revoked_at ||
      (table.qr_token_expires_at && new Date(table.qr_token_expires_at).getTime() <= Date.now())
    ) {
      return NextResponse.json({ message: "Invalid or expired table QR code" }, { status: 404 });
    }
    let openOrder: (typeof table.orders)[number] | null = table.orders?.[0] ?? null;
    let joinedNotice: string | null = null;

    if (openOrder?.table_session_id?.startsWith("merged_into:")) {
      const masterTableNum = openOrder.table_session_id.replace("merged_into:", "").trim();
      joinedNotice = `Table ${table.table_number} is joined with Table ${masterTableNum}. Items will join the combined group bill.`;

      const { data: masterTable } = await admin
        .from("restaurant_tables")
        .select("id")
        .eq("restaurant_id", table.restaurant_id)
        .eq("table_number", masterTableNum)
        .maybeSingle();

      if (masterTable) {
        const {data:masterOrder}=await admin.from("orders").select(orderFields)
          .eq("table_id",masterTable.id).eq("restaurant_id",table.restaurant_id)
          .eq("status","open").order("opened_at",{ascending:false}).limit(1).maybeSingle();
        if (masterOrder) {
          openOrder = masterOrder;
        }
      }
    } else if (openOrder?.table_session_id?.startsWith("joined:")) {
      const otherTables = openOrder.table_session_id
        .replace("joined:", "")
        .split(",")
        .map((s: string) => s.trim())
        .filter((t: string) => t !== table.table_number);
      if (otherTables.length > 0) {
        joinedNotice = `Joined with Table ${otherTables.join(", ")} (Group Table)`;
      }
    }

    let validOpenOrder: (typeof table.orders)[number] | null = openOrder;
    if (openOrder && openOrder.opened_at) {
      const ageHours = (Date.now() - new Date(openOrder.opened_at).getTime()) / (1000 * 60 * 60);
      if (ageHours > 48 || table.status === "empty") {
        validOpenOrder = null;
      }
    }

    if(isStatusOnly){
      const prepEstimate = validOpenOrder ? getOrderPrepTime(validOpenOrder.id) : null;

      return NextResponse.json({
        ok: true,
        statusOnly: true,
        table: {
          id: table.id,
          table_number: table.table_number,
          status: table.status,
        },
        activeOrder: validOpenOrder ? { ...validOpenOrder, prepEstimate } : null,
        isApprovalPending: isTableAwaitingApproval(table.id),
        joinedNotice,
      });
    }

    const linked = "restaurants" in table ? table.restaurants : null;
    const restaurant = Array.isArray(linked) ? linked[0] : linked;
    const categories = restaurant?.menu_categories ?? [];
    const items = restaurant?.menu_items ?? [];
    let theme = getRestaurantTheme(table.restaurant_id);
    let branding = getRestaurantBranding(table.restaurant_id);
    let features = getRestaurantFeatures(table.restaurant_id);
    let cancelledItems: Array<{
      id: string;
      orderId: string;
      dishName: string;
      qty: number;
      price: number;
      reason: string;
      cancelledAt: string;
    }> = [];
    let cancelledOrderNotice: {
      orderId: string;
      reason: string;
      cancelledAt: string;
    } | null = null;

    let offerConfig = getRestaurantOfferConfig(table.restaurant_id);
    let upsellConfig = getRestaurantUpsellConfig(table.restaurant_id);
    let aiDishFacts: Record<string, Record<string, string>> = {};

    if (restaurant?.gstin?.startsWith("{")) {
      try {
        const meta = JSON.parse(restaurant.gstin);
        if (meta.aiDishFacts && typeof meta.aiDishFacts === "object") {
          aiDishFacts = meta.aiDishFacts;
        }
        if (meta.theme) {
          theme = meta.theme;
        }
        if (meta.branding && typeof meta.branding === "object") {
          branding = { ...branding, ...meta.branding };
        }
        if (meta.features) {
          features = { ...features, ...meta.features };
        }
        if (meta.offerConfig) {
          offerConfig = { ...offerConfig, ...meta.offerConfig };
        }
        if (meta.upsellConfig) {
          upsellConfig = { ...upsellConfig, ...meta.upsellConfig };
        }
        const now = Date.now();
        if (Array.isArray(meta.cancelled_items)) {
          cancelledItems = meta.cancelled_items.filter(
            (c: any) =>
              (c.tableId === table.id || c.tableNumber === table.table_number) &&
              now - new Date(c.cancelledAt).getTime() < 2 * 60 * 60 * 1000
          );
        }
        if (Array.isArray(meta.cancelled_orders)) {
          const match = meta.cancelled_orders.find(
            (c: any) =>
              (c.tableId === table.id || c.tableNumber === table.table_number) &&
              now - new Date(c.cancelledAt).getTime() < 2 * 60 * 60 * 1000
          );
          if (match && !validOpenOrder) {
            cancelledOrderNotice = {
              orderId: match.orderId,
              reason: match.reason,
              cancelledAt: match.cancelledAt,
            };
          }
        }
      } catch {}
    }
    const prepEstimate = validOpenOrder ? getOrderPrepTime(validOpenOrder.id) : null;
    const approvalPending =
      isTableAwaitingApproval(table.id) ||
      (validOpenOrder?.order_items?.some((it: any) => it.item_status === "pending") ?? false);

    return NextResponse.json({
      ok: true,
      theme,
      branding,
      features,
      offerConfig,
      upsellConfig,
      table: {
        id: table.id,
        table_number: table.table_number,
        status: table.status,
      },
      restaurant: restaurant
        ? {
            id: restaurant.id,
            name: restaurant.name || "Restaurant",
            slug: getDeliverySettings(table.restaurant_id)?.slug || "",
          }
        : { name: "Restaurant" },
      categories,
      items: items
        .filter((it) => getDishChannelVisibility(it.id) !== "online_only")
        .map((it) => {
          const gallery = getDishGalleryImages(it.id);
          const allImages: string[] = [];
          if (it.photo_url) allImages.push(it.photo_url);
          gallery.forEach((img) => {
            if (img && !allImages.includes(img)) allImages.push(img);
          });

          return {
            ...it,
            has_half_portion: getDishHalfPortion(it.id) ?? undefined,
            half_price: getDishHalfPrice(it.id) ?? Math.round(Number(it.price) * 0.6),
            ai_facts: aiDishFacts[it.id] || { ingredients: "", allergens: "", spiceLevel: "" },
            images: allImages,
          };
        }),
      activeOrder: validOpenOrder ? { ...validOpenOrder, prepEstimate } : null,
      isApprovalPending: approvalPending,
      cancelledItems,
      cancelledOrderNotice,
      joinedNotice,
    });
  } catch (error) {
    console.error("Public table fetch error:", error);
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "Internal error" },
      { status: 500 }
    );
  }
}
