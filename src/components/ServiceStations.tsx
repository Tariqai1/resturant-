"use client";
import {useState} from "react";
import "./stations.css";

type Stage="pending"|"preparing"|"ready"|"served";
type Dish={id:string;qty:number;item_status:Stage;notes?:string|null;menu_items?:{name:string;is_veg:boolean}};
type Ticket={id:string;opened_at:string;order_type?:string;customer_name?:string|null;customer_phone?:string|null;delivery_address?:string|null;restaurant_tables?:{table_number:string};order_items:Dish[];prepEstimate?:{minutes:number}|null};
const stages=["pending","preparing","ready"] as const;
const labels={pending:"New orders",preparing:"Preparing",ready:"Ready for pickup"};

export function KitchenBoard({orders,highlight,elapsed,advance,batch,estimate}:{
 orders:Ticket[];highlight:string|null;elapsed:(date:string)=>number;
 advance:(online:boolean,id:string,status:Stage)=>void;
 batch:(id:string,next:"preparing"|"ready"|"served")=>void;
 estimate:(id:string,minutes:number)=>void;
}){
 const [focus,setFocus]=useState<string>("all");
 const lanes=stages.map(stage=>({stage,tickets:orders.map(o=>({...o,items:o.order_items.filter(i=>i.item_status===stage)}))
 .filter(o=>o.items.length).sort((a,b)=>Date.parse(a.opened_at)-Date.parse(b.opened_at))}));
 return <div className="station-board">
 <nav aria-label="Ticket stages"><button aria-pressed={focus==="all"} onClick={()=>setFocus("all")}>All stages</button>
 {lanes.map(({stage,tickets})=><button key={stage} aria-pressed={focus===stage} onClick={()=>setFocus(stage)}>{labels[stage]} · {tickets.length}</button>)}</nav>
 <div className="station-lanes" data-focus={focus}>
 {lanes.filter(l=>focus==="all"||l.stage===focus).map(({stage,tickets})=>
 <section className="station-lane" key={stage} data-stage={stage}>
 <h2>{labels[stage]} <span>{tickets.length}</span></h2>
 {!tickets.length&&<p className="station-empty">No tickets in this stage</p>}
 <div className="station-list">{tickets.map(order=>{
 const online=order.order_type==="pickup"||order.order_type==="delivery";
 const mins=elapsed(order.opened_at);
 const action=stage==="pending"?"Start":online?"Pack":"Ready";
 const canonical=stages.find(s=>order.order_items.some(i=>i.item_status===s));
 return <article key={order.id} data-testid={canonical===stage?"ticket-"+order.id:undefined} className="station-ticket">
 <header><div><small>#{order.id.slice(-4).toUpperCase()} · {online?order.order_type:"Dine-in"}</small>
 <h3>{online?order.customer_name||order.order_type:"Table "+(order.restaurant_tables?.table_number||"—")}</h3></div>
 <time className={mins>=20?"urgent":mins>=10?"late":""}>{mins} min{mins>=20?" · overdue":""}</time></header>
 {online&&<p className="station-note">{order.order_type==="delivery"?"Pack for delivery":"Counter pickup"} · {order.customer_phone} {order.delivery_address}</p>}
 {order.items.map(item=><div className="station-line" key={item.id} data-match={!!highlight&&item.menu_items?.name===highlight}>
 <div><strong>{item.qty} × {item.menu_items?.name||"Dish"}</strong>
 {item.menu_items&&<small>{item.menu_items.is_veg?"Vegetarian":"Non-veg"}</small>}
 {item.notes&&<p className="station-note">{item.notes}</p>}</div>
 {stage!=="ready"&&<button aria-label={action+" "+item.menu_items?.name} onClick={()=>advance(online,item.id,stage)}>{action}</button>}
 </div>)}
 {stage==="ready"?<footer>Awaiting waiter confirmation</footer>:<>
 <details><summary>Prep target · {order.prepEstimate?order.prepEstimate.minutes+" min":"Auto"}</summary>
 {[10,15,20].map(n=><button key={n} onClick={()=>estimate(order.id,n)}>{n} min</button>)}</details>
 {order.items.length>1&&<button className="station-batch" onClick={()=>batch(order.id,stage==="pending"?"preparing":online?"served":"ready")}>{action} all in this stage</button>}</>}
 </article>})}</div></section>)}
 </div></div>
}

