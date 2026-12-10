// ?snipe: the newest deleted message where it's typed (a channel, a thread,
// or a DM or group DM), or someone's (src/snipes.js), with its pictures and
// videos, all in one message. In a channel it's an embed with their name,
// picture and colour; DM replies stay text, since only a message's text is
// end-to-end encrypted. Their id is shown beside their name, so whoever was
// sniped can reply `?snipe delete` to it to take it down, restarts or not.
// Off on every server until an admin turns it on with `?snipe settings`
// (it covers ?esnipe too); until then ?snipe and ?esnipe don't exist there.
import { findTarget } from '../members.js';
import { byline, picture } from '../byline.js';
import { threadOf, take, forget, linkOf, clear } from '../snipes.js';
import { settingsMenu } from '../settings.js';
import { pick } from '../gather.js';

// Someone trying to delete a snipe of someone else's message.
const NOT_YOURS = [
  "🚫 Nice try, but you can't cover up someone else's crimes.",
  "🙅 That's not your mess to clean up.",
];
// A picture that was linked rather than uploaded (a GIF from the picker),
// which stays up when the message goes.
const LINKED = /^https:\/\/\S+\.(gif|png|jpe?g|webp)(\?\S*)?$/i;
const size = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export const stamp = (ms) => Math.ceil(ms / 1000);
const TIP = 'Tip: The author of this message may reply with';
// The footer under a snipe or an esnipe (`name`), which marks it as one.
export const tipFor = (prefix, name) => `${TIP} ${prefix}${name} delete and this message will get deleted.`;
const a = (name) => (name === 'esnipe' ? 'an esnipe' : 'a snipe');
const isSettings = (args) => ['settings', 'setting'].includes(args[0]?.toLowerCase());

const settings = settingsMenu({
  title: 'Snipe Settings',
  perServer: true,
  settings: {
    sniping: {
      label: 'Sniping',
      description: 'Whether deleted and edited messages here are kept for ?snipe and ?esnipe',
      flipped: (on, server) => (on ? `Sniping is now on for **${server.name}**` : `Sniping is now off for **${server.name}**, and everything kept here is forgotten`),
    },
  },
  get: (db, server) => new Set(db.sniping(server) ? ['sniping'] : []),
  // Off removes everything saved for that server at once (src/snipes.js).
  set: (db, server, userId, id, on) => {
    db.setSniping(server, on);
    if (!on) clear(server);
  },
});

// Whether ?snipe and ?esnipe exist where they're typed: only once sniping
// is on there, except ?snipe settings for admins.
export const sniping = (home, { db }) => db.sniping(home.key);

// Whose snipe or esnipe one of Havoc's messages is, as { id, name } from
// the "Sam (123)" at its top, or null when it isn't one. `text` is its
// text, opened first in a DM.
function ownerOf(snipe, text) {
  const embed = snipe.embeds?.[0];
  const isSnipe = embed ? snipe.embeds.at(-1).footer?.text?.startsWith(TIP) : text.includes(`-# ${TIP}`);
  const top = embed ? /^(.*) \((\d+)\)$/.exec(embed.author?.name ?? '') : /^\*\*(.*)\*\* \((\d+)\) · /.exec(text);
  return isSnipe && top ? { id: Number(top[2]), name: top[1] } : null;
}

// `?snipe delete` / `?esnipe delete` (`name`), as a reply to a snipe or an
// esnipe: takes it down, for the person shown in it only. Either kind
// works, since both footers start the same.
export async function takeDown({ prefix, message, dm, home, replyTo, embeds, reply }, code, name) {
  if (!replyTo) return reply(`Reply to the ${name} of your message with \`${prefix}${name} delete\` to delete it.`);
  const snipe = await home.client.messageById(code, replyTo);
  const text = snipe && dm ? await home.client.encryption.open(dm, snipe).catch(() => null) : snipe?.content;
  const owner = snipe?.user_id === home.client.user.id ? ownerOf(snipe, text ?? '') : null;
  if (!owner) return reply(`That isn't ${a(name)}. Reply to the ${name} of your message instead.`);
  if (owner.id !== message.user_id) return reply(`${pick(NOT_YOURS)} (only **${owner.name}** can delete that ${name})`);
  // A paged esnipe stops being live first, so the sweep never greys out a deleted message.
  await embeds.end(home, { message_id: replyTo });
  if (!(await home.client.deleteMessage(code, replyTo))) return reply(`I couldn't delete that ${name}.`);
}

