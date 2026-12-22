"use client";
import {useState} from "react";
import "./desks.css";
import Insights from "./Insights";
type Outlet={id:string;name:string;subscriptionStatus:string;subscriptionPlan:string;isArchived?:boolean;stats:{gmv:number;totalOrders:number}};
type Stats={totalRestaurants:number;activeRestaurants:number;expiredRestaurants:number;todayOrders:number;todayGmv:number;totalOrders:number;totalGmv:number;planBreakdown:{trial:number;basic:number;pro:number}};
const fmt=(n:number)=>n.toLocaleString("en-IN",{maximumFractionDigits:2});
export default function PlatformOverview<T extends Outlet>({stats,restaurants,activities,go,manage,onboard,refresh,loading}:{
 stats:Stats|null;restaurants:T[];activities:{id:string;action:string;targetName?:string;createdAt:string}[];
 go:(view:"fleet"|"activity"|"theme"|"upsell"|"broadcast")=>void;manage:(r:T)=>void;onboard:()=>void;refresh:()=>void;loading:boolean;
}){
 const [q,search]=useState("");
 const [expired,toggle]=useState(false);
 const visible=restaurants.filter(r=>!r.isArchived&&(!expired||r.subscriptionStatus==="expired")&&r.name.toLowerCase().includes(q.toLowerCase().trim()))
 .sort((a,b)=>b.stats.gmv-a.stats.gmv);
 const plans=stats?.planBreakdown;
 const total=plans?plans.trial+plans.basic+plans.pro:0;
 return <div className="od-desks platform-desk">
 <header className="desk-row"><div><small>Restaurant network</small><h2>Today at a glance</h2></div>
 <div className="desk-actions"><button onClick={refresh} disabled={loading}>{loading?"Updating…":"Refresh"}</button>
 <button className="desk-primary" onClick={onboard}>+ Add restaurant</button></div></header>
 {!stats?<p role="status">{loading?"Loading platform data…":"Metrics unavailable"}</p>:<>
 <div className="platform-metrics">
 {[[ "Sales today","₹"+fmt(stats.todayGmv),"₹"+fmt(stats.totalGmv)+" all time"],["Orders today",fmt(stats.todayOrders),fmt(stats.totalOrders)+" all time"],["Active restaurants",fmt(stats.activeRestaurants),fmt(stats.totalRestaurants)+" registered"],["Expired plans",fmt(stats.expiredRestaurants),"Subscription review"]].map(([title,value,detail],index)=>
 <div className="desk-panel" key={title}><span className="metric-label">{title}<i aria-hidden="true" className={"fa-solid fa-"+["chart-line","receipt","store","calendar-xmark"][index]} /></span><strong key={value}>{value}</strong><span>{detail}</span></div>)}</div>
 <Insights outlets={restaurants}/>
 <div className="platform-grid">
 <section className="desk-panel"><div className="desk-row"><h2>Restaurants</h2><button onClick={()=>go("fleet")}>View all →</button></div>
 <div className="desk-actions"><input type="search" aria-label="Find restaurants" placeholder="Find a restaurant" value={q} onChange={e=>search(e.target.value)}/>
 <button aria-pressed={expired} onClick={()=>toggle(!expired)}>Expired only</button></div>
 <p aria-live="polite">{visible.length?("Top "+Math.min(visible.length,6)+" of "+visible.length+" by all-time sales"):"No matching restaurants"}</p>
 {visible.slice(0,6).map(r=><button key={r.id} className="outlet-row" onClick={()=>manage(r)}>
 <span><b>{r.name}</b><small>{r.subscriptionPlan} · {r.subscriptionStatus}</small></span><span>₹{fmt(r.stats.gmv)}<small>{fmt(r.stats.totalOrders)} orders</small></span></button>)}
 </section>
 <div className="platform-side"><section className="desk-panel"><h2>Subscription mix</h2>
 {plans&&(["pro","basic","trial"] as const).map(key=><div key={key} className="plan-bar"><div className="desk-row"><b>{key}</b><span>{plans[key]} · {total?Math.round(plans[key]*100/total):0}%</span></div>
 <div aria-hidden="true"><i style={{width:(total?plans[key]*100/total:0)+"%"}}/></div></div>)}</section>
 <section className="desk-panel"><div className="desk-row"><h2>Recent activity</h2><button onClick={()=>go("activity")}>Audit log →</button></div>
 {!activities.length&&<p>No activity to display.</p>}
 {activities.slice(0,4).map(event=><div key={event.id} className="event-row"><b>{event.action.replaceAll("_"," ")}</b>
 <small>{event.targetName} · {new Date(event.createdAt).toLocaleString("en-IN")}</small></div>)}</section></div>
 </div></>}
 <div className="desk-actions"><button onClick={()=>go("theme")}>Branding</button><button onClick={()=>go("upsell")}>Upsell settings</button><button onClick={()=>go("broadcast")}>Broadcasts</button></div>
 </div>
}