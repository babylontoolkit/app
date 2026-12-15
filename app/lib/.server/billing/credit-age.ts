/**
 * How long a credit lasts (SPEC §4.6).
 *
 * The ages are settings, so an owner can change them, or turn expiry off with `0`, without code. The same
 * rule runs in Postgres (`credit_lifetime_days`, migration 0036); both must give the same answer.
 *
 * A paid credit depends on the buyer's billing country, because some countries do not allow it to expire.
 * When the country is unknown it never expires: keeping a promise too long is the safe mistake.
 */
import { env } from '~/lib/.server/env';

/** Where a batch of credits came from. It decides how long they last. */
export type CreditSource = 'plan' | 'pack' | 'grant' | 'staff' | 'refund' | 'late_refund' | 'opening';

/** The ages this server runs with. */
export interface CreditAgeSettings {
  /** Days a plan, starter or staff credit lasts. 0 means never. */
  planDays: number;

  /** Days an extra pack credit lasts. 0 means never. */
  packDays: number;

  /** The longest life of a paid credit by two-letter country code. 0 means it never expires there. */
  countryLimits: Readonly<Record<string, number>>;

  /** How many days before expiry the user is warned. 0 turns warnings off. */
  warningDays: number;
}

/** A setting the server refuses to start with. The message names the setting and what it accepts. */
export class InvalidCreditAgeError extends Error {
  constructor(setting: string, value: string, accepted: string) {
    super(`${setting} is "${value}". ${accepted}`);
    this.name = 'InvalidCreditAgeError';
  }
}

/** Days that returned credits last when the batch they came from has already expired. */
export const LATE_REFUND_DAYS = 7;

/** Credits that end within this many days after the first share one warning. The SQL uses the same 7 days. */
export const WARNING_GROUP_DAYS = 7;

const DEFAULT_PLAN_DAYS = 90;
const DEFAULT_PACK_DAYS = 365;
const DEFAULT_WARNING_DAYS = 14;
const DEFAULT_COUNTRY_LIMITS = 'CA:0,TW:0,JP:180';

/** The value of `CREDIT_AGE_COUNTRY_LIMITS` that means "no country has a rule of its own". */
const NO_COUNTRY_LIMITS = 'none';

const WHOLE_DAYS = /^\d{1,5}$/;
const COUNTRY_LIMIT = /^([A-Z]{2}):(\d{1,5})$/;
const COUNTRY_CODE = /^[A-Z]{2}$/;

/** A country as two capital letters, or `null` for anything else. The only place a country is cleaned up. */
export function normalizeBillingCountry(country: string | null | undefined): string | null {
  const code = country?.trim().toUpperCase() ?? '';

  return COUNTRY_CODE.test(code) ? code : null;
}

function readDays(context: unknown, setting: string, defaultDays: number, meaningOfZero: string): number {
  const value = env(context, setting);

  if (value === undefined) {
    return defaultDays;
  }

  if (!WHOLE_DAYS.test(value)) {
    throw new InvalidCreditAgeError(setting, value, `Use a whole number of days, or 0 for ${meaningOfZero}.`);
  }

  return Number(value);
}

function readCountryLimits(context: unknown): Record<string, number> {
  const setting = 'CREDIT_AGE_COUNTRY_LIMITS';
  const value = env(context, setting) ?? DEFAULT_COUNTRY_LIMITS;
  const limits: Record<string, number> = {};

  if (value.trim() === NO_COUNTRY_LIMITS) {
    return limits;
  }

  for (const part of value.split(',')) {
    const [, country, days] = COUNTRY_LIMIT.exec(part.trim()) ?? [];

    if (!country || country in limits) {
      throw new InvalidCreditAgeError(setting, value, `Write it like ${DEFAULT_COUNTRY_LIMITS}, or none.`);
    }

    limits[country] = Number(days);
  }

  return limits;
}

/**
 * The ages from the server's settings. An unset or empty setting has its default.
 *
 * @throws InvalidCreditAgeError when a setting cannot be read as it was meant.
 */
