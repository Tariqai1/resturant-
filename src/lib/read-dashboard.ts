// Only idempotent browser reads may be retried. Never replay order or payment writes.
export async function readDashboard(url: string, signal?: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(cancel, 10000);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!attempt && [502, 503, 504].includes(response.status)) {
        await response.body?.cancel();
        continue;
      }
      // A server can send headers and then stall mid-body. Keep the timer
      // active until the JSON payload has arrived, without cloning the stream.
      if (!response.body) return response;
      const body = await response.arrayBuffer();
      return new Response(body, { status: response.status, headers: response.headers });
    } catch (error) {
      if (signal?.aborted || attempt) throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
    }
  }
}