type Tab="floor"|"online"|"approvals"|"calls";
export function FloorNav({active,counts,change}:{active:Tab;counts:Record<Tab,number>;change:(tab:Tab)=>void}){
 return <nav className="station-nav" aria-label="Waiter sections">{(["floor","online","approvals","calls"] as const).map(tab=>
 <button key={tab} aria-current={active===tab?"page":undefined} onClick={()=>{change(tab);window.scrollTo(0,0)}}>
 <span>{counts[tab]}</span>{tab==="floor"?"Tables":tab==="online"?"Online":tab==="calls"?"Calls":"Approvals"}</button>)}</nav>
}

type Ready={table?:string;item:{id:string;qty:number;menu_items?:{name:string}|null}};
export function PickupQueue({dishes,serve}:{dishes:Ready[];serve:(id:string)=>Promise<void>}){
 const [saving,set]=useState<string[]>([]);
 if(!dishes.length)return null;
 return <section aria-live="polite" className="station-pickup">
 <h2>Ready for pickup <span>{dishes.reduce((n,d)=>n+d.item.qty,0)} {dishes.length === 1 && dishes[0].item.qty === 1 ? "item" : "items"}</span></h2>
 {dishes.map(({item,table})=><div key={item.id}><div><small>Table {table||"—"}</small><strong>{item.qty} × {item.menu_items?.name||"Dish"}</strong></div>
 <button data-testid={"serve-"+item.id} disabled={saving.includes(item.id)} onClick={async()=>{
 set(ids=>[...ids,item.id]);try{await serve(item.id)}finally{set(ids=>ids.filter(id=>id!==item.id))}
 }}>{saving.includes(item.id)?"Saving…":"Confirm served"}</button></div>)}</section>
}

export function DinerDock({count,total,service,history,menu,cart,help,order,bill}:{
 count:number;total:number;service:boolean;history:boolean;menu:()=>void;cart:()=>void;help:()=>void;order:()=>void;bill:()=>void;
}){
 return <div className="diner-dock">
 {count>0&&<button className="diner-review" onClick={cart}><span key={count}>{count} {count===1?"item":"items"} · ₹{total.toLocaleString("en-IN")}</span><strong>Review Order →</strong></button>}
 <nav aria-label="Table actions">
 {([["Menu",menu,"M4 6h16M4 12h16M4 18h16"],["Orders",order,"M5 3h14v18l-4-2-3 2-3-2-4 2zM9 8h6M9 12h4"],["Waiter",help,"M3 17h18M5 14a7 7 0 0 1 14 0zM12 7V4M10 4h4"],["Bill",bill,"M6 4h12M6 9h12M7 4c9 0 9 10 0 10l8 7"]] as const).map(([name,fn,path])=>{
 if((name==="Orders"&&!history)||(name==="Waiter"&&!service)||(name==="Bill"&&(!service||!history)))return null;
 return <button key={name} onClick={fn}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={path}/></svg>{name}</button>
 })}</nav></div>
}

const glyphs={
 bell:"M5 16h14l-1.5-3V9a5.5 5.5 0 0 0-11 0v4zM10 20h4M12 3V2",
 muted:"M3 3l18 18M6 8v5l-2 3h11M10 20h4M10 4a6 6 0 0 1 8 5v4",
 refresh:"M20 11a8 8 0 1 0-2 7M20 4v7h-7",
 lock:"M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3",
 move:"M3 7h17l-4-4M21 17H4l4 4",
 join:"M10 8l4-4a4.2 4.2 0 0 1 6 6l-4 4M14 16l-4 4a4.2 4.2 0 0 1-6-6l4-4M8 16l8-8",
 chart:"M4 4v16h17M9 16v-4M14 16V6M19 16V9",
 expand:"M4 9V4h5M15 4h5v5M4 15v5h5M15 20h5v-5",
 exit:"M10 3H4v18h6M9 12h12l-4-4M21 12l-4 4",
 back:"M20 12H4l6-6M4 12l6 6"
}
export function StationIcon({name}:{name:keyof typeof glyphs}){
 return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={glyphs[name]}/></svg>
}
