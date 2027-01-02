export const pageEvents = [
  "landing_viewed", "markets_viewed", "movers_viewed", "market_detail_viewed", "account_page_viewed",
] as const;
export const sources = ["x", "telegram", "direct_or_unattributed", "other_referral"] as const;
export const media = ["social", "organic", "referral", "email"] as const;
export const campaigns = ["launch", "market_share", "movers_share"] as const;
export const shareMethods = ["copy_image", "download_png", "native_file", "copy_link", "x", "telegram", "copy_post"] as const;
export type ShareMethod = typeof shareMethods[number];

function knownSource(value: string | null) {
  if (value === "x" || value === "twitter") return "x";
  if (value === "telegram") return "telegram";
}

export function classifyAcquisition(href: string, referrer: string) {
  const url = new URL(href);
  let source: typeof sources[number] = "direct_or_unattributed";
  try {
    const ref = new URL(referrer);
    if ((ref.protocol === "https:" || ref.protocol === "http:") && ref.origin !== url.origin) {
      const host = ref.hostname.replace(/^(www|mobile)\./, "");
      if (["x.com", "twitter.com", "t.co"].includes(host)) source = "x";
      else if (["t.me", "telegram.me", "telegram.org", "web.telegram.org"].includes(host)) source = "telegram";
      else source = "other_referral";
    }
  } catch {
    // Referrer suppression and direct navigation are indistinguishable.
  }
  const taggedSource = knownSource(url.searchParams.get("utm_source")?.toLowerCase() ?? null);
  const medium = url.searchParams.get("utm_medium")?.toLowerCase();
  const campaign = url.searchParams.get("utm_campaign")?.toLowerCase();
  return {
    source: taggedSource ?? source,
    medium: media.find((value) => value === medium),
    campaign: campaigns.find((value) => value === campaign),
  };
}
