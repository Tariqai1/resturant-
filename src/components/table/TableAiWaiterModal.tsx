"use client";

import { guestLanguage, quickReply } from "@/lib/ai/guest-guide";
import "./guest-chat.css";
import { menuImage } from "@/lib/menuImage";
import React, { useState, useEffect, useRef } from "react";
import { MenuItem, PortionType, CartMap, RestaurantFeatures, ActiveOrder } from "./TableTypes";
import { triggerHaptic } from "./tableUtils";
import { calculateGst } from "@/lib/billing/tax";

interface TableAiWaiterModalProps {
  isOpen: boolean;
  onClose: () => void;
  menuItems: MenuItem[];
  categories?: { id: string; name: string }[];
  restaurantId?: string;
  restaurantName: string;
  tableNumber?: string;
  tableToken: string;
  features?: RestaurantFeatures;
  activeOrder?: ActiveOrder | null;
  cart?: CartMap;
  onAddToCart: (dishId: string, portion: PortionType) => void;
  onRemoveFromCart?: (dishId: string, portion: PortionType) => void;
  onCallStaff: (note: string) => void;
}

interface BillItemDetail {
  id: string;
  name: string;
  qty: number;
  price: number;
  status: string;
  isVeg: boolean;
}

interface BillSummaryData {
  tableNumber: string;
  status: string;
  totalItems: number;
  subtotal: number;
  gst: number;
  grandTotal: number;
  prepMinutes: number | null;
  items: BillItemDetail[];
}

interface ChatMessage {
  id: string;
  sender: "ai" | "user";
  text: string;
  dishes?: MenuItem[];
  pairingTip?: string | null;
  billSummary?: BillSummaryData | null;
  quickSuggestions?: string[];
  handoffRequested?: boolean;
  actionLink?: string;
  actionLabel?: string;
  time: string;
}

function formatCurrentTime(): string {
  const d = new Date();
  return d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
}

