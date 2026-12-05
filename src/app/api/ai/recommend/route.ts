import { NextRequest, NextResponse } from "next/server";
import { callNvidiaChat, extractJsonFromResponse } from "@/lib/ai/nvidia";
import { createAdminClient } from "@/lib/supabase/admin";
import { getDishChannelVisibility, recordCustomerDemand } from "@/lib/platform/state";

interface CategoryMeta {
  id: string;
  name: string;
}

type ReplyLanguage = "english" | "hindi" | "hinglish";
type RestaurantAssistantProfile = {
  address?: string;
  mapUrl?: string;
  phone?: string;
  openingHours?: string;
  wifiSsid?: string;
  wifiPassword?: string;
  paymentMethods?: string;
};

function detectReplyLanguage(prompt: string): ReplyLanguage {
  if (/[\u0900-\u097F]/.test(prompt)) return "hindi";
  const lower = prompt.toLowerCase();
  if (/\b(kya|hai|hain|mujhe|aap|batao|dikhao|kitna|kahan|kar|chahiye|nahi|nahin|ka|ki|ke|mein|mera|meri|sasta|teekha|shukriya|dhanyavaad|namaste|namaskar|salaam|assalamualaikum)\b/.test(lower)) {
    return "hinglish";
  }
  return "english";
}

function localize(language: ReplyLanguage, english: string, hindi: string, hinglish: string) {
  return language === "english" ? english : language === "hindi" ? hindi : hinglish;
}

async function loadVerifiedRestaurantData(tableToken: string) {
  if (!tableToken) return null;
  const admin = createAdminClient();
  const { data: table, error: tableError } = await admin
    .from("restaurant_tables")
    .select("restaurant_id")
    .eq("qr_token", tableToken)
    .maybeSingle();
  if (tableError || !table) return null;

  const [restaurantResult, categoriesResult, menuResult] = await Promise.all([
    admin.from("restaurants").select("id, name, gstin").eq("id", table.restaurant_id).maybeSingle(),
    admin.from("menu_categories").select("id, name").eq("restaurant_id", table.restaurant_id),
    admin.from("menu_items").select("id, category_id, name, description, price, is_veg, is_available, is_bestseller, photo_url").eq("restaurant_id", table.restaurant_id),
  ]);
  if (restaurantResult.error || menuResult.error) return null;

  let meta: Record<string, any> = {};
  const rawGstin = restaurantResult.data?.gstin || "";
  if (rawGstin.startsWith("{")) {
    try { meta = JSON.parse(rawGstin); } catch { meta = {}; }
  }

  return {
    restaurantName: restaurantResult.data?.name || "Restaurant",
    restaurantId: table.restaurant_id,
    profile: meta.aiRestaurantProfile || {},
    categories: categoriesResult.data || [],
    menuItems: (menuResult.data || []).filter((item) => getDishChannelVisibility(item.id) !== "online_only").map((item) => ({
      ...item,
      ai_facts: meta.aiDishFacts?.[item.id] || { ingredients: "", allergens: "", spiceLevel: "" },
      has_half_portion: undefined,
      half_price: undefined,
    })),
  };
}

// Common food items guests often ask for that traditional Indian dine-in spots might not carry
const OUT_OF_MENU_DETECTORS = [
  { term: "pizza", label: "Pizza", hint: "Fast Food / Italian" },
  { term: "burger", label: "Burger", hint: "Fast Food" },
  { term: "momo", label: "Momos", hint: "Chinese / Fast Food" },
  { term: "pasta", label: "Pasta", hint: "Italian" },
  { term: "noodle", label: "Noodles / Chowmein", hint: "Chinese" },
  { term: "chowmein", label: "Chowmein", hint: "Chinese" },
  { term: "shawarma", label: "Shawarma", hint: "Middle Eastern" },
  { term: "falooda", label: "Falooda", hint: "Dessert / Beverage" },
  { term: "waffle", label: "Waffles", hint: "Dessert" },
  { term: "pancake", label: "Pancakes", hint: "Breakfast / Dessert" },
  { term: "sushi", label: "Sushi", hint: "Japanese" },
  { term: "sandwich", label: "Sandwich", hint: "Fast Food" },
  { term: "taco", label: "Tacos", hint: "Mexican" },
  { term: "dosa", label: "Dosa", hint: "South Indian" },
  { term: "idli", label: "Idli", hint: "South Indian" },
  { term: "beer", label: "Beer / Alcohol", hint: "Bar & Spirits" },
  { term: "wine", label: "Wine", hint: "Bar & Spirits" },
  { term: "whisky", label: "Whisky / Liquor", hint: "Bar & Spirits" },
  { term: "hookah", label: "Hookah / Sheesha", hint: "Lounge" },
];

function isSweetOrDessert(item: any, categoriesMap: Map<string, string>): boolean {
  const catName = (categoriesMap.get(item.category_id) || item.category || "").toLowerCase();
  const n = (item.name || "").toLowerCase();
  const desc = (item.description || "").toLowerCase();

  if (catName.includes("dessert") || catName.includes("sweet") || catName.includes("mithai") || catName.includes("ice cream")) {
    return true;
  }

  return (
    n.includes("gulab") ||
    n.includes("halwa") ||
    n.includes("rasmalai") ||
    n.includes("brownie") ||
    n.includes("ice cream") ||
    n.includes("kheer") ||
    n.includes("kulfi") ||
    n.includes("jalebi") ||
    n.includes("pastry") ||
    n.includes("cake") ||
    n.includes("sweet lassi") ||
    desc.includes("dessert") ||
    desc.includes("sweet pudding")
  );
}

function formatMenuWithDynamicCategories(
  items: any[],
  categories: CategoryMeta[]
): {
  menuText: string;
  hasDesserts: boolean;
  dessertItems: any[];
  bestsellerItems: any[];
  categoriesMap: Map<string, string>;
} {
  const categoriesMap = new Map<string, string>();
  categories.forEach((c) => categoriesMap.set(c.id, c.name));

  const available = items.filter((it) => it.is_available !== false);
  const bestsellers = available.filter((it) => it.is_bestseller);
  const dessertItems = available.filter((it) => isSweetOrDessert(it, categoriesMap));

  // Group dishes by their actual DB Category Name
  const grouped = new Map<string, any[]>();
  available.forEach((it) => {
    let catName = categoriesMap.get(it.category_id) || it.category;
    if (!catName) {
      if (isSweetOrDessert(it, categoriesMap)) catName = "Desserts & Sweets";
      else if (it.is_veg) catName = "Vegetarian";
      else catName = "Non-Vegetarian";
    }
    if (!grouped.has(catName)) {
      grouped.set(catName, []);
    }
    grouped.get(catName)!.push(it);
  });

  const sections: string[] = [];
  grouped.forEach((dishes, catTitle) => {
    const lines = dishes.map((it) => {
      const verifiedFacts = [
        it.ai_facts?.ingredients ? `Verified ingredients: ${it.ai_facts.ingredients}` : "",
        it.ai_facts?.allergens ? `Verified allergens: ${it.ai_facts.allergens}` : "",
        it.ai_facts?.spiceLevel ? `Verified spice: ${it.ai_facts.spiceLevel}` : "",
      ].filter(Boolean).join("; ");
      return `${it.id} | ${it.name} | ₹${it.price} | ${it.is_veg ? "Veg" : "Non-Veg"}${it.description ? ` (${it.description.slice(0, 80)})` : ""}${verifiedFacts ? ` | ${verifiedFacts}` : ""}`;
    });
    sections.push(`=== 📂 ${catTitle.toUpperCase()} ===\n${lines.join("\n")}`);
  });

  return {
    menuText: sections.join("\n\n"),
    hasDesserts: dessertItems.length > 0,
    dessertItems,
    bestsellerItems: bestsellers.length > 0 ? bestsellers : available.slice(0, 4),
    categoriesMap,
  };
}

