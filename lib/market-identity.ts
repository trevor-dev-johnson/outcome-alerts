import { createHash } from "node:crypto";
import type { Market, MarketCategory } from "@/lib/types";

export interface OutcomeMetaItem {
  outcome: number | string;
  name?: string;
  description?: string;
  venue?: string;
  sideSpecs?: Array<{ name?: string }>;
  quoteToken?: string;
}

export interface OutcomeQuestion {
  question?: number | string;
  name?: string;
  description?: string;
  fallbackOutcome?: number | string;
  namedOutcomes?: Array<number | string>;
  settledNamedOutcomes?: Array<number | string>;
}

export type OutcomeMetadata = {
  outcomes?: OutcomeMetaItem[];
  questions?: OutcomeQuestion[];
};

export class MarketMetadataIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarketMetadataIntegrityError";
  }
}

export function isMarketMetadataIntegrityError(error: unknown) {
  return error instanceof MarketMetadataIntegrityError;
}

export function parseDescriptor(value = "") {
  const result: Record<string, string> = {};
  if (!value) return result;
  for (const part of value.split("|")) {
    const index = part.indexOf(":");
    if (index <= 0) throw new MarketMetadataIntegrityError("Malformed outcome descriptor");
    const key = part.slice(0, index).trim();
    const descriptorValue = part.slice(index + 1).trim();
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(key) || !descriptorValue || key in result) {
      throw new MarketMetadataIntegrityError("Malformed or duplicate outcome descriptor field");
    }
    result[key] = descriptorValue;
  }
  return result;
}

function outcomeId(value: unknown) {
  const text = typeof value === "number" ? String(value) : String(value ?? "");
  if (!/^(0|[1-9][0-9]*)$/.test(text)) return null;
  const numeric = Number(text);
  return Number.isSafeInteger(numeric) && numeric >= 0 && numeric <= Math.floor((Number.MAX_SAFE_INTEGER - 1) / 10)
    ? text
    : null;
}

function codeTimestamp(value?: string) {
  if (!value || !/^\d{8}-\d{4}$/.test(value)) return null;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const hour = Number(value.slice(9, 11));
  const minute = Number(value.slice(11, 13));
  const timestamp = Date.UTC(year, month - 1, day, hour, minute);
  const date = new Date(timestamp);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day && date.getUTCHours() === hour && date.getUTCMinutes() === minute
    ? date
    : null;
}

function formatDate(value?: string) {
  const date = codeTimestamp(value);
  return date
    ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date)
    : null;
}

function formatTarget(value?: string) {
  if (!value) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? `$${numeric.toLocaleString("en-US")}` : null;
}

function normalizedSide(value?: string) {
  return value?.trim().replace(/^template:/i, "").toLowerCase() ?? "";
}

function resolveSides(item: OutcomeMetaItem, own: Record<string, string>) {
  if (!Array.isArray(item.sideSpecs) || item.sideSpecs.length !== 2) return null;
  const sides = item.sideSpecs.map((side) => normalizedSide(side.name));
  if (!sides[0] || !sides[1] || sides[0] === sides[1]) return null;
  const yes = sides.indexOf("yes");
  const no = sides.indexOf("no");
  if (yes >= 0 && no >= 0) return { yesIndex: yes, noIndex: no, sideNames: sides };
  if (
    item.name === "template:sportsContestWinner"
    && sides[0] === "{shortnamea}" && sides[1] === "{shortnameb}"
    && own.participantA && own.participantB && own.participantA !== own.participantB
    && own.shortNameA && own.shortNameB && own.shortNameA !== own.shortNameB
    && /^(basketball|football)$/i.test(own.sport ?? "")
  ) return { yesIndex: 0, noIndex: 1, sideNames: sides };
  return null;
}

