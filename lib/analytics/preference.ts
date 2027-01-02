export const analyticsPreferenceCookie = "__Host-oddsup-analytics-choice";

export function analyticsBrowserAllowed(cookieHeader: string) {
  return cookieHeader.split(";").some((cookie) => cookie.trim() === `${analyticsPreferenceCookie}=allow`);
}
