import { expect, it } from "vitest";
import { reportGstin } from "../lib/report-gstin";

it("returns only the GSTIN from legacy and combined records", () => {
  const gstin = "27ABCDE1234F1Z5";
  expect(reportGstin(gstin)).toBe(gstin);
  expect(reportGstin(JSON.stringify({ gstin_number: gstin, owner_pin: "private" }))).toBe(gstin);
});

it("never returns raw metadata as a tax ID", () => {
  for (const value of [null, "{}", "{broken", '{"owner_pin":"private"}', '{"gstin_number":123}', "invalid"]) {
    expect(reportGstin(value)).toBeNull();
  }
});
