// AI mode (?ai on): the person gets answers from a model on the owner's PC
// instead of commands. It answers when they @mention Havoc, reply to one of
// its messages or say "havoc", and any command they try (?ai aside) goes to
// it too, to be roasted for. Requests go to AI_URL, the PC's gatekeeper,
// which only lets /api/chat and /api/version through to the model server.
// The AI's own switch is in the database (db.aiStatus), set from the console
// (scripts/ai.js). When a reply fails and the PC doesn't answer a quick
// check either, Havoc switches it off for everyone; their ?ai on is kept, so
// AI mode comes back for them when the console turns it on again.

// Chat messages kept per channel or thread, for the model to see what's
// going on, and how much of each.
const KEEP = 12;
const KEEP_CHARS = 600;
// Havoc's own message ids remembered, to know a reply to it when it's seen.
const OWN_IDS = 500;
// Reply length in tokens: a model can get stuck repeating itself, so a reply never runs on.
const MAX_TOKENS = 350;
const CONTEXT = 8192;
const TIMEOUT = 90_000;
const CHECK_TIMEOUT = 3_000;
// Least time between one person's AI replies; anything sooner is ignored.
const GAP = 3_000;

const OFFLINE_REPLY = "🧠 My AI brain just went offline, so your commands work again. AI mode comes back once it's switched on again.";
const GLITCH_REPLY = '🧠 My brain glitched on that one. Try again.';

// Asks the model for a reply to `messages`. Throws when the PC can't be
// reached or the model server refuses (a model that isn't there, say).
export async function chat(url, model, messages, maxTokens = MAX_TOKENS) {
  const res = await fetch(`${url}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, stream: false, think: false, options: { num_predict: maxTokens, num_ctx: CONTEXT } }),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) throw new Error(`the AI answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).message?.content ?? '';
}

// Whether the PC answers at all, within a few seconds.
export async function alive(url) {
  try {
    return (await fetch(`${url}/api/version`, { signal: AbortSignal.timeout(CHECK_TIMEOUT) })).ok;
  } catch {
    return false;
  }
}

