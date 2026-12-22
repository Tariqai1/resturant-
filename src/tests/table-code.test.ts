import {createHash} from "node:crypto"
import {it,expect} from "vitest"
import {getTableAccessCode} from "../lib/utils/table-code"
it("keeps existing QR standee codes compatible across runtimes",()=>{
 expect(getTableAccessCode("")).toBe("0000")
 for(const token of ["fixture","टेबल-५",...Array.from({length:100},(_,i)=>"order-desk-"+i)]){
 const prefix=createHash("sha256").update(token).digest("hex").slice(0,6)
 expect(getTableAccessCode(token)).toBe(String(1000+parseInt(prefix,16)%9000))
 }
})
