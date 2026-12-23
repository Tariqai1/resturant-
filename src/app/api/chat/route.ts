import Anthropic from "@anthropic-ai/sdk";
import type { MessageParam, ToolUseBlock } from "@anthropic-ai/sdk/resources/messages";
import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { loadVerifiedWaiterContext } from "@/lib/ai/waiter-context";
import { buildWaiterSystemPrompt } from "@/lib/ai/waiter-prompt";
import { executeWaiterTool, WAITER_TOOLS, type WaiterCart, type WaiterUiEvent } from "@/lib/ai/waiter-tools";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkRateLimit } from "@/lib/security/rate-limit";

export const runtime = "nodejs";

function sseHeaders() {
  return new Headers({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });
}

function sendSse(controller: ReadableStreamDefaultController<Uint8Array>, encoder: TextEncoder, event: string, data: unknown) {
  controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
}

export async function POST(request: NextRequest) {
  const context = await loadVerifiedWaiterContext(request);
  if (!context) {
    return new Response(JSON.stringify({ message: "Table session expired or invalid. Reload the QR menu." }), {
      status: 409,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return new Response(JSON.stringify({ message: "AI waiter is not configured." }), {
      status: 503,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  const body = await request.json().catch(() => null);
  const message = typeof body?.message === "string" ? body.message.trim().slice(0, 1200) : "";
  const requestId = typeof body?.requestId === "string" && /^[a-z0-9-]{8,128}$/i.test(body.requestId)
    ? body.requestId
    : randomUUID();
  const history = Array.isArray(body?.history)
    ? body.history.filter((item: unknown) => {
        if (!item || typeof item !== "object") return false;
        const row = item as Record<string, unknown>;
        return (row.role === "user" || row.role === "assistant") && typeof row.content === "string";
      }).slice(-8).map((item: Record<string, unknown>) => ({
        role: item.role as "user" | "assistant",
        content: String(item.content).slice(0, 1200),
      }))
    : [];

  if (!message) {
    return new Response(JSON.stringify({ message: "Message is required." }), {
      status: 400,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  const limit = checkRateLimit(`waiter-chat:${context.sessionId}`, 18, 60_000);
  if (!limit.allowed) {
    return new Response(JSON.stringify({ message: "Please wait a moment before sending another request." }), {
      status: 429,
      headers: { "Content-Type": "application/json", "Retry-After": String(Math.ceil(limit.resetMs / 1000)), "Cache-Control": "no-store" },
    });
  }

  const cart = (body?.cart && typeof body.cart === "object" && !Array.isArray(body.cart)
    ? body.cart
    : {}) as WaiterCart;
  const encoder = new TextEncoder();
  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const admin = createAdminClient();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        sendSse(controller, encoder, "ready", { sessionId: context.sessionId, requestId });
        const messages: MessageParam[] = [...history, { role: "user", content: message }];
        let toolRounds = 0;

        while (toolRounds < 4) {
          toolRounds += 1;
          const modelStream = anthropic.messages.stream({
            model: "claude-haiku-4-5",
            max_tokens: 700,
            speed: "fast",
            system: buildWaiterSystemPrompt(context, [...history, { role: "user", content: message }]),
            messages,
            tools: WAITER_TOOLS,
            tool_choice: { type: "auto", disable_parallel_tool_use: true },
          });

          modelStream.on("text", (textDelta) => {
            sendSse(controller, encoder, "text", { text: textDelta });
          });

          const finalMessage = await modelStream.finalMessage();
          const toolUses = finalMessage.content.filter((block): block is ToolUseBlock => block.type === "tool_use");

          if (toolUses.length === 0) {
            sendSse(controller, encoder, "done", { requestId });
            controller.close();
            return;
          }

          messages.push({ role: "assistant", content: finalMessage.content });
          const toolResults: Array<{ type: "tool_result"; tool_use_id: string; content: string }> = [];

          for (const toolUse of toolUses) {
            sendSse(controller, encoder, "tool", { name: toolUse.name });
            const result = await executeWaiterTool(toolUse.name, toolUse.input, {
              admin,
              context,
              cart,
              requestId,
              latestUserMessage: message,
            });
            if (result.uiEvent) {
              const uiEvent: WaiterUiEvent = result.uiEvent;
              sendSse(controller, encoder, "ui", uiEvent);
            }
            toolResults.push({ type: "tool_result", tool_use_id: toolUse.id, content: result.content });
          }

          messages.push({ role: "user", content: toolResults });
        }

        sendSse(controller, encoder, "done", { requestId, limited: true });
        controller.close();
      } catch (error) {
        console.error("Waiter chat stream failed", { code: error instanceof Error ? error.name : "unknown" });
        sendSse(controller, encoder, "error", { message: "The AI waiter is temporarily unavailable. Please try again." });
        controller.close();
      }
    },
  });

  return new Response(stream, { headers: sseHeaders() });
}
