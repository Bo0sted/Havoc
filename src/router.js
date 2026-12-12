// Turns a chat message into a command run. In order:
//   0. someone in AI mode (?ai on, src/ai.js) gets the AI instead: any
//      command but ?ai, and any message calling Havoc, goes to it (bot
//      channels still apply to non-admins; tried commands are logged 'denied').
//      A purchase the AI offers, once they say yes, comes back through here
//      as their ?shop command (`passthrough`), past this step
//   1. unknown commands (and ones switched off on this server, `exists`),
//      admin commands from non-admins, and in DMs anything not made for DMs
//      (`dm: true`) are ignored silently
//   2. once a server has bot channels, non-admins are ignored everywhere else
//      (DMs aside)
//   3. someone a manual-temporary embed is waiting on (a duel) is told to
//      finish it first; otherwise the command is taken up, which ends their
//      temporary embeds on that server (src/embeds.js), even if it's refused
//   4. ?remote: an admin's commands use another server's data (replies stay here)
//   5. economy commands refuse guests once, then ignore them for 12 hours
//   6. cooldowns (admins skip them), then the API's own limit (nobody skips it)
//   7. payday, if it's due (crew.js), and an event's gift the first time
//      someone uses one while it's on (events.js), then the command runs;
//      anything that goes wrong is logged to the console only
//   8. an economy command that gained or lost money (through `track`) counts
//      toward milestones (not while remote)
// Every real command goes into the command log (?logs) with how it went:
// 'denied' when step 1, 2, 3 or 5 stops it (unknown commands aren't
// logged), 'cooldown' at step 6, else 'ran', or 'error' if it threw. Money
// a command moves is logged under its name (src/reason.js, ?transactions).
// Commands in the economy category get db.linked, which follows ?link;
// everything else gets the plain db, so a link never reaches them.
// A command waiting on an answer (awaitAnswer) sees the person's messages first.
// A click on a live embed goes to its command's `interact`.
import { formatWait } from './duration.js';
import { chunks } from './chunks.js';
import { countCommand } from './milestones.js';
import { tracker } from './earnings.js';
import { payday } from './crew.js';
import { celebrate } from './events.js';
import { because } from './reason.js';

const GUEST_BLOCK = 12 * 3_600_000;
const GUEST_REPLY = 'Guest accounts are unable to use economy commands';
const FAILED_REPLY = 'Something went wrong (and not the fun kind of explosion).';

