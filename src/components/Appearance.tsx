"use client";
import {useEffect,useSyncExternalStore} from "react";
import "./appearance.css";

type Mode="light"|"dark";
const key="od-appearance";
let memory:Mode|undefined;
function read(){
  if(memory)return memory;
  try {
    const value=localStorage.getItem(key)??localStorage.getItem("super_admin_theme");
    if(value==="light"||value==="dark")return value;
  }catch{}
  return undefined;
}
function subscribe(update:()=>void){
  const sync=()=>{memory=undefined;update()};
  window.addEventListener("storage",sync);
  window.addEventListener(key,update);
  return ()=>{window.removeEventListener("storage",sync);window.removeEventListener(key,update)};
}
export function useAppearance(){
  const mode=useSyncExternalStore(subscribe,read,()=>undefined);
  function toggle(){
    const current=mode??(document.querySelector(".od-login,.kitchen-station,.waiter-station,.min-h-screen.bg-slate-950,.min-h-screen.bg-stone-950,.super-admin-dark")?"dark":"light");
    memory=current==="dark"?"light":"dark";
    try {localStorage.setItem(key,memory)}catch{}
    document.documentElement.dataset.appearance=memory;
    window.dispatchEvent(new Event(key));
  }
  return {mode,toggle};
}
export function ThemeButton(){
  const {mode,toggle}=useAppearance();
  return <button type="button" className="od-appearance" onClick={toggle} title="Switch light or dark theme"
    aria-label="Switch light or dark theme">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {mode === "dark" ? <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></>
        : mode === "light" ? <path d="M20.8 13A9 9 0 0 1 11 3.2 9 9 0 1 0 20.8 13Z"/>
        : <><circle cx="12" cy="12" r="9"/><path fill="currentColor" d="M12 3a9 9 0 0 0 0 18Z"/></>}
    </svg>
  </button>;
}

export default function Appearance(){
  const {mode}=useAppearance();
  useEffect(()=>{
    if(mode)document.documentElement.dataset.appearance=mode;
    else delete document.documentElement.dataset.appearance;
  },[mode]);
  return <div className="od-mode-strip"><span>Appearance</span><ThemeButton/></div>;
}
