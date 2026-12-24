"use client";
import {useState,useEffect,useRef} from "react";

type Entry={amount:number;type:string;mode:string;reason?:string;time:string};
type Bill={total:number;net:number;balance:number;tax:number;discount:number;transactions:Entry[]};
type Cleaning={id:string;table_number:string;cleaning_order_id:string};
async function request(body:object) {
 const response=await fetch("/api/bills/settle",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 const result=await response.json();
 if(!response.ok) throw new Error(result.message||"Refresh and check the payment history");
 return result;
}
export function CleaningQueue({refresh}:{refresh:()=>void}){
 const [tables,set]=useState<Cleaning[]>([]);
 const [error,fail]=useState("");
 useEffect(()=>{
   let live=true;
   const load=()=>request({action:"queue"}).then(d=>{if(live){set(d.tables);fail("")}}).catch(()=>{if(live)fail("Cleaning queue unavailable")});
   void load();
   const timer=setInterval(load,6000);
   return ()=>{live=false;clearInterval(timer)};
 },[]);
 return <div role="status">{error}{tables.map(t=><div key={t.id} className="mb-3 rounded-xl bg-amber-100 text-amber-950 p-4">
 Table {t.table_number} · Cleaning required
 <button className="ml-4 rounded-lg p-2 bg-amber-900 text-white" onClick={async()=>{
 try{await request({action:"clean",orderId:t.cleaning_order_id,tableId:t.id});set(list=>list.filter(i=>i.id!==t.id));refresh()}catch{fail("Check the current cleaning queue")}
 }}>Confirm cleaned</button></div>)}</div>
}
export function Checkout({id,refund=false,done,pos=false}:{pos?:boolean;id:string;refund?:boolean;done:()=>void}){
 const [bill,set]=useState<Bill>();
 const [guests,split]=useState(2);
 const [amount,input]=useState("");
 const [reason,explain]=useState("");
 const [busy,lock]=useState(false);
 const [error,fail]=useState("");
 const attempt=useRef<{key:string;id:string}|null>(null);
 useEffect(()=>{
 let live=true;
 request({orderId:id,action:refund?"history":"quote"}).then(d=>{if(live)set(d.bill)}).catch(e=>{if(live)fail(e.message)});
 return ()=>{live=false};
 },[id,refund]);
 async function record(mode:string){
 if(!bill||busy)return;
 const value=amount||String(bill.balance);
 if(!/^\d+(\.\d{1,2})?$/.test(value)||Number(value)<=0||Number(value)>(refund?bill.net:bill.balance))return fail("Check amount against balance");
 if(refund&&!reason.trim())return fail("Enter a refund reason");
 if(pos&&!window.confirm("Record ₹"+value+" received by "+mode.toUpperCase()+" for order #"+id.slice(-6)+"?"))return;
 const key=[id,value,mode,reason].join("|");
 if(attempt.current?.key!==key)attempt.current={key,id:crypto.randomUUID()};
 lock(true);fail("");
 try{
 const result=await request({orderId:id,action:refund?"refund":"payment",amount:value,expectedNet:bill.net,paymentMode:mode,reason,requestId:attempt.current.id});
 set(result.bill);split(n=>Math.max(1,n-1));input("");explain("");attempt.current=null;
 if(!refund&&result.bill.balance===0)done();
 }catch(e){fail(e instanceof Error?e.message:"Review history before retrying")}finally{lock(false)}
 }
 return <section className="payment-entry space-y-3 py-3">
 {error&&<p role="alert" className="text-red-500">{error}</p>}
 {!bill&&!error&&<p role="status">Loading bill…</p>}
 {bill&&<>
 {!pos && refund && <p>Order #{id.slice(-6).toUpperCase()}</p>}
 {pos?<div className="pos-breakdown">{[["Discount",bill.discount],["Tax",bill.tax],["Bill total",bill.total],["Received",bill.net]].map(([title,value])=><div className="desk-row" key={title}><span>{title}</span><b>₹{value.toLocaleString("en-IN")}</b></div>)}</div>:<div className="payment-breakdown"><span>Discount ₹{bill.discount}</span><span>Tax ₹{bill.tax}</span><span>Total ₹{bill.total}</span></div>}
 <strong aria-live="polite">{refund?"Refundable":"Due"} ₹{refund?bill.net:bill.balance}</strong>
 {bill.transactions.map((t,i)=><p key={i}>{t.type} · {t.mode} ₹{t.amount} · {new Date(t.time).toLocaleString()} {t.reason}</p>)}
 {refund&&<button className="rounded-lg border p-2" onClick={()=>{try{window.print()}catch{fail("Printing failed. Retry printing this receipt.")}}}>Print receipt</button>}
 {(!pos||bill.balance>0)&&<>
 {!refund&&<div className="flex gap-2 items-center"><label>Guests remaining <input className="w-14 border" type="number" min="1" max="100" value={guests} onChange={e=>split(Number(e.target.value))}/></label>
 <button type="button" disabled={!Number.isInteger(guests)||guests<1||guests>100} className="border rounded-lg p-2" onClick={()=>input((Math.round(bill.balance*100/guests)/100).toFixed(2))}>Equal share</button></div>}
 {pos ? <label htmlFor="pos-amount">Payment amount (₹)</label> : !refund && <span className="payment-caption">Amount received (₹)</span>}
 <input id={pos?"pos-amount":undefined} className="w-full border p-2 rounded-lg" aria-label="Amount" inputMode="decimal" placeholder={refund?"Refund amount":"Blank for full balance"} value={amount} onChange={e=>input(e.target.value)}/>
 {refund&&<input className="border rounded-lg p-2" placeholder="Refund reason" value={reason} onChange={e=>explain(e.target.value)}/>}
 <div className="flex gap-2">{["cash","upi","card"].map(m=><button key={m} data-mode={m} disabled={busy} className="rounded-lg bg-emerald-700 p-3 text-white disabled:opacity-50" onClick={()=>record(m)}>{refund?"Record refund":"Record"} {m==="upi"?"UPI":m}</button>)}</div>
 <small>Record only confirmed {refund?"refunds already returned to the customer":"payments received"}. No bank transfer is initiated.</small></>}
 </>}
 </section>
}
export function Refunds(){
 const [rows,set]=useState<{id:string;closed_at:string;restaurant_tables?:{table_number:string};bills?:{total:number}}[]>([]);
 const [id,select]=useState("");
 const [error,fail]=useState("");
 return <details className="rounded-xl bg-white p-4" onToggle={e=>{
 if(e.currentTarget.open)request({action:"recent"}).then(d=>set(d.orders)).catch(e=>fail(e.message))
 }}><summary>Recent receipts and refunds</summary>{error}
 <select aria-label="Receipt" className="w-full py-3" value={id} onChange={e=>select(e.target.value)}>
 <option value="">Choose a closed order</option>
 {rows.map(r=><option key={r.id} value={r.id}>{r.restaurant_tables?.table_number} · {new Date(r.closed_at).toLocaleString()} · ₹{r.bills?.total} · {r.id.slice(-6)}</option>)}</select>
 {id&&<Checkout key={id} id={id} refund done={()=>{}}/>}</details>
}