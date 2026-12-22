import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveStaffContext } from "@/lib/auth/staff-context";

const isUuid = (val: unknown): val is string =>
  typeof val === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    const staffContext = await resolveStaffContext(user);
    if (!user && !staffContext) {
      return NextResponse.json({ message: "Staff authentication required" }, { status: 401 });
    }

    if (!staffContext) return NextResponse.json({ message: "Staff access required" }, { status: 403 });
    const restaurantId = staffContext.restaurantId;

    const body = await request.json();
    const admin = createAdminClient();
    const op = body.action ?? "payment";
    const owner = ["owner","admin"].includes(staffContext.role);
    if (!owner && (op==="refund" || op==="history" || ["kitchen","rider","delivery"].includes(staffContext.role)))
      return NextResponse.json({message:"Action not permitted"},{status:403});
    if(op==="queue"){
      const {data,error}=await admin.from("restaurant_tables").select("id,table_number,cleaning_order_id").eq("restaurant_id",restaurantId).not("cleaning_order_id","is",null);
      if(error) throw error;
      return NextResponse.json({tables:data});
    }
    if(op==="recent" && owner){
      const {data,error}=await admin.from("orders").select("id,closed_at,restaurant_tables(table_number),bills(total,payment_status)").eq("restaurant_id",restaurantId).eq("status","closed").order("closed_at",{ascending:false}).limit(50);
      if(error) throw error;
      return NextResponse.json({orders:data});
    }
    const {orderId,amount,requestId}=body;
    const partial=amount!=null;
    if(!isUuid(orderId) || (partial && (!Number.isFinite(body.expectedNet) || !isUuid(requestId) || !/^\d{1,8}(\.\d{1,2})?$/.test(String(amount)) || Number(amount)<=0)))
      return NextResponse.json({message:"Order, positive amount and unique payment reference required"},{status:400});
    const {data,error}=await admin.rpc("service_checkout",{
      r:restaurantId,actor:isUuid(staffContext.staffId)?staffContext.staffId:null,oid:orderId,
      op,tender:body.paymentMode??"cash",amt:amount??null,attempt:requestId??("settle:"+orderId),
      note:body.reason??null,expected_table:body.tableId??null,expected_net:body.expectedNet??null
    });
    if(error) return NextResponse.json({message:error.message},{status:409});
    return NextResponse.json({ok:true,bill:data});
  } catch {
    return NextResponse.json({message:"Check payment history before retrying"},{status:500});
  }
}
