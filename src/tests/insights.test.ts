import {describe,expect,it} from "vitest";
import {dailySales} from "../components/Insights";

describe("Sales chart",()=>{
 const now=new Date(2026,0,3,12);
 const bill=(date:Date,total:number,payment_status="paid")=>({paid_at:date.toISOString(),payment_status,total});
 it("groups by local day across the year boundary and excludes unpaid and old bills",()=>{
  const result=dailySales([bill(now,500),bill(now,200),bill(now,123,"unpaid"),
   bill(new Date(2025,11,31,23,59),140),bill(new Date(2025,11,27),100)],7,now);
  expect(result.map(d=>d.value)).toEqual([0,0,0,140,0,0,700]);
 });
 it("keeps empty dates and rejects malformed totals",()=>{
   const data=dailySales([bill(now,NaN)],14,now);
   expect(data).toHaveLength(14);
   expect(data.every(d=>d.value===0)).toBe(true);
 });
});
