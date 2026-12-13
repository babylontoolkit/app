import { format, isAfter, isThisWeek, isThisYear, isToday, isYesterday, subDays } from 'date-fns';

/** Everything the bins need to know about a row. */
interface Dated {
  /** ISO date. */
  updatedAt: string;
}

interface Bin<Item> {
  category: string;
  items: Item[];
}

const RECENT_DAYS = 30;

/** Group a newest-first list under "Today", "Yesterday" and so on, keeping its order. */
export function binDates<Item extends Dated>(items: readonly Item[]): Bin<Item>[] {
  const bins = new Map<string, Item[]>();

  for (const item of items) {
    const category = dateCategory(new Date(item.updatedAt));
    const bin = bins.get(category);

    if (bin) {
      bin.push(item);
    } else {
      bins.set(category, [item]);
    }
  }

  return [...bins].map(([category, binItems]) => ({ category, items: binItems }));
}

function dateCategory(date: Date): string {
  // A hand-edited chat file may hold anything, and `format` throws on a date that is none.
  if (Number.isNaN(date.getTime())) {
    return 'Date unknown';
  }

  if (isToday(date)) {
    return 'Today';
  }

  if (isYesterday(date)) {
    return 'Yesterday';
  }

  if (isThisWeek(date)) {
    // e.g., "Mon" instead of "Monday"
    return format(date, 'EEE');
  }

  if (isAfter(date, subDays(new Date(), RECENT_DAYS))) {
    return `Past ${RECENT_DAYS} Days`;
  }

  // e.g., "Jan", and "Jan 2023" for another year
  return format(date, isThisYear(date) ? 'LLL' : 'LLL yyyy');
}
