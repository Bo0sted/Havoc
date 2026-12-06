import { matchAnswer } from '../answers.js';

// AI mode for whoever types it, on this server only: while it's on, the AI
// answers them (src/ai.js) and their other commands don't run. It's kept
// while the AI itself is off, and starts again when the AI is back.
export default {
  name: 'ai',
  usage: ['', 'on', 'off'],
  category: 'fun',
  description: 'AI mode: Havoc answers you with AI when you ping it, reply to it or say its name, and your other commands stop until `?ai off`',
  cooldown: 5_000,
  async run({ prefix, args, home, remote, db, ai, user, reply }) {
    if (remote) return reply(`\`${prefix}ai\` only changes you on the server you're on. Type \`${prefix}remote\` to come back first.`);
    const on = db.aiMode(home.key, user.id);
    const online = ai.online();
    const state = online ? 'The AI is online.' : `The AI is offline right now${on ? ', so your commands still work' : ''}.`;
    if (!args.length) {
      return reply(`🧠 AI mode is **${on ? 'on' : 'off'}** for you on **${home.name}**. ${state} Turn it ${on ? 'off' : 'on'} with \`${prefix}ai ${on ? 'off' : 'on'}\`.`);
    }
    const pick = args.length === 1 ? matchAnswer(args[0], ['on', 'off']) : null;
    if (!pick) return reply(`Usage: \`${prefix}ai\`, \`${prefix}ai on\` or \`${prefix}ai off\``);
    if (!db.setAiMode(home.key, user.id, pick === 'on')) return reply(`AI mode is already ${pick} for you.`);
    if (pick === 'off') return reply('🧠 AI mode is off. Your commands work again.');
    return reply(online
      ? `🧠 AI mode is on. Ping me, reply to me or say my name and I'll answer. Your other commands won't work until \`${prefix}ai off\`.`
      : "🧠 AI mode is saved as on, but the AI is offline right now, so your commands still work. AI mode starts as soon as it's back.");
  },
};
