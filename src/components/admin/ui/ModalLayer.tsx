"use client";
import "./order-dialogs.css";
import {useLayoutEffect,useRef,type ReactNode} from "react";

export default function ModalLayer({children,label,onClose,busy=false}:{
  children:ReactNode;label:string;onClose:()=>void;busy?:boolean;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const node=dialog.current!;
    node.showModal();
    return ()=>node.close();
  },[]);
  return <dialog ref={dialog} className="od-modal-layer" aria-label={label} aria-busy={busy}
    onCancel={event=>{event.preventDefault();if(!busy)onClose()}}>
    {children}
  </dialog>;
}
