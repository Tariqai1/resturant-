import { expect, it } from "vitest";
import { permissionChanges, savedPermissions } from "@/lib/auth/order-permissions";

it("preserves explicit revocation after login and reload", () => {
  const row = permissionChanges({canEditOrders:false,canDeleteOrders:false});
  expect(savedPermissions(row,{canEditOrders:true,canDeleteOrders:true})).toEqual({
    canEditOrders:false,canDeleteOrders:false
  });
});

it("keeps omitted permission fields and ignores string booleans", () => {
  expect(permissionChanges({canEditOrders:true,canDeleteOrders:"false"})).toEqual({can_edit_orders:true});
  expect(savedPermissions({can_delete_orders:true},{canEditOrders:false,canDeleteOrders:false})).toEqual({
    canEditOrders:false,canDeleteOrders:true
  });
});
