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
    <i aria-hidden="true" className={"fa-solid fa-"+(mode==="dark"?"sun":mode==="light"?"moon":"circle-half-stroke")}/>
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
