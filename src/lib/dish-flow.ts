export function dishSource(role:string, target:string, dineIn:boolean) {
  const manager = ["owner","admin","manager"].includes(role)
  if (target === "served" && dineIn)
    return manager || ["waiter","captain"].includes(role) ? "ready" : null
  if (!manager && !["kitchen","chef"].includes(role)) return null
  if (target === "preparing") return "pending"
  return target === (dineIn ? "ready" : "served") ? "preparing" : null
}
