"use client";
import {useState} from "react";
import "./insights.css";

export type BillPoint={paid_at:string;payment_status:string;total:number};
type Props={
  billFeed?:"loading"|"ok"|"error";
  invoices?:BillPoint[];
  orders?:{table_number:string;total_amount:number}[];
  outlets?:{name:string;isArchived?:boolean;stats:{gmv:number;totalOrders:number}}[];
};
type Point={label:string;value:number};
const amount=(n:number)=>Number.isFinite(Number(n))?Number(n):0;
const format=(n:number)=>n.toLocaleString("en-IN",{maximumFractionDigits:2});

export function dailySales(invoices:BillPoint[],days:number,now=new Date()){
  const buckets=new Map<string,Point>();
  for(let i=days-1;i>=0;i--){
    const day=new Date(now);
    day.setDate(day.getDate()-i);
    buckets.set(day.toDateString(),{label:day.toLocaleDateString("en-GB",{day:"numeric",month:"short"}),value:0});
  }
  for(const bill of invoices){
    const point=buckets.get(new Date(bill.paid_at).toDateString());
    if(point&&bill.payment_status==="paid")point.value+=amount(bill.total);
  }
  return [...buckets.values()];
}

export default function Insights({billFeed="ok",invoices=[],orders=[],outlets}:Props){
  const [view,setView]=useState(0);
  const [selected,pick]=useState<number|null>(null);
  const options=outlets?["Sales","Orders"]:["7 days","14 days","Open tables"];
  const trend=!outlets&&view!==2;
  const currency=outlets&&view===1?"":"INR ";
  const tables=new Map<string,number>();
  for(const order of orders)tables.set(order.table_number,(tables.get(order.table_number)||0)+amount(order.total_amount));
  const ranking=outlets?outlets.filter(o=>!o.isArchived).map(o=>({
    label:o.name,value:amount(view?o.stats.totalOrders:o.stats.gmv)
  })):[...tables].map(([label,value])=>({label:"Table "+label,value}));
  const days=view?14:7;
  const series=trend?dailySales(invoices,days*2):[];
  const previous=series.slice(0,days).reduce((sum,d)=>sum+d.value,0);
  const data=trend?series.slice(days):ranking.sort((a,b)=>b.value-a.value).slice(0,5);
  const total=data.reduce((sum,d)=>sum+d.value,0);
  const high=Math.max(0,...data.map(d=>d.value));
  const active=selected===null?undefined:data[selected];
  return <section className="od-insights" aria-label="Performance chart">
    <header><h2>{trend?"Paid sales":outlets?"Top restaurants":"Largest open orders by table"}</h2>
      <div role="group" aria-label="Chart view">{options.map((label,i)=>
        <button type="button" key={label} aria-pressed={view===i} onClick={()=>{setView(i);pick(null)}}>{label}</button>)}</div>
    </header>
    <small>{trend?"Paid bills by recorded date, local time":outlets?"Up to 5 non-archived outlets, all time":"Up to 5 tables by open order value"}</small>
    {trend&&billFeed!=="ok"?<p role="status" aria-busy={billFeed==="loading"}>{billFeed==="loading"?"Loading paid bills...":"Sales unavailable. Refresh to retry."}</p>:data.length>0&&(!trend||previous>0||data.some(p=>p.value))?<><output>{active?active.label:"Shown total"} <strong>{currency}{format(active?.value??total)}</strong>
      {trend&&<span>Previous {days} days: INR {format(previous)}</span>}</output>
      <div className={trend?"insight-bars":"insight-ranks"} key={view}>
        {data.map(({label,value},i)=><button key={i} type="button"
          aria-label={label+", "+currency+format(value)} aria-pressed={selected===i}
          title={label+" "+currency+format(value)} onClick={()=>pick(selected===i?null:i)}>
          {!trend&&<span>{label}</span>}
          <i style={trend?{height:Math.max(2,100*value/(high||1))+"%"}:{width:Math.max(1,100*value/(high||1))+"%"}}/>
          {!trend&&<b>{format(value)}</b>}
        </button>)}
      </div>
      {trend&&<footer><span>{data[0].label}</span><span>Peak {currency}{format(high)}</span><span>{data[data.length-1].label}</span></footer>}
      <details><summary>View chart data</summary>
        <table><thead><tr><th>{trend?"Day":outlets?"Restaurant":"Table"}</th><th>{currency?"Amount (INR)":"Orders"}</th></tr></thead>
        <tbody>{data.map((point,i)=><tr key={i}><td>{point.label}</td><td>{format(point.value)}</td></tr>)}</tbody></table>
        {trend&&<small>Uses payment time when available, otherwise the bill update or order opening time. Today is included.</small>}
      </details>
    </>:<p>{trend?"No paid bills in this period.":outlets?"No restaurants to compare.":"No open tables."}</p>}
  </section>
}
