import { describe, expect, it } from "vitest";
import { MOVERS_STATE_PRESENTATION, moversStatePresentation } from "./movers-presentation";

describe("Movers state presentation", () => {
  it("maps every production state explicitly without calling hard failures Updating", () => {
    expect(Object.keys(MOVERS_STATE_PRESENTATION).sort()).toEqual([
      "collecting", "empty", "last-known", "live", "rebuilding", "stale", "unavailable", "updating", "upstream-error",
    ]);
    expect(moversStatePresentation("rebuilding").title).toBe("Rebuilding price history");
    expect(moversStatePresentation("stale").label).toBe("Stale");
    expect(moversStatePresentation("upstream-error").label).toBe("Market feed unavailable");
    expect(moversStatePresentation("unavailable").label).toBe("History unavailable");
    expect(moversStatePresentation("empty").label).toBe("No eligible markets");
  });
});