export function classifyMarketCategory(item: Pick<OutcomeMetaItem, "name" | "description">): MarketCategory {
  const template = item.name?.replace(/^template:/, "");
  if (template?.startsWith("sports")) return "Sports";
  if (template?.startsWith("policyRate")) return "Economics";
  if (template?.startsWith("companyIpo")) return "Business";
  const descriptor = parseDescriptor(item.description);
  if (["binaryPrice", "priceTouch"].includes(template ?? "") && descriptor.perp && !descriptor.perp.includes(":")) return "Crypto";
  if (item.name === "Recurring" && descriptor.class === "priceBinary" && descriptor.underlying) {
    return descriptor.underlying.includes(":") ? "Other" : "Crypto";
  }
  return "Other";
}

export function isProtocolNativeOutcome(item: Pick<OutcomeMetaItem, "name" | "venue">) {
  return !item.venue && item.name === "Recurring";
}

function canonicalName(item: OutcomeMetaItem, question?: OutcomeQuestion) {
  const own = parseDescriptor(item.description);
  const parent = parseDescriptor(question?.description);
  const date = (value?: string) => formatDate(value);
  switch (item.name) {
    case "template:priceTouch": {
      const target = formatTarget(own.target), deadline = date(own.time);
      return own.perp && target && deadline ? `Will ${own.perp} touch ${target} by ${deadline}?` : null;
    }
    case "template:binaryPrice": {
      const target = formatTarget(own.threshold), deadline = date(own.time);
      return own.perp && target && deadline ? `Will ${own.perp} be above ${target} on ${deadline}?` : null;
    }
    case "template:companyIpoConfirmed": {
      const deadline = date(own.dateTime);
      return own.company && deadline ? `Will ${own.company} confirm an IPO by ${deadline}?` : null;
    }
    case "template:companyIpoFirstDayMarketCap": {
      const threshold = Number(own.marketCapThresholdB);
      return own.company && Number.isFinite(threshold)
        ? `Will ${own.company}'s first-day market cap be above $${threshold.toLocaleString("en-US")}B?`
        : null;
    }
    case "template:policyRateDecrease":
    case "template:policyRateIncrease":
    case "template:policyRateNoChange": {
      if (!parent.institution || !parent.decisionLabel) return null;
      const action = item.name.endsWith("Decrease") ? "decrease rates"
        : item.name.endsWith("Increase") ? "increase rates" : "leave rates unchanged";
      return `Will ${parent.institution} ${action} at its ${parent.decisionLabel} decision?`;
    }
    case "template:sportsTournamentParticipant":
      return own.participant && parent.competition
        ? `Will ${own.participant} win ${parent.competition}${parent.season ? ` (${parent.season})` : ""}?`
        : null;
    case "template:sportsContestWinner": {
      const scheduled = date(own.scheduledStart);
      return own.participantA && own.participantB && scheduled
        ? `Will ${own.participantA} beat ${own.participantB} on ${scheduled}?`
        : null;
    }
    case "template:sportsContestParticipant2": {
      const scheduled = date(parent.scheduledStart);
      if (!own.participant || !parent.participantA || !parent.participantB || !parent.competition || !scheduled) return null;
      const opponent = own.participant === parent.participantA ? parent.participantB
        : own.participant === parent.participantB ? parent.participantA : null;
      return opponent ? `Will ${own.participant} beat ${opponent} in ${parent.competition} on ${scheduled}?` : null;
    }
    case "template:sportsContestDraw2": {
      const scheduled = date(parent.scheduledStart);
      return parent.participantA && parent.participantB && parent.competition && scheduled
        ? `Will ${parent.participantA} vs ${parent.participantB} end in a draw in ${parent.competition} on ${scheduled}?`
        : null;
    }
    case "template:sportsOverUnderMarket":
    case "template:sportsTotal":
      return own.participantA && own.participantB && own.line && own.measure
        ? `Will ${own.participantA} vs ${own.participantB} go over ${own.line} total ${own.measure.toLowerCase()}?`
        : null;
    case "template:sportsSpread": {
      if (!own.participantA || !own.participantB || !own.spread) return null;
      const unit = own.measure?.toLowerCase().replace(/s$/, "") || "point";
      return `Will ${own.participantA} cover a ${own.spread}-${unit} spread vs ${own.participantB}?`;
    }
    case "Recurring": {
      const target = formatTarget(own.targetPrice), deadline = date(own.expiry);
      return own.class === "priceBinary" && own.underlying && target && deadline
        ? `Will ${own.underlying} be above ${target} on ${deadline}?`
        : null;
    }
    default:
      return item.name && !item.name.startsWith("template:") && !item.name.startsWith("Recurring")
        && item.name.length <= 500 && !item.name.includes("|") ? item.name : null;
  }
}

