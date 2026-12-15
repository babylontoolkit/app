const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Whether a value is a UUID. Check an id from outside before it reaches a `uuid` column: Postgres answers
 * anything else with an error instead of "not found".
 */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}
