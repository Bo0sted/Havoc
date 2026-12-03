import { randomInt } from 'node:crypto';
import { ITEMS, itemById, formatMoney } from '../items.js';
import { WHEELS } from '../wheel.js';
import { spinGif, REVEAL, BUSY } from '../wheel-gif.js';
import { claimGame } from '../games.js';
import { placeOf } from '../storage.js';
import { hospitalize, takeable, billLine, WHEEL_BRACKETS } from '../hospital.js';
import { surge, energyOf } from '../energy.js';
import { charmById, charmsOf, givesCharm, charmName, TYPES, SEVERITIES } from '../charms.js';
import { gained, lost, green, red } from '../colors.js';
import { formatWait } from '../duration.js';

// Two free spins every 24 hours (counted from the first one), then paid
// spins on a harsher wheel: $10,000, then 50% more for each one until the
// free spins come back. Everything a spin does happens before the GIF is posted;
// the result is told once the wheel has stopped.
const DAY = 86_400_000;
const FREE = 2;
const PAID = 1_000_000; // $10,000, 50% more for each paid spin already bought today
const priceOf = (bought) => Math.round(PAID * 1.5 ** bought);
const stamp = (ms) => Math.ceil(ms / 1000);
// Money lost to the wheel is collected like a hospital bill (cash, then
// items, the rest forgiven), so keeping your cash low doesn't dodge it.
const DEBT = { title: 'You owe', by: 'the debt collector' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Said only when the spin's GIF isn't drawn yet (it takes a few seconds).
export const GENERATING = '🎡 Generating... please wait a few seconds.';

// Someone's wheel day: { since (null before the first free spin), free, paid }.
function dayOf(db, server, userId, now) {
  const row = db.wheelSpins(server, userId);
  if (!row || now - row.since >= DAY) return { since: null, free: 0, paid: 0 };
  return { since: row.since, free: row.free_used, paid: row.paid };
}

export default {
  name: 'wheel',
  aliases: ['spin'],
  category: 'economy',
  usage: ['', 'free', 'paid'],
  description: 'the wheels: alone, what each one is and whether you can spin it; `free` and `paid` spin',
  cooldown: 5_000,
  economy: true,
  async run({ cmd, prefix, args, isAdmin, user, server, db, cooldowns, commands, track, reply, replyImageOnce, ping, notHere }) {
    const sub = args[0]?.toLowerCase();
    // Every slice and its chance: admins only (owner's call), and never
    // mentioned anywhere players see. Others are ignored, like any admin command.
    if (sub === 'odds') return isAdmin ? reply(odds()) : undefined;
    const paid = ['paid', 'buy'].includes(sub);
    if (!paid && sub !== 'free') {
      if (!user) return notHere();
      return reply(menu({ prefix, isAdmin, user, server, db, cooldowns, commands }));
    }
    if (!user) return notHere();
    const release = claimGame(server.key, user.id);
    if (!release) return;
    try {
      return await play({ paid, cmd, prefix, user, server, db, cooldowns, track, reply, replyImageOnce, ping });
    } finally {
      release();
    }
  },
};

// ?wheel on its own: the three wheels, how to spin each and whether you can
// right now, then what each one is (owner's wording).
function menu({ prefix, isAdmin, user, server, db, cooldowns, commands }) {
  const now = Date.now();
  const day = dayOf(db, server.key, user.id, now);
  const left = FREE - day.free;
  const free = left > 0
    ? `You've got ${left} free spin${left === 1 ? '' : 's'} ${left === 1 ? 'left' : 'waiting'}`
    : `All used up, back <t:${stamp(day.since + DAY)}:R>`;
  const paid = left > 0 ? 'Use your free spins first'
    : day.paid ? `You've spun ${day.paid} today, the next one is ${formatMoney(priceOf(day.paid))}`
      : `Your first spin today is ${formatMoney(priceOf(0))}`;
  const betCmd = commands.find((c) => c.name === 'bet');
  const wait = isAdmin ? 0 : cooldowns.remaining(server.key, betCmd, user.id);
  const seconds = Math.ceil(wait / 1000);
  const bet = !wait ? 'Ready when you are' : seconds < 60 ? `Ready in ${seconds} second${seconds === 1 ? '' : 's'}` : `Ready in ${formatWait(wait)}`;
  return [
    '🎡 **Wheels**',
    `\`${prefix}wheel free\` · ${free}`,
    `\`${prefix}wheel paid\` · ${paid}`,
    `\`${prefix}bet wheel <amount>\` · ${bet}`,
    '',
    "**Free wheel:** Two free spins every day, on the house. You could win cash, a rare item, a burst of energy or a lucky charm... or get bitten by a snake. Your spins come back 24 hours after you use the first one.",
    '**Paid wheel:** Out of free spins and feeling lucky? This wheel is riskier, but the prizes are way bigger, like a $100,000 jackpot or two legendary items. Your first spin costs $10,000, and each one after that costs 50% more, until your free spins come back.',
    '**Bet wheel:** Put some money on the line and let the wheel decide. You could lose it all or win up to 4 times your bet.',
  ].join('\n');
}

async function play({ paid, cmd, prefix, user, server, db, cooldowns, track, reply, replyImageOnce, ping }) {
  const now = Date.now();
  const day = dayOf(db, server.key, user.id, now);
  const price = priceOf(day.paid);
  const back = day.since ? `<t:${stamp(day.since + DAY)}:R>` : null;
  if (paid && day.free < FREE) {
    const left = FREE - day.free;
    return reply(`You still have ${left} free spin${left === 1 ? '' : 's'}: use \`${prefix}wheel free\`.`);
  }
  if (!paid && day.free >= FREE) {
    return reply(`🎡 You've used both free spins. They come back ${back}. A paid spin costs **${formatMoney(price)}**: \`${prefix}wheel paid\` (riskier wheel, bigger prizes).`);
  }

  const name = paid ? 'paid' : 'free';
  // The GIF first: if drawing it fails, nothing has been spent.
  let index = randomInt(WHEELS[name].length);
  const waiting = () => reply(GENERATING);
  let gif = await spinGif(name, index, waiting);
  if (!gif) {
    // Too many spins being drawn right now: nothing is spent, not even the cooldown.
    cooldowns.setRemaining(server.key, cmd, user.id, 0);
    return reply(BUSY);
  }
  if (paid) {
    const balance = db.cents(server.key, user.id);
    if (!db.buyWheelSpin(server.key, user.id, price, day.since, day.free, day.paid + 1)) {
      return reply(`A paid spin costs **${formatMoney(price)}**. You only have ${formatMoney(balance)}.`);
    }
    track.lost('wheel', price);
  } else {
    db.setWheelSpins(server.key, user.id, day.since ?? now, day.free + 1, day.paid);
  }

  const after = dayOf(db, server.key, user.id, Date.now());
  const footer = paid
    ? `\nYour next paid spin costs ${formatMoney(priceOf(after.paid))} (back to free spins <t:${stamp(after.since + DAY)}:R>).`
    : after.free < FREE ? '\nYou have 1 free spin left today.'
      : `\nThat was your last free spin: they come back <t:${stamp(after.since + DAY)}:R>. Can't wait? The paid wheel has bigger prizes (and bigger risks): \`${prefix}wheel paid\` for ${formatMoney(priceOf(after.paid))}.`;

  // A spin, its result, and again while it keeps landing on "spin again".
  for (;;) {
    const result = await land(WHEELS[name][index], { server, user, db, track });
    await show(gif, replyImageOnce);
    if (!result.again) {
      await reply(`${result.text}${footer}`);
      return result.ping && ping(...result.ping);
    }
    await reply(`${result.text} Here it goes...`);
    index = randomInt(WHEELS[name].length);
    gif = await spinGif(name, index, waiting);
  }
}

// Posts the spin and waits for it to stop. The spin has already happened,
// so if there's no GIF (a "spin again" while drawing is busy) or it can't be
// posted, the result is told straight away instead.
export async function show(gif, replyImageOnce) {
  if (!gif) return;
  try {
    await replyImageOnce(gif.key, gif.gif, 'wheel.gif', 'image/gif');
  } catch (err) {
    console.error('Wheel GIF failed to post:', err);
    return;
  }
  await sleep(REVEAL);
}

// Does what a slice says: { text, again, ping } (ping: someone else to tell, as ping's arguments).
async function land(slice, ctx) {
  const { server, user, db, track } = ctx;
  const cash = () => db.cents(server.key, user.id);
  const take = (cents) => { const taken = db.takeUpTo(server.key, user.id, cents); track.lost('wheel', taken); return taken; };
  const collect = (cents) => {
    const paid = db.payBill(server.key, user.id, cents, takeable);
    track.lost('wheel', cents - paid.forgiven);
    return billLine({ bill: cents, ...paid }, DEBT);
  };
  const give = (cents) => { db.addCents(server.key, user.id, cents); track.earned('wheel', cents); };

  switch (slice.kind) {
    case 'cash':
      give(slice.cents);
      return { text: `${slice.emoji} You won ${gained(slice.cents)}!${slice.cents >= 2_500_000 ? ' **JACKPOT!**' : ''}` };
    case 'lose':
      return { text: `💸 You lost a bet with a stranger. ${collect(slice.cents)}` };
    case 'irs': {
      const owed = Math.min(Math.round(cash() * slice.rate), slice.max);
      const taken = owed ? take(owed) : 0;
      return { text: taken ? `🧾 IRS audit! They took ${lost(taken)} (${Math.round(slice.rate * 100)}% of your cash, ${formatMoney(slice.max)} at most).` : '🧾 The IRS audited you and felt sorry for you. Lucky escape!' };
    }
    case 'wallet': {
      const owed = Math.min(Math.round(cash() * slice.rate), slice.max);
      if (!owed) return { text: '👛 You dropped your wallet, but there was nothing in it. Lucky escape!' };
      const finder = await finderOf(ctx);
      if (!finder) return { text: '👛 You dropped your wallet, but nobody was around to find it, so you picked it back up. Lucky escape!' };
      const taken = take(owed);
      db.addCents(server.key, finder.id, taken);
      db.earn(server.key, finder.id, 'wheel', taken);
      return {
        text: `👛 You dropped your wallet! **${finder.name}** found it and kept ${lost(taken)} (${Math.round(slice.rate * 100)}% of your cash, ${formatMoney(slice.max)} at most).`,
        ping: [finder, (mention) => `👛 ${mention}, you found ${user.name}'s wallet with ${gained(taken)} in it. Finders keepers!`],
      };
    }
    case 'snake': {
      const paid = hospitalize(db, server.key, user.id, slice.scale, WHEEL_BRACKETS);
      track.lost('wheel', paid.bill - paid.forgiven);
      return { text: `🐍 A snake bit you. ${billLine(paid)}` };
    }
    case 'hospital': {
      const paid = hospitalize(db, server.key, user.id, 1, WHEEL_BRACKETS);
      track.lost('wheel', paid.bill - paid.forgiven);
      return { text: `🏥 You fell off the wheel. ${billLine(paid)}` };
    }
    case 'pickpocket': {
      // A random item from the Backpack (every one equally likely), never a legendary.
      const units = db.items(server.key, user.id).flatMap((r) => (stealable(r.item) ? Array(r.qty).fill(r.item) : []));
      if (!units.length) return { text: '🥷 A pickpocket rummaged through your Backpack, found nothing worth taking and left. Lucky escape!' };
      return { text: `🥷 A pickpocket got you: ${steal(units[randomInt(units.length)], ctx)}.` };
    }
    case 'robbed': {
      // Your most valuable Backpack item that isn't a legendary (a safe keeps things safe).
      const best = db.items(server.key, user.id).filter((r) => stealable(r.item))
        .sort((a, b) => itemById.get(b.item).price - itemById.get(a.item).price)[0];
      if (!best) return { text: '🦹 A robber went through your Backpack and found nothing worth taking. Lucky escape!' };
      return { text: `🦹 You got robbed: ${steal(best.item, ctx)}. A safe would have kept it safe.` };
    }
    case 'items': {
      const pool = ITEMS.filter((i) => i.tier === slice.tier && !i.retired && i.from);
      const lines = [];
      for (let n = 0; n < slice.count; n++) {
        const item = pool[randomInt(pool.length)];
        const { used, space } = placeOf(db, server.key, user.id, 'backpack');
        track.earned('wheel', item.price);
        if (used < space) {
          db.addItem(server.key, user.id, item.id);
          lines.push(`${item.emoji} **${item.name}** (${item.tier})`);
        } else {
          db.addCents(server.key, user.id, item.price);
          lines.push(`${item.emoji} **${item.name}**, but your Backpack is full, so you got ${gained(item.price)} for it instead`);
        }
      }
      // More than two read better one per line.
      const won = lines.length > 2 ? `:\n${lines.join('\n')}` : ` ${lines.join(' and ')}!`;
      return { text: `${slice.emoji} You won${won}` };
    }
    case 'surge': {
      surge(db, server.key, user.id);
      const bar = energyOf(db, server.key, user.id);
      return { text: `⚡ Energy Surge! Your energy max is ${bar.max} for 12 hours, and it's full right now.` };
    }
    case 'charm': {
      // A slice naming its charm (a Coupon) always gives that one.
      const pool = slice.charm ? [charmById.get(slice.charm)] : charmsOf(slice.type, slice.severity);
      const charm = pool[randomInt(pool.length)];
      givesCharm(db, server.key, user.id, charm);
      const [severity, paint] = SEVERITIES[slice.type][slice.severity];
      return { text: `${TYPES[slice.type].emoji} You got ${/^[aeiou]/i.test(severity) ? 'an' : 'a'} ${paint(severity)} ${TYPES[slice.type].label.toLowerCase()}: ${charm.emoji} ${charmName(charm)}! ${charm.text}` };
    }
    case 'wild': {
      const option = slice.options[randomInt(slice.options.length)];
      const inner = await land(option, ctx);
      return { text: `🃏 Wild card... it's ${option.name}! ${inner.text}`, again: inner.again };
    }
    case 'again':
      return { text: '🔄 Spin again, on the house!', again: true };
    default:
      throw new Error(`Unknown wheel slice: ${slice.kind}`);
  }
}

// Whether a thief can take it: anything in the Backpack but legendaries and retired items.
const stealable = (id) => { const item = itemById.get(id); return item && !item.retired && item.tier !== 'legendary'; };

// Takes one of an item (worth counted as lost) and names it.
function steal(id, { server, user, db, track }) {
  const item = itemById.get(id);
  db.takeItem(server.key, user.id, id);
  track.lost('wheel', item.price);
  return `they took your ${item.emoji} **${item.name}** (worth ${lost(item.price)})`;
}

// Who finds a dropped wallet: a random other player here who has used the
// economy (a command count, so not just someone who was given cash) and has
// a name to show, or null if there's nobody.
async function finderOf({ server, user, db }) {
  const ids = db.wallets(server.key).map((w) => w.user_id).filter((id) => id !== user.id && db.commandCount(server.key, id));
  if (!ids.length) return null;
  const names = await server.client.namesOf(ids);
  const named = ids.filter((id) => names.get(id));
  if (!named.length) return null;
  const id = named[randomInt(named.length)];
  return { id, name: names.get(id) };
}

// ?wheel odds: every slice of both wheels with its chance, grouped by kind,
// good outcomes in green and bad ones in red (gambles stay plain). No emojis
// on the lines: owner's call, it was too much.
const GROUPS = [
  ['Money', ['cash', 'lose', 'irs', 'wallet']],
  ['Charms', ['charm']],
  ['Items & perks', ['items', 'surge', 'again', 'wild']],
  ['Bad luck', ['snake', 'hospital', 'pickpocket', 'robbed']],
];
function odds() {
  const describe = (s) => ({
    cash: () => [green, formatMoney(s.cents)],
    lose: () => [red, `Lose ${formatMoney(s.cents)} (cash first, then items)`],
    irs: () => [red, `IRS audit: ${Math.round(s.rate * 100)}% of your cash, up to ${formatMoney(s.max)}`],
    wallet: () => [red, `Dropped wallet: ${Math.round(s.rate * 100)}% of your cash, up to ${formatMoney(s.max)}, to another player`],
    charm: () => [s.type === 'lucky' ? green : red, `${SEVERITIES[s.type][s.severity][0]} ${TYPES[s.type].label.toLowerCase()}${s.charm ? `: ${charmById.get(s.charm).name}` : ''}`],
    items: () => [green, s.count > 1 ? `${s.count} ${s.tier} items` : `${/^[aeiou]/.test(s.tier) ? 'An' : 'A'} ${s.tier} item`],
    surge: () => [green, 'Energy Surge: double energy max for 12 hours'],
    again: () => [green, 'Spin again'],
    wild: () => [String, `Wild card: ${s.options.map((o) => o.name).join(', ')}`],
    snake: () => [red, `Snake bite: ${s.scale * 100}% of a hospital bill`],
    hospital: () => [red, 'Hospital: a hospital bill'],
    pickpocket: () => [red, 'Thief: lose a random Backpack item (never a legendary)'],
    robbed: () => [red, 'Robbed: lose your best Backpack item (never a legendary)'],
  })[s.kind]();
  // Good first, then gambles, then bad, within each group.
  const order = (paint) => (paint === green ? 0 : paint === red ? 2 : 1);
  const section = (title, slices) => {
    const lines = [title];
    for (const [group, kinds] of GROUPS) {
      const counts = new Map();
      // Biggest amounts first.
      for (const s of slices.filter((x) => kinds.includes(x.kind)).sort((a, b) => (b.cents ?? 0) - (a.cents ?? 0))) {
        const [paint, text] = describe(s);
        const seen = counts.get(text) ?? { paint, n: 0 };
        seen.n += 1;
        counts.set(text, seen);
      }
      if (!counts.size) continue;
      const rows = [...counts].sort((a, b) => order(a[1].paint) - order(b[1].paint))
        .map(([text, { paint, n }]) => `${paint(text)} · ${(n / slices.length) * 100}%`);
      lines.push(`**${group}**`, ...rows);
    }
    return lines.join('\n');
  };
  return [
    section('🎡 **Free wheel** (2 free spins every 24 hours)', WHEELS.free),
    section('🎰 **Paid wheel** ($10,000, 50% more each spin until your free spins are back)', WHEELS.paid),
  ];
}