export function createRouter({ prefix, commands, servers, db, cooldowns, reminders, embeds, ai }) {
  const byName = new Map();
  for (const cmd of commands) for (const n of [cmd.name, ...(cmd.aliases ?? [])]) byName.set(n, cmd);

  // Admin (home server + user id) → the server their commands run on.
  const remotes = new Map();
  const remoteKey = (home, userId) => `${home.key}\n${userId}`;

  // Someone's answer in one channel/thread → the check waiting for it,
  // which returns true when it takes the message.
  const waiting = new Map();
  const answerKey = (home, channelCode, threadId, userId) => `${home.key}\n${channelCode}\n${threadId ?? ''}\n${userId}`;

  // Resolves with the next message under `key` that `accepts` takes, or
  // null after `ms`. Other messages go on as usual.
  const answerFor = (key, accepts, ms) => new Promise((resolve) => {
    const check = (answer) => accepts(answer) && (finish(answer), true);
    const finish = (value) => {
      clearTimeout(timer);
      if (waiting.get(key) === check) waiting.delete(key);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), ms);
    waiting.set(key, check);
  });

  // `dm` is the DM or group DM it came from, or undefined in a server channel.
  async function handle(home, { channelCode, message, threadId, dm, passthrough = false }) {
    const text = (message.content || '').trim();
    if (!passthrough && waiting.get(answerKey(home, channelCode, threadId, message.user_id))?.(text)) return;
    const prefixed = text.toLowerCase().startsWith(prefix.toLowerCase());
    const [word, ...args] = text.slice(prefix.length).trim().split(/\s+/);
    const named = prefixed ? byName.get((word || '').toLowerCase()) : undefined;
    // A command switched off on this server (?snipe while sniping is off)
    // is unknown everywhere: no reply, no log, no AI mode, no cooldown.
    const cmd = named && (named.exists?.(home, { db, args, isAdmin: home.admins.has(message.user_id) }) ?? true) ? named : undefined;
    if (!passthrough && !dm && cmd?.name !== 'ai' && ai.on(home, message.user_id) && (cmd || (await ai.calls(home, channelCode, message)))) {
      return converse(home, { channelCode, message, threadId, cmd });
    }
    if (!cmd) return;

    const userId = message.user_id;
    const isAdmin = home.admins.has(userId);
    const channel = home.client.channel(channelCode);
    // In a DM only the command's name is kept, never what follows it (a
    // reminder's text, say).
    const log = (status) => db.logCommand(home.key, userId, {
      name: message.username ?? '', command: cmd.name, text: dm ? word : text.slice(prefix.length).trim(), channelId: dm ? null : channel?.id ?? null, status,
    });
    if (dm && !cmd.dm) return log('denied');
    // A subcommand can be for admins only (e.g. ?snipe settings).
    if ((cmd.admin || cmd.adminFor?.(args)) && !isAdmin) return log('denied');
    if (!isAdmin && !dm && !inBotChannel(home, channel)) return log('denied');

    const server = (isAdmin && cmd.name !== 'remote' && remotes.get(remoteKey(home, userId))) || home;
    const remote = server !== home;
    const postParts = (fields, opts) => embeds.post(home, { channelCode, threadId, message, command: cmd.name }, fields, opts);
    const out = output(home, { channelCode, message, threadId }, remote && server.name, prefix, postParts);
    const busy = embeds.busy(home, userId);
    if (busy) {
      log('denied');
      return out.reply(`You're in the middle of \`${prefix}${busy.command}\`. Other commands wait until it's over.`).catch(() => {});
    }
    embeds.endFor(home, userId).catch((err) => console.error(`[${home.name}] Ending embeds failed:`, err));
    const data = cmd.category === 'economy' ? db.linked : db;

    let ran = null;
    try {
      if (cmd.economy && !isAdmin && (await refuseGuest(home, userId, channelCode, out))) return log('denied');
      if (!isAdmin) {
        // A subcommand can have a cooldown of its own (e.g. ?bet record).
        const timed = cmd.cooldownFor?.(args) ?? cmd;
        const wait = cooldowns.take(server.key, timed, userId);
        if (wait) {
          log('cooldown');
          return await out.reply(timed.cooldownText?.(formatWait(wait)) ?? `⏳ Slow down! Try \`${prefix}${timed.name}\` again in ${formatWait(wait)}.`);
        }
      }
      const busy = cooldowns.takeGlobal(cmd);
      if (busy) {
        log('cooldown');
        return await out.reply(`⏳ Everyone wants \`${prefix}${cmd.name}\` right now! It's free again in ${formatWait(busy)}.`);
      }
      ran = log('ran');
      const paid = cmd.economy && !remote && because('payday', () => payday(data, server.key, userId));
      if (paid) await out.reply(paid);
      const gift = cmd.economy && !remote && because('event', () => celebrate(data, server.key, userId));
      if (gift) await gift(out);
      const track = tracker(data, server.key, userId);
      await because(cmd.name, () => cmd.run({
        cmd, prefix, args, message, channel, threadId, dm: dm ?? null, isAdmin, remote, home, server, db: data, cooldowns, commands, servers, track, reminders, embeds, ai,
        // Whether NSFW is on (?nsfw) where the replies land, even while remote.
        nsfw: db.nsfw(home.key),
        // The person running it, or null while remote: their id on this
        // server means someone else (or no one) on the other one.
        user: remote ? null : { id: userId, name: message.username, avatar: message.avatar },
        // The id of the message this one is a reply to, or null.
        replyTo: message.reply_to ?? null,
        findMember: (name) => server.client.findMember(name, remote ? undefined : channelCode),
        isGuest: (id) => server.client.isGuest(id, remote ? undefined : channelCode),
        // Resolves with this person's next message here that `accepts`
        // takes, or null after `ms`. Other messages go on as usual.
        awaitAnswer: (accepts, ms) => answerFor(answerKey(home, channelCode, threadId, userId), accepts, ms),
        remotes: { get: () => remotes.get(remoteKey(home, userId)) ?? null, set: (s) => remotes.set(remoteKey(home, userId), s), clear: () => remotes.delete(remoteKey(home, userId)) },
        ...out,
      }));
      if (cmd.economy && track.didMove && !remote) await milestone(home, { channelCode, message, threadId });
    } catch (err) {
      console.error(`[${home.name}] ${prefix}${cmd.name} failed:`, err);
      if (ran) db.commandFailed(ran);
      out.reply(FAILED_REPLY).catch(() => {});
    }
  }

  // The AI answers someone in AI mode, as a reply to their message. A command
  // they tried is logged as 'denied', since it didn't run.
  async function converse(home, { channelCode, message, threadId, cmd }) {
    const userId = message.user_id;
    const isAdmin = home.admins.has(userId);
    const channel = home.client.channel(channelCode);
    if (!isAdmin && !inBotChannel(home, channel)) return;
    if (cmd) {
      const text = message.content.trim().slice(prefix.length).trim();
      db.logCommand(home.key, userId, { name: message.username ?? '', command: cmd.name, text, channelId: channel?.id ?? null, status: 'denied' });
    }
    const { reply } = output(home, { channelCode, message, threadId }, null, prefix, null);
    try {
      await ai.answer(home, {
        channelCode, threadId, message, cmd, isAdmin, reply,
        confirm: (accepts, ms) => answerFor(answerKey(home, channelCode, threadId, userId), accepts, ms),
        run: (text) => handle(home, { channelCode, threadId, message: { ...message, content: `${prefix}${text}` }, passthrough: true }),
      });
    } catch (err) {
      console.error(`[${home.name}] AI mode failed:`, err);
      reply(FAILED_REPLY).catch(() => {});
    }
  }

  // A milestone reached is paid at once and announced with a ping: its own
  // message (not a reply, not silent) where the command was typed.
  async function milestone(home, { channelCode, message, threadId }) {
    const congrats = because('milestone', () => countCommand(db.linked, home.key, message.user_id));
    if (!congrats) return;
    const login = await home.client.loginName(message.user_id, channelCode);
    home.client.send(channelCode, congrats(`@${login ?? message.username}`), { threadId, silent: false });
  }

  // With no bot channels set, every channel counts.
  function inBotChannel(home, channel) {
    const ids = db.botChannels(home.key);
    return !ids.length || ids.includes(channel?.id);
  }

  // Guests get one refusal, then nothing for 12 hours. True when refused.
  async function refuseGuest(home, userId, channelCode, out) {
    if (db.blockedUntil(home.key, userId) > Date.now()) return true;
    if (!(await home.client.isGuest(userId, channelCode))) return false;
    db.blockGuest(home.key, userId, Date.now() + GUEST_BLOCK);
    await out.reply(GUEST_REPLY);
    return true;
  }

  // A click or pick on a live embed's buttons, dropdowns, sliders or
  // toggles, answered by the `interact` of the command that posted it.
  // Clicks the embed doesn't take (it ended, or isn't theirs) are ignored.
  // `awaitAnswer` waits for the clicker's next message where the embed is,
  // as in a command's run; `ephemeral` replies to the embed with parts
  // ({ embeds, components }) only the clicker sees, which Haven never keeps;
  // `post` replies to it with parts everyone sees (not kept live); `modal`
  // answers a click with a form (src/haven.js openModal), whose answers come
  // back here as an interaction of type modal_submit.
  async function interact(home, { interaction }) {
    const embed = embeds.click(home, interaction);
    const cmd = embed && byName.get(embed.command);
    if (!cmd?.interact) return;
    const code = home.client.channelById(embed.channel_id)?.code;
    try {
      await because(cmd.name, () => cmd.interact({
        prefix, commands, servers, home, embed, interaction, db: cmd.category === 'economy' ? db.linked : db,
        edit: (parts) => embeds.edit(home, embed, parts),
        end: (parts) => embeds.end(home, embed, parts),
        ephemeral: (parts) => code && home.client.post(code, { content: '', ...parts, ephemeral: true, recipientId: interaction.user.id }, { replyTo: embed.message_id, threadId: embed.thread_id }),
        post: (parts) => code && home.client.post(code, { content: '', ...parts }, { replyTo: embed.message_id, threadId: embed.thread_id }),
        modal: (form) => home.client.openModal(interaction.id, form),
        awaitAnswer: (accepts, ms) => answerFor(answerKey(home, code, embed.thread_id, interaction.user.id), accepts, ms),
      }));
    } catch (err) {
      console.error(`[${home.name}] ${prefix}${cmd.name} button failed:`, err);
    }
  }

  return { handle, interact };
}