function cleanDishBulletsFromMessage(msg: string): string {
  if (!msg) return "";
  let text = msg;

  // 1. Remove bullet points
  const lines = text.split("\n");
  const filtered = lines.filter((line) => {
    const l = line.trim();
    if (!l) return false;
    if (
      l.startsWith("-") ||
      l.startsWith("*") ||
      l.startsWith("•") ||
      /^\d+[\.\)]\s/.test(l)
    ) {
      if (
        l.includes("₹") ||
        /starter|main|course|bread|rice|dessert|curry|roti|naan|tikka/i.test(l)
      ) {
        return false;
      }
    }
    if (/^total\s*(price)?:/i.test(l)) {
      return false;
    }
    return true;
  });

  text = filtered.join(" ").replace(/\s+/g, " ").trim();
  text = text.replace(/isme shaamil hai:?/i, "Ye dishes niche cards me di gayi hain:").trim();

  // 2. Clean inline price listings if the model wrote e.g. "Dal (₹260), Paneer (₹300)..."
  if (text.includes("₹")) {
    const sentences = text.split(/(?<=[.!?])\s+/);
    const cleanedSentences = sentences.map((s) => {
      const priceMatches = s.match(/₹\d+/g);
      if (priceMatches && priceMatches.length >= 2) {
        return "Aapke liye chef-special dishes niche visual cards me di gayi hain jahan se aap direct cart me add kar sakte hain.";
      }
      return s;
    });
    text = cleanedSentences.join(" ");
  }

  return text || msg;
}

