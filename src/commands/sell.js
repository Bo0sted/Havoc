import { formatMoney } from '../items.js';
import { findTool } from '../tools.js';
import { TIERS, choose, describe } from '../storage.js';
import { gained, lost } from '../colors.js';
import { drawCharm, kickedIn } from '../charms.js';
import { settingsMenu } from '../settings.js';

// ?sell settings: toggles saved on the seller's profile (src/settings.js;
// owner's wording).
const settings = settingsMenu({
  title: 'Sell Settings',
  settings: {
    legendary: {
      label: 'Legendaries',
      description: 'Whether legendaries should be sold when running `sell all`',
      flipped: (on) => `Legendaries will ${on ? 'now' : 'no longer'} be sold when running \`sell all\``,
    },
  },
  get: (db, server, userId) => db.sellSettings(server, userId),
  set: (db, server, userId, id, on) => db.setSellSetting(server, userId, id, on),
});

export default {
  name: 'sell',
  category: 'economy',
  usage: ['<item> [amount|all]', '<category>', 'all', 'settings'],
  description: `sell from your Backpack; categories: ${[...TIERS].join(', ')} (selling all keeps legendaries unless you change it in settings)`,
  cooldown: 5_000,
  economy: true,
  // `?sell settings` takes nothing after it: anything typed there is ignored.
  async run(ctx) {
    const { prefix, args, user, server, db, track, reply, notHere } = ctx;
    if (!user) return notHere();
    if (['settings', 'setting'].includes(args[0]?.toLowerCase())) return settings.show(ctx);
    return sellFrom('backpack', args, { prefix, user, server, db, track, reply });
  },
  interact: (ctx) => settings.interact(ctx),
};

// ?sell (the Backpack) and ?safe sell (the safe) work the same way.
export function sellFrom(place, args, { prefix, user, server, db, track, reply }) {
  const command = place === 'safe' ? 'safe sell' : 'sell';
  const where = place === 'safe' ? ' in your safe' : '';
  const box = place === 'safe' ? 'safe' : 'Backpack';
  const usage = `Usage: \`${prefix}${command} <item> [amount|all]\`, \`${prefix}${command} <category>\` or \`${prefix}${command} all\``;
  if (!args.length) return reply(usage);

  // Working tools aren't in the Backpack and can't be sold (broken ones can).
  const text = args.join(' ');
  const tool = !/^broken\b/i.test(text) && findTool(text);
  if (tool && db.tool(server.key, user.id, tool.kind)?.item === tool.id) return reply('Why would you wanna sell your own tools?');

  // ?sell all keeps legendaries unless the seller turned that off; ?safe sell all always does.
  const keepLegendaries = place === 'safe' || !db.sellSettings(server.key, user.id).has('legendary');
  const { lots, error, usage: badAmount, keptLegendaries } = choose(args, db.items(server.key, user.id, place), { allKeepsLegendaries: keepLegendaries, where, verb: 'sold' });
  if (badAmount) return reply(usage);
  if (error) return reply(error);
  const instead = place === 'safe' ? '' : `, or turn on Legendaries in \`${prefix}sell settings\` to include them`;
  const kept = keptLegendaries ? ` Legendaries stay in your ${box}: sell those by name${instead}.` : '';
  if (!lots.length) return reply(`Nothing to sell.${kept}`);

  // Midas Touch doubles one of the most valuable item sold, Haunted Pawn
  // Ticket halves it (only once the sale has an epic or legendary in it).
  const top = lots.reduce((best, l) => (l.item.price > best.item.price ? l : best));
  const drawn = drawCharm(db, server.key, user.id, { use: 'sell', valuable: lots.some((l) => ['epic', 'legendary'].includes(l.item.tier)) });
  const change = { midas_touch: top.item.price, haunted_pawn_ticket: -Math.floor(top.item.price / 2) }[drawn?.charm.id] ?? 0;
  const cents = lots.reduce((sum, l) => sum + l.item.price * l.qty, 0) + change;
  const ok = db.sell(server.key, user.id, lots.map((l) => ({ item: l.item.id, qty: l.qty })), cents, place);
  if (!ok) return reply(`Your ${box} changed while I was counting. Try again.`);
  // Catches were counted as earned when caught: selling only turns them into cash.
  track.moved();
  drawn?.use();
  track.earned('charms', change);
  track.lost('charms', -change);
  const charmed = !drawn ? '' : change > 0
    ? `${kickedIn(drawn.charm)} One ${top.item.emoji} ${top.item.name} sold for double (${gained(change)} extra).\n`
    : `${kickedIn(drawn.charm)} One ${top.item.emoji} ${top.item.name} sold for half (${lost(-change)} less).\n`;
  return reply(`${charmed}💰 Sold ${describe(lots)} for ${gained(cents)}. You now have ${formatMoney(db.cents(server.key, user.id))}.${kept}`);
}
