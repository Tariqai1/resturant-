import { useEffect, useRef } from "react";
import { createClient } from "@/lib/supabase/client";

export function useRestaurantLive(id: string, refresh: () => void, fallback: number, menu?: () => void) {
  const actions = useRef({refresh, menu});
  useEffect(() => { actions.current = {refresh, menu}; });
  useEffect(() => {
    let disposed = false;
    let pending: ReturnType<typeof setTimeout> | undefined;
    let catalog = false;
    function sync() {
      if (disposed || document.hidden) return;
      actions.current.refresh();
      if (catalog) actions.current.menu?.();
      catalog = false;
    }
    function queue() {
      if (disposed || pending) return;
      pending = setTimeout(() => { pending = undefined; sync(); }, 250);
    }
    let timer = setInterval(sync, fallback);
    document.addEventListener("visibilitychange", queue);
    const client = id ? createClient() : null;
    const channel = client?.channel?.("orderdesk:" + id, {config:{private:true}})
      .on("broadcast", {event:"refresh"}, ({payload}) => {
        if (payload?.kind?.startsWith("menu_")) catalog = true;
        queue();
      }).subscribe(status => {
        if (disposed) return;
        clearInterval(timer);
        const connected = status === "SUBSCRIBED";
        timer = setInterval(sync, connected ? 30000 : fallback);
        if (connected) { catalog = true; queue(); }
      });
    return () => {
      disposed = true;
      clearInterval(timer);
      clearTimeout(pending);
      document.removeEventListener("visibilitychange", queue);
      if (channel) void client?.removeChannel(channel);
    };
  }, [id, fallback]);
}