function getSmallTalkResponse(
  prompt: string,
  restaurantName: string,
  profile: RestaurantAssistantProfile,
  items: any[]
) {
  const normalized = prompt
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const language = detectReplyLanguage(prompt);

  const restaurantTerm = "(?:restaurant|restorant|restraunt|resto|hotel|place)";

  const asksForLocation =
    /\b(address|location|directions?|map|where are you|where is the restaurant|how to reach|reach the restaurant|located)\b/.test(normalized) ||
    /\b(kahan|kahaan|pata|raasta|rasta|location bhejo|address bhejo)\b/.test(normalized) ||
    /(?:पता|कहाँ|कहां|जगह|लोकेशन|रास्ता)/u.test(prompt);

  if (asksForLocation) {
    const hasAddress = Boolean(profile.address?.trim());
    return {
      message: hasAddress
        ? localize(language,
            `${restaurantName} is at ${profile.address}${profile.mapUrl ? ". Use the map link below for directions." : "."}`,
            `${restaurantName} का पता है: ${profile.address}${profile.mapUrl ? ". नीचे दिए नक्शे से रास्ता देख सकते हैं।" : "।"}`,
            `${restaurantName} ka address ${profile.address} hai${profile.mapUrl ? ". Neeche map link se directions mil jayengi." : "."}`)
        : localize(language,
            `I don't have a verified address for ${restaurantName || "this restaurant"}. Tap Call staff and the team can guide you.`,
            `${restaurantName || "रेस्तरां"} का सत्यापित पता यहाँ उपलब्ध नहीं है। मदद के लिए “Call staff” दबाएँ; हमारी टीम रास्ता बता देगी।`,
            `${restaurantName || "Restaurant"} ka verified address mere paas nahi hai. Call staff dabayein, team directions de degi.`),
      actionLink: hasAddress ? profile.mapUrl : undefined,
      actionLabel: hasAddress && profile.mapUrl ? localize(language, "Open map", "Map kholen", "Map kholen") : undefined,
      handoffRequested: !hasAddress,
      followUpSuggestions: [localize(language, "Show menu", "Menu dekhein", "Menu dekhein"), localize(language, "Popular dishes", "Lokpriya dishes", "Popular dishes")],
    };
  }

  const asksForRestaurantName =
    new RegExp(`\\b${restaurantTerm}\\b.{0,32}\\b(?:name|naam)\\b`).test(normalized) ||
    new RegExp(`\\b(?:name|naam)\\b.{0,32}\\b${restaurantTerm}\\b`).test(normalized);

  if (asksForRestaurantName) {
    return {
      message: localize(language,
        `This is ${restaurantName || "our restaurant"}. What would you like to know about the menu?`,
        `Yeh ${restaurantName || "hamara restaurant"} hai. Menu ke baare mein kya jaanna chahenge?`,
        `Yeh ${restaurantName || "hamara restaurant"} hai. Menu mein kya dekhna chahenge?`),
      followUpSuggestions: [localize(language, "Show menu", "Menu dekhein", "Menu dekhein"), localize(language, "Popular dishes", "Lokpriya dishes", "Popular dishes")],
    };
  }

  const asksForHours =
    /\b(opening hours|closing time|opening time|business hours|open now|what time|opening|closing|timing|hours)\b/.test(normalized) ||
    /\b(kab khulta|kab khulte|kab band|kitne baje|khula hai|khule hain|band hota)\b/.test(normalized);

  if (asksForHours) {
    const hasHours = Boolean(profile.openingHours?.trim());
    return {
      message: hasHours
        ? localize(language, `${restaurantName} hours: ${profile.openingHours}.`, `${restaurantName} ka samay: ${profile.openingHours}.`, `${restaurantName} ke hours: ${profile.openingHours}.`)
        : localize(language, "I don't have verified opening hours. Tap Call staff and they'll confirm today's timing.", "Opening hours ki verified jankari nahi hai. Aaj ka samay jaanne ke liye Call staff dabayein.", "Opening hours mere paas verified nahi hain. Aaj ka timing jaanne ke liye Call staff dabayein."),
      handoffRequested: !hasHours,
      followUpSuggestions: [localize(language, "Show menu", "Menu dekhein", "Menu dekhein"), localize(language, "Popular dishes", "Lokpriya dishes", "Popular dishes")],
    };
  }

  const asksForContact =
    /\b(phone number|contact number|contact details|telephone|call the restaurant|restaurant phone|phone|number)\b/.test(normalized) ||
    /\b(contact|phone|number)\b.{0,18}\b(?:restaurant|restorant|restraunt|resto|hotel)\b/.test(normalized);

  if (asksForContact) {
    const hasPhone = Boolean(profile.phone?.trim());
    return {
      message: hasPhone
        ? localize(language, `You can contact ${restaurantName} at ${profile.phone}.`, `${restaurantName} ka contact number ${profile.phone} hai.`, `${restaurantName} ko ${profile.phone} par contact kar sakte hain.`)
        : localize(language, "I don't have a verified contact number. Tap Call staff to reach the team.", "Verified contact number listed nahi hai. Team se baat karne ke liye Call staff dabayein.", "Verified phone number mere paas nahi hai. Team se baat karne ke liye Call staff dabayein."),
      handoffRequested: !hasPhone,
      followUpSuggestions: [localize(language, "Show menu", "Menu dekhein", "Menu dekhein"), localize(language, "Popular dishes", "Lokpriya dishes", "Popular dishes")],
    };
  }

  const asksAboutAllergies =
    /\b(allerg(?:y|ies|ic)|allergic|peanut|nuts?|gluten|dairy|lactose|food intolerance|halal|jain food|vegan)\b/.test(normalized);

  const mentionsMenuItem = items.some((item) => {
    const itemName = String(item.name || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return itemName && ` ${normalized} `.includes(` ${itemName} `);
  });

  if (asksAboutAllergies && !mentionsMenuItem) {
    return {
      message: localize(language,
        "For allergy or dietary-safety questions, please ask our staff to confirm ingredients and cross-contact before ordering.",
        "Allergy ya dietary safety ke liye order se pehle staff se ingredients aur cross-contact confirm kar lijiye.",
        "Allergy safety ke liye order se pehle staff se ingredients aur cross-contact confirm kar lijiye."),
      handoffRequested: true,
      followUpSuggestions: [localize(language, "Vegetarian options", "Veg options", "Veg options"), localize(language, "Show menu", "Menu dekhein", "Menu dekhein")],
    };
  }

  const asksAboutWifi = /\b(wi ?fi|wireless password|wifi password|network password)\b/.test(normalized);
  if (asksAboutWifi) {
    const hasWifi = Boolean(profile.wifiSsid?.trim() || profile.wifiPassword?.trim());
    return {
      message: hasWifi
        ? localize(language, `Guest Wi-Fi: ${profile.wifiSsid || "network name not listed"}${profile.wifiPassword ? ` · Password: ${profile.wifiPassword}` : ""}.`, `Guest Wi-Fi: ${profile.wifiSsid || "network name listed nahi hai"}${profile.wifiPassword ? ` · Password: ${profile.wifiPassword}` : ""}.`, `Guest Wi-Fi ${profile.wifiSsid || "network"} hai${profile.wifiPassword ? `, password ${profile.wifiPassword}` : ""}.`)
        : localize(language, "Guest Wi-Fi details aren't listed. Tap Call staff and they can help.", "Guest Wi-Fi ki details listed nahi hain. Madad ke liye Call staff dabayein.", "Guest Wi-Fi details mere paas nahi hain. Call staff dabayein, team help karegi."),
      handoffRequested: !hasWifi,
      followUpSuggestions: [],
    };
  }

  const asksAboutPayments = /\b(payment options?|payment methods?|upi|cash|credit card|debit card|card payment)\b/.test(normalized);
  if (asksAboutPayments) {
    const hasPayments = Boolean(profile.paymentMethods?.trim());
    return {
      message: hasPayments
        ? localize(language, `We accept: ${profile.paymentMethods}.`, `Yahan payment ke liye ${profile.paymentMethods} accepted hain.`, `Yahan ${profile.paymentMethods} se payment kar sakte hain.`)
        : localize(language, "Verified payment methods aren't listed. Tap Call staff to confirm before ordering.", "Verified payment methods listed nahi hain. Order se pehle Call staff dabakar confirm kar lein.", "Payment methods verified nahi hain. Order se pehle Call staff se confirm kar lein."),
      handoffRequested: !hasPayments,
      followUpSuggestions: [],
    };
  }

  const asksAboutFacilities = /\b(parking|park the car|washroom|restroom|toilet|wheelchair access|wheelchair accessible|reservation|table booking|booking)\b/.test(normalized);

  if (asksAboutFacilities) {
    return {
      message: localize(language, "I don't have verified details for that facility. Tap Call staff and the team can confirm.", "Is facility ki verified jankari nahi hai. Confirm karne ke liye Call staff dabayein.", "Is facility ki verified detail mere paas nahi hai. Confirm karne ke liye Call staff dabayein."),
      handoffRequested: true,
      followUpSuggestions: [],
    };
  }

  if (/^(?:h+i+|hello+|hey+|heya+|hlo+|namaste|namaskar|salaam|assalamualaikum|good morning|good afternoon|good evening)(?: there)?$/.test(normalized)) {
    return {
      message: localize(language, `Hi! Welcome to ${restaurantName || "our restaurant"}. What are you in the mood for today?`, `${restaurantName || "Hamare restaurant"} mein swagat hai. Aaj kya khane ka mann hai?`, `${restaurantName || "Hamare restaurant"} mein swagat hai. Aaj kya khane ka mood hai?`),
      followUpSuggestions: [localize(language, "Popular dishes", "Lokpriya dishes", "Popular dishes"), localize(language, "Vegetarian options", "Shakahari options", "Veg options"), localize(language, "Something light", "Halka khana", "Kuch light")],
    };
  }

  if (/^(?:नमस्ते|नमस्कार|हैलो|हाय|सलाम)$/.test(normalized)) {
    return {
      message: `नमस्ते! ${restaurantName || "हमारे रेस्तरां"} में आपका स्वागत है। आज क्या खाना पसंद करेंगे?`,
      followUpSuggestions: ["लोकप्रिय व्यंजन", "शाकाहारी विकल्प", "हल्का खाना"],
    };
  }

  if (/^(?:thanks?|thank you|thx|shukriya|dhanyavaad|bahut shukriya)(?: so much)?$/.test(normalized)) {
    return {
      message: localize(language, "You're welcome! Ask me about a dish or tell me what you'd like to eat.", "Aapka swagat hai! Kisi dish ya menu ke baare mein poochhiye.", "Aapka swagat hai! Kisi dish ya menu ke baare mein poochhna ho to batayein."),
      followUpSuggestions: [localize(language, "Popular dishes", "Lokpriya dishes", "Popular dishes"), localize(language, "Desserts", "Meetha", "Kuch meetha"), localize(language, "My bill", "Mera bill", "Mera bill")],
    };
  }

  if (/^(?:how are you|how s it going|kaise ho|kaise hain|aap kaise hain|kya haal|kya haal hai)$/.test(normalized)) {
    return {
      message: localize(language, "I'm doing well, thanks! What would you like to eat today?", "Main theek hoon, shukriya! Aaj kya khana pasand karenge?", "Main badhiya hoon, shukriya! Aaj kya khane ka mood hai?"),
      followUpSuggestions: [localize(language, "Popular dishes", "Lokpriya dishes", "Popular dishes"), localize(language, "Spicy starters", "Teekhe starters", "Spicy starters"), localize(language, "Vegetarian options", "Shakahari options", "Veg options")],
    };
  }

  if (/^(?:help|what can you do|aap kya kar sakte hain|kaise help karoge)$/.test(normalized)) {
    return {
      message: localize(language, "I can suggest dishes by taste, dietary preference, or budget. What sounds good?", "Main swaad, diet preference ya budget ke hisaab se dishes suggest kar sakta hoon. Aap kya dekhna chahenge?", "Main taste, diet preference ya budget ke hisaab se dishes suggest kar sakta hoon. Kya dekhna chahenge?"),
      followUpSuggestions: [localize(language, "Popular dishes", "Lokpriya dishes", "Popular dishes"), localize(language, "Vegetarian options", "Shakahari options", "Veg options"), localize(language, "Under ₹250", "₹250 se kam", "Under ₹250")],
    };
  }

  if (/^(?:not spicy|no spice|mild please|mild food|kam teekha|kam tikha|teekha nahi|tikha nahi|bilkul spicy nahi)$/.test(normalized)) {
    return {
      message: localize(language, "Got it, you prefer mild food. I'll only label dishes mild when the menu has a verified spice level.", "Samajh gaya, aapko halka teekha khana chahiye. Main sirf wahi dishes mild bataunga jinka spice level verified hai.", "Samajh gaya, aapko mild khana chahiye. Main verified spice level wali dishes hi suggest karunga."),
      followUpSuggestions: [localize(language, "Mild vegetarian options", "Mild shakahari options", "Mild veg options"), localize(language, "Mild non-veg options", "Mild non-veg options", "Mild non-veg options")],
    };
  }

  if (/^(?:something cheaper|cheaper options|lower budget|less expensive|kuch sasta|saste options|budget kam hai|aur sasta)$/.test(normalized)) {
    return {
      message: localize(language, "Sure. What's your approximate budget per person?", "Zaroor. Har person ke liye aapka lagbhag budget kitna hai?", "Bilkul. Per person approx budget kitna rakhna hai?"),
      followUpSuggestions: ["Under ₹200", "Under ₹300", "Under ₹500"],
    };
  }

  return null;
}

function getMenuFactResponse(prompt: string, items: any[]) {
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  const normalizedPrompt = normalize(prompt);
  const language = detectReplyLanguage(prompt);
  const item = items.find((candidate) => {
    const normalizedName = normalize(candidate.name || "");
    return normalizedName.length > 0 && ` ${normalizedPrompt} `.includes(` ${normalizedName} `);
  });

  if (!item) return null;

  const asksPrice = /\b(price|cost|rate|kitna|kitne|kitnay|keemat|daam|how much)\b/.test(normalizedPrompt);
  const asksAvailability = /\b(available|availability|in stock|milta|milti|milega|milega|serve karte|hai kya)\b/.test(normalizedPrompt);
  const asksDiet = /\b(veg|vegetarian|non veg|nonveg)\b/.test(normalizedPrompt);
  const asksDetails = /\b(what is|tell me|details|ingredients|contains|kya hota|kya hai|bana|made of|spicy|teekha|mild)\b/.test(normalizedPrompt);
  const asksIngredients = /\b(ingredient|ingredients|contains|made of|kis se bana|kya hota)\b/.test(normalizedPrompt);
  const asksAllergens = /\b(allerg|allergen|peanut|nuts?|gluten|dairy|lactose)\b/.test(normalizedPrompt);
  const asksSpice = /\b(spicy|spice|teekha|tikha|mild|hot|medium)\b/.test(normalizedPrompt);

  if (asksAvailability) {
    return item.is_available === false
      ? {
          message: localize(language, `${item.name} is currently unavailable. Would you like an available alternative?`, `${item.name} filhaal available nahi hai. Kya main available menu se koi alternative suggest karun?`, `${item.name} abhi available nahi hai. Koi available alternative dekhna chahenge?`),
          followUpSuggestions: ["Available dishes dikhao", "Popular dishes"],
        }
      : {
          message: localize(language, `Yes, ${item.name} is currently available.`, `Haan, ${item.name} abhi menu mein available hai.`, `Haan, ${item.name} abhi available hai.`),
          followUpSuggestions: ["Iski price kya hai?", "Aur dishes suggest karo"],
        };
  }

  if (asksPrice) {
    return {
      message: item.is_available === false
        ? localize(language, `${item.name} is currently unavailable. Its listed menu price is ₹${Number(item.price) || 0}.`, `${item.name} filhaal available nahi hai. Menu mein listed price ₹${Number(item.price) || 0} hai.`, `${item.name} abhi available nahi hai. Menu price ₹${Number(item.price) || 0} hai.`)
        : localize(language, `${item.name} is ₹${Number(item.price) || 0}.`, `${item.name} ki menu price ₹${Number(item.price) || 0} hai.`, `${item.name} ka price ₹${Number(item.price) || 0} hai.`),
      followUpSuggestions: ["Ye veg hai?", "Available dishes dikhao"],
    };
  }

  if (asksDiet) {
    return {
      message: localize(language, `${item.name} is ${item.is_veg ? "vegetarian" : "non-vegetarian"}.`, `${item.name} ${item.is_veg ? "shakahari" : "maansahari"} hai.`, `${item.name} ${item.is_veg ? "veg" : "non-veg"} hai.`),
      followUpSuggestions: ["Iski price kya hai?", "Aur options dikhao"],
    };
  }

  if (asksAllergens) {
    const allergens = item.ai_facts?.allergens?.trim();
    return allergens
      ? {
          message: localize(language, `Verified allergen information for ${item.name}: ${allergens}. Please confirm with staff before ordering, as kitchen cross-contact may occur.`, `${item.name} ke verified allergens: ${allergens}. Allergy ho to order se pehle staff se cross-contact bhi confirm kar lijiye.`, `${item.name} mein verified allergens: ${allergens}. Allergy ho to order se pehle staff se cross-contact confirm kar lein.`),
          followUpSuggestions: ["Call staff", "Show menu"],
          handoffRequested: true,
        }
      : {
          message: localize(language, `I don't have verified allergen information for ${item.name}. Please ask staff to confirm ingredients and cross-contact before ordering.`, `${item.name} ke verified allergen details mere paas nahi hain. Order se pehle staff se ingredients aur cross-contact confirm karein.`, `${item.name} ke allergen details verified nahi hain. Order se pehle staff se ingredients aur cross-contact confirm kar lein.`),
          followUpSuggestions: ["Call staff", "Show menu"],
          handoffRequested: true,
        };
  }

  if (asksSpice && item.ai_facts?.spiceLevel) {
    const spice = item.ai_facts.spiceLevel;
    return {
      message: localize(language, `${item.name} is marked ${spice} spice in the restaurant's menu details.`, `Menu details mein ${item.name} ka spice level ${spice} diya hai.`, `${item.name} ka verified spice level ${spice} hai.`),
      followUpSuggestions: ["Show similar dishes", "Show menu"],
    };
  }

  if (asksIngredients) {
    const ingredients = item.ai_facts?.ingredients?.trim();
    return ingredients
      ? {
          message: localize(language, `Verified ingredients listed for ${item.name}: ${ingredients}. If you have an allergy, please confirm with staff before ordering.`, `${item.name} ke verified ingredients: ${ingredients}. Allergy ho to order se pehle staff se confirm karein.`, `${item.name} ke ingredients: ${ingredients}. Allergy ho to order se pehle staff se confirm kar lein.`),
          followUpSuggestions: ["What allergens does it contain?", "Show menu"],
        }
      : {
          message: localize(language, `Ingredients for ${item.name} aren't in the verified menu details. Please ask staff before ordering, especially for allergy concerns.`, `${item.name} ke ingredients verified menu mein listed nahi hain. Order se pehle staff se poochh lijiye, khaaskar allergy ke liye.`, `${item.name} ke ingredients verified nahi hain. Order se pehle staff se confirm kar lein, especially allergy ke liye.`),
          followUpSuggestions: ["Call staff", "Show menu"],
          handoffRequested: true,
        };
  }

  if (asksDetails) {
    if (item.description?.trim()) {
      return {
        message: `${item.name}: ${item.description.trim()}`,
        followUpSuggestions: ["Iski price kya hai?", "Aur options dikhao"],
      };
    }

    return {
      message: localize(language, `Verified details for ${item.name} aren't listed. Please ask staff to confirm before ordering.`, `${item.name} ki verified detail menu mein nahi hai. Order se pehle staff se confirm kar lijiye.`, `${item.name} ki verified detail listed nahi hai. Order se pehle staff se confirm kar lein.`),
      followUpSuggestions: ["Iski price kya hai?", "Available dishes dikhao"],
      handoffRequested: true,
    };
  }

  return null;
}

function isFoodRelatedRequest(prompt: string): boolean {
  return /\b(menu|dish|dishes|food|eat|eating|craving|recommend|suggest|bestsellers?|popular|top|starters?|main course|desserts?|sweets?|meetha|veg|vegetarian|non.?veg|chicken|mutton|fish|paneer|rice|biryani|naan|roti|spicy|teekha|mild|cheaper|cheap|budget|under\s*₹?\s*\d+|combo|meals?|thali|beverages?|drinks?|coffee|chai|tea|taste|flavour|portion|half|full)\b/i.test(prompt);
}

function buildCuratedCombo(
  itemsList: any[],
  categoriesMap: Map<string, string>,
  pLower: string,
  restoName: string,
  dessertItems: any[],
  bestsellerItems: any[]
): { dishes: any[]; totalPrice: number; isAllVeg: boolean; comboLabel: string; customMessage: string } | null {
  const available = itemsList.filter((it) => it.is_available !== false);
  if (available.length === 0) return null;

  const isVegOnly = pLower.includes("veg") && !pLower.includes("non-veg") && !pLower.includes("nonveg");
  const isNonVegOnly =
    pLower.includes("non-veg") ||
    pLower.includes("nonveg") ||
    pLower.includes("chicken") ||
    pLower.includes("mutton") ||
    pLower.includes("fish");

  let pool = available;
  if (isVegOnly) {
    pool = pool.filter((it) => it.is_veg);
  }

  // Detect Party Size
  const isSolo = pLower.includes("1 person") || pLower.includes("single") || pLower.includes("ek person");
  const isGrandGroup =
    pLower.includes("5+") ||
    pLower.includes("5 ya") ||
    pLower.includes("5 log") ||
    pLower.includes("grand") ||
    pLower.includes("group") ||
    pLower.includes("feast") ||
    pLower.includes("zyada log");
  const isFamily =
    pLower.includes("3 se 4") ||
    pLower.includes("3-4") ||
    pLower.includes("family") ||
    pLower.includes("4 log") ||
    pLower.includes("chaar log");

  // 1. Starters
  const starterCandidates = pool.filter((it) => {
    const cat = (categoriesMap.get(it.category_id) || it.category || "").toLowerCase();
    const n = it.name.toLowerCase();
    const isStarterCat =
      cat.includes("starter") ||
      cat.includes("snack") ||
      cat.includes("appetizer") ||
      cat.includes("tandoori") ||
      cat.includes("kebab") ||
      cat.includes("chinese");
    const isStarterName =
      n.includes("tikka") ||
      n.includes("kebab") ||
      n.includes("corn") ||
      n.includes("crispy") ||
      n.includes("roll") ||
      n.includes("65") ||
      n.includes("chilli") ||
      n.includes("fry") ||
      n.includes("dry") ||
      n.includes("soup");
    return isStarterCat || isStarterName;
  });

  // 2. Main Courses / Curries
  const mainCandidates = pool.filter((it) => {
    const cat = (categoriesMap.get(it.category_id) || it.category || "").toLowerCase();
    const n = it.name.toLowerCase();
    const isMainCat =
      cat.includes("main") ||
      cat.includes("curry") ||
      cat.includes("gravy") ||
      cat.includes("special");
    const isMainName =
      n.includes("makhani") ||
      n.includes("butter") ||
      n.includes("kadhai") ||
      n.includes("curry") ||
      n.includes("handi") ||
      n.includes("masala") ||
      n.includes("korma") ||
      n.includes("dal") ||
      n.includes("paneer") ||
      n.includes("kofta");
    return isMainCat || isMainName;
  });

  // 3. Bread or Rice
  const breadRiceCandidates = pool.filter((it) => {
    const cat = (categoriesMap.get(it.category_id) || it.category || "").toLowerCase();
    const n = it.name.toLowerCase();
    const isBreadCat =
      cat.includes("bread") ||
      cat.includes("roti") ||
      cat.includes("rice") ||
      cat.includes("biryani");
    const isBreadName =
      n.includes("naan") ||
      n.includes("roti") ||
      n.includes("kulcha") ||
      n.includes("paratha") ||
      n.includes("biryani") ||
      n.includes("rice") ||
      n.includes("pulao");
    return isBreadCat || isBreadName;
  });

  // 4. Dessert or Beverage
  let sweetOrDrink: any = null;
  if (dessertItems.length > 0) {
    sweetOrDrink = dessertItems[0];
  } else {
    const drinkCandidates = available.filter((it) => {
      const cat = (categoriesMap.get(it.category_id) || it.category || "").toLowerCase();
      const n = it.name.toLowerCase();
      return (
        cat.includes("beverage") ||
        cat.includes("drink") ||
        n.includes("chai") ||
        n.includes("tea") ||
        n.includes("lassi") ||
        n.includes("soda") ||
        n.includes("lime") ||
        n.includes("shake")
      );
    });
    sweetOrDrink = drinkCandidates[0];
  }

  const comboDishes: any[] = [];

  if (isSolo) {
    // 1 Main + 1 Bread or Beverage
    if (mainCandidates.length > 0) comboDishes.push(mainCandidates[0]);
    if (breadRiceCandidates.length > 0) comboDishes.push(breadRiceCandidates[0]);
    else if (sweetOrDrink) comboDishes.push(sweetOrDrink);
  } else if (isGrandGroup) {
    // 5+ Group Feast: 2 Starters + 2 Mains + 1 Bread + 1 Dessert/Rice (5-6 dishes)
    const s1 = starterCandidates.find((it) => isNonVegOnly ? !it.is_veg : it.is_veg) || starterCandidates[0];
    const s2 = starterCandidates.find((it) => it.id !== s1?.id) || null;
    if (s1) comboDishes.push(s1);
    if (s2) comboDishes.push(s2);

    const m1 = mainCandidates.find((it) => isNonVegOnly ? !it.is_veg : it.is_veg) || mainCandidates[0];
    const m2 = mainCandidates.find((it) => it.id !== m1?.id && !comboDishes.some(d => d.id === it.id)) || null;
    if (m1 && !comboDishes.some(d => d.id === m1.id)) comboDishes.push(m1);
    if (m2 && !comboDishes.some(d => d.id === m2.id)) comboDishes.push(m2);

    const bread = breadRiceCandidates.find((it) => !comboDishes.some(d => d.id === it.id));
    if (bread) comboDishes.push(bread);

    if (sweetOrDrink && !comboDishes.some(d => d.id === sweetOrDrink.id)) {
      comboDishes.push(sweetOrDrink);
    }
  } else {
    // Standard / 2-4 People
    const s = starterCandidates.find((it) => (isNonVegOnly ? !it.is_veg : true) && it.is_bestseller) ||
              starterCandidates.find((it) => isNonVegOnly ? !it.is_veg : true) ||
              starterCandidates[0];
    if (s) comboDishes.push(s);

    const m = mainCandidates.find((it) => (isNonVegOnly ? !it.is_veg : true) && it.is_bestseller) ||
              mainCandidates.find((it) => isNonVegOnly ? !it.is_veg : true) ||
              mainCandidates[0];
    if (m && !comboDishes.some(d => d.id === m.id)) comboDishes.push(m);

    if (isFamily && mainCandidates.length > 1) {
      const m2 = mainCandidates.find((it) => !comboDishes.some(d => d.id === it.id));
      if (m2) comboDishes.push(m2);
    }

    const b = breadRiceCandidates.find((it) => !comboDishes.some(d => d.id === it.id));
    if (b) comboDishes.push(b);

    if (sweetOrDrink && !comboDishes.some(d => d.id === sweetOrDrink.id)) {
      comboDishes.push(sweetOrDrink);
    }
  }

  // Fill up if needed
  const maxLimit = isGrandGroup ? 5 : isSolo ? 2 : 4;
  for (const b of bestsellerItems) {
    if (comboDishes.length >= maxLimit) break;
    if (!comboDishes.some((d) => d.id === b.id)) {
      comboDishes.push(b);
    }
  }
  for (const p of pool) {
    if (comboDishes.length >= maxLimit) break;
    if (!comboDishes.some((d) => d.id === p.id)) {
      comboDishes.push(p);
    }
  }

  if (comboDishes.length === 0) return null;

  const totalPrice = comboDishes.reduce((sum, d) => sum + Number(d.price || 0), 0);
  const isAllVeg = comboDishes.every((d) => d.is_veg);
  const comboLabel = isAllVeg ? "Veg" : "Special";

  let customMessage = "";
  if (isGrandGroup) {
    customMessage = `5+ logon ki grand group feast ke liye hamare chef ne ye complete ${comboDishes.length}-item variety feast pack prepare kiya hai (Total: ₹${totalPrice}). Niche diye button se aap pura feast 1 tap me cart me add kar sakte hain!`;
  } else if (isSolo) {
    customMessage = `Aapke solo meal ke liye hamare chef ne ye quick balanced combination select kiya hai (Total: ₹${totalPrice}). Niche diye button se aap ise direct cart me add kar sakte hain!`;
  } else if (isFamily) {
    customMessage = `Aapke parivaar ke liye hamare chef ne ye balanced ${comboLabel} Family Dinner Meal chuna hai (Total: ₹${totalPrice}). Niche diye button se aap pura combo 1 tap me cart me add kar sakte hain!`;
  } else {
    customMessage = `Aapke liye hamare chef ne ye balanced ${comboLabel} Dinner Combo chuna hai (Total: ₹${totalPrice}). Niche diye button se aap pura combo 1 tap me cart me add kar sakte hain!`;
  }

  return {
    dishes: comboDishes,
    totalPrice,
    isAllVeg,
    comboLabel,
    customMessage,
  };
}

export async function POST(req: NextRequest) {
  let guestPrompt = "";
  let itemsList: any[] = [];
  let categoriesList: CategoryMeta[] = [];
  let restoName = "";
  let restaurantId = "";
  let chatHistory: any[] = [];
  let restaurantProfile: RestaurantAssistantProfile = {};
  let guestPreferences: { diet?: string; spice?: string; maxBudget?: number } = {};

  try {
    const body = await req.json().catch(() => ({}));
    guestPrompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    itemsList = Array.isArray(body.menuItems) ? body.menuItems : [];
    categoriesList = Array.isArray(body.categories) ? body.categories : [];
    restoName = typeof body.restaurantName === "string" ? body.restaurantName : "";
    restaurantId = typeof body.restaurantId === "string" ? body.restaurantId : "";
    chatHistory = Array.isArray(body.chatHistory) ? body.chatHistory : [];
    guestPreferences = body.preferences && typeof body.preferences === "object" ? body.preferences : {};

    const tableToken = typeof body.tableToken === "string" ? body.tableToken : "";
    if (!tableToken) {
      return NextResponse.json({ ok: false, error: "Table token is required" }, { status: 400 });
    }
    const verifiedData = await loadVerifiedRestaurantData(tableToken);
    if (!verifiedData) {
      return NextResponse.json({ ok: false, error: "Table link could not be verified" }, { status: 404 });
    }
    itemsList = verifiedData.menuItems;
    categoriesList = verifiedData.categories;
    restoName = verifiedData.restaurantName;
    restaurantId = verifiedData.restaurantId;
    restaurantProfile = verifiedData.profile;

    const language = detectReplyLanguage(guestPrompt);

    if (!guestPrompt) {
      return NextResponse.json({ ok: false, error: "Prompt is required" }, { status: 400 });
    }

    const pLower = guestPrompt.toLowerCase();

    const smallTalkResponse = getSmallTalkResponse(guestPrompt, restoName, restaurantProfile, itemsList);
    if (smallTalkResponse) {
      return NextResponse.json({
        ok: true,
        message: smallTalkResponse.message,
        recommendedDishIds: [],
        pairingTip: null,
        followUpSuggestions: smallTalkResponse.followUpSuggestions,
        handoffRequested: smallTalkResponse.handoffRequested || false,
        actionLink: smallTalkResponse.actionLink,
        actionLabel: smallTalkResponse.actionLabel,
      });
    }

    const menuFactResponse = getMenuFactResponse(guestPrompt, itemsList);
    if (menuFactResponse) {
      return NextResponse.json({
        ok: true,
        message: menuFactResponse.message,
        recommendedDishIds: [],
        pairingTip: null,
        followUpSuggestions: menuFactResponse.followUpSuggestions,
        handoffRequested: Boolean(menuFactResponse.handoffRequested),
      });
    }

    const preferenceMatch = guestPrompt.match(/(?:under|below|less than|upto|up to|₹)\s*₹?\s*(\d{2,5})/i);
    if (preferenceMatch) guestPreferences.maxBudget = Number(preferenceMatch[1]);
    if (/\b(veg|vegetarian|jain)\b/i.test(guestPrompt) && !/\b(non.?veg|chicken|mutton|fish)\b/i.test(guestPrompt)) guestPreferences.diet = "veg";
    if (/\b(non.?veg|chicken|mutton|fish)\b/i.test(guestPrompt)) guestPreferences.diet = "nonveg";
    if (/\b(not spicy|no spice|mild|kam teekha|kam tikha|teekha nahi|tikha nahi)\b/i.test(guestPrompt)) guestPreferences.spice = "mild";
    if (/\b(spicy|very spicy|teekha|tikha|mirchi)\b/i.test(guestPrompt)) guestPreferences.spice = "hot";

    const isRecommendationRequest = /\b(recommend|suggest|show|dikhao|options|bestseller|popular|combo|meal|thali|craving|mood|starter|dessert|sweet|meetha|budget|under|below|less than|upto|up to)\b/i.test(guestPrompt) || /₹\s*\d/.test(guestPrompt);
    const effectiveItems = itemsList.filter((item) => {
      if (item.is_available === false) return false;
      if (isRecommendationRequest && guestPreferences.diet === "veg" && !item.is_veg) return false;
      if (isRecommendationRequest && guestPreferences.diet === "nonveg" && item.is_veg) return false;
      if (isRecommendationRequest && guestPreferences.maxBudget && Number(item.price) > guestPreferences.maxBudget) return false;
      if (isRecommendationRequest && guestPreferences.spice === "mild" && item.ai_facts?.spiceLevel !== "mild") return false;
      if (isRecommendationRequest && guestPreferences.spice === "hot" && item.ai_facts?.spiceLevel !== "hot") return false;
      return true;
    });

    if (isRecommendationRequest && effectiveItems.length === 0) {
      const noMatchMessage = localize(language,
        "I couldn't find an available dish that matches all those preferences. Would you like to relax the budget or dietary filter?",
        "In preferences ke saath koi available dish nahi mili. Kya budget ya diet preference mein thodi chhoot dein?",
        "Aapki preferences ke hisaab se available dish nahi mili. Budget ya diet preference thodi adjust karein?");
      return NextResponse.json({
        ok: true,
        message: noMatchMessage,
        recommendedDishIds: [],
        pairingTip: null,
        followUpSuggestions: ["Raise my budget", "Veg options", "Show all available dishes"],
      });
    }

    if (isRecommendationRequest) itemsList = effectiveItems;
    const { menuText, hasDesserts, dessertItems, bestsellerItems, categoriesMap } =
      formatMenuWithDynamicCategories(itemsList, categoriesList);

    const asksForBestsellers = /\b(best\s?sellers?|popular dishes?|top dishes?|chef'?s picks?)\b/i.test(guestPrompt);
    if (asksForBestsellers) {
      const verifiedBestsellers = itemsList.filter((item) => item.is_available !== false && item.is_bestseller);
      const picks = (verifiedBestsellers.length > 0 ? verifiedBestsellers : itemsList.filter((item) => item.is_available !== false)).slice(0, 4);
      return NextResponse.json({
        ok: true,
        message: verifiedBestsellers.length > 0
          ? localize(language, "Here are the dishes marked as our bestsellers.", "ये हमारे मेनू में बेस्टसेलर के रूप में दर्ज व्यंजन हैं।", "Yeh menu mein bestseller mark ki hui dishes hain.")
          : localize(language, "No bestseller labels are set yet, but these dishes are available to explore.", "अभी किसी व्यंजन को बेस्टसेलर के रूप में दर्ज नहीं किया गया है, लेकिन ये व्यंजन उपलब्ध हैं।", "Abhi bestseller labels set nahi hain, lekin yeh dishes available hain.") ,
        recommendedDishIds: picks.map((item) => item.id),
        pairingTip: null,
        followUpSuggestions: [
          localize(language, "Show vegetarian options", "शाकाहारी विकल्प दिखाएँ", "Veg options dikhao"),
          localize(language, "Show drinks", "पेय दिखाएँ", "Drinks dikhao"),
        ],
      });
    }

    const asksForBeverages = /\b(beverages?|drinks?|chai|tea|coffee|juices?|shakes?|lassi|coolers?)\b/i.test(guestPrompt);
    if (asksForBeverages) {
      const drinks = itemsList.filter((item) => {
        if (item.is_available === false) return false;
        const category = (categoriesMap.get(item.category_id) || item.category || "").toLowerCase();
        const name = String(item.name || "").toLowerCase();
        return /beverage|drink|juice|shake|cooler/.test(category) ||
          /chai|tea|coffee|juice|shake|lassi|soda|mojito|lemonade|cooler|soft drink/.test(name);
      }).slice(0, 4);

      return NextResponse.json({
        ok: true,
        message: drinks.length > 0
          ? localize(language, "Here are the drinks currently available on the menu.", "ये मेनू में अभी उपलब्ध पेय हैं।", "Yeh menu mein abhi available drinks hain.")
          : localize(language, "I couldn't find any available drinks in the current menu.", "मौजूदा मेनू में कोई उपलब्ध पेय नहीं मिला।", "Current menu mein koi available drinks nahi mili."),
        recommendedDishIds: drinks.map((item) => item.id),
        pairingTip: null,
        followUpSuggestions: [
          localize(language, "Show bestsellers", "बेस्टसेलर दिखाएँ", "Bestsellers dikhao"),
          localize(language, "Show desserts", "मिठाइयाँ दिखाएँ", "Meetha dikhao"),
        ],
      });
    }

    // =========================================================================
    // LAYER 2: INSTANT SUB-50ms INTENT GUARDRAILS (< 50ms Response)
    // =========================================================================

    // 1. Direct Out-of-Menu Check (Pizza, Burger, Momos, etc.)
    for (const detector of OUT_OF_MENU_DETECTORS) {
      if (pLower.includes(detector.term)) {
        // Check if restaurant actually has this dish in its menu
        const itemInMenu = itemsList.find(
          (it) => it.name.toLowerCase().includes(detector.term) && it.is_available !== false
        );

        if (!itemInMenu) {
          // Record unfulfilled demand for admin analytics
          if (restaurantId) {
            recordCustomerDemand(restaurantId, detector.label, detector.hint);
          }

          const topDishes = bestsellerItems.slice(0, 3);
          return NextResponse.json({
            ok: true,
            message: localize(language,
              `${detector.label} isn't on our menu. Would you like to see some popular dishes we do serve?`,
              `हमारे मेनू में ${detector.label} उपलब्ध नहीं है। क्या आप हमारे लोकप्रिय व्यंजन देखना चाहेंगे?`,
              `Hamare menu mein ${detector.label} available nahi hai. Kya popular dishes dekhna chahenge?`),
            recommendedDishIds: topDishes.map((d) => d.id),
            pairingTip: localize(language, "I can suggest a similar option from our menu.", "मैं मेनू से मिलता-जुलता विकल्प सुझा सकता हूँ।", "Menu se similar option suggest kar sakta hoon."),
            followUpSuggestions: [
              "Kuch meetha bhi dikhao",
              "Popular beverages",
              "Mera bill status",
            ],
          });
        }
      }
    }

    // 2. Direct Sweet / "Meetha" / Dessert Request Guardrail
    const isAskingForSweet =
      pLower.includes("meetha") ||
      pLower.includes("sweet") ||
      pLower.includes("dessert") ||
      pLower.includes("mithai") ||
      pLower.includes("ice cream") ||
      pLower.includes("kheer") ||
      pLower.includes("halwa");

    if (isAskingForSweet) {
      if (hasDesserts) {
        const sweetRecommendations = dessertItems.slice(0, 3);
        return NextResponse.json({
          ok: true,
          message: localize(language, "Here are the desserts available on our menu.", "हमारे मेनू में उपलब्ध मिठाइयाँ ये हैं।", "Yeh hamare menu mein available desserts hain."),
          recommendedDishIds: sweetRecommendations.map((d) => d.id),
          pairingTip: "Khane ke baad hot dessert ya chilled ice cream meal ko complete karta hai.",
          followUpSuggestions: [
            "Popular beverages",
            "Mera bill kitna hua",
            "Thode aur options dikhaiye",
          ],
        });
      } else {
        // Log missing dessert demand
        if (restaurantId) {
          recordCustomerDemand(restaurantId, "Desserts & Sweets", "Desserts");
        }
        return NextResponse.json({
          ok: true,
          message: localize(language,
            "Desserts aren't currently listed on our menu. Would you like to see available drinks instead?",
            "मिठाइयाँ अभी मेनू में उपलब्ध नहीं हैं। क्या आप उपलब्ध पेय देखना चाहेंगे?",
            "Desserts abhi menu mein available nahi hain. Kya available drinks dekhna chahenge?"),
          recommendedDishIds: itemsList
            .filter((it) => {
              const n = it.name.toLowerCase();
              return n.includes("chai") || n.includes("tea") || n.includes("coffee") || n.includes("soda") || n.includes("lassi");
            })
            .slice(0, 2)
            .map((it) => it.id),
          pairingTip: null,
          followUpSuggestions: [
            "Popular beverages",
            "Top bestsellers",
            "Mera bill status",
          ],
        });
      }
    }

    // 3. Direct Combo / Party Size / Feast Request Guardrail (< 20ms Response)
    const isComboReq =
      pLower.includes("combo") ||
      pLower.includes("family") ||
      pLower.includes("thali") ||
      pLower.includes("feast") ||
      pLower.includes("group") ||
      pLower.includes("dinner for") ||
      pLower.includes("lunch for") ||
      pLower.includes("meal for") ||
      pLower.includes("meal suggest") ||
      pLower.includes("1 person") ||
      pLower.includes("2 log") ||
      pLower.includes("3 se 4") ||
      pLower.includes("3-4") ||
      pLower.includes("4 log") ||
      pLower.includes("5+") ||
      pLower.includes("5 ya") ||
      pLower.includes("5 log") ||
      pLower.includes("do log") ||
      pLower.includes("chaar log") ||
      pLower.includes("paanch log") ||
      pLower.includes("zyada log") ||
      pLower.includes("couple") ||
      pLower.includes("party");

    if (isComboReq) {
      const combo = buildCuratedCombo(itemsList, categoriesMap, pLower, restoName, dessertItems, bestsellerItems);
      if (combo && combo.dishes.length >= 2) {
        return NextResponse.json({
          ok: true,
          message: localize(language,
            `Here is a ${combo.dishes.length}-item meal combination selected for your group. You can add the dishes individually or together.`,
            `आपके समूह के लिए ${combo.dishes.length} व्यंजनों का संतुलित भोजन चुना है। आप इन्हें अलग-अलग या एक साथ जोड़ सकते हैं।`,
            `Aapke group ke liye ${combo.dishes.length} dishes ka balanced meal chuna hai. Inhe alag ya ek saath add kar sakte hain.`),
          recommendedDishIds: combo.dishes.map((d) => d.id),
          pairingTip: localize(language, "Add each dish separately or add the whole combination at once.", "व्यंजन अलग-अलग या पूरा संयोजन एक साथ जोड़ें।", "Dishes alag-alag ya poora combo ek saath add kar sakte hain."),
          followUpSuggestions: [
            combo.isAllVeg ? "Non-veg feast dikhao" : "Pure veg feast dikhao",
            "Kuch meetha bhi dikhao",
            "Popular beverages",
          ],
        });
      }
    }

    // =========================================================================
    // LAYER 3: 5-STAR HUMAN DINING CAPTAIN AI (HIGH ACCURACY LLM)
    // =========================================================================

    const recentDishesIds: string[] = [];
    if (chatHistory.length > 0) {
      // Collect dishes previously shown to prevent repetition on "aur options"
      chatHistory.forEach((h) => {
        if (Array.isArray(h.recommendedDishIds)) {
          recentDishesIds.push(...h.recommendedDishIds);
        }
      });
    }

    const publicRestaurantFacts = {
      address: restaurantProfile.address || "not provided",
      openingHours: restaurantProfile.openingHours || "not provided",
      phone: restaurantProfile.phone || "not provided",
      paymentMethods: restaurantProfile.paymentMethods || "not provided",
    };
    const systemPrompt = `You are a warm, attentive dining assistant for "${restoName || "our restaurant"}".
Reply in ${language === "english" ? "natural English" : language === "hindi" ? "natural Hindi using Devanagari" : "natural conversational Hinglish"}. Match the guest's own language and keep each response concise and human.

STRICT OPERATIONAL RULES:
1. DIRECT & TRUTHFUL ANSWER FIRST:
   - Answer the guest's specific inquiry directly and clearly.
   - If guest asks about creamy gravies: Recommend curries like Butter Chicken, Paneer Butter Masala, Dal Makhani, Malai Kofta.
   - If guest asks about spicy food: Recommend spicy curries/starters (e.g. Kadhai Chicken, Chicken Angara, Veg Kolhapuri, Chilli Chicken).
   - If guest asks for dinner combo for 2 or family: Give a balanced pairing (1 Starter + 1 Main Curry + Breads/Rice).
   - If guest asks "Thode aur options": Provide fresh, different dishes from other categories that were NOT shown before.
2. CATEGORY TRUTHFULNESS:
   - NEVER call savoury curries, dals, gravies, or breads "meetha" or "dessert"!
   - ONLY recommend dishes that actually exist in the RESTAURANT MENU below. Never make up or hallucinate dishes.
  - Do not invent restaurant facts (hours, address, phone, facilities, ingredients, allergens, or policies) that are not explicitly present in the verified context. Say you do not have verified details and request a staff handoff.
3. CONVERSATION STYLE:
  - Reply in the language and tone the guest uses: English, Hindi, or Hinglish.
  - Sound like an attentive dining host. Acknowledge greetings, thanks, clarifying answers, and follow-up comments naturally.
  - Do not turn greetings or general conversation into a dish recommendation. For those, return a friendly reply with an empty recommendedDishIds array and one useful follow-up question or invitation.
  - Use previous chat turns to understand short follow-ups such as "haan", "not spicy", "something cheaper", or "aur batao".
4. BAN ROBOTIC CLICHÉS:
   - DO NOT repeat phrases like "Yeh combination aapke taste buds ko khush kar dega" or "anokha vikalp" or "meetha sa thaal".
   - Speak genuinely, warmly, and naturally as an attentive restaurant host.
5. ANSWER THE ACTUAL QUESTION:
  - If the guest asks a specific menu fact (price, veg/non-veg, availability, or a detail written in the dish description), answer that directly using the provided menu data.
  - Do not claim ingredients, spice level, preparation details, or customizations unless the menu description explicitly confirms them. For allergies, religious dietary requirements, or missing details, ask the guest to verify with restaurant staff.
  - Recommend dishes and return dish IDs only when the guest asks for suggestions, comparisons, or help choosing. Never attach unrelated bestseller cards to a factual or conversational question.
  - For a recommendation, keep the message concise and let the interactive cards carry dish names and prices. For other questions, use a natural direct reply; a pairing tip is optional and may be null.
6. RECOMMENDATION LIMIT:
   - Recommend 2 to 6 dishes maximum and provide their exact IDs in "recommendedDishIds".

GUEST PREFERENCES TO REMEMBER FOR THIS CONVERSATION:
${JSON.stringify(guestPreferences)}
Respect every stated diet, spice, and budget constraint. If matching verified dishes are unavailable, explain that and ask which preference the guest would like to relax. Never silently violate a preference.

VERIFIED RESTAURANT FACTS:
${JSON.stringify(publicRestaurantFacts)}
Use only facts that are present. For missing facts, do not guess.

RESTAURANT MENU (Grouped by Real Categories):
${menuText || "No active dishes listed."}

RESPONSE SCHEMA (JSON ONLY):
{
  "message": "A natural, concise, direct answer in the guest's language.",
  "recommendedDishIds": [],
  "pairingTip": null,
  "followUpSuggestions": ["<clean suggestion 1>", "<clean suggestion 2>", "<clean suggestion 3>"]
}
For a factual restaurant-info request with missing data, set recommendedDishIds to [] and include "handoffRequested": true. For safety questions (allergens/cross-contact), always advise staff verification.
In followUpSuggestions: Use clean plain text only (NO emojis). Example: 'Kuch meetha bhi dikhao', 'Popular beverages', 'Mera bill status'.`;

    const messagesToSend: any[] = [{ role: "system", content: systemPrompt }];

    // Inject last 4 turns for context awareness
    if (chatHistory.length > 0) {
      chatHistory.slice(-4).forEach((h) => {
        if (h.sender === "user" && h.text) {
          messagesToSend.push({ role: "user", content: h.text });
        } else if (h.sender === "ai" && h.text) {
          messagesToSend.push({ role: "assistant", content: h.text });
        }
      });
    }

    messagesToSend.push({ role: "user", content: guestPrompt });

    const { text } = await callNvidiaChat(messagesToSend, {
      model: "meta/llama-3.2-11b-vision-instruct",
      temperature: 0.3,
      max_tokens: 400,
      timeoutMs: 12000,
    });

    const parsed = extractJsonFromResponse<{
      message: string;
      recommendedDishIds: string[];
      pairingTip?: string;
      followUpSuggestions?: string[];
      handoffRequested?: boolean;
    }>(text);

    if (parsed && parsed.message) {
      const rawDishIds = Array.isArray(parsed.recommendedDishIds) ? parsed.recommendedDishIds : [];
      // Clean and validate dish IDs
      let validDishIds = rawDishIds
        .map((id) => (typeof id === "string" ? id.replace(/^[#\s]+/, "").trim() : ""))
        .filter((id) => itemsList.some((it) => it.id === id));
      const isConversationOnlyReply = Array.isArray(parsed.recommendedDishIds) && rawDishIds.length === 0;

      // If model returned dish names or plain text in IDs, match them
      if (validDishIds.length === 0 && !isConversationOnlyReply) {
        const combined = (parsed.message + " " + guestPrompt).toLowerCase();
        const found = itemsList.filter(
          (it) => it.is_available !== false && combined.includes(it.name.toLowerCase())
        );
        if (found.length > 0) {
          validDishIds = found.slice(0, 6).map((it) => it.id);
        }
      }

      // Universal Card Guarantee: If STILL empty, attach top bestsellers so [ ADD + ] cards are never missing
      if (validDishIds.length === 0 && !isConversationOnlyReply) {
        validDishIds = bestsellerItems.slice(0, 2).map((it) => it.id);
      }

      const cleanMessage = cleanDishBulletsFromMessage(parsed.message);

      const cleanSuggestions = Array.isArray(parsed.followUpSuggestions)
        ? parsed.followUpSuggestions
            .map((s: string) =>
              typeof s === "string"
                ? s.replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, "").trim()
                : ""
            )
            .filter(Boolean)
        : undefined;

      return NextResponse.json({
        ok: true,
        message: cleanMessage,
        recommendedDishIds: validDishIds,
        pairingTip: isConversationOnlyReply
          ? parsed.pairingTip || null
          : parsed.pairingTip || "Aap niche diye card se direct 1-tap me cart me add kar sakte hain.",
        followUpSuggestions: cleanSuggestions,
        handoffRequested: Boolean(parsed.handoffRequested),
      });
    }

    // Fallback if plain text was returned
    const plainMsg = text.replace(/```(?:json)?/g, "").trim();
    let fallbackMatched = itemsList.filter(
      (it) => it.is_available !== false && (plainMsg + " " + guestPrompt).toLowerCase().includes(it.name.toLowerCase())
    );
    if (fallbackMatched.length === 0) {
      fallbackMatched = isFoodRelatedRequest(guestPrompt) ? bestsellerItems.slice(0, 3) : [];
    }
    const cleanPlainMsg = cleanDishBulletsFromMessage(plainMsg);
    const isFoodRequest = isFoodRelatedRequest(guestPrompt);

    return NextResponse.json({
      ok: true,
      message: isFoodRequest
        ? cleanPlainMsg || "Main menu, taste aur budget ke hisaab se dishes suggest kar sakta hoon. Aap kya jaanna chahenge?"
        : "Maaf kijiye, mere paas is restaurant detail ki verified jankari nahi hai. Sahi jawab ke liye “Call Waiter” se staff se confirm kar lijiye.",
      recommendedDishIds: fallbackMatched.slice(0, 6).map((it) => it.id),
      pairingTip: fallbackMatched.length > 0 ? "Aap niche diye card se direct 1-tap me cart me add kar sakte hain." : null,
      followUpSuggestions: fallbackMatched.length > 0
        ? ["Kuch meetha bhi dikhao", "Popular beverages", "Mera bill status"]
        : ["Popular dishes dikhao", "Veg options", "Under 250 suggest karo"],
    });
  } catch (error: any) {
    console.error("[AI Recommend Error]:", error?.message || error);

    if (!isFoodRelatedRequest(guestPrompt)) {
      return NextResponse.json({
        ok: true,
        message: "Maaf kijiye, abhi main is sawaal ka sahi jawab nahi de pa raha. Aap menu, dishes ya budget ke baare mein poochh sakte hain; restaurant ki details ke liye “Call Waiter” se staff se confirm kar lijiye.",
        recommendedDishIds: [],
        pairingTip: null,
        followUpSuggestions: ["Popular dishes dikhao", "Veg options", "Mera bill status"],
      });
    }

    // Smart Local Fallback Engine (Strictly respecting human dining protocol)
    const p = guestPrompt.toLowerCase();
    const available = itemsList.filter((it: any) => it.is_available !== false);

    const isVegOnly = p.includes("veg") && !p.includes("non-veg") && !p.includes("nonveg");
    const isNonVegOnly = p.includes("non-veg") || p.includes("nonveg") || p.includes("chicken") || p.includes("mutton");
    const isSpicy = p.includes("spicy") || p.includes("teekha") || p.includes("mirch");
    const isCreamy = p.includes("creamy") || p.includes("gravy") || p.includes("curry") || p.includes("butter");

    let pool = available;
    if (isVegOnly) pool = pool.filter((it: any) => it.is_veg);
    if (isNonVegOnly) pool = pool.filter((it: any) => !it.is_veg);

    if (isSpicy) {
      const spicyItems = pool.filter((it: any) => {
        const n = it.name.toLowerCase();
        return guestPreferences.spice === "hot"
          ? it.ai_facts?.spiceLevel === "hot"
          : n.includes("kadhai") || n.includes("angara") || n.includes("kolhapuri") || n.includes("tikka") || n.includes("65");
      });
      if (spicyItems.length > 0) pool = spicyItems;
    } else if (isCreamy) {
      const creamyItems = pool.filter((it: any) => {
        const n = it.name.toLowerCase();
        return n.includes("butter") || n.includes("makhani") || n.includes("kofta") || n.includes("korma") || n.includes("malai");
      });
      if (creamyItems.length > 0) pool = creamyItems;
    }

    const selectedDishes = pool.slice(0, 3);
    const finalDishes = selectedDishes.length > 0 ? selectedDishes : available.slice(0, 3);
    const language = detectReplyLanguage(guestPrompt);

    if (finalDishes.length === 0) {
      return NextResponse.json({
        ok: true,
        message: localize(language,
          "I couldn't find an available dish matching those preferences. Would you like to adjust your budget or preference?",
          "इन पसंदों से मेल खाता उपलब्ध व्यंजन नहीं मिला। क्या बजट या पसंद बदलना चाहेंगे?",
          "Aapki preferences se match karta dish nahi mila. Budget ya preference thodi adjust karein?"),
        recommendedDishIds: [],
        pairingTip: null,
        followUpSuggestions: [
          localize(language, "Raise my budget", "बजट बढ़ाएँ", "Budget badhayein"),
          localize(language, "Show all dishes", "सभी व्यंजन दिखाएँ", "Saari dishes dikhao"),
        ],
      });
    }

    return NextResponse.json({
      ok: true,
      message:
        finalDishes.length > 0
          ? localize(language,
              `These available dishes at ${restoName || "our restaurant"} match your preferences.`,
              `${restoName || "हमारे रेस्तरां"} में ये उपलब्ध व्यंजन आपकी पसंद से मेल खाते हैं।`,
              `${restoName || "Hamare restaurant"} ki yeh available dishes aapki pasand se match karti hain.`)
          : localize(language, "Here are some dishes from our menu.", "हमारे मेनू के कुछ व्यंजन ये हैं।", "Menu se kuch dishes yeh hain."),
      recommendedDishIds: finalDishes.map((d: any) => d.id),
      pairingTip: localize(language, "Add a dish directly from its card.", "किसी व्यंजन को उसके कार्ड से सीधे जोड़ें।", "Dish ko uske card se seedha add karein."),
      followUpSuggestions: [
        localize(language, "Show desserts", "मिठाइयाँ दिखाएँ", "Kuch meetha dikhao"),
        localize(language, "Popular drinks", "लोकप्रिय पेय", "Popular drinks"),
        localize(language, "Check my bill", "मेरा बिल बताइए", "Mera bill status"),
      ],
    });
  }
}
