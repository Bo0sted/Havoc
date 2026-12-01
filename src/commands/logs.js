// The command log (see src/router.js): every real command someone typed on
// this server and how it went, newest first, a page at a time, with a
// search. Admins only, like any admin command; kept forever.
import { byline } from '../byline.js';
import { greyed } from '../embeds.js';
import { pageButtons, turnTo } from '../pager.js';
import { tag } from './botchannel.js';

const PER_PAGE = 15;
const MOST = 5; // people offered when several match
const PICK_TIME = 15_000;
const QUERY_TIME = 30_000;

const STATUS = { ran: '✅', denied: '🚫', cooldown: '⏳', error: '💥' };
const KEY = '✅ Ran · 🚫 Denied · ⏳ Cooldown · 💥 Error';

const sec = (ms) => Math.floor(ms / 1000);

// What they typed on one short line, safe inside `code`.
function typed(text) {
  const flat = text.replace(/\s+/g, ' ').replace(/`/g, "'");
  return flat.length > 60 ? `${flat.slice(0, 59)}…` : flat;
}

// "<t:…:R> · ✅ `?wheel free` · #general" (or "· DM").
function line(prefix, server, r) {
  const channel = r.channel_id === null ? null : server.client.channelById(r.channel_id);
  const where = r.channel_id === null ? 'DM' : channel && tag(channel);
  return [`<t:${sec(r.at)}:R>`, `${STATUS[r.status]} \`${prefix}${typed(r.text)}\``, where].filter(Boolean).join(' · ');
}

// The longest search that fits in a button's custom_id (100 characters)
// next to the rest of it.
const room = (server, id) => 100 - `logs:${server.key}:${id}:999999:count:999999:`.length;

// A page of someone's log under `top` (whose it is: see src/byline.js),
// or with `search` ({ query, back }) only what matches the query, with Back
// to page `back` of the whole log. Each custom_id carries the server, the
// person, the page and the search, so a click redraws what's current.
function view(prefix, db, server, who, page, top, search = null) {
  const list = db.commandLog(server.key, who.id, search?.query ?? '', page, PER_PAGE);
  const base = `logs:${server.key}:${who.id}:${list.page}`;
  const id = (action) => (search ? `${base}:${action}:${search.back}:${search.query}` : `${base}:${action}`);
  const pages = list.pages > 1 ? pageButtons(list.page, list.pages, id) : [];
  const lines = list.rows.map((r) => line(prefix, server, r));
  const noun = search ? ['match', 'matches'] : ['command', 'commands'];
  const footer = `${list.count.toLocaleString('en-US')} ${noun[+(list.count !== 1)]}, newest first`;
  const embed = (text, buttons) => ({
    embeds: [{ ...top, title: 'Command log', description: text, ...(list.count && { footer: { text: footer } }) }],
    components: buttons.length ? [{ type: 1, components: buttons }] : [],
  });
  if (search) {
    const found = list.count ? [KEY, ...lines] : [`Nothing in their log matches **${search.query}**.`];
    return embed([`## Search: ${search.query}`, ...found].join('\n'), [...pages, { type: 2, style: 2, label: '↩ Back', custom_id: id('back') }]);
  }
  if (!list.count) return embed(`**${who.name}** hasn't run any commands yet.`, []);
  return embed(['## All commands', KEY, ...lines].join('\n'), [...pages, { type: 2, style: 2, label: '🔍 Query', custom_id: id('query') }]);
}

// Several people match: a button for each of the first few, for PICK_TIME
// (`over` once that's up).
function picker(server, people, query, top, over = false) {
  const listed = people.slice(0, MOST);
  const more = people.length - listed.length;
  const text = [
    '## Which one?',
    over ? '⌛ Nobody was picked in time.' : `More than one person matches **${query}**. Pick one within ${PICK_TIME / 1000} seconds.`,
    ...listed.map((p) => `**${p.name}**${p.login && p.login !== p.name ? ` (@${p.login})` : ''} · id ${p.id}`),
    ...(more ? [`-# ${more} more match. Type more of the name if they're not here.`] : []),
  ].join('\n');
  return {
    embeds: [{ ...top, title: 'Command log', description: text }],
    components: [{ type: 1, components: listed.map((p) => ({ type: 2, style: 2, label: p.name.slice(0, 80), custom_id: `logs:${server.key}:${p.id}:0:who` })) }],
  };
}

