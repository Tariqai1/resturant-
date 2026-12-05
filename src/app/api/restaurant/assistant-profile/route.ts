import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveStaffContext } from "@/lib/auth/staff-context";

type AssistantProfile = {
  address: string;
  mapUrl: string;
  phone: string;
  openingHours: string;
  wifiSsid: string;
  wifiPassword: string;
  paymentMethods: string;
};

const EMPTY_PROFILE: AssistantProfile = {
  address: "",
  mapUrl: "",
  phone: "",
  openingHours: "",
  wifiSsid: "",
  wifiPassword: "",
  paymentMethods: "",
};

function sanitizeProfile(input: Record<string, unknown>): AssistantProfile {
  const read = (key: keyof AssistantProfile, maxLength: number) =>
    typeof input[key] === "string" ? input[key].trim().slice(0, maxLength) : "";

  return {
    address: read("address", 500),
    mapUrl: read("mapUrl", 500),
    phone: read("phone", 40),
    openingHours: read("openingHours", 500),
    wifiSsid: read("wifiSsid", 100),
    wifiPassword: read("wifiPassword", 100),
    paymentMethods: read("paymentMethods", 200),
  };
}

async function getOwnerContext() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ message: "Authentication required" }, { status: 401 }) };

  const staffContext = await resolveStaffContext(user);
  if (!staffContext) return { error: NextResponse.json({ message: "Staff record not found" }, { status: 403 }) };
  if (!staffContext.isSuperAdmin && !["owner", "manager", "admin"].includes(staffContext.role.toLowerCase())) {
    return { error: NextResponse.json({ message: "Owner or manager access required" }, { status: 403 }) };
  }
  return { staffContext };
}

export async function GET() {
  try {
    const context = await getOwnerContext();
    if (context.error) return context.error;

    const admin = createAdminClient();
    const { data, error } = await admin
      .from("restaurants")
      .select("gstin")
      .eq("id", context.staffContext.restaurantId)
      .maybeSingle();
    if (error) throw error;

    let profile = EMPTY_PROFILE;
    if (data?.gstin?.startsWith("{")) {
      try {
        const meta = JSON.parse(data.gstin);
        profile = { ...EMPTY_PROFILE, ...sanitizeProfile(meta.aiRestaurantProfile || {}) };
      } catch {
        profile = EMPTY_PROFILE;
      }
    }

    return NextResponse.json({ ok: true, profile });
  } catch (error) {
    console.error("Load AI restaurant profile error:", error);
    return NextResponse.json({ message: "Unable to load restaurant details" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const context = await getOwnerContext();
    if (context.error) return context.error;

    const body = await request.json().catch(() => ({}));
    const profile = sanitizeProfile(body && typeof body === "object" ? body : {});
    if (profile.mapUrl && !/^https:\/\//i.test(profile.mapUrl)) {
      return NextResponse.json({ message: "Map link must use HTTPS" }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data: current, error: readError } = await admin
      .from("restaurants")
      .select("gstin")
      .eq("id", context.staffContext.restaurantId)
      .maybeSingle();
    if (readError) throw readError;

    let meta: Record<string, unknown> = {};
    const rawGstin = current?.gstin || "";
    if (rawGstin.startsWith("{") && rawGstin.endsWith("}")) {
      try {
        meta = JSON.parse(rawGstin);
      } catch {
        meta = {};
      }
    } else if (rawGstin) {
      meta.gstin_number = rawGstin;
    }
    meta.aiRestaurantProfile = profile;

    const { error: updateError } = await admin
      .from("restaurants")
      .update({ gstin: JSON.stringify(meta) })
      .eq("id", context.staffContext.restaurantId);
    if (updateError) throw updateError;

    return NextResponse.json({ ok: true, profile });
  } catch (error) {
    console.error("Save AI restaurant profile error:", error);
    return NextResponse.json({ message: "Unable to save restaurant details" }, { status: 500 });
  }
}
