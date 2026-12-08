import { describe, expect, it } from "vitest";
import { privacySafeError } from "./logging";

describe("privacy-safe worker errors", () => {
  it("keeps actionable codes and simple messages", () => {
    expect(privacySafeError({ code: "42501", message: "permission denied" }))
      .toEqual({ code: "42501", message: "permission denied" });
  });

  it("redacts URLs, tokens, email addresses, and structured records", () => {
    for (const message of [
      "https://example.test?token=secret",
      "user@example.test failed",
      "Failing row contains (private,record)",
    ]) expect(privacySafeError(new Error(message)).message).toBe("redacted_error");
  });
});
