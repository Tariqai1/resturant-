"use client";
import {useState} from "react";
import {Checkout,CleaningQueue} from "./ServiceCheckout";
import "./desks.css";

type Order={id:string;table_number:string;status:string;total_amount:number;created_at:string;
 order_items?:{id:string;qty:number;name:string;unit_price?:number;item_status?:string}[]};
const price=(v:number)=>"₹"+v.toLocaleString("en-IN",{maximumFractionDigits:2});
const payable=(o:Order)=>!!o.order_items?.length&&o.order_items.every(i=>i.item_status==="served");

export default function BillingDesk({orders,refresh,receipts,offline,loading,name}:{
 orders:Order[];refresh:()=>void;receipts:()=>void;offline:boolean;loading:boolean;name:string;
}){
 const [id,select]=useState("");
 const [query,search]=useState("");
 const [only,filter]=useState(false);
 const [paid,finish]=useState<Order|null>(null);
 const [printError,fail]=useState(false);
 const [revision,reload]=useState(0);
 const open=orders.filter(o=>o.status!=="cancelled"&&o.id!==paid?.id)
 .sort((a,b)=>Number(payable(b))-Number(payable(a))||Date.parse(a.created_at)-Date.parse(b.created_at));
 const shown=open.filter(o=>(!only||payable(o))&&[o.table_number,o.id,...(o.order_items||[]).map(i=>i.name)].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
 const current=paid||open.find(o=>o.id===id);
 const choose=(next:string)=>{if(!next)search("");select(next);finish(null);fail(false)};
 return <div className="od-desks pos-desk">
 <header className="desk-row"><div><small>Front of house</small><h1>Billing POS</h1></div>
 <div className="desk-actions"><button disabled={loading} onClick={()=>{reload(n=>n+1);refresh()}}>Refresh</button><button onClick={receipts}>Receipts →</button></div></header>
 {offline&&<p role="alert">Orders could not refresh. Reconnect before collecting payment.</p>}
 <CleaningQueue refresh={refresh}/>
 <div className="pos-columns" data-selected={!!current}>
 <section className="desk-panel pos-tables">
 <h2>Open tables · {open.length}</h2>
 <label>Find a table, dish or ticket<input type="search" value={query} onChange={e=>search(e.target.value)} placeholder="Table number or dish"/></label>
 <button aria-pressed={only} onClick={()=>filter(!only)}>Served only · {open.filter(payable).length}</button>
 <div className="pos-queue">{shown.map(o=><button key={o.id} aria-pressed={o.id===id} onClick={()=>choose(o.id)}>
 <span className="desk-row"><b>Table {o.table_number}</b><b>{price(o.total_amount)}</b></span>
 <span className="desk-row"><span>{payable(o)?"Served":"In service"}</span>#{o.id.slice(-5)}</span></button>)}</div>
 {!shown.length&&<p role="status">{loading?"Loading orders…":open.length?"No matching tables.":"No open tables."}</p>}
 </section>
 {current?<section className="desk-panel pos-ticket" key={current.id}>
 <button className="pos-back" onClick={()=>choose("")}>← All tables</button>
 <div className="desk-row"><h2>Table {current.table_number}</h2><small>#{current.id.slice(-5)}</small></div>
 <p>{name} · {new Date(current.created_at).toLocaleString("en-IN")}</p>
 <div className="pos-items">{current.order_items?.map(i=><div key={i.id} className="desk-row">
 <span>{i.qty} × {i.name}<small>{i.item_status}</small></span><b>{price(i.qty*(i.unit_price||0))}</b></div>)}</div>
 <div className="desk-row"><b>Subtotal</b><b>{price(current.total_amount)}</b></div>
 </section>:<div className="desk-panel pos-intro"><h2>{id?"Order no longer open":"Select a table"}</h2><p>Review dishes, split the bill and record payments here.</p></div>}
 {current&&<section className="desk-panel pos-tender">
 <h2>{paid?"Payment complete":"Payment"}</h2>
 {paid&&<div role="status" className="payment-confirmed"><i aria-hidden="true" className="fa-solid fa-circle-check" /> Payment recorded. Confirm cleaning before seating new guests.</div>}
 {!payable(current)?<p>Wait for staff to confirm every item served before checkout.</p>:
 (!offline||paid)&&<Checkout key={current.id+"-"+revision} id={current.id} pos done={()=>{finish(current);refresh()}}/>}
 {paid&&<div className="desk-actions"><button onClick={()=>{try{fail(false);window.print()}catch{fail(true)}}}>Print receipt</button>
 <button className="desk-primary" onClick={()=>choose("")}>Next table</button></div>}
 {printError&&<p role="alert">Print failed. Retry without recording another payment.</p>}
 </section>}
 </div></div>
}