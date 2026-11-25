export type MarketSearchRecord = {
  id: string;
  name: string;
  searchTerms?: string[];
  description?: string;
  category?: string;
  venue?: string;
};

function normalizeSearchValue(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

function searchableTokens(value: string) {
  return (value.match(/[\p{L}\p{N}]+/gu) ?? [])
    .map((raw) => ({ raw, normalized: normalizeSearchValue(raw) }));
}

function matchesText(value: string | undefined, query: string) {
  if (!value) return false;
  const normalizedValue = normalizeSearchValue(value);
  const tokens = searchableTokens(value);

  if (/^\d+$/.test(query)) return normalizedValue.includes(query);
  if (tokens.some((token) => token.normalized === query)) return true;

  const prefixMatch = tokens.some((token) => {
    if (!token.normalized.startsWith(query)) return false;
    const tickerLike = /^[A-Z0-9]+$/.test(token.raw) && /[A-Z]/.test(token.raw);
    return !(query.length <= 4 && tickerLike);
  });
  if (prefixMatch) return true;

  return query.length > 4 && normalizedValue.includes(query);
}

function matchesAuthoritativeTerm(record: MarketSearchRecord, query: string) {
  return (record.searchTerms ?? []).some((term) => matchesText(term, query));
}

function matchesGeneralField(record: MarketSearchRecord, query: string) {
  return record.id === query ||
    matchesText(record.id, query) ||
    matchesText(record.name, query) ||
    matchesText(record.description, query) ||
    matchesText(record.category, query) ||
    matchesText(record.venue, query);
}

export function normalizeMarketSearchQuery(query: string) {
  return normalizeSearchValue(query).trim();
}

export function filterMarketSearch<T>(
  values: T[],
  query: string,
  recordFor: (value: T) => MarketSearchRecord,
) {
  const normalizedQuery = normalizeMarketSearchQuery(query);
  if (!normalizedQuery) return values;

  const authoritativeMatches = values.filter((value) =>
    matchesAuthoritativeTerm(recordFor(value), normalizedQuery));
  if (authoritativeMatches.length > 0) return authoritativeMatches;

  return values.filter((value) => matchesGeneralField(recordFor(value), normalizedQuery));
}
