const SAFE_MESSAGE = /^[a-z0-9 _.-]{1,160}$/i;
const SAFE_CODE = /^[a-z0-9_.-]{1,40}$/i;

export function privacySafeError(error: unknown) {
  const candidate = error as { name?: unknown; code?: unknown; status?: unknown; message?: unknown } | null;
  const code = candidate && SAFE_CODE.test(String(candidate.code ?? ""))
    ? String(candidate.code)
    : candidate && Number.isFinite(Number(candidate.status))
      ? String(candidate.status)
      : error instanceof Error && SAFE_CODE.test(error.name)
        ? error.name
        : "Error";
  const rawMessage = error instanceof Error ? error.message : candidate?.message;
  const message = SAFE_MESSAGE.test(String(rawMessage ?? "")) ? String(rawMessage) : "redacted_error";
  return { code, message };
}
