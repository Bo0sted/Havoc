// ?esnipe: every version of the most recently edited message where it's
// typed, or someone's (src/snipes.js): as posted, then each edit, with
// when. Text only. Shown once: the next ?esnipe shows the edited message
// before it, and the shown one starts a new history if edited again (it
// can still be sniped). In a channel it's an embed like ?snipe's, paged
// when long; DM replies stay text. Exists only where sniping is on (?snipe settings).
import { byline } from '../byline.js';
import { pageButtons } from '../pager.js';
import { threadOf, takeEdits, keepPages, pagesOf } from '../snipes.js';
import { sniping, stamp, tipFor, takeDown, whoIn, nothing } from './snipe.js';

const VERSION_CHARS = 3_000; // a version's text in an embed
const PAGE_CHARS = 3_500; // a page, never splitting a version
const DM_CHARS = 1_600; // every version shown in a DM together
const DM_VERSION_CHARS = 1_000;

const times = (n) => `${n} ${n === 1 ? 'time' : 'times'}`;
const heading = (v) => `**${v.n ? `Edit ${v.n}` : 'Original'}** · <t:${stamp(v.at)}:R>`;
const textOf = (v, max) => v.lines.join('\n').trim().slice(0, max) || '*No text*';

// Each version as its own block, oldest first.
const blocks = (versions, max) => versions.map((v) => `${heading(v)}\n${textOf(v, max)}`);

// The versions as pages of up to PAGE_CHARS, `end` closing the last one.
function paginate(list, end) {
  const pages = [];
  let page = '';
  for (const block of list) {
    if (page && page.length + block.length + 2 > PAGE_CHARS) {
      pages.push(page);
      page = '';
    }
    page = page ? `${page}\n\n${block}` : block;
  }
  pages.push(end ? `${page}\n\n${end}` : page);
  return pages;
}

// One page as an embed, with Previous / Next when there are more.
function view({ top, title, pages, tip }, page) {
  return {
    embeds: [{ ...top, title, description: pages[page], footer: { text: tip } }],
    ...(pages.length > 1 && { components: [{ type: 1, components: pageButtons(page, pages.length, (action) => `esnipe:${page}:${action}`) }] }),
  };
}

export default {
  name: 'esnipe',
  category: 'fun',
  usage: ['', '<user>', 'delete'],
  description: "every version of the last edited message here, or someone's; reply `delete` to an esnipe of yours to take it down",
  cooldown: 5_000,
  dm: true,
  exists: sniping,
  async run(ctx) {
    const { prefix, args, message, channel, threadId, dm, home, reply, replyParts } = ctx;
    const code = dm?.code ?? channel.code;
    if (args.length === 1 && args[0].toLowerCase() === 'delete') return takeDown(ctx, code, 'esnipe');

    const { found, matches } = await whoIn(home, code, args);
    const edited = takeEdits(home.key, code, threadOf(threadId, message.id), matches);
    if (!edited) return reply(nothing(found, 'esnipe'));

    const title = `Edited ${times(edited.versions.at(-1).n)}`;
    const deleted = edited.deletedAt ? `Deleted <t:${stamp(edited.deletedAt)}:R>` : '';
    const tip = tipFor(prefix, 'esnipe');
    if (dm) {
      // One message under Haven's 2,000 characters: the newest versions that fit.
      const list = blocks(edited.versions, DM_VERSION_CHARS);
      const kept = [];
      let used = 0;
      for (const block of list.reverse()) {
        if (kept.length && used + block.length > DM_CHARS) break;
        kept.unshift(block);
        used += block.length + 2;
      }
      const older = list.length - kept.length;
      const lines = [
        [`**${edited.name}** (${edited.userId})`, title, deleted].filter(Boolean).join(' · '),
        older ? `-# ${older} older ${older === 1 ? "version didn't" : "versions didn't"} fit` : '', kept.join('\n\n'),
        `-# ${tip}`, "-# 🔒 Message was sent as plain text so it's encrypted",
      ];
      return home.client.send(code, lines.filter(Boolean).join('\n'), { replyTo: message.id, threadId });
    }

    const top = await byline(home.client, { id: edited.userId, name: `${edited.name} (${edited.userId})`, avatar: edited.avatar }, code);
    const shown = { top, title, pages: paginate(blocks(edited.versions, VERSION_CHARS), deleted), tip };
    // The edits have left disk, so a paged one keeps its pages for its buttons.
    const id = await replyParts(view(shown, 0));
    if (id && shown.pages.length > 1) keepPages(home.key, id, shown);
  },
  // Previous or Next turns the message to that page, while its pages are kept.
  async interact({ home, interaction, edit }) {
    const [, page, action] = interaction.custom_id.split(':');
    const shown = pagesOf(home.key, interaction.message_id);
    if (!shown || action === 'count') return;
    const to = Math.min(Math.max(Number(page) + (action === 'next' ? 1 : -1), 0), shown.pages.length - 1);
    await edit(view(shown, to));
  },
};
