import { describe, expect, it } from "vitest";
import { assembleCanonicalMarkets, MarketMetadataIntegrityError } from "./market-identity";

const binary = (outcome: number, overrides: Record<string, unknown> = {}) => ({
  outcome,
  name: "template:binaryPrice",
  description: "perp:BTC|threshold:50000|time:20261231-0000",
  sideSpecs: [{ name: "Yes" }, { name: "No" }],
  quoteToken: "USDC",
  ...overrides,
});

describe("canonical HIP-4 identity", () => {
  it("maps explicitly inverted YES/NO sides without an index fallback", () => {
    const [market] = assembleCanonicalMarkets({ outcomes: [binary(10, {
      sideSpecs: [{ name: "No" }, { name: "Yes" }],
    })], questions: [] });
    expect(market).toMatchObject({ id: "10", yesCoin: "#101", noCoin: "#100" });
    expect(market.identityKey).toMatch(/^hip4:10:[0-9a-f]{64}$/);
  });

  it("rejects unsupported Long/Short semantics instead of calling them YES/NO", () => {
    expect(assembleCanonicalMarkets({ outcomes: [binary(10, {
      name: "template:scalarPrice",
      sideSpecs: [{ name: "template:Long" }, { name: "template:Short" }],
    })], questions: [] })).toEqual([]);
  });

  it("uses the authoritative parent to identify participant and draw contracts", () => {
    const outcomes = [
      { outcome: 20, name: "Recurring Fallback", description: "x:y", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
      { outcome: 21, name: "template:sportsContestParticipant2", description: "participant:Alpha", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
      { outcome: 22, name: "template:sportsContestDraw2", description: "", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
    ];
    const questions = [{ question: 2, name: "template:sportsContestResult", fallbackOutcome: 20,
      namedOutcomes: [21, 22], settledNamedOutcomes: [],
      description: "competition:League|participantA:Alpha|participantB:Beta|resolutionDeadline:20261231-0000|scheduledStart:20261230-0000|sport:Soccer" }];
    expect(assembleCanonicalMarkets({ outcomes, questions }).map((market) => market.name)).toEqual([
      "Will Alpha beat Beta in League on Dec 30, 2026?",
      "Will Alpha vs Beta end in a draw in League on Dec 30, 2026?",
    ]);
  });

  it("keeps recurring sports contracts distinct using authoritative parent dates", () => {
    const outcomes = [
      { outcome: 30, name: "Recurring Fallback", description: "x:y", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
      { outcome: 31, name: "template:sportsContestParticipant2", description: "participant:Alpha", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
      { outcome: 40, name: "Recurring Fallback", description: "x:y", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
      { outcome: 41, name: "template:sportsContestParticipant2", description: "participant:Alpha", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
    ];
    const questions = [
      { question: 3, fallbackOutcome: 30, namedOutcomes: [31], settledNamedOutcomes: [],
        description: "competition:League|participantA:Alpha|participantB:Beta|resolutionDeadline:20261231-0000|scheduledStart:20261230-0000|sport:Soccer" },
      { question: 4, fallbackOutcome: 40, namedOutcomes: [41], settledNamedOutcomes: [],
        description: "competition:League|participantA:Alpha|participantB:Beta|resolutionDeadline:20270108-0000|scheduledStart:20270107-0000|sport:Soccer" },
    ];

    const markets = assembleCanonicalMarkets({ outcomes, questions });
    expect(markets.map((market) => market.name)).toEqual([
      "Will Alpha beat Beta in League on Dec 30, 2026?",
      "Will Alpha beat Beta in League on Jan 7, 2027?",
    ]);
    expect(new Set(markets.map((market) => market.identityKey)).size).toBe(2);
  });

  it("rejects duplicate ids and conflicting parent mappings", () => {
    expect(() => assembleCanonicalMarkets({ outcomes: [binary(1), binary(1)], questions: [] }))
      .toThrow(MarketMetadataIntegrityError);
    const outcomes = [binary(1), binary(2), binary(3)];
    const questions = [
      { question: 1, fallbackOutcome: 2, namedOutcomes: [3], description: "a:b" },
      { question: 2, fallbackOutcome: 1, namedOutcomes: [3], description: "a:b" },
    ];
    expect(() => assembleCanonicalMarkets({ outcomes, questions })).toThrow(MarketMetadataIntegrityError);
  });

  it("isolates malformed descriptors while preserving independently verified markets", () => {
    const outcomes = [
      binary(10),
      { outcome: 20, name: "template fallback", description: "other", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
      binary(21, { description: "perp:ETH|threshold:6000|time:20261231-0000" }),
      binary(30, { description: "other" }),
    ];
    const questions = [{
      question: 2,
      name: "template:binaryQuestion",
      description: "class:binary|resolutionDeadline:20261231-0000",
      fallbackOutcome: 20,
      namedOutcomes: [21],
      settledNamedOutcomes: [],
    }];

    expect(assembleCanonicalMarkets({ outcomes, questions }).map((market) => market.id))
      .toEqual(["10", "21"]);
  });

  it("rejects children of a malformed parent without discarding independent markets", () => {
    const outcomes = [
      binary(10),
      { outcome: 20, name: "Recurring Fallback", description: "x:y", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
      binary(21),
    ];
    const questions = [{
      question: 2,
      description: "other",
      fallbackOutcome: 20,
      namedOutcomes: [21],
      settledNamedOutcomes: [],
    }];

    expect(assembleCanonicalMarkets({ outcomes, questions }).map((market) => market.id)).toEqual(["10"]);
  });

  it("rejects only title-ambiguous markets while preserving unrelated identities", () => {
    expect(assembleCanonicalMarkets({
      outcomes: [
        binary(10),
        binary(11),
        binary(12, { description: "perp:ETH|threshold:6000|time:20261231-0000" }),
      ],
      questions: [],
    }).map((market) => market.id)).toEqual(["12"]);
  });

  it("changes identity for a recurring replacement and excludes settled children", () => {
    const first = assembleCanonicalMarkets({ outcomes: [binary(7)], questions: [] })[0];
    const replacement = assembleCanonicalMarkets({ outcomes: [binary(7, {
      description: "perp:BTC|threshold:60000|time:20270131-0000",
    })], questions: [] })[0];
    expect(first.identityKey).not.toBe(replacement.identityKey);

    const outcomes = [binary(8), binary(9), binary(10)];
    const questions = [{ question: 5, fallbackOutcome: 8, namedOutcomes: [9, 10], settledNamedOutcomes: [9], description: "x:y" }];
    expect(assembleCanonicalMarkets({ outcomes, questions }).map((market) => market.id)).toEqual(["10"]);
  });

  it("does not replace an identity for descriptor ordering or whitespace-only changes", () => {
    const first = assembleCanonicalMarkets({ outcomes: [binary(12)], questions: [] })[0];
    const reordered = assembleCanonicalMarkets({ outcomes: [binary(12, {
      description: " time:20261231-0000 | threshold:50000 | perp:BTC ",
    })], questions: [] })[0];
    expect(reordered.name).toBe(first.name);
    expect(reordered.identityKey).toBe(first.identityKey);
  });

  it("does not replace an identity for harmless display-only descriptor additions", () => {
    const first = assembleCanonicalMarkets({ outcomes: [binary(13)], questions: [] })[0];
    const decorated = assembleCanonicalMarkets({ outcomes: [binary(13, {
      description: "perp:BTC|threshold:50000|time:20261231-0000|displayLabel:Bitcoin year-end",
    })], questions: [] })[0];
    expect(decorated.name).toBe(first.name);
    expect(decorated.identityKey).toBe(first.identityKey);
  });
});
