import type { MenuItem } from "@/components/table/TableTypes";

export const guestTone = [
  "Answer the current question first in the guest's language. Address Hindi and Hinglish speakers as aap. Avoid nicknames and gender assumptions.",
  "For casual requests use a little food-related wit when natural, at most one emoji. Never joke about money, delays, mistakes, allergies or dietary restrictions.",
  "For a recommendation give one or two available choices, the price and a specific reason. Respect exclusions and budget. Ask one short question if needed. Never pressure the guest to add extras.",
  "For problems acknowledge the inconvenience, offer a concrete next step and never promise an ETA or refund without verification. Never assume an unlisted allergen is absent. Recommend confirming ingredients and cross-contact with staff.",
].join("\n");

export function guestLanguage(q: string) {
  return /[\u0900-\u097f]/.test(q) ? "hi" : /\b(aap|mujhe|mera|meri|hai|hain|kaise|kya|nahi|nhi|khana|chahiye|namaste|shukriya|dhanyawad|batao|dikhao|kitna|ke|liye|kam|teekha|mein|ho|gaya)\b/i.test(q) ? "mix" : "en";
}

type Reply = { text: string; handoffRequested?: boolean; dishes?: MenuItem[]; quickSuggestions?: string[] };

export function quickReply(question: string, menu: MenuItem[], preferences: { diet?: string; spice?: string; maxBudget?: number } = {}): Reply | undefined {
  const q = question.trim().toLowerCase().replace(/[.!?।]+$/, "");
  const lang = guestLanguage(q);
  const say = (en: string, mix: string, hi: string) => lang === "hi" ? hi : lang === "mix" ? mix : en;
  if (/allerg|intoleran|cross[- ]?contact|anaphyla|एलर्जी|एलर्ज|gluten[- ]?free|nut[- ]?free/.test(q)) {
    return { handoffRequested: true, text: say(
      "Thank you for telling me. I can’t verify allergy safety here. Before ordering, please ask our team to check ingredients and possible cross-contact with the kitchen.",
      "Batane ke liye shukriya. Main allergy ke liye kisi dish ki safety confirm nahi kar sakta. Order se pehle aap staff se ingredients aur shared utensils ke baare mein zaroor poochhein.",
      "बताने के लिए धन्यवाद। मैं किसी डिश को एलर्जी के लिए सुरक्षित नहीं बता सकता। ऑर्डर से पहले कृपया स्टाफ़ से सामग्री और साझा बर्तनों की पुष्टि करें।") };
  }
  if (/\b(late|delayed|still waiting|too long|wrong order|wrong dish|cold food|complaint|der ho|nahi aaya|nhi aya|galat order)\b|देरी|नहीं आया|गलत ऑर्डर/.test(q)) {
    return { handoffRequested: true, text: say(
      "I’m sorry about that. Tap Call staff to review your message and send it to the team so they can check with the kitchen.",
      "Aapko takleef hui, maaf kijiye. Call staff par tap karke aap apna message dekh aur bhej sakte hain. Team kitchen se check kar sakti hai.",
      "आपको हुई परेशानी के लिए माफ़ कीजिए। नीचे Call staff दबाकर अपना संदेश जाँचें और भेजें। टीम रसोई से पता कर सकती है।") };
  }
  if (/^(hi|hello|hey|namaste|नमस्ते|नमस्कार|kaise ho|aap kaise hain)$/.test(q)) {
    return { text: say("Welcome! What sounds good today, a little crunch or something sweet? 😊", "Namaste! Aaj aapka mann kuch chatpata khane ka hai ya kuch meetha? 😊", "नमस्ते! आज आपका मन कुछ चटपटा खाने का है या कुछ मीठा? 😊"), quickSuggestions: ["Top bestsellers", "Desserts and coolers"] };
  }
  if (/^(thanks|thank you|shukriya|dhanyawad|धन्यवाद|शुक्रिया)$/.test(q)) {
    return { text: say("My pleasure! Enjoy every bite 😊", "Aapka swagat hai! Khane ka maza lijiye 😊", "आपका स्वागत है! खाने का आनंद लीजिए 😊") };
  }
  const { diet, spice, maxBudget } = preferences;
  const options = menu.filter(d => d.is_available && (!spice || d.ai_facts?.spiceLevel === spice));
  if (/^(top bestsellers|surprise me|kuch khaas dikhao)$/.test(q)) {
    const choices = options.filter(d => (!diet || d.is_veg === (diet === "veg")) &&
      (!maxBudget || d.price <= maxBudget) && (q !== "top bestsellers" || d.is_bestseller));
    if (!choices.length) return { text: "I couldn’t find a match for those preferences. Would you like to change the budget or spice level?" };
    if (q === "top bestsellers") return { dishes: choices.slice(0, 3), text: "The crowd has spoken 😊 Here are a few menu favourites." };
    const pick = choices[Math.floor(Math.random() * choices.length)];
    return { dishes: [pick], text: say(
      "Drumroll… 🥁 My surprise pick is " + pick.name + " for ₹" + pick.price + ". How does that sound?",
      "Aaj ka surprise… 🥁 " + pick.name + " (₹" + pick.price + "). Aapko kaisa laga?",
      pick.name + " · ₹" + pick.price) };
  }
  const match = q.match(/^(veg|vegetarian|non[- ]?veg)?\s*(under|up to|below)\s*₹?\s*(\d{1,5})$/);
  if (!match) return;
  const limit = Number(match[3]);
  const veg = match[1] ? !match[1].startsWith("non") : diet === "veg" ? true : diet === "nonveg" ? false : undefined;
  const dishes = options.filter(d => (veg === undefined || d.is_veg === veg) &&
    (match[2] === "up to" ? d.price <= limit : d.price < limit))
    .sort((a,b) => Number(b.is_bestseller) - Number(a.is_bestseller) || a.price - b.price).slice(0,3);
  if (!dishes.length) return { text: "I couldn’t find a full portion in that range. Would you like to try a different budget?" };
  const first = dishes[0];
  return { dishes, text: "My pick is " + first.name + " at ₹" + first.price + (first.is_bestseller ? " — a guest favourite!" : ".") + " These are full-portion menu prices before tax." };
}
