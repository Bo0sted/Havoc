// ?snipe: the newest deleted message in this channel, or someone's
// (src/snipes.js), in an embed with their name, picture and colour, its
// pictures in it and its videos in their own messages after. Whoever was
// sniped can reply `?snipe delete` to it to take it down.
import { findTarget } from '../members.js';
import { byline, picture } from '../byline.js';
import { lastDeleted, linkOf, posted, postOf, unpost } from '../snipes.js';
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

export default {
  name: 'snipe',
  category: 'fun',
  usage: ['', '<user>', 'delete'],
  description: "the last deleted message in this channel, or someone's; reply `delete` to a snipe of yours to take it down",
  cooldown: 5_000,
  async run({ prefix, args, message, channel, threadId, home, replyTo, reply, replyParts }) {
    if (args.length === 1 && args[0].toLowerCase() === 'delete') {
      if (!replyTo) return reply(`Reply to the snipe of your message with \`${prefix}snipe delete\` to delete it.`);
      const post = postOf(home.key, replyTo);
      if (!post) return reply("That isn't a snipe. Reply to the snipe of your message instead.");
      if (post.message.userId !== message.user_id) return reply(`${pick(NOT_YOURS)} (only **${post.message.name}** can delete that snipe)`);
      unpost(post);
      let failed = false;
      for (const id of post.ids) if (id && !(await home.client.deleteMessage(post.code, id))) failed = true;
      return failed ? reply("I couldn't delete all of that snipe.") : undefined;
    }

    let member = null;
    if (args.length) {
      const found = await findTarget((name) => home.client.findMember(name, channel.code), args);
      if (!found.member) return reply(`I can't find anyone called **${found.query}** here.`);
      member = found.member;
    }
    const sniped = lastDeleted(home.key, channel.code, member?.id);
    if (!sniped) return reply(member ? `**${member.name}** has nothing to snipe here.` : "There's nothing to snipe here.");

    const pictures = [];
    const videos = [];
    const notes = [];
    for (const file of sniped.files) {
      const link = await linkOf(home.client, file);
      if (!file.name) {
        if (link) pictures.push(link);
        else notes.push("🖼️ A picture that couldn't be kept");
      } else if (link) {
        videos.push(`[file:${file.name.replace(/[\]\n]/g, '')}](${link}|${size(file.size)})`);
      } else {
        notes.push(`${file.video ? '🎬' : '📎'} ${file.name}`);
      }
    }
    const text = sniped.lines.filter((line) => {
      const url = line.trim();
      if (!LINKED.test(url) || !picture(url)) return true;
      pictures.push(url);
      return false;
    }).join('\n').trim();

    const body = [text.slice(0, 3_500), ...notes].filter(Boolean).join('\n');
    const deleted = `Deleted <t:${stamp(sniped.deletedAt)}:R>`;
    const top = await byline(home.client, { id: sniped.userId, name: sniped.name, avatar: sniped.avatar }, channel.code);
    // Past the first picture, each gets an embed of its own (10 at most).
    const embeds = [
      { ...top, description: body ? `${body}\n\n${deleted}` : deleted, ...(pictures[0] && { image: { url: pictures[0] } }) },
      ...pictures.slice(1, 10).map((url) => ({ ...(top.color !== undefined && { color: top.color }), image: { url } })),
    ];
    embeds.at(-1).footer = { text: `Tip: The author of this message may reply with ${prefix}snipe delete and this message will get deleted.` };

    const ids = [await replyParts({ embeds })];
    for (const line of videos) ids.push(await home.client.sendForEdit(channel.code, line, { replyTo: message.id, threadId }));
    posted(home.key, channel.code, sniped, ids);
  },
};
