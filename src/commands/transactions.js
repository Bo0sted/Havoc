import { findTarget } from '../members.js';
import { formatMoney } from '../items.js';
import { green, red } from '../colors.js';
import { byline } from '../byline.js';
import { pageButtons, turnTo } from '../pager.js';

const PER_PAGE = 15;

// What moved money without a command of its own (src/reason.js).
const REASONS = { payday: 'Crew payday', milestone: 'Milestone reward', event: 'Event gift', refund: 'Bet refund' };

// "<t:…:R> · +$40.00 · `?sell` · balance $1,240.00": money in green, out red.
function line(prefix, t) {
  const amount = t.cents > 0 ? green(`+${formatMoney(t.cents)}`) : red(`-${formatMoney(-t.cents)}`);
  const why = REASONS[t.reason] ?? (t.reason && `\`${prefix}${t.reason}\``);
  return [`<t:${Math.floor(t.at / 1000)}:R>`, amount, why, `balance ${formatMoney(t.balance)}`].filter(Boolean).join(' · ');
}

// A page of someone's transactions under `top` (whose they are: see
// src/byline.js), with the page buttons when there's more than one. Each
// custom_id carries the server and person, so a click redraws what's current.
function view(prefix, db, server, who, page, top) {
  const list = db.transactions(server.key, who.id, page, PER_PAGE);
  const text = list.count ? ['## All transactions', ...list.rows.map((t) => line(prefix, t))].join('\n') : 'No transactions yet.';
  const footer = `${list.count.toLocaleString('en-US')} ${list.count === 1 ? 'transaction' : 'transactions'}, newest first`;
  const id = (action) => `transactions:${server.key}:${who.id}:${list.page}:${action}`;
  return {
    embeds: [{ ...top, title: 'Transactions', description: text, ...(list.count && { footer: { text: footer } }) }],
    components: list.pages > 1 ? [{ type: 1, components: pageButtons(list.page, list.pages, id) }] : [],
  };
}

export default {
  name: 'transactions',
  category: 'economy',
  usage: '[@user]',
  description: 'every change to your cash, newest first: how much, what it was for and the balance after; or someone else\'s',
  cooldown: 5_000,
  economy: true,
  jailFree: true,
  // A temporary embed that only answers whoever asked (src/embeds.js).
  async run({ prefix, args, user, home, server, channel, db, findMember, reply, replyParts, notHere }) {
    let who = user;
    if (args.length) {
      const { query, member } = await findTarget(findMember, args);
      if (!member) return reply(`I can't find anyone called **${query}** here.`);
      who = member;
    }
    if (!who) return notHere();
    const top = await byline(server.client, who, server === home ? channel?.code : undefined);
    return replyParts(view(prefix, db, server, who, 0, top));
  },
  // Previous or Next turns the message to that page (kept in range by view).
  async interact({ prefix, servers, home, embed, interaction, db, edit }) {
    const [, key, id, shown, action] = interaction.custom_id.split(':');
    const server = servers.find((s) => s.key === key);
    if (!server?.client) return;
    const who = server.client.members.get(Number(id)) ?? { id: Number(id), name: `User ${id}` };
    const top = await byline(server.client, who, server === home ? home.client.channelById(embed.channel_id)?.code : undefined);
    await edit(view(prefix, db, server, who, turnTo(interaction, action, shown, Infinity), top));
  },
};
