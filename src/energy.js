// Energy for physical actions (?fish costs 1, ?mine 2, ?hunt 2 or 3): a bar of `max`
// points that refills by one every `every` ms. Stored as the points someone
// had at `since`; what they have now is worked out from the time passed, so
// nothing has to tick. Admins are limited too.
export const DEFAULTS = { max: 60, every: 60_000 };

// Recovery items, sold in ?shop and used up on the spot, one per
// BOOST_COOLDOWN. At ~$215-225 an energy they cost about what fishing
// catches with it (~$216) and less than the other jobs (~$247-356, more with
// crew), so they pay for hunters and crews; the cooldown keeps that small.
// Check these again if catch odds or item prices change. Ids are stored
// (as the time of the last one), so never rename one.
export const BOOST_COOLDOWN = 3_600_000;
// The same in words, for AI mode's advice (src/ai.js); check it along with
// the numbers above.
export const BOOST_WORTH = "Per energy point they cost about what fishing earns with it and less than mining, hunting or a crew earn, so they only pay off when you're out of energy and want to keep mining, hunting or running a crew. For fishing alone they about break even.";
export const BOOSTS = [
  { id: 'sports_massage', name: 'Sports Massage', price: 450_000, energy: 20 },
  { id: 'cryotherapy', name: 'Cryotherapy Session', price: 870_000, energy: 40 },
  { id: 'iv_drip', name: 'IV Drip Therapy', price: 1_290_000, energy: Infinity }, // a full bar
];

export const settingsFor = (db, server) => db.energySettings(server) ?? DEFAULTS;

// ?wheel's Energy Surge: the bar's max doubles for this long.
export const SURGE = 12 * 3_600_000;

// Someone's bar right now: points, max (doubled during a surge), base (the
// max without one), every, `since` (where the clock toward the next point
// started), `next` (ms until it, 0 when full), `boostIn` (ms until another
// recovery item is allowed, 0 when it is) and `surgeUntil` (0 when none).
export function energyOf(db, server, userId, now = Date.now()) {
  // A linked profile (?link) keeps its own server's settings.
  const { max: base, every } = settingsFor(db, db.profileOf(server, userId)[0]);
  const row = db.energy(server, userId);
  if (!row) return { points: base, max: base, base, every, since: now, next: 0, boostIn: 0, surgeUntil: 0 };
  const surgeUntil = row.surge_until > now ? row.surge_until : 0;
  const max = surgeUntil ? base * 2 : base;
  const gained = Math.floor((now - row.since) / every);
  const points = Math.min(max, row.points + gained);
  // While not full, the clock keeps its progress toward the next point.
  const since = points >= max ? now : row.since + gained * every;
  return { points, max, base, every, since, next: points >= max ? 0 : since + every - now, boostIn: Math.max(0, row.boosted + BOOST_COOLDOWN - now), surgeUntil };
}

// Starts (or restarts) an Energy Surge: the doubled bar, full, for SURGE.
export function surge(db, server, userId, now = Date.now()) {
  const bar = energyOf(db, server, userId, now);
  db.surge(server, userId, bar.base * 2, now, now + SURGE);
}

// Ms until the bar has `cost` points (0 if it already has).
export const waitFor = (bar, cost) => (bar.points >= cost ? 0 : bar.next + (cost - bar.points - 1) * bar.every);

// Takes `cost` points. False, and nothing changes, if there aren't enough.
export function spend(db, server, userId, cost) {
  const bar = energyOf(db, server, userId);
  if (bar.points < cost) return false;
  db.setEnergy(server, userId, bar.points - cost, bar.since);
  return true;
}

// What a recovery item would do to this bar: the points after it, and how
// many would go to waste over the max. A "full bar" item gives a normal bar's
// worth, so it isn't worth double during an Energy Surge.
export function boosted(bar, boost) {
  const amount = boost.energy === Infinity ? bar.base : boost.energy;
  const points = Math.min(bar.max, bar.points + amount);
  return { points, wasted: boost.energy === Infinity ? 0 : bar.points + amount - points };
}
