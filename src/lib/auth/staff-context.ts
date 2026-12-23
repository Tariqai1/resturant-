import { savedPermissions, type OrderFlags } from "./order-permissions";
import { cookies } from "next/headers";
import { User } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSuperAdminUser } from "@/lib/auth/super-admin";
import { getStaffPermissions, StaffOrderPermissions } from "@/lib/platform/state";

export type ResolvedStaffContext = {
  user: User | null;
  staffId: string;
  name: string;
  role: string;
  restaurantId: string;
  restaurantName: string;
  isSuperAdmin: boolean;
  permissions: StaffOrderPermissions;
};

export async function resolveStaffContext(user?: User | null, onLookupFailure?: () => void): Promise<ResolvedStaffContext | null> {
  const admin = createAdminClient();
  const cookieStore = await cookies();
  // Only overlap read-only lookups within this request. Never cache permissions across users.
  const directLogin = user?.id && !cookieStore.has("od_active_staff") && !cookieStore.has("od_impersonate_resto");
  const lookup = (userId: string) => admin.from("staff_users")
    .select("id, name, role, restaurant_id, can_edit_orders, can_delete_orders, is_active, restaurants(name,subscription_status)")
    .eq("auth_user_id", userId)
    .maybeSingle();
  const [isSuper, directStaff] = await Promise.all([
    user ? isSuperAdminUser(user) : false,
    directLogin && user ? lookup(user.id) : null,
  ]);

  // Check impersonation for Super Admin
  if (isSuper) {
    const impersonateCookie = cookieStore.get("od_impersonate_resto")?.value;
    if (impersonateCookie) {
      try {
        const imp = JSON.parse(impersonateCookie);
        if (imp && imp.id) {
          const perms = getStaffPermissions("ghost-owner", "owner");
          return {
            user: user ?? null,
            staffId: "ghost-owner",
            name: `${imp.name} (Ghost Mode)`,
            role: "owner",
            restaurantId: imp.id,
            restaurantName: imp.name || "Order Desk",
            isSuperAdmin: true,
            permissions: perms,
          };
        }
      } catch {
        // ignore
      }
    }
  }

  // 1. Check od_active_staff cookie set during PIN login
  const activeStaffCookie = cookieStore.get("od_active_staff")?.value;
  let activeStaffFromCookie: {
    id?: string;
    name?: string;
    role?: string;
    restaurant_id?: string;
  } | null = null;

  if (activeStaffCookie) {
    try {
      activeStaffFromCookie = JSON.parse(activeStaffCookie);
    } catch {
      // ignore
    }
  }

  let restaurantName: string | undefined;
  let staffRecord: OrderFlags & {
    id: string;
    name: string;
    role: string;
    restaurant_id: string;
  } | null = null;

  // If cookie contains valid staff id and restaurant_id
  if (activeStaffFromCookie?.id && activeStaffFromCookie?.restaurant_id) {
    const { data, error } = await admin
      .from("staff_users")
      .select("id, name, role, restaurant_id, can_edit_orders, can_delete_orders, is_active, restaurants(name,subscription_status)")
      .eq("id", activeStaffFromCookie.id)
      .eq("restaurant_id", activeStaffFromCookie.restaurant_id)
      .eq("is_active", true)
      .maybeSingle();

    // PIN sessions use the owner's Supabase login. Keep the staff identity separate.
    if (error) onLookupFailure?.();
    if (!data) return null;
    if ((data.restaurants as unknown as {subscription_status:string} | null)?.subscription_status !== "active") return null;
    staffRecord = data;
    restaurantName = (data.restaurants as unknown as { name: string } | null)?.name;
  }

  // 2. Fallback: Lookup staff by auth_user_id (e.g. direct Supabase login)
  if (!staffRecord && user?.id) {
    const { data, error } = directStaff ?? await lookup(user.id);
    if (error && onLookupFailure) { onLookupFailure(); return null; }
    if (data) {
      const restaurant = data.restaurants as unknown as {name:string;subscription_status:string} | null;
      if (!data.is_active || restaurant?.subscription_status !== "active") return null;
      restaurantName = restaurant?.name;
      staffRecord = data;
    }
  }

  // 3. Fallback: Match restaurant by owner_email if current user is owner
  if (!staffRecord && user?.email) {
    const cleanEmail = user.email.toLowerCase().trim();
    const { data: restaurant } = await admin
      .from("restaurants")
      .select("id, name")
      .eq("owner_email", cleanEmail)
      .eq("subscription_status","active")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (restaurant) {
      restaurantName = restaurant.name;
      // Find or treat as owner of this restaurant
      const { data: ownerStaff } = await admin
        .from("staff_users")
        .select("id, name, role, restaurant_id, auth_user_id, is_active")
        .eq("restaurant_id", restaurant.id)
        .eq("role", "owner")
        .maybeSingle();

      if (ownerStaff) {
        if (!ownerStaff.is_active) return null;
        staffRecord = ownerStaff;
        if (!ownerStaff.auth_user_id && user?.id) {
          await admin.from("staff_users").update({ auth_user_id: user.id }).eq("id", ownerStaff.id);
        }
      } else {
        staffRecord = {
          id: user.id,
          name: user.email.split("@")[0],
          role: "owner",
          restaurant_id: restaurant.id,
        };
      }
    }
  }

  // 4. Fallback: If super admin or fallback needed, pick active restaurant
  if (!staffRecord && isSuper) {
    const { data: latestResto } = await admin
      .from("restaurants")
      .select("id, name")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (latestResto) {
      restaurantName = latestResto.name;
      staffRecord = {
        id: user?.id || "super-admin",
        name: "Super Admin",
        role: "owner",
        restaurant_id: latestResto.id,
      };
    }
  }

  if (!staffRecord) {
    return null;
  }

  if (!restaurantName) {
    const { data } = await admin.from("restaurants").select("name")
      .eq("id", staffRecord.restaurant_id).maybeSingle();
    restaurantName = data?.name;
  }

  const effectiveRole = staffRecord.role === "staff" ? "waiter" : staffRecord.role;
  const permissions = savedPermissions(staffRecord, getStaffPermissions(staffRecord.id, effectiveRole));

  return {
    user: user ?? null,
    staffId: staffRecord.id,
    name: staffRecord.name,
    role: effectiveRole,
    restaurantId: staffRecord.restaurant_id,
    restaurantName: restaurantName || "Order Desk",
    isSuperAdmin: isSuper,
    permissions,
  };
}
