import { formatMoney } from '../items.js';
import { findTool } from '../tools.js';
import { TIERS, choose, describe } from '../storage.js';
import { gained, lost } from '../colors.js';
import { drawCharm, kickedIn } from '../charms.js';
import { byline, ownerByline } from '../byline.js';

// ?sell settings: on/off choices saved on the seller's profile, all off by
// default, each a toggle on one embed (owner's wording). Flipping one saves
// it and tells the seller what it now does, in a message only they see.
const SETTINGS = {
  legendary: {
    label: 'Legendaries',
    description: 'Whether legendaries should be sold when running `sell all`',
    flipped: (on) => `Legendaries will ${on ? 'now' : 'no longer'} be sold when running \`sell all\``,
  },
};

export default {
  name: 'sell',
  category: 'economy',
  usage: ['<item> [amount|all]', '<category>', 'all', 'settings'],
  description: `sell from your Backpack; categories: ${[...TIERS].join(', ')} (selling all keeps legendaries unless you change it in settings)`,
  cooldown: 5_000,
  economy: true,
  // `?sell settings` takes nothing after it: anything typed there is ignored.
  async run({ prefix, args, user, server, channel, db, track, reply, replyParts, notHere }) {
    if (!user) return notHere();
    if (['settings', 'setting'].includes(args[0]?.toLowerCase())) {
      return replyParts(settings(await byline(server.client, user, channel?.code), db.sellSettings(server.key, user.id)));
    }
    return sellFrom('backpack', args, { prefix, user, server, db, track, reply });
  },
  // A flip of one of its toggles (only its owner's get here, src/embeds.js).
  async interact({ home, embed, interaction, db, edit, ephemeral }) {
    const setting = SETTINGS[interaction.custom_id];
    if (interaction.component_type !== 'toggle' || !setting) return;
    const on = interaction.value === true;
    db.setSellSetting(home.key, embed.user_id, interaction.custom_id, on);
    const top = await ownerByline(home.client, embed);
    await Promise.all([
      edit(settings(top, db.sellSettings(home.key, embed.user_id))),
      ephemeral({ embeds: [{ ...top, title: 'Success!', description: setting.flipped(on) }] }),
    ]);
  },
};

// The settings embed under its owner's picture and name (`top`, see
// src/byline.js): a toggle per setting, then what it's for. `mine` is the
// set of settings they have on.
function settings(top, mine) {
  const entries = Object.entries(SETTINGS);
  return {
    embeds: [{
      ...top,
      title: 'Sell Settings',
      description: entries.map(([id, s]) => `{{${id}}} **${s.label}:** ${s.description}`).join('\n'),
      widgets: entries.map(([id, s]) => ({ type: 'toggle', custom_id: id, checked: mine.has(id), label: s.label })),
    }],
  };
}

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
