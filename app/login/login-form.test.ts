import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  state: {} as { error?: string; message?: string },
  pending: false,
  action: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useActionState: () => [mocks.state, mocks.action, mocks.pending],
  };
});

vi.mock("./actions", () => ({ sendMagicLink: vi.fn() }));

import { LoginForm } from "./login-form";

describe("LoginForm states", () => {
  beforeEach(() => {
    mocks.state = {};
    mocks.pending = false;
  });

  it("renders the real magic-link form with an accessible email field", () => {
    const html = renderToStaticMarkup(createElement(LoginForm, { next: "/alerts", preview: false }));
    expect(html).toContain('type="hidden" name="next" value="/alerts"');
    expect(html).toContain('autoComplete="email"');
    expect(html).toContain("Send magic link");
    expect(html).not.toContain("Open preview");
  });

  it("associates an authentication error with the email field", () => {
    mocks.state = { error: "Enter a valid email address." };
    const html = renderToStaticMarkup(createElement(LoginForm, { next: "/markets", preview: false }));
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="login-error"');
    expect(html).toContain('id="login-error" role="alert"');
  });

  it("announces success and exposes the isolated preview route only in preview mode", () => {
    mocks.state = { message: "Magic link sent. Check your inbox." };
    const html = renderToStaticMarkup(createElement(LoginForm, { next: "/markets", preview: true }));
    expect(html).toContain('id="login-message" role="status"');
    expect(html).toContain('href="/markets"');
    expect(html).toContain("Open preview");
  });

  it("disables submission and reports busy state while a link is being sent", () => {
    mocks.pending = true;
    const html = renderToStaticMarkup(createElement(LoginForm, { next: "/markets", preview: false }));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("disabled");
    expect(html).toContain("Sending secure link…");
  });
});
