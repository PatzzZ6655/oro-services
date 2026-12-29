/** Origin for CLI calls to same-origin owner routes. Derived only from the validated base URL. */
export function cliRequestOrigin(baseUrl: string): string {
  return new URL(baseUrl).origin;
}
