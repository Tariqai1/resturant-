import { authUnavailable, unavailable } from "@/lib/supabase/resilience";
import { catalog, invalidateCatalog } from "@/lib/catalog";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveStaffContext } from "@/lib/auth/staff-context";
import {
  getDishSpecialTag,
  setDishSpecialTag,
  getRestaurantFeatures,
  getDishHalfPortion,
  setDishHalfPortion,
  getDishHalfPrice,
  setDishHalfPrice,
  getDishChannelVisibility,
  setDishChannelVisibility,
  getDishGalleryImages,
  setDishGalleryImages,
  DishChannelVisibility,
} from "@/lib/platform/state";

type AiDishFacts = {
  ingredients: string;
  allergens: string;
  spiceLevel: "mild" | "medium" | "hot" | "";
};

const EMPTY_AI_DISH_FACTS: AiDishFacts = { ingredients: "", allergens: "", spiceLevel: "" };

function sanitizeAiDishFacts(value: unknown): AiDishFacts {
  const facts = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const spiceLevel = facts.spiceLevel === "mild" || facts.spiceLevel === "medium" || facts.spiceLevel === "hot"
    ? facts.spiceLevel
    : "";
  return {
    ingredients: typeof facts.ingredients === "string" ? facts.ingredients.trim().slice(0, 1000) : "",
    allergens: typeof facts.allergens === "string" ? facts.allergens.trim().slice(0, 500) : "",
    spiceLevel,
  };
}

async function saveAiDishFacts(restaurantId: string, itemId: string, value: unknown) {
  const admin = createAdminClient();
  const { data: restaurant, error: readError } = await admin
    .from("restaurants")
    .select("gstin")
    .eq("id", restaurantId)
    .maybeSingle();
  if (readError) throw readError;

  let meta: Record<string, unknown> = {};
  const rawGstin = restaurant?.gstin || "";
  if (rawGstin.startsWith("{") && rawGstin.endsWith("}")) {
    try { meta = JSON.parse(rawGstin); } catch { meta = {}; }
  } else if (rawGstin) {
    meta.gstin_number = rawGstin;
  }
  const dishFacts = (meta.aiDishFacts as Record<string, AiDishFacts>) || {};
  const facts = sanitizeAiDishFacts(value);
  if (facts.ingredients || facts.allergens || facts.spiceLevel) dishFacts[itemId] = facts;
  else delete dishFacts[itemId];
  meta.aiDishFacts = dishFacts;

  const { error: updateError } = await admin
    .from("restaurants")
    .update({ gstin: JSON.stringify(meta) })
    .eq("id", restaurantId);
  if (updateError) throw updateError;
  return facts;
}

