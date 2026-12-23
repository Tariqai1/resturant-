export type OrderFlags = { can_edit_orders?: boolean | null; can_delete_orders?: boolean | null };

export function savedPermissions<T extends {canEditOrders:boolean;canDeleteOrders:boolean}>(row: OrderFlags, fallback:T) {
  return {
    ...fallback,
    canEditOrders: row.can_edit_orders ?? fallback.canEditOrders,
    canDeleteOrders: row.can_delete_orders ?? fallback.canDeleteOrders,
  };
}

export function permissionChanges(body: {canEditOrders?:unknown;canDeleteOrders?:unknown}) {
  return {
    ...(typeof body.canEditOrders === "boolean" ? {can_edit_orders: body.canEditOrders} : {}),
    ...(typeof body.canDeleteOrders === "boolean" ? {can_delete_orders: body.canDeleteOrders} : {}),
  };
}