export function normalizeMarketName(item: OutcomeMetaItem, question?: OutcomeQuestion) {
  return canonicalName(item, question);
}

function closesAt(item: OutcomeMetaItem, question?: OutcomeQuestion) {
  const own = parseDescriptor(item.description);
  const parent = parseDescriptor(question?.description);
  const value = own.resolutionDeadline ?? parent.resolutionDeadline ?? own.decisionDeadline
    ?? parent.decisionDeadline ?? own.dateTime ?? own.time ?? own.expiry;
  return codeTimestamp(value)?.toISOString() ?? null;
}

function contestKey(descriptor: Record<string, string>) {
  if (!descriptor.participantA || !descriptor.participantB || !descriptor.scheduledStart) return null;
  return [[descriptor.participantA, descriptor.participantB].map((value) => value.toLowerCase()).sort().join("|"), descriptor.scheduledStart].join("|");
}

function contestCompetitions(items: OutcomeMetaItem[]) {
  const result = new Map<string, string | null>();
  for (const item of items) {
    let descriptor: Record<string, string>;
    try { descriptor = parseDescriptor(item.description); }
    catch { continue; }
    const key = contestKey(descriptor);
    if (!key || !descriptor.competition) continue;
    const current = result.get(key);
    result.set(key, current === undefined || current === descriptor.competition ? descriptor.competition : null);
  }
  return result;
}

function marketSearchTerms(item: OutcomeMetaItem, question: OutcomeQuestion | undefined, competitions: Map<string, string | null>) {
  const own = parseDescriptor(item.description);
  const parent = parseDescriptor(question?.description);
  const inherited = contestKey(own) ? competitions.get(contestKey(own)!) : undefined;
  return [...new Set([own.competition, own.league, parent.competition, parent.league, inherited, own.sport, parent.sport]
    .filter((value): value is string => Boolean(value)))];
}

function identityKey(id: string, item: OutcomeMetaItem, question: OutcomeQuestion | undefined, sides: string[]) {
  const semanticKeys = new Set([
    "class", "company", "competition", "dateTime", "decisionDeadline", "decisionLabel",
    "expiry", "institution", "league", "line", "marketCapThresholdB", "measure", "participant",
    "participantA", "participantB", "perp", "resolutionDeadline", "scheduledStart", "season",
    "sport", "spread", "target", "targetPrice", "threshold", "time", "underlying",
  ]);
  const semanticDescriptor = (value?: string) => Object.fromEntries(
    Object.entries(parseDescriptor(value))
      .filter(([key]) => semanticKeys.has(key))
      .sort(([left], [right]) => left.localeCompare(right)),
  );
  const canonical = JSON.stringify({
    outcome: id,
    name: item.name ?? "",
    descriptor: semanticDescriptor(item.description),
    venue: item.venue ?? "",
    quoteToken: item.quoteToken ?? "",
    sides,
    question: question ? {
      question: outcomeId(question.question) ?? "",
      name: question.name ?? "",
      descriptor: semanticDescriptor(question.description),
    } : null,
  });
  return `hip4:${id}:${createHash("sha256").update(canonical).digest("hex")}`;
}

function sideCoin(id: string, side: number) {
  return `#${Number(id) * 10 + side}`;
}

