import { chunks } from '../chunks.js';

// Sections in the order they're listed; admin commands always go last.
const SECTIONS = [
  ['economy', '🎣 Economy'],
  ['fun', '🎉 Fun'],
  ['utility', '🧰 Utility'],
  ['admin', '🛡️ Admin'],
];

// "`?sell <item> [amount|all]` / `?sell all` (also `?x`) · description"
function line(prefix, c) {
  const forms = [c.usage ?? ''].flat().map((u) => `\`${prefix}${c.name}${u && ` ${u}`}\``).join(' / ');
  const also = c.aliases?.length ? ` (also ${c.aliases.map((a) => `\`${prefix}${a}\``).join(', ')})` : '';
  return `${forms}${also} · ${c.description}`;
}

// One page per section, or several (titled "(1/2)" and so on) when it's
// longer than a reply, cut between commands.
function pages(prefix, commands, { isAdmin, dm }) {
  return SECTIONS
    .filter(([id]) => id !== 'admin' || isAdmin)
    .flatMap(([id, title]) => {
      const lines = commands.filter((c) => (c.admin ? 'admin' : c.category) === id && (!dm || c.dm)).map((c) => line(prefix, c));
      const parts = chunks(lines.join('\n'));
      return parts.map((text, i) => ({ title: parts.length > 1 ? `${title} (${i + 1}/${parts.length})` : title, text }));
    });
}

// A page as an embed, with a dropdown of every page and Previous, the page
// counter and Next under it. Each custom_id carries the page shown and
// whether the list has admin commands, so a click is answered from the
// custom_id alone (after a restart too), whoever clicks.
function view(list, page, isAdmin) {
  const id = (action) => `help:${page}:${action}${isAdmin ? ':admin' : ''}`;
  return {
    embeds: [{ title: 'Havoc commands', description: `**${list[page].title}**\n${list[page].text}` }],
    components: [
      { type: 1, components: [{ type: 3, custom_id: id('pick'), options: list.map((p, i) => ({ label: p.title, value: String(i), default: i === page })) }] },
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
  // In a DM, only the commands that work there, as text: Haven ignores
  // clicks in DMs.
  async run({ prefix, isAdmin, dm, commands, reply, replyParts }) {
    const list = pages(prefix, commands, { isAdmin, dm });
    if (dm) return reply(`**Havoc commands**\n\n${list.map((p) => `**${p.title}**\n${p.text}`).join('\n\n')}`);
    return replyParts(view(list, 0, isAdmin));
  },
  // Previous, Next or a page from the dropdown: the message turns to it.
  async interact({ prefix, commands, home, interaction }) {
    const [, shown, action, admin] = interaction.custom_id.split(':');
    const list = pages(prefix, commands, { isAdmin: admin === 'admin', dm: false });
    const to = action === 'pick' ? Number(interaction.values?.[0]) : Number(shown) + (action === 'next' ? 1 : -1);
    // A page number from before the list changed is kept in range.
    const page = Math.min(Math.max(Number.isInteger(to) ? to : 0, 0), list.length - 1);
    await home.client.editParts(interaction.message_id, view(list, page, admin === 'admin'));
  },
};