// Who `?snipe <user>` means where it's typed, as { found, matches }: no
// one (anyone matches) without args. Someone the member list doesn't have
// (in a DM, or gone since) is matched by the name they had.
export async function whoIn(home, code, args) {
  if (!args.length) return { found: null, matches: undefined };
  const found = await findTarget((name) => home.client.findMember(name, code), args);
  const name = found.query.toLowerCase();
  return { found, matches: found.member ? (m) => m.userId === found.member.id : (m) => m.name.toLowerCase() === name };
}

// Nothing to snipe (or esnipe, `name`) here, for anyone or for `found`.
export function nothing(found, name) {
  if (!found) return `There's nothing to ${name} here.`;
  return found.member ? `**${found.member.name}** has nothing to ${name} here.` : `I can't find anyone called **${found.query}** here.`;
}

export default {
  name: 'snipe',
  category: 'fun',
  usage: ['', '<user>', 'delete'],
  description: "the last deleted message here, or someone's; reply `delete` to a snipe of yours to take it down",
  adminUsage: 'settings',
  adminDescription: 'turns ?snipe and ?esnipe on or off for this server; off by default, and while off nothing is kept',
  cooldown: 5_000,
  dm: true,
  exists: (home, { db, args, isAdmin }) => sniping(home, { db }) || (isAdmin && isSettings(args)),
  adminFor: isSettings,
  async run(ctx) {
    const { prefix, args, message, channel, threadId, dm, home, reply, replyParts } = ctx;
    // Anything after `settings` is ignored. While remote it's the other server's.
    if (isSettings(args)) {
      if (dm) return reply(`\`${prefix}snipe settings\` only works in a server's channels.`);
      return settings.show({ ...ctx, user: { id: message.user_id, name: message.username, avatar: message.avatar } });
    }
    const code = dm?.code ?? channel.code;
    if (args.length === 1 && args[0].toLowerCase() === 'delete') return takeDown(ctx, code, 'snipe');

    const { found, matches } = await whoIn(home, code, args);
    const sniped = take(home.key, code, threadOf(threadId, message.id), matches);
    if (!sniped) return reply(nothing(found, 'snipe'));

    const pictures = [];
    const videos = [];
    const notes = [];
    for (const file of sniped.files) {
      const link = await linkOf(home.client, file);
      if (!link) {
        notes.push(file.name ? `${file.video ? '🎬' : '📎'} ${file.name}` : "🖼️ A picture that couldn't be kept");
      } else if (file.sealed) {
        // Still encrypted with this DM's key, so it goes back the way Haven's app sent it.
        if (file.name) videos.push(`e2e-file:${JSON.stringify({ ...file.meta, url: link })}`);
        else pictures.push(`e2e-img:${file.mime}:${link}`);
      } else if (file.name) {
        videos.push(`[file:${file.name.replace(/[\]\n]/g, '')}](${link}|${size(file.size)})`);
      } else {
        pictures.push(link);
      }
    }
    forget(home.key, sniped);

    const deleted = `Deleted <t:${stamp(sniped.deletedAt)}:R>`;
    const tip = tipFor(prefix, 'snipe');
    if (dm) {
      // One message under Haven's 2,000 characters, so it's never split.
      // Pictures and videos go on lines of their own, which Haven shows as
      // the picture or a video player.
      const text = sniped.lines.join('\n').trim().slice(0, 1_000);
      const lines = [`**${sniped.name}** (${sniped.userId}) · ${deleted}`, text, ...notes, ...pictures, ...videos, `-# ${tip}`, "-# 🔒 Message was sent as plain text so it's encrypted"];
      return home.client.send(code, lines.filter(Boolean).join('\n'), { replyTo: message.id, threadId });
    }

    const text = sniped.lines.filter((line) => {
      const url = line.trim();
      if (!LINKED.test(url) || !picture(url)) return true;
      pictures.push(url);
      return false;
    }).join('\n').trim();
    const body = [text.slice(0, 3_500), ...notes].filter(Boolean).join('\n');
    const top = await byline(home.client, { id: sniped.userId, name: `${sniped.name} (${sniped.userId})`, avatar: sniped.avatar }, code);
    // Past the first picture, each gets an embed of its own (10 at most).
    const embeds = [
      { ...top, description: body ? `${body}\n\n${deleted}` : deleted, ...(pictures[0] && { image: { url: pictures[0] } }) },
      ...pictures.slice(1, 10).map((url) => ({ ...(top.color !== undefined && { color: top.color }), ...(top.color2 !== undefined && { color2: top.color2 }), image: { url } })),
    ];
    embeds.at(-1).footer = { text: tip };
    // Videos are the message's text, which Haven shows above its embeds.
    return replyParts({ content: videos.join('\n'), embeds });
  },
  // A flip of ?snipe settings' toggle.
  interact: (ctx) => settings.interact(ctx),
};