// Who `query` means on `server`: an id, or a mention or exact name, else
// everyone in its log whose name (now or when they last ran a command) or
// login has it in it, names starting with it first.
async function lookup(server, db, findMember, query) {
  if (/^\d+$/.test(query)) {
    const id = Number(query);
    await server.client.namesOf([id]);
    return [person(server, db, id)];
  }
  const exact = await findMember(query);
  if (exact) return [exact];
  const logged = db.loggedPeople(server.key);
  await server.client.namesOf(logged.map((p) => p.user_id));
  const want = query.toLowerCase();
  const has = (name) => name?.toLowerCase().includes(want);
  const starts = (p) => [p.name, p.login].some((n) => n?.toLowerCase().startsWith(want));
  return logged
    .map((p) => ({ ...(server.client.members.get(p.user_id) ?? { id: p.user_id, name: p.name }), was: p.name }))
    .filter((p) => has(p.name) || has(p.login) || has(p.was))
    .sort((a, b) => starts(b) - starts(a) || a.name.localeCompare(b.name));
}

// Someone as Havoc knows them, else by the name they last used in the log.
const person = (server, db, id) =>
  server.client.members.get(id) ?? { id, name: db.loggedName(server.key, id) ?? `User ${id}` };

export default {
  name: 'logs',
  usage: '<@user|id|name>',
  description: 'every command someone ran here and how it went, newest first, with a search; part of a name works',
  admin: true,
  // A temporary embed that only answers whoever asked (src/embeds.js).
  async run({ prefix, args, message, home, server, channel, db, embeds, findMember, reply, replyParts }) {
    if (!args.length) return reply(`Usage: \`${prefix}logs <@user|id|name>\``);
    const query = args.join(' ').replace(/^@/, '');
    const people = await lookup(server, db, findMember, query);
    if (!people.length) return reply(`I can't find anyone matching **${query}** here.`);
    const code = server === home ? channel?.code : undefined;
    if (people.length === 1) return replyParts(view(prefix, db, server, people[0], 0, await byline(server.client, people[0], code)));

    const top = await byline(home.client, { id: message.user_id, name: message.username, avatar: message.avatar }, channel?.code);
    const messageId = await replyParts(picker(server, people, query, top));
    if (!messageId) return;
    // A pick is an answered click; with none by then, nobody was picked.
    setTimeout(() => {
      const row = db.embed(home.key, messageId);
      if (row && row.active === row.created) {
        embeds.end(home, row, { embeds: picker(server, people, query, top, true).embeds })
          .catch((err) => console.error(`[${home.name}] Ending ${prefix}logs failed:`, err));
      }
    }, PICK_TIME);
  },
  // A person picked, Previous / Next, Query (asks for a search, which is
  // the clicker's next message there) and Back (to the whole log).
  async interact({ prefix, servers, home, embed, interaction, db, edit, awaitAnswer }) {
    const [, key, idText, shown, action, back, ...rest] = interaction.custom_id.split(':');
    const server = servers.find((s) => s.key === key);
    if (!server?.client) return;
    const who = person(server, db, Number(idText));
    const top = await byline(server.client, who, server === home ? home.client.channelById(embed.channel_id)?.code : undefined);
    const show = (page, search) => edit(view(prefix, db, server, who, page, top, search));
    if (action === 'who') return show(0);
    if (action === 'back') return show(Number(back));
    if (action !== 'query') return show(turnTo(interaction, action, shown, Infinity), back === undefined ? null : { back, query: rest.join(':') });

    await edit({
      embeds: [{ ...top, title: 'Command log', description: `## Search\n🔍 Type what to look for in **${who.name}**'s commands, like \`wheel\` or \`give\`. You have ${QUERY_TIME / 1000} seconds.` }],
      components: greyed(JSON.parse(embed.components)),
    });
    const answer = await awaitAnswer((text) => text.trim().length > 0, QUERY_TIME);
    if (!db.embed(home.key, embed.message_id)) return; // it ended meanwhile
    const words = (answer ?? '').trim().replace(/\s+/g, ' ');
    const query = (words.toLowerCase().startsWith(prefix.toLowerCase()) ? words.slice(prefix.length) : words).trim().slice(0, room(server, who.id)).trim();
    return query ? show(0, { back: shown, query }) : show(Number(shown));
  },
};
