/** Undefined disables filtering. A malformed list must never silently allow all traffic. */
export function parseAllowedCountries(raw?: string): ReadonlySet<string> | undefined {
  if (!raw?.trim()) return undefined;
  const countries = new Set(raw.trim().toUpperCase().split(/[,\s]+/));
  for (const country of countries) {
    if (!/^[A-Z]{2}$/.test(country) || country === 'XX' || country === 'ZZ') {
      throw new Error('Invalid TOKENFLY_RELAY_ALLOWED_COUNTRIES. Use two-letter country codes such as CN,US.');
    }
  }
  return countries;
}

export function countryAllowed(allowed: ReadonlySet<string>, country?: string | null): boolean {
  return !!country && allowed.has(country.toUpperCase());
}
