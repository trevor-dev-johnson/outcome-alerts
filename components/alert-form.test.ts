import { describe, expect, it } from "vitest";
import { describeAlertConfiguration, isAlertThresholdValid } from "./alert-form";

describe("compact alert configuration", () => {
  it.each([
    ["YES", "above", "70", 0.6, "Notify me when YES crosses above 70.0%. Current YES is 60.0%."],
    ["YES", "below", "40", 0.6, "Notify me when YES crosses below 40.0%. Current YES is 60.0%."],
    ["NO", "above", "55.5", 0.4, "Notify me when NO crosses above 55.5%. Current NO is 40.0%."],
    ["NO", "below", "20", 0.4, "Notify me when NO crosses below 20.0%. Current NO is 40.0%."],
  ] as const)("describes %s %s without changing crossing semantics", (outcome, operator, threshold, currentPrice, expected) => {
    expect(describeAlertConfiguration({ outcome, operator, threshold, currentPrice })).toBe(expected);
  });

  it.each(["0.1", "50", "99.9"])("accepts the production threshold boundary %s", (value) => {
    expect(isAlertThresholdValid(value)).toBe(true);
  });

  it.each(["", "0", "100", "NaN", "Infinity"])("rejects invalid threshold %s", (value) => {
    expect(isAlertThresholdValid(value)).toBe(false);
  });

  it("keeps unavailable current probability explicit", () => {
    expect(describeAlertConfiguration({ outcome: "YES", operator: "above", threshold: "70", currentPrice: null }))
      .toBe("Notify me when YES crosses above 70.0%. Current YES probability is unavailable.");
  });
});