export function readCreditAgeSettings(context?: unknown): CreditAgeSettings {
  const neverExpires = 'credits that never expire';

  return {
    planDays: readDays(context, 'MAX_CREDIT_AGE_DAYS', DEFAULT_PLAN_DAYS, neverExpires),
    packDays: readDays(context, 'MAX_PACK_CREDIT_AGE_DAYS', DEFAULT_PACK_DAYS, neverExpires),
    countryLimits: readCountryLimits(context),
    warningDays: readDays(context, 'CREDIT_EXPIRY_WARNING_DAYS', DEFAULT_WARNING_DAYS, 'no warnings'),
  };
}

/** An age setting as a lifetime: 0 means the credit never expires. */
function daysOrNever(days: number): number | null {
  return days === 0 ? null : days;
}

/** Days a credit lasts, or `null` when it never expires. */
export function creditLifetimeDays(
  source: CreditSource,
  country: string | null,
  settings: Pick<CreditAgeSettings, 'planDays' | 'packDays' | 'countryLimits'>,
): number | null {
  if (source === 'opening') {
    return null;
  }

  const baseDays = source === 'pack' ? settings.packDays : settings.planDays;

  if (source === 'late_refund') {
    return baseDays === 0 ? null : LATE_REFUND_DAYS;
  }

  if (source !== 'plan' && source !== 'pack') {
    return daysOrNever(baseDays);
  }

  const billingCountry = normalizeBillingCountry(country);

  if (!billingCountry) {
    return null;
  }

  const countryLimit = settings.countryLimits[billingCountry];

  if (countryLimit === undefined) {
    return daysOrNever(baseDays);
  }

  if (countryLimit === 0) {
    return null;
  }

  return baseDays === 0 ? countryLimit : Math.min(baseDays, countryLimit);
}

/** The expiry rules as sentences a buyer can read. */
export interface CreditRules {
  plan: string;
  pack: string;

  /** The country exceptions as one sentence, or `null` when they change nothing. */
  countries: string | null;
}

function describeDays(days: number): string {
  return days === 1 ? '1 day' : `${days} days`;
}

/** Whether a country's limit gives a buyer there something different from everyone else. */
function changesAnything(limit: number, settings: CreditAgeSettings): boolean {
  const { planDays, packDays } = settings;

  if (limit === 0) {
    return planDays !== 0 || packDays !== 0;
  }

  return planDays === 0 || packDays === 0 || limit < Math.max(planDays, packDays);
}

/** `Canada, Taiwan or Japan`, from country codes. */
function listCountryNames(countries: string[]): string {
  const regionNames = new Intl.DisplayNames('en', { type: 'region' });
  const names = countries.map((country) => regionNames.of(country) ?? country);

  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

function describeCountryLimits(settings: CreditAgeSettings): string | null {
  const countriesByLimit = new Map<number, string[]>();

  for (const [country, limit] of Object.entries(settings.countryLimits)) {
    if (changesAnything(limit, settings)) {
      countriesByLimit.set(limit, [...(countriesByLimit.get(limit) ?? []), country]);
    }
  }

  // Ascending, so the countries where credits never expire (0) come first.
  const groups = [...countriesByLimit].sort(([firstLimit], [secondLimit]) => firstLimit - secondLimit);

  const sentences = groups.map(([limit, countries], index) => {
    const names = listCountryNames(countries);
    const opening =
      index === 0 ? `If your billing country is ${names}, credits you pay for` : `If it is ${names}, they`;

    return limit === 0 ? `${opening} do not expire.` : `${opening} last at most ${describeDays(limit)}.`;
  });

  return sentences.length === 0 ? null : sentences.join(' ');
}

/** The expiry rules in words, for the page, the checkout and the Terms. */
export function describeCreditRules(settings: CreditAgeSettings): CreditRules {
  const { planDays, packDays } = settings;

  return {
    plan:
      planDays === 0
        ? 'Plan credits do not expire.'
        : `Plan credits last ${describeDays(planDays)} after they are added.`,
    pack:
      packDays === 0
        ? 'Extra credits do not expire.'
        : `Extra credits last ${describeDays(packDays)} after you buy them.`,
    countries: describeCountryLimits(settings),
  };
}
