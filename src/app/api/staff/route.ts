import { savedPermissions, permissionChanges } from "@/lib/auth/order-permissions";
import { authUnavailable, unavailable } from "@/lib/supabase/resilience";
import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveStaffContext } from "@/lib/auth/staff-context";
import { getStaffPermissions, setStaffPermissions, getRestaurantFeatures } from "@/lib/platform/state";

async function persistStaffRoleToResto(
  admin: ReturnType<typeof createAdminClient>,
  restaurantId: string,
  staffId: string,
  role: string,
  phone?: string,
  pin?: string
) {
  try {
    const { data: resto } = await admin
      .from("restaurants")
      .select("gstin")
      .eq("id", restaurantId)
      .maybeSingle();

    let meta: Record<string, any> = {};
    if (resto?.gstin?.startsWith("{")) {
      try {
        meta = JSON.parse(resto.gstin);
      } catch {}
    }
    meta.staffRoles = meta.staffRoles || {};
    meta.staffRoles[staffId] = {
      ...(meta.staffRoles[staffId] || {}),
      role,
      phone: phone || meta.staffRoles[staffId]?.phone || "",
      pin: pin || meta.staffRoles[staffId]?.pin || "",
      updatedAt: new Date().toISOString(),
    };
    await admin
      .from("restaurants")
      .update({ gstin: JSON.stringify(meta) })
      .eq("id", restaurantId);
  } catch (e) {
    console.warn("Could not persist staff role to restaurant metadata:", e);
  }
}

