// ?snipe: the newest deleted message where it's typed (a channel, a thread,
// or a DM or group DM), or someone's (src/snipes.js), with its pictures and
// videos, all in one message. In a channel it's an embed with their name,
// picture and colour; DM replies stay text, since only a message's text is
// end-to-end encrypted. Their id is shown beside their name, so whoever was
// sniped can reply `?snipe delete` to it to take it down, restarts or not.
import { findTarget } from '../members.js';
import { byline, picture } from '../byline.js';
import { threadOf, take, forget, linkOf } from '../snipes.js';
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
const stamp = (ms) => Math.ceil(ms / 1000);
const TIP = 'Tip: The author of this message may reply with';

// Whose snipe one of Havoc's messages is, as { id, name } from the
// "Sam (123)" at its top, or null when it isn't a snipe. `text` is its
// text, opened first in a DM.
function ownerOf(snipe, text) {
  const embed = snipe.embeds?.[0];
  const isSnipe = embed ? snipe.embeds.at(-1).footer?.text?.startsWith(TIP) : text.includes(`-# ${TIP}`);
  const top = embed ? /^(.*) \((\d+)\)$/.exec(embed.author?.name ?? '') : /^\*\*(.*)\*\* \((\d+)\) · /.exec(text);
  return isSnipe && top ? { id: Number(top[2]), name: top[1] } : null;
}

export default {
  name: 'snipe',
  category: 'fun',
  usage: ['', '<user>', 'delete'],
  description: "the last deleted message here, or someone's; reply `delete` to a snipe of yours to take it down",
  cooldown: 5_000,
  dm: true,
  async run({ prefix, args, message, channel, threadId, dm, home, replyTo, reply, replyParts }) {
    const code = dm?.code ?? channel.code;
    if (args.length === 1 && args[0].toLowerCase() === 'delete') {
      if (!replyTo) return reply(`Reply to the snipe of your message with \`${prefix}snipe delete\` to delete it.`);
      const snipe = await home.client.messageById(code, replyTo);
      const text = snipe && dm ? await home.client.encryption.open(dm, snipe).catch(() => null) : snipe?.content;
      const owner = snipe?.user_id === home.client.user.id ? ownerOf(snipe, text ?? '') : null;
      if (!owner) return reply("That isn't a snipe. Reply to the snipe of your message instead.");
      if (owner.id !== message.user_id) return reply(`${pick(NOT_YOURS)} (only **${owner.name}** can delete that snipe)`);
      if (!(await home.client.deleteMessage(code, replyTo))) return reply("I couldn't delete that snipe.");
      return;
    }

    // Someone the member list doesn't have (in a DM, or gone since) is
    // matched by the name they had.
    let found = null;
    let matches;
    if (args.length) {
      found = await findTarget((name) => home.client.findMember(name, code), args);
      const name = found.query.toLowerCase();
      matches = found.member ? (m) => m.userId === found.member.id : (m) => m.name.toLowerCase() === name;
    }
    const sniped = take(home.key, code, threadOf(threadId, message.id), matches);
    if (!sniped) {
      if (!found) return reply("There's nothing to snipe here.");
      return reply(found.member ? `**${found.member.name}** has nothing to snipe here.` : `I can't find anyone called **${found.query}** here.`);
    }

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
    forget(sniped);

    const deleted = `Deleted <t:${stamp(sniped.deletedAt)}:R>`;
    const tip = `${TIP} ${prefix}snipe delete and this message will get deleted.`;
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
      ...pictures.slice(1, 10).map((url) => ({ ...(top.color !== undefined && { color: top.color }), image: { url } })),
    ];
    embeds.at(-1).footer = { text: tip };
    // Videos are the message's text, which Haven shows above its embeds.
    return replyParts({ content: videos.join('\n'), embeds });
  },
};
