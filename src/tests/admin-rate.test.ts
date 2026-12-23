import {it,expect} from "vitest";
import {checkRateLimit} from "@/lib/security/rate-limit";

it("successful staff sign-ins only release their own rate-limit entry",()=>{
 const attempt=()=>checkRateLimit("test-admin-pin",5,300000);
 for(let i=0;i<4;i++)expect(attempt().allowed).toBe(true);
 for(let i=0;i<7;i++){
   const success=attempt();
   expect(success.allowed).toBe(true);
   success.release?.();
   success.release?.();
 }
 expect(attempt().allowed).toBe(true);
 expect(attempt().allowed).toBe(false);
});
