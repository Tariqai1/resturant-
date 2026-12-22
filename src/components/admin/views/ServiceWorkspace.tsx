"use client";
import {useEffect,useRef,useState} from "react";
import type {AdminViewType} from "../layout/AdminSidebar";
import {Checkout} from "../../ServiceCheckout";
import "./service.css";
import Insights, {type BillPoint} from "../../Insights";

type Table={id:string;table_number:string;status:string;cleaning_order_id?:string|null};
type Order={id:string;table_number:string;total_amount:number;created_at:string;status:string;items_summary?:string;
 order_items?:{id:string;name:string;qty:number;unit_price?:number;item_status?:string}[]};
type Props<T extends Table>={
 billFeed?:"loading"|"ok"|"error"; invoices?:BillPoint[];floor:boolean;name:string;tables:T[];orders:Order[];revenue:number;calls:number;approvals:number;attention:number;
 loading:boolean;offline:boolean;go:(view:AdminViewType)=>void;refresh:()=>void;add:()=>void;
 edit:(order:Order)=>void;move:(table:T,mode:"shift"|"join")=>void;qr:(table:T)=>void;
 remove:(table:T)=>void;toggle:(table:T)=>void;
};
const money=(value:number)=>"₹"+value.toLocaleString("en-IN",{maximumFractionDigits:2});
const elapsed=(date:string)=>Math.max(0,Math.floor((Date.now()-Date.parse(date))/60000))+" min";
function stage(o:Order){
 const items=o.order_items||[];
 if(items.some(i=>i.item_status==="ready"))return "Ready";
 if(o.status==="served")return "Served";
 if(items.some(i=>i.item_status==="preparing"))return "Preparing";
 return "Pending";
}
const filters=["All","Available","Occupied","Ready","Cleaning"];
function TableIcon(){
 return <svg width="42" height="42" viewBox="0 0 44 44" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
 <rect x="9" y="10" width="26" height="24" rx="6" fill="currentColor" fillOpacity=".09"/>
 <path strokeLinecap="round" d="M17 5h10M17 39h10M4 18v8M40 18v8"/></svg>
}
export default function ServiceWorkspace<T extends Table>(p:Props<T>){
 const [filter,choose]=useState("All"),[search,type]=useState(""),[selected,select]=useState("");
 const dialog=useRef<HTMLDialogElement>(null);
 const running=p.orders.filter(o=>o.status!=="cancelled");
 const byNumber=new Map(running.map(o=>[o.table_number,o]));
 const rows=p.tables.map(t=>{
   const o=byNumber.get(t.table_number);
   const state=t.cleaning_order_id?"Cleaning":o?stage(o):t.status==="occupied"?"Occupied":"Available";
   return {t,o,state,busy:!["Available","Cleaning"].includes(state)};
 }).sort((a,b)=>a.t.table_number.localeCompare(b.t.table_number,"en",{numeric:true}));
 const matches=(r:typeof rows[number],f:string)=>f==="All"||(f==="Occupied"?r.busy:r.state===f);
 const shown=rows.filter(r=>matches(r,filter)&&[r.t.table_number,r.o?.items_summary].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
 const occupied=rows.filter(r=>r.busy).length;
 const percent=rows.length?Math.round(100*occupied/rows.length):0;
 const ready=rows.filter(r=>r.state==="Ready").length;
 const current=rows.find(r=>r.t.id===selected);
 const isOpen=Boolean(current);
 const close=()=>{dialog.current?.close();select("")};
 useEffect(()=>{if(selected&&isOpen)dialog.current?.showModal();else dialog.current?.close()},[selected,isOpen]);
 const sorted=[...running].sort((a,b)=>Number(stage(b)==="Ready")-Number(stage(a)==="Ready")||Date.parse(a.created_at)-Date.parse(b.created_at));
 const dishes=running.flatMap(o=>o.order_items||[]);
 const quantity=(state?:string)=>dishes.reduce((sum,item)=>sum+(!state||item.item_status===state?item.qty:0),0);
 const action=(fn:()=>void)=>{close();fn()};
 const tile=(row:typeof rows[number])=><button key={row.t.id} className="od-tile" data-state={row.state} onClick={()=>select(row.t.id)}>
 <span className="od-between"><strong>{row.t.table_number}</strong><TableIcon/></span>
 <span className="od-pill" data-state={row.state}>{row.state}</span>
 <span className="od-between od-foot">{row.o?<><b>{money(row.o.total_amount)}</b>{elapsed(row.o.created_at)}</>:row.state==="Cleaning"?"Awaiting cleaning":row.busy?"Seated":"View table"}<span aria-hidden="true">↗</span></span>
 </button>;
 return <div className="od-service">
 <div className="od-between od-title">
 <div><div className="od-caption">{p.floor?p.name:"Service overview"}</div><h1>{p.floor?"Live floor":p.name}</h1></div>
 <div className="od-buttons"><button className="od-btn" onClick={p.refresh} disabled={p.loading}>{p.loading?"Updating…":"↻ Refresh"}</button>
 <button className="od-btn od-main" onClick={p.floor?p.add:()=>p.go("floor")}>{p.floor?"+ Add table":"Open floor →"}</button></div></div>
 {p.offline&&<p role="alert" className="od-warning">Refresh failed. Table and payment information may be out of date.</p>}
 {p.loading&&!rows.length&&!running.length?<p role="status">Loading service data…</p>:<>
 {!p.floor&&<>
 <div className="od-stats">
 {([["Paid sales today",money(p.revenue),"invoices","Receipts"],["Open orders",running.length,"orders","Dine-in"],["Occupied tables",occupied+" / "+rows.length,"floor",percent+"% occupied"],["Ready for pickup",ready,"floor","Tables"]] as const).map(([label,value,view,sub],index)=>
 <button key={label} onClick={()=>p.go(view)}><span className="metric-label">{label}<i aria-hidden="true" className={"fa-solid fa-"+["chart-line","receipt","chair","bell-concierge"][index]} /></span><strong key={value}>{value}</strong><span className="od-between">{sub}<span aria-hidden="true">↗</span></span></button>)}
 </div>
 {(p.calls+p.approvals+p.attention)>0&&<section className="od-warning od-buttons">
 <b>Needs attention</b>{p.calls>0&&<button onClick={()=>p.go("floor")}>Waiter calls ({p.calls}) →</button>}
 {p.approvals>0&&<button onClick={()=>p.go("approvals")}>Approvals ({p.approvals}) →</button>}
 {p.attention>0&&<button onClick={()=>p.go("floor")}>Tables ({p.attention}) →</button>}</section>}
 <Insights billFeed={p.billFeed} invoices={p.invoices} orders={running}/>
 <div className="od-split">
 <section className="od-panel"><div className="od-between"><h2>Live orders</h2><button className="od-link" onClick={()=>p.go("orders")}>All orders →</button></div>
 {!sorted.length&&<p className="od-empty">Open orders will appear here as guests order.</p>}
 {sorted.slice(0,5).map(o=><button className="od-line" key={o.id} onClick={()=>{const row=rows.find(r=>r.o?.id===o.id);if(row)select(row.t.id);else p.go("orders")}}>
 <b>{o.table_number}</b><span className="od-summary">{o.items_summary}<small>{elapsed(o.created_at)} ago</small></span>
 <span className="od-pill" data-state={stage(o)}>{stage(o)}</span><b>{money(o.total_amount)}</b></button>)}
 </section>
 <section className="od-panel"><h2>Kitchen progress</h2>
 <div className="od-ring" style={{background:"conic-gradient(#007c65 "+(quantity()?100*quantity("served")/quantity():0)+"%, #e8efee 0)"}}><div><strong>{quantity("served")}/{quantity()}</strong>items served</div></div>
 {["Pending","Preparing","Ready","Served"].map(label=><div key={label} className="od-between od-key"><span className="od-pill" data-state={label}>{label}</span><b>{quantity(label.toLowerCase())}</b></div>)}</section>
 </div></>}
 {p.floor?<div className="od-between od-tools"><div className="od-buttons">{filters.map(f=><button key={f} aria-pressed={filter===f} onClick={()=>choose(f)}>{f} · {rows.filter(r=>matches(r,f)).length}</button>)}</div>
 <input type="search" aria-label="Search tables or dishes" placeholder="Search tables or dishes" value={search} onChange={e=>type(e.target.value)}/></div>:
 <div className="od-between"><h2>Floor snapshot</h2><button className="od-link" onClick={()=>p.go("floor")}>All tables →</button></div>}
 <div className="od-grid">{(p.floor?shown:[...rows].sort((a,b)=>Number(b.busy)-Number(a.busy)).slice(0,6)).map(tile)}</div>
 {!rows.length?<button className="od-btn" onClick={p.add}>+ Add your first table</button>:p.floor&&!shown.length&&<button className="od-btn" onClick={()=>{choose("All");type("")}}>No matches · Clear filters</button>}
 </>}
 <dialog ref={dialog} onClose={()=>select("")} aria-label="Table details" onClick={e=>{if(e.target===dialog.current)close()}}>
 {current&&<div className="od-drawer">
 <div className="od-between"><h2>Table {current.t.table_number}</h2><button className="od-btn" onClick={close}>Close ×</button></div>
 <span className="od-pill" data-state={current.state}>{current.state}</span>
 {current.o&&<><h3>Running order · {elapsed(current.o.created_at)}</h3>
 {current.o.order_items?.map(i=><div className="od-between od-item" key={i.id}><span>{i.qty} × {i.name}<small>{i.item_status}</small></span><b>{money(i.qty*(i.unit_price||0))}</b></div>)}
 <div className="od-between"><b>Subtotal</b><b>{money(current.o.total_amount)}</b></div>
 <div className="od-buttons"><button className="od-btn od-main" onClick={()=>action(()=>p.edit(current.o!))}>Edit order</button>
 <button className="od-btn" onClick={()=>action(()=>p.move(current.t,"shift"))}>Transfer</button>
 <button className="od-btn" onClick={()=>action(()=>p.move(current.t,"join"))}>Merge</button></div>
 {current.state==="Served"?<><h3>Collect payment</h3><Checkout key={current.o.id} id={current.o.id} done={()=>action(p.refresh)}/></>:<p>Confirm serving in the waiter view before checkout.</p>}</>}
 {current.state==="Cleaning"?<p>Confirm cleaning in the cleaning queue before seating guests.</p>:<div className="od-buttons">
 <button className="od-btn" onClick={()=>action(()=>p.qr(current.t))}>Print QR</button>
 {!current.o&&<button className="od-btn" onClick={()=>action(()=>p.toggle(current.t))}>{current.busy?"Mark available":"Mark occupied"}</button>}
 {!current.busy&&<button className="od-btn od-delete" onClick={()=>action(()=>p.remove(current.t))}>Delete table</button>}</div>}
 </div>}
 </dialog>
 </div>
}
