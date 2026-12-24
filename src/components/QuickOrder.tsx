"use client";

import { useState, type FormEvent } from "react";
import ModalLayer from "./admin/ui/ModalLayer";
import type { MenuItemRef } from "./admin/modals/EditRunningOrderModal";

type Props = {
  table: string;
  menu: MenuItemRef[];
  busy: boolean;
  retry: () => void;
  close: () => void;
  submit: (data: FormData) => Promise<void>;
};

export default function QuickOrder({table, menu, busy, retry, close, submit}: Props) {
  const [dish, selectDish] = useState("");
  const [qty, setQty] = useState(1);
  const choices = menu.filter(item => item.is_available);
  const selected = choices.find(item => item.id === dish);
  const subtotal = (selected?.price ?? 0) * qty;
  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selected && !busy) void submit(new FormData(event.currentTarget));
  }
  return (
    <ModalLayer label={`New order for table ${table}`} busy={busy} onClose={close}>
      <div className="order-scrim">
        <form className="quick-order" onSubmit={send}>
          <header>
            <div>
              <p className="order-eyebrow">Table {table} · Dine in</p>
              <h2>New order</h2>
            </div>
            <button type="button" aria-label="Close new order" onClick={close} disabled={busy}>×</button>
          </header>
          <fieldset disabled={busy}>
            <label htmlFor="quick-dish">Dish</label>
            <select id="quick-dish" name="dish" required value={dish} onChange={e => selectDish(e.target.value)}>
              <option value="" disabled>Choose a dish</option>
              {choices.map(item => <option key={item.id} value={item.id}>{item.name} · ₹{item.price}</option>)}
            </select>
            {!choices.length && <div role="status">No dishes available. <button type="button" onClick={retry}>Reload menu</button></div>}
            <div className="order-count">
              <label htmlFor="quick-qty">Quantity</label>
              <div>
                <button type="button" aria-label="Decrease quantity" disabled={qty <= 1} onClick={()=>setQty(qty - 1)}>−</button>
                <input id="quick-qty" name="qty" type="number" inputMode="numeric" min="1" max="30" required
                  value={qty || ""} onChange={e=>setQty(Math.min(30, Math.max(0, Math.floor(Number(e.target.value)))))}
                  onBlur={()=>{if (!qty) setQty(1)}}/>
                <button type="button" aria-label="Increase quantity" disabled={qty >= 30} onClick={()=>setQty(qty + 1)}>+</button>
              </div>
            </div>
            <label htmlFor="quick-notes">Kitchen notes <small>Optional</small></label>
            <textarea id="quick-notes" name="notes" maxLength={200} rows={2} placeholder="e.g. Less spicy, no onion" />
          </fieldset>
          <footer>
            <div className="order-total" aria-live="polite">
              <span>Subtotal <small>before tax</small></span>
              <strong>₹{subtotal.toLocaleString("en-IN")}</strong>
            </div>
            <div className="order-actions">
              <button type="button" disabled={busy} onClick={close}>Cancel</button>
              <button type="submit" disabled={!selected || !qty || busy}>{busy ? "Sending…" : "Send to kitchen"}</button>
            </div>
          </footer>
        </form>
      </div>
    </ModalLayer>
  );
}
