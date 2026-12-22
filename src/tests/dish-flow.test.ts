import {expect,it} from "vitest"
import {dishSource} from "../lib/dish-flow"
it.each([
 ["kitchen","preparing","pending"],["kitchen","ready","preparing"],
 ["kitchen","served",null],["waiter","served","ready"],["waiter","ready",null],
 ["rider","served",null],["owner","pending",null],["admin","served","ready"]
])("%s requesting %s needs %s", (role,target,source)=>{
 expect(dishSource(role!,target!,true)).toBe(source)
})
it("keeps counter pickup separate",()=>expect(dishSource("kitchen","served",false)).toBe("preparing"))
