/** Redact capability tokens embedded in URL paths before logging. */
export function redactUrl(value: string): string {
  return String(value).replace(
    /\/(s|api\/public\/shares|api\/invitations|api\/user-exports)\/[^/?#\s]+/gi,
    (_match, prefix: string) => `/${prefix}/<redacted>`,
  );
}
