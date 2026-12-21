/**
 * Option coercion for the public API. Values may arrive as strings (WordPress localized
 * scripts, HTML attributes, query strings), so every numeric option goes through Number(),
 * is clamped to a sane range, and a value that is not a number throws a clear error.
 */
export function num(name: string, value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(n)) {
    throw new TypeError(`face-kit: option "${name}" must be a number, got ${JSON.stringify(value)}`);
  }
  return Math.min(max, Math.max(min, n));
}

/** Booleans that may arrive as strings: "false", "0", "no", "off" and "" are false. */
export function bool(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") return !["false", "0", "no", "off", ""].includes(value.trim().toLowerCase());
  return Boolean(value);
}

/** One of a fixed set of strings. */
export function oneOf<T extends string>(name: string, value: unknown, allowed: readonly T[], fallback: T): T {
  if (value === undefined || value === null || value === "") return fallback;
  const v = String(value).trim() as T;
  if (!allowed.includes(v)) throw new TypeError(`face-kit: option "${name}" must be one of ${allowed.join(", ")}, got ${JSON.stringify(value)}`);
  return v;
}
