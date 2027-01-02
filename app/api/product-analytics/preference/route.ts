import { NextResponse, type NextRequest } from "next/server";
import { analyticsPreferenceCookie } from "@/lib/analytics/preference";
import {
  analyticsCookieOptions, analyticsEnabled, databaseCollectionEnabled,
  legacyVisitorCookie, newVisitor, readVisitor, visitorCookie,
} from "@/lib/analytics/server";

const noStore = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const choice = request.nextUrl.searchParams.get("choice");
  if (request.headers.get("origin") !== origin || request.headers.get("sec-fetch-site") !== "same-origin"
    || (choice !== "allow" && choice !== "off")) {
    return new NextResponse(null, { status: 400, headers: noStore });
  }
  const response = new NextResponse(null, { status: 204, headers: noStore });
  if (choice === "off") {
    for (const name of [visitorCookie, legacyVisitorCookie, analyticsPreferenceCookie]) {
      response.cookies.set(name, "", { ...analyticsCookieOptions, httpOnly: name !== analyticsPreferenceCookie, maxAge: 0 });
    }
    return response;
  }
  try {
    if (analyticsEnabled(origin) && await databaseCollectionEnabled()) {
      if (readVisitor(request.cookies.get(visitorCookie)?.value)
        && request.cookies.get(analyticsPreferenceCookie)?.value === "allow") return response;
      const { cookie, preference } = newVisitor();
      response.cookies.set(cookie);
      response.cookies.set(preference);
      return response;
    }
  } catch {
    // A failed status check must never issue an analytics cookie.
  }
  return new NextResponse(null, { status: 503, headers: noStore });
}
