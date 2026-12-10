import { chunks } from '../chunks.js';
import { byline, ownerByline } from '../byline.js';
import { pager, turnTo } from '../pager.js';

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
  ['Money Making', ['fish', 'mine', 'hunt', 'daily', 'hangman', 'lottery', 'wtp']],
  ['Betting', ['wheel', 'bet']],
  ['Shop', ['shop', 'sell', 'value']],
  ['Extra', ['money', 'transactions', 'safe', 'give', 'charm', 'top', 'gdp']],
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
// Commands switched off on this server (`exists`) are left out, but an
// admin subcommand (`adminUsage`, e.g. ?snipe settings) is always on the
// Admin page, so admins can find how to turn them on.
function pages(prefix, commands, { home, db, isAdmin, dm }) {
  const shown = commands.filter((c) => c.exists?.(home, { db, args: [], isAdmin }) ?? true);
  const extra = commands.filter((c) => c.adminUsage).map((c) => ({ name: c.name, usage: c.adminUsage, description: c.adminDescription, admin: true }));
  return SECTIONS
    .filter(([id]) => id !== 'admin' || isAdmin)
    .flatMap(([id, name, emoji]) => {
      const list = [...shown, ...extra].filter((c) => sectionOf(c) === id && (!dm || c.dm));
      if (!list.length) return [];
      const parts = chunks(id === 'economy' ? grouped(prefix, list) : [list.map((c) => line(prefix, c)).join('\n')], PAGE_CHARS);
      return parts.map((text, i) => {
        const title = parts.length > 1 ? `${name} (${i + 1}/${parts.length})` : name;
        return { title, emoji, text: `## ${title}\n${text}` };
      });
    });
}

// A page as an embed under `top` (whoever asked: see src/byline.js), with
// the page controls under it (src/pager.js). Each custom_id carries the page
// shown and whether the list has admin commands.
function view(list, page, isAdmin, top) {
  const id = (action) => `help:${page}:${action}${isAdmin ? ':admin' : ''}`;
  return {
    embeds: [{ ...top, title: 'Havoc commands', description: list[page].text }],
    components: pager(list, page, id),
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
  async run({ prefix, isAdmin, dm, message, home, channel, commands, db, reply, replyParts }) {
    const list = pages(prefix, commands, { home, db, isAdmin, dm });
    if (dm) return reply(`**Havoc commands**\n\n${list.map((p) => p.text).join('\n\n')}`);
    const top = await byline(home.client, { id: message.user_id, name: message.username, avatar: message.avatar }, channel?.code);
    return replyParts(view(list, 0, isAdmin, top));
  },
  // Previous, Next or a page from the dropdown turns the message to it.
  async interact({ prefix, commands, home, db, embed, interaction, edit }) {
    const [, shown, action, admin] = interaction.custom_id.split(':');
    const list = pages(prefix, commands, { home, db, isAdmin: admin === 'admin', dm: false });
    await edit(view(list, turnTo(interaction, action, shown, list.length), admin === 'admin', await ownerByline(home.client, embed)));
  },
};
