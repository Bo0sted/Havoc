// What ?database shows and what it lets an admin change. Every table with
// a `server` column can be read, one server at a time, except HIDDEN ones.
// Only the columns in EDITABLE can be changed, each by its rule, which is
// stricter than SQLite (it would take text in a number column): a rule
// parses exactly what it describes and nothing else. Keys (and `server`)
// are never editable, rows are never added or removed, and anything not
// listed here is read-only, including tables added later.
import { formatMoney, itemById } from './items.js';
import { toolById } from './tools.js';
import { charmById } from './charms.js';
import { trophyById } from './trophies.js';
import { JOBS, NAME_MAX, nameProblem } from './crew.js';

// Kept out of sight: secrets (the server's encryption keys and the keys it
// trusts), what people typed (the command log, reminders' text: ?logs is
// the place for the log), and live bookkeeping that's meaningless out of
// context (embeds).
export const HIDDEN = new Set(['encryption_keys', 'key_pins', 'key_log', 'command_log', 'reminders', 'embeds']);

// The most money any value can be set to: $10 trillion, in cents.
const MAX_CENTS = 1_000_000_000_000_000;
const number = (n) => n.toLocaleString('en-US');

// A whole number from min to max, typed as plain digits.
const whole = (min, max) => ({
  describe: `a whole number from ${number(min)} to ${number(max)}`,
  max: String(max).length + (min < 0 ? 1 : 0),
  input: (value) => String(value),
  parse(text) {
    if (!/^-?\d+$/.test(text)) return { error: 'Type a whole number: digits only, no commas, spaces or decimals.' };
    const n = Number(text);
    if (!Number.isSafeInteger(n) || n < min || n > max) return { error: `It has to be from ${number(min)} to ${number(max)}.` };
    return { value: n };
  },
});

// Money: stored in cents, typed in dollars ("1234.56", "$1,234.56" or "12"),
// never negative.
const money = (max = MAX_CENTS) => ({
  describe: `dollars from $0 to ${formatMoney(max)}, like 1234.56`,
  max: 30,
  input: (cents) => (cents / 100).toFixed(2),
  parse(text) {
    const m = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(text);
    if (!m) return { error: 'Type dollars, like 1234.56 or $1,234.56 (no minus sign, at most 2 decimals).' };
    const dollars = Number(m[1].replace(/,/g, ''));
    const cents = dollars * 100 + Number((m[2] ?? '').padEnd(2, '0'));
    if (!Number.isSafeInteger(cents) || cents > max) return { error: `It has to be from $0 to ${formatMoney(max)}.` };
    return { value: cents };
  },
});

// One of a fixed list, in any case.
const oneOf = (options) => ({
  describe: `one of: ${options.join(', ')}`,
  max: Math.max(...options.map((o) => o.length)),
  input: (value) => String(value),
  parse(text) {
    const option = options.find((o) => o.toLowerCase() === text.toLowerCase());
    return option ? { value: option } : { error: `It has to be one of: ${options.join(', ')}.` };
  },
});

// A crewmate's name, as ?crew hire and rename take it, unique in its
// owner's crew (`unique`: the columns a duplicate would share).
const crewName = {
  describe: `one word up to ${NAME_MAX} characters: letters, digits and ' . -`,
  max: NAME_MAX,
  unique: ['server', 'user_id'],
  input: (value) => String(value),
  parse(text) {
    const problem = nameProblem(text);
    return problem ? { error: problem } : { value: text };
  },
};

const count = whole(0, 1_000_000_000);
const streak = whole(0, 1_000_000);

// table → column → rule.
export const EDITABLE = {
  wallets: { cents: money() },
  items: { qty: count },
  safe_items: { qty: count },
  ammo: { rounds: count },
  tools: { uses: count },
  trophies: { qty: count },
  pocket: { charges: whole(0, 1_000) },
  energy: { points: whole(0, 100_000) },
  dailies: { streak },
  lottery_streaks: { streak },
  wheel_spins: { free_used: streak, paid: streak },
  earnings: { earned: money(), lost: money() },
  hunt_preferences: { mode: oneOf(['small', 'big']) },
  crew: { name: crewName, job: oneOf(Object.keys(JOBS)), owed: money(), energy: streak, trips: streak },
};

// The rule for changing table.column, or null when it's read-only.
export const ruleFor = (table, column) => (Object.hasOwn(EDITABLE, table) && Object.hasOwn(EDITABLE[table], column) ? EDITABLE[table][column] : null);

// How rows are listed, where a table's own key order isn't the most useful.
// History reads newest first.
export const ORDER = { crew: ['user_id', 'id'], pocket: ['user_id', 'id'], transactions: ['-id'], database_edits: ['-id'] };

// How a few kinds of column read, by name: money, times (ms) and people.
const CENTS = new Set(['cents', 'owed', 'wages', 'caught', 'earned', 'lost', 'wagered', 'won', 'biggest_win', 'balance']);
const TIMES = new Set(['at', 'since', 'until', 'last', 'hurt_until', 'hired_at', 'created', 'active', 'surge_until']);
export const PEOPLE = new Set(['user_id', 'to_user', 'by_user']);
const NAMED = { item: (id) => itemById.get(id)?.name, charm: (id) => charmById.get(id)?.name, trophy: (id) => trophyById.get(id)?.name };

// A value for reading: in code (safe for any text), with what it means
// after it where that helps. `nameOf(id)` names a person.
export function shown(column, value, nameOf, table) {
  if (value === null) return '`NULL`';
  const raw = `\`${String(value).replace(/`/g, "'").replace(/\s+/g, ' ').slice(0, 200) || ' '}\``;
  if (typeof value === 'number' && CENTS.has(column)) return `${formatMoney(value)} (${raw} cents)`;
  if (typeof value === 'number' && TIMES.has(column) && value > 0) return `<t:${Math.floor(value / 1000)}:f> (${raw})`;
  if (typeof value === 'number' && PEOPLE.has(column)) return `${nameOf(value)} (${raw})`;
  const named = table === 'tools' && column === 'item' ? toolById.get(value)?.name : NAMED[column]?.(value);
  return named ? `${named} (${raw})` : raw;
}

// A short plain-text version for a dropdown's labels (no markdown there).
export function plain(column, value, nameOf) {
  if (value === null) return 'NULL';
  if (typeof value === 'number' && CENTS.has(column)) return formatMoney(value);
  if (typeof value === 'number' && PEOPLE.has(column)) return nameOf(value);
  return String(value).replace(/\s+/g, ' ');
}