export function assembleCanonicalMarkets(metadata: OutcomeMetadata): Market[] {
  if (!Array.isArray(metadata.outcomes) || !Array.isArray(metadata.questions)) {
    throw new MarketMetadataIntegrityError("Outcome metadata arrays are missing");
  }
  const outcomeById = new Map<string, OutcomeMetaItem>();
  for (const item of metadata.outcomes) {
    const id = outcomeId(item.outcome);
    if (!id || outcomeById.has(id)) throw new MarketMetadataIntegrityError("Duplicate or malformed outcome identifier");
    outcomeById.set(id, item);
  }

  const questionByOutcome = new Map<string, OutcomeQuestion>();
  const excluded = new Set<string>();
  const questionIds = new Set<string>();
  for (const question of metadata.questions) {
    const id = outcomeId(question.question);
    if (!id || questionIds.has(id)) throw new MarketMetadataIntegrityError("Duplicate or malformed question identifier");
    questionIds.add(id);
    const fallback = outcomeId(question.fallbackOutcome);
    if (!fallback || !outcomeById.has(fallback)) throw new MarketMetadataIntegrityError("Question fallback mapping is unresolved");
    excluded.add(fallback);
    const named = question.namedOutcomes ?? [];
    if (!Array.isArray(named) || named.length === 0) throw new MarketMetadataIntegrityError("Question named outcomes are missing");
    for (const value of named) {
      const child = outcomeId(value);
      if (!child || !outcomeById.has(child) || child === fallback || questionByOutcome.has(child)) {
        throw new MarketMetadataIntegrityError("Question outcome mapping is conflicting or unresolved");
      }
      questionByOutcome.set(child, question);
    }
    for (const value of question.settledNamedOutcomes ?? []) {
      const settled = outcomeId(value);
      if (!settled || !named.some((child) => outcomeId(child) === settled)) {
        throw new MarketMetadataIntegrityError("Settled outcome mapping is malformed");
      }
      excluded.add(settled);
    }
  }

  const result: Market[] = [];
  const competitions = contestCompetitions(metadata.outcomes);
  const coinOwners = new Map<string, string>();
  const identities = new Set<string>();
  for (const [id, item] of outcomeById) {
    if (excluded.has(id) || item.name === "Recurring Named Outcome" || item.name?.includes("Fallback")) continue;
    let own: Record<string, string>;
    const question = questionByOutcome.get(id);
    try {
      own = parseDescriptor(item.description);
      parseDescriptor(question?.description);
    }
    catch { continue; }
    const sides = resolveSides(item, own);
    const name = canonicalName(item, question);
    const expiration = closesAt(item, question);
    if (!sides || !name || !expiration || item.quoteToken !== "USDC") continue;
    const yesCoin = sideCoin(id, sides.yesIndex);
    const noCoin = sideCoin(id, sides.noIndex);
    const identity = identityKey(id, item, question, sides.sideNames);
    if (identities.has(identity) || coinOwners.has(yesCoin) || coinOwners.has(noCoin)) {
      throw new MarketMetadataIntegrityError("Outcome identity or side coin collision");
    }
    identities.add(identity);
    coinOwners.set(yesCoin, identity);
    coinOwners.set(noCoin, identity);
    result.push({
      id,
      identityKey: identity,
      name,
      searchTerms: marketSearchTerms(item, question, competitions),
      description: item.description,
      category: classifyMarketCategory(item),
      venue: item.venue,
      protocolNative: isProtocolNativeOutcome(item),
      yesCoin,
      noCoin,
      yesPrice: null,
      noPrice: null,
      closesAt: expiration,
    });
  }

  const names = new Map<string, string>();
  const ambiguousIdentities = new Set<string>();
  for (const market of result) {
    const normalized = market.name.trim().toLocaleLowerCase("en-US");
    const existing = names.get(normalized);
    if (existing && existing !== market.identityKey) {
      ambiguousIdentities.add(existing);
      ambiguousIdentities.add(market.identityKey!);
    }
    names.set(normalized, market.identityKey!);
  }
  return result
    .filter((market) => !ambiguousIdentities.has(market.identityKey!))
    .sort((a, b) => Number(a.id) - Number(b.id));
}