export async function GET(request: Request) {
  const supabase = await createClient();
  const {
    data: { user }, error: authError,
  } = await supabase.auth.getUser();
  if (authUnavailable(authError)) return unavailable();

  let lookupFailed = false;
  const staffContext = await resolveStaffContext(user, () => { lookupFailed = true; });
  if (lookupFailed) return unavailable();
  if (!staffContext) {
    return NextResponse.json({ message: "Staff authentication required" }, { status: 401 });
  }

  const isAuthorized =
    staffContext.isSuperAdmin || ["admin", "owner", "manager"].includes(staffContext.role);
  if (!isAuthorized) {
    return NextResponse.json({ message: "Manager or Owner access required" }, { status: 403 });
  }

  const url = new URL(request.url);
  const targetRestaurantId =
    (staffContext.isSuperAdmin && url.searchParams.get("restaurantId")) ||
    staffContext.restaurantId;

  const admin = createAdminClient();
  const [restaurantRes, staffRes] = await Promise.all([
    admin
      .from("restaurants")
      .select("id, name, gstin")
      .eq("id", targetRestaurantId)
      .maybeSingle(),
    admin
      .from("staff_users")
      .select("id, name, role, is_active, created_at, can_edit_orders, can_delete_orders")
      .eq("restaurant_id", targetRestaurantId)
      .order("created_at", { ascending: true }),
  ]);

  if (staffRes.error) {
    console.error("Staff list query failed", staffRes.error);
    return NextResponse.json({ message: "Unable to load staff" }, { status: 500 });
  }

  let staffMetaRoles: Record<string, any> = {};
  if (restaurantRes.data?.gstin?.startsWith("{")) {
    try {
      const meta = JSON.parse(restaurantRes.data.gstin);
      if (meta.staffRoles) staffMetaRoles = meta.staffRoles;
    } catch {}
  }

  const staffWithPerms = (staffRes.data ?? []).map((s) => {
    const perms = savedPermissions(s, getStaffPermissions(s.id, s.role));
    const metaInfo = staffMetaRoles[s.id];
    const displayRole = metaInfo?.role || perms.assignedRole || (s.role === "staff" ? "waiter" : s.role === "admin" ? "owner" : s.role);
    return {
      ...s,
      role: displayRole,
      phone: metaInfo?.phone || perms.phone,
      permissions: {
        ...perms,
        assignedRole: displayRole,
        assignedPin: metaInfo?.pin || perms.assignedPin,
      },
    };
  });

  return NextResponse.json({
    ok: true,
    restaurantId: targetRestaurantId,
    restaurantName: restaurantRes.data?.name || staffContext.restaurantName || "Order Desk",
    staff: staffWithPerms,
    features: getRestaurantFeatures(targetRestaurantId),
  });
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const staffContext = await resolveStaffContext(user);
  if (!staffContext) {
    return NextResponse.json({ message: "Staff authentication required" }, { status: 401 });
  }

  const isAuthorized =
    staffContext.isSuperAdmin || ["admin", "owner", "manager"].includes(staffContext.role);
  if (!isAuthorized) {
    return NextResponse.json({ message: "Manager or Owner access required" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const targetRestaurantId =
    (staffContext.isSuperAdmin && body.restaurantId) || staffContext.restaurantId;

  if (!targetRestaurantId) {
    return NextResponse.json({ message: "No restaurant identified" }, { status: 404 });
  }

  const name = String(body.name ?? "").trim();
  const rawRole = String(body.role ?? "waiter").trim().toLowerCase();
  const role = rawRole === "staff" ? "waiter" : rawRole;
  const pin = String(body.pin ?? "").trim();
  const phone = String(body.phone ?? "").trim();

  if (!name) {
    return NextResponse.json({ message: "Staff member name is required" }, { status: 400 });
  }

  const validRoles = ["owner", "waiter", "kitchen", "staff", "admin", "manager", "captain", "cashier", "rider", "delivery"];
  if (!validRoles.includes(rawRole)) {
    return NextResponse.json({ message: "Invalid role. Choose owner, waiter, kitchen, captain, or rider" }, { status: 400 });
  }

  if (!/^\d{4}$/.test(pin)) {
    return NextResponse.json({ message: "PIN must be exactly 4 digits (e.g. 1234)" }, { status: 400 });
  }

  // Canonical 3-role mapping:
  // Postgres check constraint is (role in ('staff', 'kitchen', 'admin', 'owner'))
  let dbRole: "owner" | "kitchen" | "staff" = "staff";
  let displayRole: string = "waiter";

  if (rawRole === "owner" || rawRole === "admin" || rawRole === "manager") {
    dbRole = "owner";
    displayRole = "owner";
  } else if (rawRole === "kitchen") {
    dbRole = "kitchen";
    displayRole = "kitchen";
  } else if (rawRole === "rider" || rawRole === "delivery") {
    dbRole = "staff";
    displayRole = "rider";
  } else if (rawRole === "captain") {
    dbRole = "staff";
    displayRole = "captain";
  } else {
    // "waiter", "staff", "cashier"
    dbRole = "staff";
    displayRole = "waiter";
  }

  const pinHash = await bcrypt.hash(pin, 10);
  const admin = createAdminClient();

  const { data: newMember, error } = await admin
    .from("staff_users")
    .insert({
      restaurant_id: targetRestaurantId,
      name,
      role: dbRole,
      pin_hash: pinHash,
        ...permissionChanges(body),
      is_active: true,
    })
    .select("id, name, role, is_active, created_at, can_edit_orders, can_delete_orders")
    .single();

  if (error) {
    return NextResponse.json({ message: error.message }, { status: 500 });
  }

  // Save granular order permissions and phone
  const permissions = setStaffPermissions(
    newMember.id,
    {
      canEditOrders: body.canEditOrders !== undefined ? Boolean(body.canEditOrders) : undefined,
      canDeleteOrders: body.canDeleteOrders !== undefined ? Boolean(body.canDeleteOrders) : undefined,
      assignedPin: pin,
      phone: phone || undefined,
      assignedRole: displayRole,
    },
    displayRole
  );

  await persistStaffRoleToResto(admin, targetRestaurantId, newMember.id, displayRole, phone, pin);

  return NextResponse.json({
    ok: true,
    restaurantId: targetRestaurantId,
    staff: { ...newMember, role: displayRole, phone, permissions },
  }, { status: 201 });
}

export async function PATCH(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const staffContext = await resolveStaffContext(user);
  if (!staffContext) {
    return NextResponse.json({ message: "Staff authentication required" }, { status: 401 });
  }

  const isAuthorized =
    staffContext.isSuperAdmin || ["admin", "owner", "manager"].includes(staffContext.role);
  if (!isAuthorized) {
    return NextResponse.json({ message: "Manager or Owner access required" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const { staffId, isActive, newPin, role, canEditOrders, canDeleteOrders, phone } = body;

  if (!staffId) {
    return NextResponse.json({ message: "staffId is required" }, { status: 400 });
  }

  const admin = createAdminClient();
  const updates: Record<string, unknown> = permissionChanges(body);
  if (typeof isActive === "boolean") updates.is_active = isActive;
  if (body.name) updates.name = String(body.name).trim();
  let newAssignedRole: string | undefined = undefined;
  if (role) {
    const rawR = String(role).trim().toLowerCase();
    if (rawR === "owner" || rawR === "admin" || rawR === "manager") {
      updates.role = "owner";
      newAssignedRole = "owner";
    } else if (rawR === "kitchen") {
      updates.role = "kitchen";
      newAssignedRole = "kitchen";
    } else if (rawR === "rider" || rawR === "delivery") {
      updates.role = "staff";
      newAssignedRole = "rider";
    } else if (rawR === "captain") {
      updates.role = "staff";
      newAssignedRole = "captain";
    } else {
      updates.role = "staff";
      newAssignedRole = "waiter";
    }
  }
  if (newPin) {
    if (!/^\d{4}$/.test(String(newPin).trim())) {
      return NextResponse.json({ message: "PIN must be exactly 4 digits" }, { status: 400 });
    }
    updates.pin_hash = await bcrypt.hash(String(newPin).trim(), 10);
  }

  let query = admin
    .from("staff_users")
    .update(updates)
    .eq("id", staffId);

  if (!staffContext.isSuperAdmin) {
    query = query.eq("restaurant_id", staffContext.restaurantId);
  }

  const { data: updated, error } = await query
    .select("id, name, role, is_active, created_at, can_edit_orders, can_delete_orders")
    .single();

  if (error) {
    return NextResponse.json({ message: error.message }, { status: 500 });
  }

  // Update permissions and/or assignedPin / phone / assignedRole if provided
  if (canEditOrders !== undefined || canDeleteOrders !== undefined || newPin || phone !== undefined || newAssignedRole !== undefined) {
    setStaffPermissions(
      staffId,
      {
        canEditOrders,
        canDeleteOrders,
        assignedPin: newPin ? String(newPin).trim() : undefined,
        phone: phone !== undefined ? String(phone).trim() : undefined,
        assignedRole: newAssignedRole,
      },
      updated.role
    );
  }

  const permissions = savedPermissions(updated, getStaffPermissions(updated.id, updated.role));
  const displayRole = permissions.assignedRole || (updated.role === "staff" ? "waiter" : updated.role === "admin" ? "owner" : updated.role);

  const restoId = staffContext.isSuperAdmin ? (updated as any).restaurant_id : staffContext.restaurantId;
  if (restoId) {
    await persistStaffRoleToResto(
      admin,
      restoId,
      staffId,
      displayRole,
      phone !== undefined ? String(phone).trim() : undefined,
      newPin ? String(newPin).trim() : undefined
    );
  }

  return NextResponse.json({
    ok: true,
    staff: { ...updated, role: displayRole, phone: permissions.phone, permissions },
  });
}