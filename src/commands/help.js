import { chunks } from '../chunks.js';
import { byline } from '../byline.js';

// Pages in the order they're listed, with the emoji their dropdown entry
// shows; admin commands always go last. Crew and ?mp are economy commands
// with pages of their own.
const SECTIONS = [
  ['economy', 'Economy', '🎣'],
  ['crew', 'Crew', '👷'],
  ['multiplayer', 'Multiplayer', '⚔️'],
  ['fun', 'Fun', '🎉'],
  ['utility', 'Utility', '🧰'],
  ['admin', 'Admin', '🛡️'],
];
const OWN_PAGE = { crew: 'crew', mp: 'multiplayer' };
const sectionOf = (c) => (c.admin ? 'admin' : OWN_PAGE[c.name] ?? c.category);

// The Economy page's headings and what goes under each, in order. An
// economy command not named here goes under the last one, so none is left out.
const ECONOMY_GROUPS = [
  ['Money Making', ['fish', 'mine', 'hunt', 'daily', 'hangman', 'lottery']],
  ['Betting', ['wheel', 'bet']],
  ['Shop', ['shop', 'sell', 'value']],
  ['Extra', ['money', 'safe', 'give', 'charm', 'top', 'gdp']],
];

// An embed's text holds 4096 characters; this leaves room for the heading.
const PAGE_CHARS = 4000;

// "`?sell <item> [amount|all]` / `?sell all` (also `?x`) · description"
function line(prefix, c) {
  const forms = [c.usage ?? ''].flat().map((u) => `\`${prefix}${c.name}${u && ` ${u}`}\``).join(' / ');
  const also = c.aliases?.length ? ` (also ${c.aliases.map((a) => `\`${prefix}${a}\``).join(', ')})` : '';
  return `${forms}${also} · ${c.description}`;
}

// The Economy page's commands under bold headings, each heading and its
// commands kept together on one page.
function grouped(prefix, list) {
  const named = new Set(ECONOMY_GROUPS.flatMap(([, names]) => names));
  return ECONOMY_GROUPS.map(([heading, names], i) => {
    const members = names.map((n) => list.find((c) => c.name === n)).filter(Boolean);
    if (i === ECONOMY_GROUPS.length - 1) members.push(...list.filter((c) => !named.has(c.name)));
    return members.length ? `**${heading}**\n${members.map((c) => line(prefix, c)).join('\n')}` : null;
  }).filter(Boolean);
}

// One page per section, or several (titled "(1/2)" and so on) when it's
// longer than an embed holds, each starting with the section's heading.
function pages(prefix, commands, { isAdmin, dm }) {
  return SECTIONS
    .filter(([id]) => id !== 'admin' || isAdmin)
    .flatMap(([id, name, emoji]) => {
      const list = commands.filter((c) => sectionOf(c) === id && (!dm || c.dm));
      if (!list.length) return [];
      const parts = chunks(id === 'economy' ? grouped(prefix, list) : [list.map((c) => line(prefix, c)).join('\n')], PAGE_CHARS);
      return parts.map((text, i) => {
        const title = parts.length > 1 ? `${name} (${i + 1}/${parts.length})` : name;
        return { title, emoji, text: `## ${title}\n${text}` };
      });
    });
}

// A page as an embed under `top` (whoever asked: see src/byline.js), with a
// dropdown of every page and Previous, the page counter and Next under it.
// Each custom_id carries the page shown and whether the list has admin commands.
function view(list, page, isAdmin, top) {
  const id = (action) => `help:${page}:${action}${isAdmin ? ':admin' : ''}`;
  return {
    embeds: [{ ...top, title: 'Havoc commands', description: list[page].text }],
    components: [
      { type: 1, components: [{ type: 3, custom_id: id('pick'), options: list.map((p, i) => ({ label: p.title, value: String(i), emoji: { name: p.emoji }, default: i === page })) }] },
      { type: 1, components: [
        { type: 2, style: 1, label: '◀ Previous', custom_id: id('prev'), disabled: page === 0 },
        { type: 2, style: 2, label: `Page ${page + 1} of ${list.length}`, custom_id: id('count'), disabled: true },
        { type: 2, style: 1, label: 'Next ▶', custom_id: id('next'), disabled: page === list.length - 1 },
      ] },
    ],
  };
}

export default {
  name: 'help',
  category: 'utility',
  description: 'this list',
  cooldown: 5_000,
  dm: true,
  // A temporary embed that only answers whoever asked (src/embeds.js). In a
  // DM, only the commands that work there, as text: Haven ignores clicks in DMs.
  async run({ prefix, isAdmin, dm, message, home, channel, commands, reply, replyParts }) {
    const list = pages(prefix, commands, { isAdmin, dm });
    if (dm) return reply(`**Havoc commands**\n\n${list.map((p) => p.text).join('\n\n')}`);
    const top = await byline(home.client, { id: message.user_id, name: message.username, avatar: message.avatar }, channel?.code);
    return replyParts(view(list, 0, isAdmin, top));
  },
  // Previous, Next or a page from the dropdown turns the message to it.
  async interact({ prefix, commands, home, embed, interaction, edit }) {
    const [, shown, action, admin] = interaction.custom_id.split(':');
    const list = pages(prefix, commands, { isAdmin: admin === 'admin', dm: false });
    const to = action === 'pick' ? Number(interaction.values?.[0]) : Number(shown) + (action === 'next' ? 1 : -1);
    // A page number from before the list changed is kept in range.
    const page = Math.min(Math.max(Number.isInteger(to) ? to : 0, 0), list.length - 1);
    const who = home.client.members.get(embed.user_id);
    const top = who ? await byline(home.client, who, home.client.channelById(embed.channel_id)?.code) : {};
    await edit(view(list, page, admin === 'admin', top));
  },
};
