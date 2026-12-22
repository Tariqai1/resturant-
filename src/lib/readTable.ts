// Only table GETs can be replayed. Orders always require a separate submission.
export async function readTable(url: string) {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!attempt && [502, 503, 504].includes(response.status) && !response.headers.has("Retry-After")) {
        await response.body?.cancel();
      } else {
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(body?.message || "Unable to load this table. Please try again.");
        }
        return await response.json();
      }
    } catch (error) {
      if (attempt || !(error instanceof TypeError || controller.signal.aborted)) throw error;
    } finally {
      clearTimeout(timer);
    }
    await new Promise(resolve => setTimeout(resolve, 300));
  }
}
