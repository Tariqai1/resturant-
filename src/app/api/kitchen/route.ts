import { authUnavailable, unavailable } from "@/lib/supabase/resilience";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { resolveStaffContext } from "@/lib/auth/staff-context";
import { getOrderPrepTime, setOrderPrepTime, getRestaurantFeatures, getPendingApprovalItemIds } from "@/lib/platform/state";
import { dishSource } from "@/lib/dish-flow";
import { safeSetTableStatus } from "@/lib/tables/table-status";

type KitchenAnalyticsCache = {
  ticketState: string;
  expiresAt: number;
  todayTotal: number;
  todayCompleted: number;
  todayDishes: number;
  dayWiseAnalytics: Array<{
    date: string;
    label: string;
    totalOrders: number;
    completedOrders: number;
    totalDishes: number;
  }>;
};

const kitchenAnalyticsCache = new Map<string, KitchenAnalyticsCache>();

export async function GET() {
  try {
    const supabase = await createClient();
    const {
      data: { user }, error: authError,
  } = await supabase.auth.getUser();
  if (authUnavailable(authError)) return unavailable();

    if (!user) {
      return NextResponse.json({ message: "Staff authentication required" }, { status: 401 });
    }

    let lookupFailed = false;
    const staffContext = await resolveStaffContext(user, () => { lookupFailed = true; });
    if (lookupFailed) return unavailable();
    if (!staffContext) {
      return NextResponse.json({ message: "Staff record not found" }, { status: 403 });
    }

    const admin = createAdminClient();

    const restoId = staffContext.restaurantId;
    const now = Date.now();
    let analyticsData = kitchenAnalyticsCache.get(restoId);
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    const sevenDaysAgo = new Date(todayStart);
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    // Never cache the live ticket list.
    const tickets = admin
      .from("orders")
      .select(`
        id,
        table_id,
        status,
        opened_at,
        table_session_id,
        restaurant_tables (
          table_number
        ),
        order_items (
          id,
          menu_item_id,
          customer_name,
          qty,
          notes,
          item_status,
          created_at,
          menu_items (
            name,
            is_veg
          )
        )
      `)
      .eq("restaurant_id", staffContext.restaurantId)
      .eq("status", "open")
      .order("opened_at", { ascending: true });
    const { data: orders, error } = await tickets;
    if (error) throw error;
    // Include served quantities and open ticket IDs so service and checkout
    // invalidate the counters without reloading seven days on every poll.
    const ticketState = JSON.stringify([todayStart.getTime(), (orders ?? []).map(order => [
      order.id,
      order.order_items.map(item => [item.id, item.qty, item.item_status === "served"]),
    ])]);
    if (!analyticsData || analyticsData.expiresAt <= now || analyticsData.ticketState !== ticketState) {
      const history = await admin.from("orders")
        .select("status,opened_at,order_items(qty,item_status)")
        .eq("restaurant_id", restoId)
        .gte("opened_at", sevenDaysAgo.toISOString())
        .order("opened_at", { ascending: false });
      const recentOrders = history.data ?? [];

      // Calculate Today stats
      const todayOrders = recentOrders.filter((o) => new Date(o.opened_at) >= todayStart);
      const todayTotal = todayOrders.length;
      const todayCompleted = todayOrders.filter((o) => o.status !== "open").length;
      let todayDishes = 0;
      todayOrders.forEach((o) => {
        type RawItem = { qty: number; item_status: string };
        const items = (o.order_items as unknown as RawItem[]) || [];
        items.forEach((it) => {
          if (it.item_status === "served") {
            todayDishes += it.qty || 1;
          }
        });
      });

      // Group by Day (last 7 days)
      const dayWiseMap: {
        [key: string]: {
          date: string;
          label: string;
          totalOrders: number;
          completedOrders: number;
          totalDishes: number;
        };
      } = {};

      for (let i = 0; i < 7; i++) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const dateStr = d.toISOString().split("T")[0];
        const isToday = i === 0;
        const isYesterday = i === 1;
        const label = isToday
          ? "Today"
          : isYesterday
          ? "Yesterday"
          : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
        dayWiseMap[dateStr] = {
          date: dateStr,
          label,
          totalOrders: 0,
          completedOrders: 0,
          totalDishes: 0,
        };
      }

      recentOrders.forEach((o) => {
        const dStr = new Date(o.opened_at).toISOString().split("T")[0];
        if (dayWiseMap[dStr]) {
          dayWiseMap[dStr].totalOrders += 1;
          if (o.status !== "open") {
            dayWiseMap[dStr].completedOrders += 1;
          }
          type RawItem = { qty: number };
          const items = (o.order_items as unknown as RawItem[]) || [];
          items.forEach((it) => {
            dayWiseMap[dStr].totalDishes += it.qty || 1;
          });
        }
      });

      analyticsData = {
        ticketState,
        expiresAt: now + 30_000,
        todayTotal,
        todayCompleted,
        todayDishes,
        dayWiseAnalytics: Object.values(dayWiseMap).reverse(),
      };
      if (!history?.error) kitchenAnalyticsCache.set(restoId, analyticsData);
    }

    const features = getRestaurantFeatures(staffContext.restaurantId);
    const requiresVerification = features.waiterOrderApproval !== false;
    const unapprovedItemIds = getPendingApprovalItemIds(staffContext.restaurantId);

    // Active orders filtered for verified items only:
    // When waiterOrderApproval is enabled, only items approved/fired to kitchen ('preparing' or 'served') are sent to Kitchen!
    // Unverified items ('pending') remain strictly on the floor captain / waiter desk.
    const filteredOrders = (orders || [])
      .map((ord) => {
        let items = (ord.order_items as unknown as Array<{ id: string; item_status: string }>) || [];
        if (requiresVerification) {
          items = items.filter(
            (it) => (it.item_status === "ready" || it.item_status === "preparing" || it.item_status === "served") && !unapprovedItemIds.has(it.id)
          );
        } else if (unapprovedItemIds.size > 0) {
          items = items.filter((it) => !unapprovedItemIds.has(it.id));
        }
        return {
          ...ord,
          order_items: items,
        };
      })
      .filter((ord) => (ord.order_items || []).length > 0);

    const dayWiseStats = analyticsData.dayWiseAnalytics;

    return NextResponse.json({
      ok: true,
      restaurantId: staffContext.restaurantId,
      restaurantName: staffContext.restaurantName,
      user: { name: staffContext.name, role: staffContext.role },
      orders: filteredOrders.map((ord: any) => {
        const tableData = ord.restaurant_tables as unknown as { table_number: string } | null;
        let displayTable = tableData?.table_number || "T--";
        if (ord.table_session_id?.startsWith("joined:")) {
          const extra = ord.table_session_id
            .replace("joined:", "")
            .split(",")
            .map((s: string) => s.trim())
            .filter((n: string) => n !== displayTable);
          if (extra.length > 0) {
            displayTable = `${displayTable} (+${extra.join("+")})`;
          }
        }

        const tableNum = displayTable.toUpperCase();
        const isDelivery = tableNum.includes("DEL-") || !ord.table_id;
        const isPickup = tableNum.includes("PU-");
        const orderType = isDelivery ? "delivery" : isPickup ? "pickup" : "dine_in";

        let custName: string | null = null;
        let custPhone: string | null = null;
        let delivAddress: string | null = null;

        const firstItem = ord.order_items?.[0];
        if (firstItem?.customer_name) {
          custName = firstItem.customer_name;
        }

        const notes = firstItem?.notes || "";
        const tagMatch = notes.match(/\[(?:🛵 Delivery|🛍️ Pickup):\s*([^(]+?)(?:\s*\(([^)]+)\))?(?:\s*-\s*([^\]]+))?\]/);
        if (tagMatch) {
          if (!custName && tagMatch[1]) custName = tagMatch[1].trim();
          if (tagMatch[2]) custPhone = tagMatch[2].trim();
          if (tagMatch[3]) delivAddress = tagMatch[3].trim();
        }

        return {
          ...ord,
          order_type: orderType,
          customer_name: custName,
          customer_phone: custPhone,
          delivery_address: delivAddress,
          restaurant_tables: { table_number: displayTable },
          prepEstimate: getOrderPrepTime(ord.id),
        };
      }),
      todayStats: {
        totalOrders: analyticsData.todayTotal,
        activeOrders: filteredOrders.length,
        completedOrders: analyticsData.todayCompleted,
        dishesCooked: analyticsData.todayDishes,
      },
      dayWiseStats,
    });
  } catch (error) {
    console.error("Kitchen fetch error:", error);
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "Internal error" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ message: "Staff authentication required" }, { status: 401 });
    }

    const staffContext = await resolveStaffContext(user);
    if (!staffContext) {
      return NextResponse.json({ message: "Staff record not found" }, { status: 403 });
    }

    const admin = createAdminClient();

    const body = await request.json();
    const { itemId, nextStatus, orderId, markAllStatus, prepMinutes, setBy } = body as {
      itemId?: string;
      nextStatus?: "pending" | "preparing" | "ready" | "served";
      orderId?: string;
      markAllStatus?: "preparing" | "ready" | "served";
      prepMinutes?: number;
      setBy?: "chef" | "waiter" | "admin";
    };

    const restaurant = staffContext.restaurantId;
    const parent = itemId ? await admin.from("order_items").select("order_id").eq("id",itemId).maybeSingle() : null;
    const id = itemId ? parent?.data?.order_id : orderId;
    if (!id || (orderId && id !== orderId)) return NextResponse.json({message:"Invalid order"},{status:400});
    const {data: order} = await admin.from("orders").select("table_id,restaurant_tables(table_number),order_items(id,item_status)")
      .eq("restaurant_id",restaurant).eq("id",id).eq("status","open").maybeSingle();
    if (!order) return NextResponse.json({message:"Open order not found"},{status:404});
    if (prepMinutes !== undefined) {
      if (!Number.isFinite(prepMinutes) || prepMinutes < 0) return NextResponse.json({message:"Invalid estimate"},{status:400});
      return NextResponse.json({ok:true,orderId:id,prepEstimate:setOrderPrepTime(id,prepMinutes,setBy || "chef")});
    }
    const table = order.restaurant_tables as unknown as {table_number:string}|null;
    const dineIn = !!order.table_id && !/^(DEL|PU)-/i.test(table?.table_number || "");
    const target = nextStatus || markAllStatus;
    const source = dishSource(staffContext.role,target || "",dineIn);
    if (!source || !target || (!itemId && target==="served" && dineIn))
      return NextResponse.json({message:"Action unavailable for this role"},{status:403});
    const blocked = getPendingApprovalItemIds(restaurant);
    const ids = order.order_items.filter((it:{id:string,item_status:string}) =>
      (!itemId || itemId===it.id) && !blocked.has(it.id) && it.item_status===source
    ).map((it:{id:string})=>it.id);
    if (!ids.length) return NextResponse.json({message:"Refresh this ticket"},{status:409});
    const {data:changed,error} = await admin.from("order_items").update({item_status:target})
      .eq("order_id",id).eq("item_status",source).in("id",ids).select("id");
    if (error) throw error;
    if (!changed?.length) return NextResponse.json({message:"Ticket changed"},{status:409});
    if (order.table_id && target!=="ready") {
      const {count} = await admin.from("order_items").select("id",{count:"exact",head:true}).eq("order_id",id).neq("item_status","served");
      if (target==="preparing" || count===0) await safeSetTableStatus(admin,order.table_id,target==="served"?"served":"preparing",restaurant);
    }
    return NextResponse.json({ok:true,orderId:id,itemId,item_status:target});
  } catch (error) {
    console.error("Kitchen update error:", error);
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "Update failed" },
      { status: 500 }
    );
  }
}