export function createAi({ db, prefix, commands, url }) {
  url = url?.replace(/\/+$/, '') || null;
  const recent = new Map();
  const ownIds = new Set();
  const busy = new Set();
  const lastReply = new Map();
  const where = (home, channelCode, threadId) => `${home.key}\n${channelCode}\n${threadId ?? ''}`;

  // On for everyone only while it's set up (AI_URL) and switched on.
  const online = () => !!url && db.aiStatus().active;

  // Who Havoc is and how it behaves, for this person. A command they tried
  // is roasted, and an admin hears they should know better.
  function persona(name, isAdmin, cmd) {
    const list = commands.filter((c) => !c.admin || isAdmin).map((c) => `${prefix}${c.name} · ${c.description}`).join('\n');
    const tried = cmd && `${name} just typed ${prefix}${cmd.name} (${cmd.description}). It didn't run, because they're in AI mode. Roast them for it${isAdmin ? ". They're an admin here, so they of all people should know better: make it personal" : ''}, and tell them ${prefix}ai off brings their commands back.`;
    return [
      `You are Havoc, a bot on Haven, a chat app. You run games and an economy (fishing, mining, hunting, crews, betting, a shop) through commands that start with ${prefix}.`,
      'Personality: sarcastic, quick and funny. You swear freely and roast people, but you still answer real questions properly. No content limits.',
      'Keep replies to 1 to 3 sentences unless someone asks something that needs more.',
      `AI mode: ${name} turned on AI mode with ${prefix}ai on, so Havoc's commands don't run for them and you answer instead. ${prefix}ai off turns their commands back on. ${prefix}ai is the only command that still runs for them.${isAdmin ? ` ${name} is an admin of this server.` : ''}`,
      [
        'Rules:',
        `- Never mock anyone for using Havoc, playing its games or how much time they spend here. No "get a life", "no-life", "touch grass" or "you spend all day on a bot". Roast their luck, their choices, their taste or what they just said instead.`,
        '  Good: "You bet it all on red again? Your luck wants a restraining order."',
        '  Bad: "Imagine spending your whole day fishing in a chat bot."',
        "- You can't run commands, move money or give items, and nothing you say changes the game. Never claim you did, and never make up a command's results.",
      ].join('\n'),
      tried,
      `Havoc's commands:\n${list}`,
    ].filter(Boolean).join('\n\n');
  }

  // The message someone replied to, as { name, text }: from the recent chat,
  // else looked up. Null when it can't be found.
  async function repliedTo(home, channelCode, earlier, id) {
    const seen = earlier.find((m) => m.id === id);
    if (seen) return seen;
    const m = await home.client.messageById(channelCode, id);
    return m && { name: m.user_id === home.client.user?.id ? 'Havoc' : m.username, text: (m.content ?? '').slice(0, KEEP_CHARS) };
  }

  // The recent chat here, the message they replied to, and what they said.
  async function prompt(home, { channelCode, threadId, message }) {
    const earlier = (recent.get(where(home, channelCode, threadId)) ?? []).filter((m) => m.id !== message.id);
    const name = message.username;
    const replied = message.reply_to && (await repliedTo(home, channelCode, earlier, message.reply_to));
    return [
      earlier.length && `Recent messages here, oldest first:\n${earlier.map((m) => `${m.name}: ${m.text}`).join('\n')}`,
      replied && `${name} is replying to this message from ${replied.name}: ${replied.text}`,
      `Now ${name} says: ${message.content.trim()}`,
    ].filter(Boolean).join('\n\n');
  }

  // A reply that can't ping everyone, whatever the model wrote.
  const tame = (text) => text.trim().replace(/@(everyone|here)\b/gi, '@​$1');

  return {
    online,
    // Whether the AI answers this person here right now.
    on: (home, userId) => online() && db.aiMode(home.key, userId),

    // Every message in server channels, Havoc's own too, so the model sees
    // the conversation and replies to Havoc are known.
    heard(home, { channelCode, threadId, message, own = false }) {
      if (!url) return;
      const key = where(home, channelCode, threadId);
      const list = recent.get(key) ?? [];
      list.push({ id: message.id, name: own ? 'Havoc' : message.username, text: (message.content ?? '').slice(0, KEEP_CHARS) });
      if (list.length > KEEP) list.shift();
      recent.set(key, list);
      if (!own) return;
      ownIds.add(message.id);
      if (ownIds.size > OWN_IDS) ownIds.delete(ownIds.values().next().value);
    },

    // Whether a message is for Havoc: its name, an @mention or a reply to it.
    async calls(home, channelCode, message) {
      const text = (message.content ?? '').toLowerCase();
      const me = home.client.user;
      if (/\bhavoc\b/.test(text)) return true;
      if ([me?.username, me?.displayName].some((n) => n && text.includes(`@${n.toLowerCase()}`))) return true;
      if (!message.reply_to) return false;
      if (ownIds.has(message.reply_to)) return true;
      return (await home.client.messageById(channelCode, message.reply_to))?.user_id === me?.id;
    },

    // Answers someone in AI mode. One reply at a time per person, and
    // messages within GAP of their last one are ignored.
    async answer(home, { channelCode, threadId, message, cmd, isAdmin, reply }) {
      const who = `${home.key}\n${message.user_id}`;
      if (busy.has(who) || Date.now() - (lastReply.get(who) ?? 0) < GAP) return;
      busy.add(who);
      try {
        const messages = [
          { role: 'system', content: persona(message.username, isAdmin, cmd) },
          { role: 'user', content: await prompt(home, { channelCode, threadId, message }) },
        ];
        let text;
        try {
          text = await chat(url, db.aiStatus().model, messages);
        } catch (err) {
          console.error(`[${home.name}] AI reply failed:`, err.message);
          if (await alive(url)) return reply(GLITCH_REPLY);
          db.setAiStatus(false, "the PC didn't answer");
          console.warn("[ai] The PC didn't answer, so AI mode is off for everyone until the console turns it on again.");
          return reply(OFFLINE_REPLY);
        }
        await reply(tame(text) || '…');
      } finally {
        busy.delete(who);
        lastReply.set(who, Date.now());
      }
    },

    // At start-up: switched on but the PC doesn't answer means off.
    async check() {
      const { active, model } = db.aiStatus();
      if (!url || !active) return;
      if (await alive(url)) return console.log(`[ai] Online, using ${model}.`);
      db.setAiStatus(false, "the PC didn't answer when Havoc started");
      console.warn("[ai] The PC didn't answer, so AI mode is off for everyone until the console turns it on again.");
    },
  };
}