export async function GET() {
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

  const [restaurantResult, [categoriesResult, itemsResult], tablesResult] = await Promise.all([
    admin
      .from("restaurants")
      .select("id, name, gstin")
      .eq("id", staffContext.restaurantId)
      .maybeSingle(),
    catalog(staffContext.restaurantId, () => Promise.all([
    admin
      .from("menu_categories")
      .select("id, name, sort_order, is_archived")
      .eq("restaurant_id", staffContext.restaurantId)
      .eq("is_archived", false)
      .order("sort_order", { ascending: true }),
    admin
      .from("menu_items")
      .select("id, category_id, name, description, price, cost_price, is_veg, is_available, is_bestseller, photo_url, created_at")
      .eq("restaurant_id", staffContext.restaurantId)
      .order("name", { ascending: true }),
    ])),
    admin
      .from("restaurant_tables")
      .select("id, table_number, qr_token")
      .eq("restaurant_id", staffContext.restaurantId)
      .order("table_number", { ascending: true }),
  ]);

  let savedAiFacts: Record<string, AiDishFacts> = {};
  if (restaurantResult.data?.gstin?.startsWith("{")) {
    try {
      const meta = JSON.parse(restaurantResult.data.gstin);
      if (meta.aiDishFacts && typeof meta.aiDishFacts === "object") savedAiFacts = meta.aiDishFacts;
    } catch {}
  }

  const itemsWithTags = (itemsResult.data ?? []).map((item) => {
    const halfPortionConfig = getDishHalfPortion(item.id);
    const halfPriceConfig = getDishHalfPrice(item.id);
    const channelVis = getDishChannelVisibility(item.id);
    const gallery = getDishGalleryImages(item.id);
    const allImages = gallery.length > 0 ? gallery : (item.photo_url ? [item.photo_url] : []);
    return {
      ...item,
      special_tag: getDishSpecialTag(item.id) || (item.is_bestseller ? "Chef's Special" : null),
      has_half_portion: halfPortionConfig !== null ? halfPortionConfig : undefined,
      half_price:
        halfPriceConfig !== null
          ? halfPriceConfig
          : Math.round(Number(item.price) * 0.6),
      channel_visibility: channelVis,
      images: allImages,
      ai_facts: sanitizeAiDishFacts(savedAiFacts[item.id]),
    };
  });

  return NextResponse.json({
    ok: true,
    restaurantId: staffContext.restaurantId,
    restaurantName: restaurantResult.data?.name || staffContext.restaurantName || "Order Desk",
    categories: categoriesResult.data ?? [],
    items: itemsWithTags,
    tables: tablesResult.data ?? [],
    features: getRestaurantFeatures(staffContext.restaurantId),
  });
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ message: "Staff authentication required" }, { status: 401 });
  }

  const staffContext = await resolveStaffContext(user);
  if (!staffContext || (!staffContext.isSuperAdmin && !["admin", "owner", "manager"].includes(staffContext.role))) {
    return NextResponse.json({ message: "Admin access required" }, { status: 403 });
  }

  const admin = createAdminClient();
  const body = await request.json().catch(() => ({}));
  const { categoryId, name, description, price, costPrice, isVeg, isBestseller, photoUrl, hasHalfPortion, halfPrice, channelVisibility, images, aiFacts } = body;

  if (!name || price === undefined) {
    return NextResponse.json({ message: "Name and Price are required" }, { status: 400 });
  }

  const primaryPhoto = Array.isArray(images) && images.length > 0 ? images[0] : photoUrl;

  const { data: newItem, error } = await admin
    .from("menu_items")
    .insert({
      restaurant_id: staffContext.restaurantId,
      category_id: categoryId || null,
      name: name.trim(),
      description: description ? description.trim() : null,
      price: Number(price),
      cost_price: costPrice ? Number(costPrice) : null,
      is_veg: Boolean(isVeg),
      is_bestseller: Boolean(isBestseller) || Boolean(body.specialTag),
      photo_url: primaryPhoto ? String(primaryPhoto).trim() : null,
      is_available: true,
    })
    .select("id, category_id, name, description, price, cost_price, is_veg, is_available, is_bestseller, photo_url, created_at")
    .single();

  if (error) {
    return NextResponse.json({ message: error.message }, { status: 500 });
  }
  invalidateCatalog(staffContext.restaurantId);

  const specialTagVal = body.specialTag !== undefined ? body.specialTag : (newItem.is_bestseller ? "Chef's Special" : null);
  if (specialTagVal) {
    setDishSpecialTag(newItem.id, specialTagVal);
  }

  if (hasHalfPortion !== undefined) {
    setDishHalfPortion(newItem.id, Boolean(hasHalfPortion));
  }

  if (halfPrice !== undefined) {
    setDishHalfPrice(newItem.id, Number(halfPrice));
  }

  if (channelVisibility !== undefined) {
    setDishChannelVisibility(newItem.id, channelVisibility as DishChannelVisibility);
  }

  if (Array.isArray(images)) {
    setDishGalleryImages(newItem.id, images);
  }

  let savedAiFacts = EMPTY_AI_DISH_FACTS;
  if (aiFacts !== undefined) {
    try {
      savedAiFacts = await saveAiDishFacts(staffContext.restaurantId, newItem.id, aiFacts);
    } catch (factsError) {
      console.error("Save new dish AI facts error:", factsError);
      return NextResponse.json({ message: "Dish was created, but its verified AI details could not be saved." }, { status: 500 });
    }
  }

  return NextResponse.json(
    {
      ok: true,
      item: {
        ...newItem,
        special_tag: specialTagVal,
        has_half_portion: hasHalfPortion !== undefined ? Boolean(hasHalfPortion) : undefined,
        half_price: halfPrice !== undefined ? Number(halfPrice) : Math.round(Number(newItem.price) * 0.6),
        channel_visibility: (channelVisibility as DishChannelVisibility) || "all",
        images: Array.isArray(images) ? images : (newItem.photo_url ? [newItem.photo_url] : []),
        ai_facts: savedAiFacts,
      },
    },
    { status: 201 }
  );
}