export default function TableAiWaiterModal({
  isOpen,
  onClose,
  menuItems,
  categories = [],
  restaurantId = "",
  restaurantName,
  tableNumber = "T--",
  tableToken,
  features,
  activeOrder,
  cart,
  onAddToCart,
  onRemoveFromCart,
  onCallStaff,
}: TableAiWaiterModalProps) {

  const initialSuggestions = [
    "Top bestsellers",
    "Veg under ₹200",
    "Family dinner combo",
    "Surprise me",
    "Desserts and coolers",
    "Mera bill kitna hua",
  ];
  const partySizePrompts = [
    { label: "1 Person", prompt: "1 person ke liye quick meal suggest karo" },
    { label: "2 People", prompt: "2 logon ke liye balanced dinner combo under 700" },
    { label: "3-4 People", prompt: "3 se 4 logon ke liye complete family dinner meal combo" },
    { label: "5+ Group", prompt: "5 ya us se zyada logon ke liye grand group feast" },
  ];

  const initialAiMessage: ChatMessage = {
    id: "msg_welcome",
    sender: "ai",
    text: "Namaste! Aaj aapka kya mood hai? 😊\nTell me your taste or budget and I’ll help you choose.",
    quickSuggestions: initialSuggestions,
    time: formatCurrentTime(),
  };

  const isDrawerLayout = features?.aiSuggestionsLayout === "drawer";
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [activeDrawerTab, setActiveDrawerTab] = useState<"suggestions" | "party">("suggestions");

  const [messages, setMessages] = useState<ChatMessage[]>([initialAiMessage]);
  const [preferences, setPreferences] = useState<{ diet?: string; spice?: string; maxBudget?: number }>({});
  const [inputText, setInputText] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingStep, setLoadingStep] = useState(0);
  const [localQtyMap, setLocalQtyMap] = useState<Record<string, number>>({});
  const [selectedPortions, setSelectedPortions] = useState<Record<string, PortionType>>({});
  const [cartConfirmation, setCartConfirmation] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const [isListening, setIsListening] = useState(false);
  const [addedComboBatchId, setAddedComboBatchId] = useState<string | null>(null);

  const chatBottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<any>(null);
  const streamedTextRef = useRef("");

  const searchAnimationSteps = [
    "One moment…",
    "Thanks for waiting…",
    "Still working on your answer…",
  ];

  // Auto-scroll chat to latest message
  useEffect(() => {
    if (!isOpen) return;
    const frame = requestAnimationFrame(() => {
      const stream = chatBottomRef.current?.parentElement;
      if (stream) stream.scrollTop = stream.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [messages, loading, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const viewport = window.visualViewport;
    const resize = () => {
      if (!viewport || !dialogRef.current) return;
      const style = dialogRef.current.style;
      style.setProperty("--chat-height", viewport.height + "px");
      style.setProperty("--keyboard-gap", Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + "px");
    };
    resize();
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", resize);
    const previous = document.activeElement;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      viewport?.removeEventListener("resize", resize);
      viewport?.removeEventListener("scroll", resize);
      document.body.style.overflow = oldOverflow;
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || typeof window === "undefined") return;
    try {
      const saved = sessionStorage.getItem(`od_ai_preferences_${tableToken}`);
      if (saved) setPreferences(JSON.parse(saved));
    } catch {
      setPreferences({});
    }
  }, [isOpen, tableToken]);

  // Loading animation step cycle
  useEffect(() => {
    if (!loading) {
      setLoadingStep(0);
      return;
    }
    const interval = setInterval(() => {
      setLoadingStep((prev) => (prev + 1) % searchAnimationSteps.length);
    }, 1200);
    return () => clearInterval(interval);
  }, [loading]);

  // Clean up Web Speech recognition on unmount
  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  if (!isOpen) return null;

  // Real-time cart quantity for a dish
  const getDishQty = (dishId: string, portion: PortionType): number => {
    if (cart) {
      const portionQty = cart[`${dishId}__${portion}`]?.qty || 0;
      const directQty = portion === "full" ? cart[dishId]?.qty || 0 : 0;
      return portionQty + directQty;
    }
    return localQtyMap[`${dishId}__${portion}`] || 0;
  };

  const handleAddDish = (dish: MenuItem, portion: PortionType) => {
    triggerHaptic(14);
    onAddToCart(dish.id, portion);
    setLocalQtyMap((prev) => ({
      ...prev,
      [`${dish.id}__${portion}`]: (prev[`${dish.id}__${portion}`] || 0) + 1,
    }));
    setCartConfirmation(`${dish.name} (${portion}) added to your order`);
    setTimeout(() => setCartConfirmation(""), 2800);
  };

  const handleRemoveDish = (dish: MenuItem, portion: PortionType) => {
    triggerHaptic(8);
    onRemoveFromCart?.(dish.id, portion);
    setLocalQtyMap((prev) => {
      const key = `${dish.id}__${portion}`;
      const current = prev[key] || 0;
      if (current <= 1) {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      }
      return { ...prev, [key]: current - 1 };
    });
  };

  // Add All to Cart (1-Click Meal Combo)
  const handleAddAllDishes = (dishes: MenuItem[], batchKey: string) => {
    triggerHaptic(20);
    dishes.forEach((d) => {
      onAddToCart(d.id, "full");
      setLocalQtyMap((prev) => ({
        ...prev,
        [`${d.id}__full`]: (prev[`${d.id}__full`] || 0) + 1,
      }));
    });
    setCartConfirmation(`${dishes.length} dishes added to your cart`);
    setTimeout(() => setCartConfirmation(""), 2800);
    setAddedComboBatchId(batchKey);
    setTimeout(() => setAddedComboBatchId(null), 3000);
  };

  // 1-Tap Mic Voice Chat (Speech to Text)
  const handleToggleMic = () => {
    if (typeof window === "undefined") return;

    if (isListening) {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {}
      }
      setIsListening(false);
      return;
    }

    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (!SpeechRecognition) {
      alert("Voice speech recognition is not supported in this browser. Please type your query.");
      return;
    }

    try {
      triggerHaptic(14);
      const recognition = new SpeechRecognition();
      recognition.lang = "hi-IN"; // Handles Hindi, Indian English, and Hinglish seamlessly
      recognition.continuous = false;
      recognition.interimResults = true;

      recognition.onstart = () => {
        setIsListening(true);
      };

      recognition.onresult = (event: any) => {
        const transcript = Array.from(event.results)
          .map((result: any) => result[0].transcript)
          .join("");
        setInputText(transcript);
      };

      recognition.onerror = (event: any) => {
        console.warn("Speech recognition error:", event.error);
        setIsListening(false);
      };

      recognition.onend = () => {
        setIsListening(false);
        triggerHaptic(10);
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch (e) {
      console.warn("Mic launch error:", e);
      setIsListening(false);
    }
  };

  const handleSend = async (queryToSend: string) => {
    const q = queryToSend.trim();
    if (!q || loading) return;

    triggerHaptic(10);
    const userMsg: ChatMessage = {
      id: `msg_user_${Date.now()}`,
      sender: "user",
      text: q,
      time: formatCurrentTime(),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInputText("");


    const preferenceUpdate = { ...preferences };
    if (/\b(veg|vegetarian|jain)\b/i.test(q) && !/\b(non.?veg|chicken|mutton|fish)\b/i.test(q)) preferenceUpdate.diet = "veg";
    if (/\b(non.?veg|chicken|mutton|fish)\b/i.test(q)) preferenceUpdate.diet = "nonveg";
    if (/\b(not spicy|no spice|mild|kam teekha|kam tikha|teekha nahi|tikha nahi)\b/i.test(q)) preferenceUpdate.spice = "mild";
    else if (/\b(spicy|very spicy|teekha|tikha|mirchi)\b/i.test(q)) preferenceUpdate.spice = "hot";
    const budgetMatch = q.match(/(?:under|below|less than|upto|up to|₹)\s*₹?\s*(\d{2,5})/i);
    if (budgetMatch) preferenceUpdate.maxBudget = Number(budgetMatch[1]);
    setPreferences(preferenceUpdate);
    try {
      sessionStorage.setItem(`od_ai_preferences_${tableToken}`, JSON.stringify(preferenceUpdate));
    } catch {}

    const instant = quickReply(q, menuItems, preferenceUpdate);
    if (instant) {
      setMessages(prev => [...prev, {
        id: "msg_local_" + Date.now(), sender: "ai", time: formatCurrentTime(), ...instant,
      }]);
      return;
    }

    // Check if query is asking for bill or live cooking status
    const qLower = q.toLowerCase();
    const isBillRequest =
      qLower.includes("bill") ||
      qLower.includes("kitna hua") ||
      qLower.includes("hisaab") ||
      qLower.includes("hisab") ||
      qLower.includes("order status") ||
      qLower.includes("khana kab") ||
      qLower.includes("kitna time") ||
      qLower.includes("running bill");

    if (isBillRequest && features?.aiBillStatusCheck !== false) {
      if (activeOrder && activeOrder.order_items && activeOrder.order_items.length > 0) {
        const totalItemsCount = activeOrder.order_items.reduce((s, it) => s + (it.qty || 1), 0);
        const subtotal = activeOrder.order_items.reduce(
          (s, it) => s + Number(it.unit_price || 0) * (it.qty || 1),
          0
        );
        const { taxAmount: gst, grandTotal } = calculateGst(subtotal);
        const prepTime = activeOrder.prepEstimate?.minutes;

        const billMsg: ChatMessage = {
          id: `msg_bill_${Date.now()}`,
          sender: "ai",
          text: guestLanguage(q) === "en" ? "Here’s your order and estimated total. Please confirm discounts and the final bill with staff." : "Yeh aapke order ka estimate hai. Final bill aur discount staff se confirm karein.",
          billSummary: {
            tableNumber,
            status: activeOrder.status,
            totalItems: totalItemsCount,
            subtotal,
            gst,
            grandTotal,
            prepMinutes: prepTime || null,
            items: activeOrder.order_items.map((it) => ({
              id: it.id,
              name: it.menu_items?.name || "Dish",
              qty: it.qty,
              price: Number(it.unit_price || 0) * (it.qty || 1),
              status: it.item_status || "preparing",
              isVeg: Boolean(it.menu_items?.is_veg),
            })),
          },
          quickSuggestions: [
            "Kuch meetha bhi dikhao",
            "Popular beverages",
            "Top bestsellers",
          ],
          time: formatCurrentTime(),
        };

        setMessages((prev) => [...prev, billMsg]);
        return;
      } else {
        const emptyBillMsg: ChatMessage = {
          id: `msg_nobill_${Date.now()}`,
          sender: "ai",
          text: guestLanguage(q) === "en" ? "There’s no active order at your table yet. Would you like to explore the menu?" : "Aapki table par abhi koi active order nahi hai. Menu dekhna chahenge?",
          quickSuggestions: [
            "Top bestsellers",
            "Spicy starters",
            "Family dinner combo",
          ],
          time: formatCurrentTime(),
        };
        setMessages((prev) => [...prev, emptyBillMsg]);
        return;
      }
    }

    setLoading(true);

    try {
      const aiMessageId = `msg_ai_${Date.now()}`;
      streamedTextRef.current = "";
      let streamedBill: BillSummaryData | null = null;


      const upsertAiMessage = (
        text: string,
        extra?: Partial<Pick<ChatMessage, "dishes" | "pairingTip" | "billSummary" | "quickSuggestions" | "handoffRequested" | "actionLink" | "actionLabel">>
      ) => {
        setMessages((prev) => {
          const aiMessage: ChatMessage = {
            id: aiMessageId,
            sender: "ai",
            text,
            time: formatCurrentTime(),
            ...extra,
          };
          return prev.some((message) => message.id === aiMessageId)
            ? prev.map((message) => message.id === aiMessageId ? aiMessage : message)
            : [...prev, aiMessage];
        });
      };

      const fetchWithTimeout = async (input: RequestInfo | URL, init: RequestInit, timeoutMs = 12000) => {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
        try {
          return await fetch(input, { ...init, signal: controller.signal });
        } finally {
          window.clearTimeout(timeout);
        }
      };

      const legacyFallback = async () => {
        const fallbackResponse = await fetchWithTimeout("/api/ai/recommend", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
          body: JSON.stringify({
            prompt: q,
            menuItems,
            categories,
            restaurantId,
            restaurantName,
            tableToken,
            preferences: preferenceUpdate,
            chatHistory: messages.slice(-5).map((message) => ({
              sender: message.sender,
              text: message.text,
              recommendedDishIds: message.dishes?.map((dish) => dish.id),
            })),
          }),
        });
        const fallbackData = await fallbackResponse.json().catch(() => null);
        if (!fallbackResponse.ok || !fallbackData) throw new Error(fallbackData?.message || "AI waiter is unavailable.");

        const fallbackDishes = Array.isArray(fallbackData.recommendedDishIds)
          ? menuItems.filter((dish) => fallbackData.recommendedDishIds.includes(dish.id))
          : [];
        upsertAiMessage(
          fallbackData.message || "Aapke liye menu options taiyar hain.",
          {
            dishes: fallbackDishes.length ? fallbackDishes : undefined,
            pairingTip: fallbackData.pairingTip || null,
            quickSuggestions: Array.isArray(fallbackData.followUpSuggestions) && fallbackData.followUpSuggestions.length
              ? fallbackData.followUpSuggestions
              : ["Kuch meetha bhi dikhao", "Popular beverages", "Thode aur options dikhaiye"],
            handoffRequested: Boolean(fallbackData.handoffRequested),
          }
        );
      };

      const sessionBootstrap = await fetchWithTimeout(`/api/public/table/${encodeURIComponent(tableToken)}/session`, {
        method: "POST",
        headers: { "Cache-Control": "no-store" },
      }, 8000).catch(() => null);

      if (!sessionBootstrap?.ok) {
        await legacyFallback();
        setLoading(false);
        return;
      }

      const bootstrapData = await sessionBootstrap.json().catch(() => null);
      if (bootstrapData?.chatEnabled === false) {
        await legacyFallback();
        setLoading(false);
        return;
      }

      const requestId = typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `wa_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;

      const res = await fetchWithTimeout("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        body: JSON.stringify({
          requestId,
          message: q,
          cart,
          history: messages.slice(-8).map((m) => ({
            role: m.sender === "ai" ? "assistant" : "user",
            content: m.text,
          })),
          preferences: preferenceUpdate,
        }),
      }, 15000);

      if (!res.ok) {
        await legacyFallback();
        setLoading(false);
        return;
      }

      if (!res.body) throw new Error("AI waiter did not return a stream.");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const applyUiEvent = (event: any) => {
        if (event?.type === "cart_add" && typeof event.itemId === "string") {
          onAddToCart(event.itemId, event.portion === "half" ? "half" : "full");
        }
        if (event?.type === "cart_remove" && typeof event.itemId === "string" && onRemoveFromCart) {
          onRemoveFromCart(event.itemId, event.portion === "half" ? "half" : "full");
        }
        if (event?.type === "bill" && Array.isArray(event.items)) {
          const subtotal = Number(event.subtotal || 0);
          const { taxAmount: gst, grandTotal } = calculateGst(subtotal);
          streamedBill = {
            tableNumber: event.tableNumber || tableNumber,
            status: activeOrder?.status || "open",
            totalItems: event.items.reduce((sum: number, item: any) => sum + Number(item.qty || 0), 0),
            subtotal,
            gst,
            grandTotal,
            prepMinutes: activeOrder?.prepEstimate?.minutes || null,
            items: event.items.map((item: any, index: number) => ({
              id: `ai_bill_${index}`,
              name: item.name || "Dish",
              qty: Number(item.qty || 0),
              price: Number(item.amount || 0),
              status: item.status || "pending",
              isVeg: true,
            })),
          };
        }

      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const lines = frame.split("\n");
          const eventLine = lines.find((line) => line.startsWith("event:"));
          const dataLine = lines.find((line) => line.startsWith("data:"));
          if (!eventLine || !dataLine) {
            boundary = buffer.indexOf("\n\n");
            continue;
          }
          const eventName = eventLine.slice(6).trim();
          const payload = JSON.parse(dataLine.slice(5).trim());

          if (eventName === "text" && typeof payload.text === "string") {
            streamedTextRef.current += payload.text;
            upsertAiMessage(streamedTextRef.current);
          } else if (eventName === "ui") {
            applyUiEvent(payload);
          } else if (eventName === "error") {
            streamedTextRef.current = payload.message || "The AI waiter is temporarily unavailable.";
            upsertAiMessage(streamedTextRef.current);
          }

          boundary = buffer.indexOf("\n\n");
        }
      }

      if (streamedBill) {
        upsertAiMessage(streamedTextRef.current || "Aapka live bill yahan hai:", {
          billSummary: streamedBill,

        });
      } else {
        upsertAiMessage(streamedTextRef.current || "Aapke liye menu options taiyar hain.", {

        });
      }
    } catch {
      const errorMsg: ChatMessage = {
        id: `msg_err_${Date.now()}`,
        sender: "ai",
        text: guestLanguage(q) === "en" ? "Sorry, I couldn’t get a reply. Please try again or ask the team for help." : "Maaf kijiye, abhi jawab nahi mil paaya. Aap dobara poochh sakte hain ya staff se baat kar sakte hain.",
        handoffRequested: true,
        quickSuggestions: ["Top bestsellers", "Spicy starters", "Family dinner combo"],
        time: formatCurrentTime(),
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      setLoading(false);
    }
  };

  const handleRestartChat = () => {
    triggerHaptic(12);
    setInputText("");
    setPreferences({});
    try { sessionStorage.removeItem(`od_ai_preferences_${tableToken}`); } catch {}
    setMessages([
      {
        ...initialAiMessage,
        id: `msg_welcome_${Date.now()}`,
        time: formatCurrentTime(),
      },
    ]);
  };

  return (
    <>
      {/* Dark backdrop */}
      <div
        className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs transition-opacity animate-in fade-in duration-200"
        onClick={onClose}
      />

      {/* Slide-up Bottom Sheet Modal */}
      <div
        ref={dialogRef}
        role="dialog" aria-modal="true" aria-label="Dining assistant" tabIndex={-1}
        onKeyDown={e => {
          if (e.key === "Escape") { if (isDrawerOpen) setIsDrawerOpen(false); else onClose(); }
          if (e.key !== "Tab") return;
          const nodes = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("button:enabled, input:enabled, a[href]")).filter(el => el.offsetWidth);
          const first = nodes[0], last = nodes[nodes.length - 1];
          if (e.shiftKey && (document.activeElement === first || document.activeElement === e.currentTarget)) { e.preventDefault(); last?.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
        }}
        className="guest-chat fixed bottom-0 left-0 right-0 z-50 w-full max-w-lg mx-auto rounded-t-2xl border border-stone-200 shadow-[0_12px_48px_rgba(15,23,42,0.16)] flex flex-col h-[85vh] max-h-[750px] animate-in slide-in-from-bottom duration-300 overflow-hidden"
        style={{
          backgroundColor: "var(--paper)",
          borderColor: "var(--hairline)",
          color: "var(--ink)",
        }}
      >
        {/* Grab bar */}
        <div className="pt-2 pb-1 flex justify-center shrink-0">
          <div className="w-10 h-1 rounded-full bg-stone-300" />
        </div>

        {/* Chat Header */}
        <div
          className="px-4 py-3 border-b flex items-center justify-between shrink-0 bg-white"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-emerald-50 text-emerald-700 border border-emerald-100 shrink-0">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-8l-6 4v-4a2 2 0 0 1-2-2Z"/><path d="M7 10h2m2 0h2m2 0h2"/></svg>
            </div>
            <div className="min-w-0">
              <h2
                className="text-sm font-semibold leading-tight truncate flex items-center gap-1.5"
                style={{ color: "var(--ink)" }}
              >
                <span>Dining assistant</span>
              </h2>
              <p className="text-[11px] truncate text-stone-500">
                {restaurantName || "Our Restaurant"} · Table {tableNumber}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={loading} onClick={handleRestartChat}
              className="px-2 py-1.5 rounded-lg text-xs font-medium text-stone-500 hover:text-stone-900 hover:bg-stone-100 transition-colors flex items-center gap-1 cursor-pointer"
              title="Restart conversation"
            >
              <span aria-hidden="true" className="text-lg">↻</span>
              <span className="hidden min-[380px]:inline">New chat</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-lg bg-stone-50 hover:bg-stone-100 border border-stone-200 flex items-center justify-center text-xs text-stone-600 transition-colors cursor-pointer"
              title="Close"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Scrollable Chat Stream */}
        <div role="log" aria-label="Conversation" aria-busy={loading} className="guest-stream flex-1 overflow-y-auto px-4 py-5 space-y-5 min-h-0">
          {messages.map((msg, msgIdx) => (
            <div
              key={msg.id}
              className={`guest-entry flex flex-col ${
                msg.sender === "user" ? "items-end" : "items-start"
              } space-y-1.5 animate-in fade-in duration-200`}
            >
              {/* Sender label and time */}
              <div className="flex items-center gap-1.5 px-1 text-[10px] text-stone-400">
                {msg.sender === "ai" ? (
                  <span className="font-semibold text-emerald-800 flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                    <span>Assistant</span>
                  </span>
                ) : (
                  <span className="font-semibold text-stone-600">You</span>
                )}
                <span>•</span>
                <span>{msg.time}</span>
              </div>

              {/* Message Bubble */}
              <div
                className={`max-w-[94%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed shadow-2xs ${
                  msg.sender === "user"
                    ? "bg-emerald-800 text-white rounded-tr-sm"
                    : "bg-white text-stone-800 border border-stone-200 rounded-tl-sm"
                }`}
              >
                <p className="whitespace-pre-line font-medium">{msg.text}</p>

                {(msg.handoffRequested || msg.actionLink) && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {msg.handoffRequested && (
                      <button
                        type="button"
                        onClick={() => onCallStaff(messages[msgIdx - 1]?.text || msg.text)}
                        className="inline-flex items-center gap-2 rounded-lg bg-emerald-800 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-900"
                      >
                        <i className="fa-solid fa-bell-concierge" />
                        Call staff
                      </button>
                    )}
                    {msg.actionLink && (
                      <a
                        href={msg.actionLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                      >
                        <i className="fa-solid fa-map-location-dot" />
                        {msg.actionLabel || "Open link"}
                      </a>
                    )}
                  </div>
                )}

                {/* Chef's Pairing Tip */}
                {msg.pairingTip && (
                  <div className="mt-2.5 px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-100 text-[11px] text-emerald-950 font-medium flex items-start gap-2">
                    <i className="fa-solid fa-lightbulb text-emerald-700 text-xs shrink-0 mt-0.5" />
                    <div className="leading-snug">
                      <span className="font-semibold text-emerald-900 block text-[10px] mb-0.5">
                        Chef's Pairing Tip
                      </span>
                      {msg.pairingTip}
                    </div>
                  </div>
                )}

                {/* Live In-Chat Bill & Status Card */}
                {msg.billSummary && (
                  <div className="mt-3 p-3 rounded-xl bg-stone-50 border border-stone-200 space-y-2.5">
                    <div className="flex items-center justify-between border-b border-stone-200 pb-2">
                      <div className="flex items-center gap-1.5">
                        <i className="fa-solid fa-receipt text-emerald-700 text-xs" />
                        <span className="font-bold text-xs text-stone-900">
                          Table {msg.billSummary.tableNumber} Receipt
                        </span>
                      </div>
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-stone-100 text-stone-600 capitalize">
                        {msg.billSummary.status}
                      </span>
                    </div>

                    {msg.billSummary.prepMinutes && (
                      <div className="flex items-center gap-1.5 text-[11px] text-stone-600 font-medium bg-stone-100 px-2 py-1 rounded-lg">
                        <i className="fa-solid fa-hourglass-half text-[10px] text-emerald-700" />
                        <span>Estimated cooking time: ~{msg.billSummary.prepMinutes} mins</span>
                      </div>
                    )}

                    <div className="space-y-1.5 text-[11px]">
                      {msg.billSummary.items.map((it) => (
                        <div key={it.id} className="flex items-center justify-between text-stone-700">
                          <span className="truncate pr-2">
                            {it.qty}× {it.name}
                            <span className="text-[10px] text-stone-400 ml-1">({it.status})</span>
                          </span>
                          <span className="font-mono font-bold shrink-0">₹{it.price}</span>
                        </div>
                      ))}
                    </div>

                    <div className="border-t border-stone-200 pt-2 space-y-1 text-[11px]">
                      <div className="flex justify-between text-stone-500">
                        <span>Items Total ({msg.billSummary.totalItems})</span>
                        <span>₹{msg.billSummary.subtotal}</span>
                      </div>
                      <div className="flex justify-between text-stone-500">
                        <span>GST (5%)</span>
                        <span>₹{msg.billSummary.gst}</span>
                      </div>
                      <div className="flex justify-between text-xs font-black text-stone-900 border-t border-dashed border-stone-300 pt-1.5">
                        <span>Total Payable</span>
                        <span>₹{msg.billSummary.grandTotal}</span>
                      </div>

                      {/* 1-Tap WhatsApp Share for Table Group */}
                      <div className="pt-2 border-t border-stone-200 flex items-center justify-between gap-2">
                        <span className="text-[10px] text-stone-500 font-mono">Share with friends:</span>
                        <a
                          href={`https://wa.me/?text=${encodeURIComponent(
                            `🍽️ *${restaurantName || "Order Desk"} - Table ${msg.billSummary.tableNumber}*\n\n` +
                            `📋 Order Status: ${msg.billSummary.status === "open" ? "Cooking & Active" : msg.billSummary.status}\n` +
                            `⏱️ Est. Prep: ${msg.billSummary.prepMinutes ? `${msg.billSummary.prepMinutes} mins` : "In Progress"}\n\n` +
                            msg.billSummary.items.map((it) => `• ${it.qty}x ${it.name} - ₹${it.price}`).join("\n") +
                            `\n\n💰 Items Total: ₹${msg.billSummary.subtotal}\n` +
                            `🧾 GST: ₹${msg.billSummary.gst}\n` +
                            `🏷️ *Grand Total: ₹${msg.billSummary.grandTotal}*`
                          )}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] shadow-2xs transition-all active:scale-95"
                          title="Share bill & order details on WhatsApp"
                        >
                          <i className="fa-brands fa-whatsapp text-xs" />
                          <span>WhatsApp Share</span>
                        </a>
                      </div>
                    </div>
                  </div>
                )}

                {/* Attached Interactive Dish Cards */}
                {msg.dishes && msg.dishes.length > 0 && (
                  <div className="mt-3 space-y-2 pt-2 border-t border-stone-100">
                    <p className="text-[11px] font-semibold text-stone-700 flex items-center gap-1.5">
                      <i className="fa-solid fa-utensils text-emerald-700 text-[10px] shrink-0" />
                      <span>Picked for you</span>
                    </p>
                    {msg.dishes.map((dish) => {
                      const supportsHalf = Boolean(dish.has_half_portion && features?.halfFullPortions !== false);
                      const portion = selectedPortions[dish.id] || "full";
                      const qty = getDishQty(dish.id, portion);
                      const halfPrice = Number(dish.half_price) || Math.round(Number(dish.price) * 0.6);

                      return (
                        <div
                          key={dish.id}
                          className="p-2.5 rounded-xl border border-stone-200 bg-white hover:border-stone-300 transition-colors"
                        >
                          <div className="flex items-center justify-between gap-2.5">
                          <div className="flex items-start gap-2 min-w-0 flex-1">
                            {/* Veg / Non-veg dot */}
                            {dish.is_veg ? (
                              <span
                                className="w-3.5 h-3.5 mt-0.5 rounded-xs border-[1.5px] border-emerald-600 bg-white flex items-center justify-center shrink-0 shadow-2xs"
                                title="Vegetarian"
                              >
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                              </span>
                            ) : (
                              <span
                                className="w-3.5 h-3.5 mt-0.5 rounded-xs border-[1.5px] border-rose-600 bg-white flex items-center justify-center shrink-0 shadow-2xs"
                                title="Non-Vegetarian"
                              >
                                <span className="w-0 h-0 border-l-[3.5px] border-l-transparent border-r-[3.5px] border-r-transparent border-b-[6px] border-b-rose-600" />
                              </span>
                            )}

                            <div className="min-w-0 flex-1">
                              <h4 className="text-sm font-bold text-stone-900 break-words">
                                {dish.name}
                              </h4>
                              <p className="text-[10px] text-stone-500 line-clamp-1 mt-0.5">
                                {dish.description || `${dish.is_veg ? "Veg" : "Non-Veg"} chef preparation`}
                              </p>
                              <div className="text-xs font-extrabold text-stone-900 mt-0.5">
                                ₹{portion === "half" ? halfPrice : dish.price}
                                {portion === "half" && <span className="ml-1 text-[10px] font-medium text-stone-500">Half</span>}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {dish.photo_url && (
                              <img
                                decoding="async" src={menuImage(dish.photo_url)}
                                alt={dish.name}
                                className="hidden min-[410px]:block w-10 h-10 rounded-lg object-cover border border-stone-200"
                              />
                            )}

                            {qty === 0 ? (
                              <button
                                type="button"
                                onClick={() => handleAddDish(dish, portion)}
                                aria-label={`Add ${dish.name} to cart`} className="h-11 px-3 rounded-lg text-xs font-semibold border border-emerald-700 text-emerald-800 bg-white hover:bg-emerald-50 active:scale-95 transition-all cursor-pointer flex items-center gap-1"
                              >
                                <span>Add</span>
                                <span className="text-sm leading-none">+</span>
                              </button>
                            ) : (
                              <div className="h-11 flex items-center rounded-lg border border-emerald-700 bg-emerald-800 text-white overflow-hidden">
                                <button
                                  type="button"
                                  aria-label={`Remove one ${dish.name}`} onClick={() => handleRemoveDish(dish, portion)}
                                  className="w-9 h-full flex items-center justify-center font-bold text-sm hover:bg-emerald-700 cursor-pointer transition-colors"
                                >
                                  −
                                </button>
                                <span className="text-[11px] font-black px-1 min-w-[16px] text-center">
                                  {qty}
                                </span>
                                <button
                                  type="button"
                                  aria-label={`Add one ${dish.name}`} onClick={() => handleAddDish(dish, portion)}
                                  className="w-9 h-full flex items-center justify-center font-bold text-sm hover:bg-emerald-700 cursor-pointer transition-colors"
                                >
                                  +
                                </button>
                              </div>
                            )}
                          </div>
                          </div>
                          {supportsHalf && (
                            <div className="mt-2 grid grid-cols-2 gap-1 rounded-lg bg-stone-100 p-1" aria-label={`${dish.name} portion`}>
                              {(["half", "full"] as const).map((option) => {
                                const optionPrice = option === "half" ? halfPrice : Number(dish.price);
                                return (
                                  <button
                                    key={option}
                                    type="button"
                                    onClick={() => setSelectedPortions((prev) => ({ ...prev, [dish.id]: option }))}
                                    aria-pressed={portion === option}
                                    className={`rounded-md px-2 py-1 text-[10px] font-medium transition-colors ${portion === option ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-800"}`}
                                  >
                                    {option === "half" ? "Half" : "Full"} · ₹{optionPrice}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {/* 1-Click "Add All to Cart" Meal Combo Button */}
                    {features?.aiAddAllCombo !== false && msg.dishes.length >= 2 &&
                      /\b(combo|feast|group meal)\b/i.test(messages[msgIdx - 1]?.text || "") &&
                      msg.dishes.every(d => selectedPortions[d.id] !== "half" && !getDishQty(d.id, "full")) &&
                      (!preferences.maxBudget || msg.dishes.reduce((total, d) => total + Number(d.price), 0) <= preferences.maxBudget) && (
                      <button
                        type="button"
                        onClick={() => handleAddAllDishes(msg.dishes!, msg.id)}
                        className={`w-full mt-2.5 py-2 px-3 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 shadow-2xs transition-all active:scale-[0.98] cursor-pointer ${
                          addedComboBatchId === msg.id
                            ? "bg-emerald-600 text-white border-emerald-600"
                            : "border-emerald-700 bg-emerald-800 hover:bg-emerald-900 text-white"
                        }`}
                      >
                        <i
                          className={`fa-solid ${
                            addedComboBatchId === msg.id ? "fa-check" : "fa-cart-plus"
                          } text-sm`}
                        />
                        <span>
                          {addedComboBatchId === msg.id
                            ? "Added All Items to Cart!"
                            : `Add All ${msg.dishes.length} Items to Cart (₹${msg.dishes.reduce(
                                (s, d) => s + Number(d.price || 0),
                                0
                              )})`}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Contextual suggestions stay with the latest assistant reply in carousel mode. */}
              {(!isDrawerLayout || msgIdx === 0) &&
                msg.quickSuggestions &&
                msg.quickSuggestions.length > 0 &&
                msgIdx === messages.length - 1 &&
                !loading && (
                  <div className="w-full overflow-x-auto scrollbar-none py-1.5 pl-0.5">
                    <div className="guest-prompts flex flex-wrap items-center gap-1.5">
                      {msg.quickSuggestions.map((sug, sIdx) => (
                        <button
                          key={sIdx}
                          type="button"
                          disabled={loading}
                          onClick={() => handleSend(sug)}
                          className="px-3 py-1.5 rounded-full text-[11px] font-medium border border-stone-200 bg-white hover:bg-stone-100 text-stone-700 transition-colors active:scale-95 cursor-pointer shrink-0"
                        >
                          {sug}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
            </div>
          ))}

          {/* AI Typing Indicator */}
          {loading && messages.at(-1)?.sender === "user" && (
            <div className="flex flex-col items-start space-y-1.5 animate-in fade-in duration-200">
              <div className="flex items-center gap-1.5 px-1 text-[10px] text-emerald-800 font-semibold">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-pulse" />
                <span>Dining assistant is checking</span>
              </div>
              <div className="rounded-2xl rounded-tl-sm px-4 py-3 bg-white border border-stone-200 flex items-center gap-3">
                <div className="flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce [animation-delay:-0.3s]" />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce [animation-delay:-0.15s]" />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce" />
                </div>
                <span className="text-xs font-medium text-stone-600 italic">
                  {searchAnimationSteps[loadingStep]}
                </span>
              </div>
            </div>
          )}

          <div ref={chatBottomRef} className="h-2" />
        </div>

        {/* Compact prompt tools keep the composer clear and the conversation readable. */}
        {(isDrawerLayout || features?.aiPartySizeCalc !== false) && (
        <div className="px-3 py-2 bg-white border-t border-stone-200 flex items-center gap-2 shrink-0">
          {isDrawerLayout && (
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                setActiveDrawerTab("suggestions");
                setIsDrawerOpen(true);
              }}
              className="px-3 py-1.5 rounded-full text-[11px] font-medium bg-white hover:bg-stone-100 text-stone-700 border border-stone-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <i className="fa-solid fa-lightbulb text-emerald-700 text-[10px]" />
              <span>Ideas</span>
            </button>
          )}
          {features?.aiPartySizeCalc !== false && (
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                setActiveDrawerTab("party");
                setIsDrawerOpen(true);
              }}
              className="px-3 py-1.5 rounded-full text-[11px] font-medium bg-white hover:bg-stone-100 text-stone-700 border border-stone-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <i className="fa-solid fa-user-group text-emerald-700 text-[10px]" />
              <span>For how many?</span>
            </button>
          )}
        </div>
        )}
        {cartConfirmation && (
          <div role="status" aria-live="polite" className="px-4 py-2 bg-emerald-50 border-t border-emerald-100 text-xs font-medium text-emerald-800 flex items-center gap-2 shrink-0">
            <i className="fa-solid fa-circle-check" />
            <span>{cartConfirmation}</span>
          </div>
        )}

        {/* On-demand suggestions and group-size sheet */}
        {isDrawerOpen && (
          <div className="absolute inset-x-0 bottom-0 z-30 bg-white border-t border-stone-200 rounded-t-2xl shadow-2xl p-4 animate-in slide-in-from-bottom duration-200 max-h-[65%] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-stone-100 pb-2 mb-3">
              <div className="flex items-center gap-2">
                <i className={`fa-solid ${activeDrawerTab === "party" ? "fa-user-group" : "fa-lightbulb"} text-emerald-700 text-xs`} />
                <span className="text-xs font-bold text-stone-900">
                  {activeDrawerTab === "party" ? "Select Group / Party Size" : "Quick Food Suggestions"}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsDrawerOpen(false)}
                className="w-6 h-6 rounded-full bg-stone-100 text-stone-600 hover:bg-stone-200 flex items-center justify-center text-xs font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>
            {activeDrawerTab === "party" ? (
              <div className="grid grid-cols-2 gap-2">
                {partySizePrompts.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      setIsDrawerOpen(false);
                      handleSend(p.prompt);
                    }}
                    className="p-2.5 rounded-xl border border-stone-200 bg-stone-50 hover:bg-stone-100 hover:border-stone-300 text-xs font-semibold text-stone-800 text-left transition-colors cursor-pointer"
                  >
                    <div className="font-semibold text-stone-800">{p.label}</div>
                    <div className="text-[10px] text-stone-500 font-normal truncate mt-0.5">{p.prompt}</div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {initialSuggestions.map((sug, sIdx) => (
                  <button
                    key={sIdx}
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      setIsDrawerOpen(false);
                      handleSend(sug);
                    }}
                    className="p-2.5 rounded-xl border border-stone-200 bg-stone-50 hover:bg-stone-100 hover:border-stone-300 text-xs font-medium text-stone-800 text-left transition-colors cursor-pointer"
                  >
                    {sug}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Input Bar (Sticky at Bottom with 1-Tap Mic Voice Chat) */}
        <div
          className="p-3 border-t bg-white shrink-0 space-y-2"
          style={{ borderColor: "var(--hairline)" }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend(inputText);
            }}
            className="flex items-center gap-2"
          >
            {/* 1-Tap Mic Voice Chat Button */}
            {features?.aiVoiceChat !== false && (
              <button
                type="button"
                onClick={handleToggleMic}
                className={`w-10 h-10 rounded-xl flex items-center justify-center text-sm transition-all active:scale-95 shrink-0 cursor-pointer border ${
                  isListening
                    ? "bg-rose-500 border-rose-600 text-white animate-pulse"
                    : "bg-white border-stone-200 text-stone-600 hover:bg-stone-50 hover:border-stone-300"
                }`}
                title={isListening ? "Listening... Tap to stop" : "1-Tap Mic Voice Chat"}
              >
                <i className={`fa-solid ${isListening ? "fa-microphone-lines" : "fa-microphone"}`} />
              </button>
            )}

            <div className="relative flex-1">
              <input
                ref={inputRef}
                type="text"
                value={inputText}
                disabled={loading}
                onChange={(e) => setInputText(e.target.value)}
                aria-label="Ask about the menu or your order" enterKeyHint="send" placeholder={isListening ? "Listening…" : "Ask about the menu…"}
                className={`w-full pl-3.5 pr-8 py-2.5 rounded-xl border text-xs focus:outline-none transition-all ${
                  isListening
                    ? "border-rose-400 bg-rose-50/50 text-rose-950 font-medium"
                    : "border-stone-200 bg-stone-50 focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700 text-stone-900"
                }`}
              />
              {inputText && (
                <button
                  type="button"
                  aria-label="Clear message" onClick={() => setInputText("")}
                  className="absolute right-0 top-0 h-11 w-9 text-stone-400 hover:text-stone-600 text-xs"
                >
                  ✕
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={!inputText.trim() || loading}
              className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold text-sm shadow-xs transition-all active:scale-95 shrink-0 cursor-pointer ${
                inputText.trim() && !loading
                  ? "bg-emerald-800 text-white hover:bg-emerald-900"
                  : "bg-stone-100 text-stone-400 cursor-not-allowed"
              }`}
              title="Send message"
            >
              <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>
            </button>
          </form>
        </div>
      </div>
    </>
  );
}