// Replies go where the command was typed (channel, topic or thread) as
// replies to it. While remote, every reply starts with a reminder, and an
// image that doesn't follow one of those gets the reminder before it.
function output(home, { channelCode, message, threadId }, remoteName, prefix, postParts) {
  const where = { replyTo: message.id, threadId };
  const note = remoteName ? `🛰️ *Remote: running on **${remoteName}***\n` : '';
  let noted = false;
  return {
    // `content` is text, or a list of sections that each stay on one page.
    reply: async (content) => {
      noted = true;
      const text = Array.isArray(content) ? [note + content[0], ...content.slice(1)] : note + content;
      for (const piece of chunks(text)) home.client.send(channelCode, piece, where);
    },
    // A reply that can be changed later: resolves with edit(content). If
    // the edit can't happen, the new text is sent as a reply to the command,
    // unless it's only progress ({ quiet: true }), which is dropped instead.
    replyEditable: async (content) => {
      noted = true;
      const id = await home.client.sendForEdit(channelCode, note + content, where);
      return async (next, { quiet = false } = {}) => {
        if (id && (await home.client.edit(channelCode, id, note + next))) return;
        if (!quiet) home.client.send(channelCode, note + next, where);
      };
    },
    // A reply of embeds and components ({ embeds, components }) with no text
    // of its own, except the remote reminder, kept live for clicks
    // (src/embeds.js; `opts` is { status, responds, players }). Resolves with
    // its message id, or null. Not for DMs: Haven ignores clicks there.
    replyParts: async (parts, opts) => {
      noted = true;
      return postParts({ content: note.trim(), ...parts }, opts);
    },
    // replyEditable for embeds with nothing to click (so not kept live):
    // resolves with edit(parts). If the edit can't happen, the new embeds are
    // sent as a reply instead, unless they're only progress ({ quiet: true }).
    replyEditableParts: async (parts) => {
      noted = true;
      const id = await postParts({ content: note.trim(), ...parts });
      return async (next, { quiet = false } = {}) => {
        if (id && (await home.client.editParts(id, next))) return;
        if (!quiet) postParts({ content: note.trim(), ...next });
      };
    },
    replyImage: async (buffer, filename, mime) => {
      if (note && !noted) home.client.send(channelCode, note.trim(), where);
      noted = false;
      await home.client.sendImage(channelCode, buffer, filename, mime, where);
    },
    // An image that's the same every time (`key`): uploaded once, then reposted.
    replyImageOnce: async (key, buffer, filename, mime) => {
      if (note && !noted) home.client.send(channelCode, note.trim(), where);
      noted = false;
      await home.client.sendImageOnce(channelCode, key, buffer, filename, mime, where);
    },
    // Text with an image that's the same every time under it, in one
    // message: Haven draws an /uploads/ link on a line of its own as the picture.
    replyWithImageOnce: async (content, key, buffer, filename, mime) => {
      noted = true;
      const url = await home.client.uploadOnce(key, buffer, filename, mime);
      home.client.send(channelCode, `${note}${content}\n${url}`, where);
    },
    // A message that notifies `member` ({ id, name }): its own message where
    // the command was typed, not silent and not a reply (a reply would
    // notify the person who typed the command too). `build` gets the @mention.
    ping: async (member, build) => {
      const login = await home.client.loginName(member.id, channelCode);
      home.client.send(channelCode, note + build(`@${login ?? member.name}`), { threadId, silent: false });
    },
    notHere: async () => {
      noted = true;
      home.client.send(channelCode, `${note}That one acts on you, so it can't run remotely. Name someone instead, or type \`${prefix}remote\` to come back.`, where);
    },
  };
}