export async function PATCH(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ message: "Staff authentication required" }, { status: 401 });
  }

  const staffContext = await resolveStaffContext(user);
  if (!staffContext || (!staffContext.isSuperAdmin && !["admin", "owner", "manager"].includes(staffContext.role))) {
    return NextResponse.json({ message: "Admin access required" }, { status: 403 });
  }

  const admin = createAdminClient();
  const body = await request.json().catch(() => ({}));
  const { itemId, name, description, categoryId, price, costPrice, isVeg, isBestseller, isAvailable, photoUrl, specialTag, hasHalfPortion, halfPrice, channelVisibility, images, aiFacts } = body;

  if (!itemId) {
    return NextResponse.json({ message: "itemId is required" }, { status: 400 });
  }

  const primaryPhoto = Array.isArray(images) && images.length > 0 ? images[0] : photoUrl;

  const updates: Record<string, unknown> = {};
  if (name !== undefined) updates.name = String(name).trim();
  if (description !== undefined) updates.description = description ? String(description).trim() : null;
  if (categoryId !== undefined) updates.category_id = categoryId || null;
  if (price !== undefined) updates.price = Number(price);
  if (costPrice !== undefined) updates.cost_price = costPrice ? Number(costPrice) : null;
  if (isVeg !== undefined) updates.is_veg = Boolean(isVeg);
  if (isBestseller !== undefined) {
    updates.is_bestseller = Boolean(isBestseller);
  } else if (specialTag !== undefined) {
    updates.is_bestseller = Boolean(specialTag);
  }
  if (isAvailable !== undefined) updates.is_available = Boolean(isAvailable);
  if (primaryPhoto !== undefined) updates.photo_url = primaryPhoto ? String(primaryPhoto).trim() : null;

  const { data: updated, error } = await admin
    .from("menu_items")
    .update(updates)
    .eq("id", itemId)
    .eq("restaurant_id", staffContext.restaurantId)
    .select("id, category_id, name, description, price, cost_price, is_veg, is_available, is_bestseller, photo_url, created_at")
    .single();

  if (error) {
    return NextResponse.json({ message: error.message }, { status: 500 });
  }
  invalidateCatalog(staffContext.restaurantId);

  if (specialTag !== undefined) {
    setDishSpecialTag(itemId, specialTag);
  }

  if (hasHalfPortion !== undefined) {
    setDishHalfPortion(itemId, Boolean(hasHalfPortion));
  }

  if (halfPrice !== undefined) {
    setDishHalfPrice(itemId, Number(halfPrice));
  }

  if (channelVisibility !== undefined) {
    setDishChannelVisibility(itemId, channelVisibility as DishChannelVisibility);
  }

  if (Array.isArray(images)) {
    setDishGalleryImages(itemId, images);
  }

  let savedAiFacts = EMPTY_AI_DISH_FACTS;
  if (aiFacts !== undefined) {
    try {
      savedAiFacts = await saveAiDishFacts(staffContext.restaurantId, itemId, aiFacts);
    } catch (factsError) {
      console.error("Save dish AI facts error:", factsError);
      return NextResponse.json({ message: "Dish was updated, but its verified AI details could not be saved." }, { status: 500 });
    }
  }

  const finalTag = specialTag !== undefined ? specialTag : (getDishSpecialTag(updated.id) || (updated.is_bestseller ? "Chef's Special" : null));
  const finalHalf = hasHalfPortion !== undefined ? Boolean(hasHalfPortion) : (getDishHalfPortion(itemId) ?? undefined);
  const finalHalfPrice = halfPrice !== undefined ? Number(halfPrice) : (getDishHalfPrice(itemId) ?? Math.round(Number(updated.price) * 0.6));
  const finalChannel = channelVisibility !== undefined ? channelVisibility : getDishChannelVisibility(itemId);
  const finalImages = Array.isArray(images) ? images : getDishGalleryImages(itemId);

  return NextResponse.json({
    ok: true,
    item: {
      ...updated,
      special_tag: finalTag,
      has_half_portion: finalHalf,
      half_price: finalHalfPrice,
      channel_visibility: finalChannel,
      images: finalImages.length > 0 ? finalImages : (updated.photo_url ? [updated.photo_url] : []),
      ai_facts: savedAiFacts,
    },
  });
}

export async function DELETE(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ message: "Staff authentication required" }, { status: 401 });
  }

  const staffContext = await resolveStaffContext(user);
  if (!staffContext || (!staffContext.isSuperAdmin && !["admin", "owner", "manager"].includes(staffContext.role))) {
    return NextResponse.json({ message: "Admin access required" }, { status: 403 });
  }

  const admin = createAdminClient();
  const { searchParams } = new URL(request.url);
  const itemId = searchParams.get("id");

  if (!itemId) {
    return NextResponse.json({ message: "itemId is required" }, { status: 400 });
  }

  const { error } = await admin
    .from("menu_items")
    .delete()
    .eq("id", itemId)
    .eq("restaurant_id", staffContext.restaurantId);

  if (error) {
    return NextResponse.json({ message: error.message }, { status: 500 });
  }
  invalidateCatalog(staffContext.restaurantId);

  return NextResponse.json({ ok: true });
}
