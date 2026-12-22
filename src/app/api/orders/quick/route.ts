import { resolveStaffContext } from "@/lib/auth/staff-context";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ message: "Staff authentication required" }, { status: 401 });
    }

    const admin = createAdminClient();

    const staff = await resolveStaffContext(user);
    if(!staff || (!staff.permissions.canEditOrders && !["waiter","owner","admin","captain","manager"].includes(staff.role)))
      return NextResponse.json({message:"Order permission required"},{status:403});
    const {tableNumber,items,customerName}=await request.json();
    if(!tableNumber || !Array.isArray(items) || items.length!==1 || !Number.isInteger(items[0]?.qty))
      return NextResponse.json({message:"Choose one dish and quantity"},{status:400});
    const item=items[0];
    const {data,error}=await admin.rpc("service_quick",{r:staff.restaurantId,tbl:tableNumber,dish:item.menuItemId??item.itemId,
      units:item.qty,guest:customerName??"Floor guest",detail:item.notes??null});
    if(error)return NextResponse.json({message:error.message},{status:409});
    return NextResponse.json({ok:true,orderId:data});
  } catch {
    return NextResponse.json({message:"Check your order before retrying"},{status:500});
  }
}
