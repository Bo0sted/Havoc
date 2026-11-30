import { matchAnswer } from '../answers.js';

// NSFW for the whole server it's typed on, and no other: Havoc's other
// servers keep their own setting. Commands see it as `nsfw` in ctx.
export default {
  name: 'nsfw',
  usage: ['', 'on', 'off'],
  description: 'whether NSFW posts (?reddit) are allowed on this server; off until turned on',
  admin: true,
  async run({ prefix, args, home, remote, db, reply }) {
    // It's about the server the posts land on, so never another one.
    if (remote) return reply(`\`${prefix}nsfw\` only changes the server you're on. Type \`${prefix}remote\` to come back first.`);
    const on = db.nsfw(home.key);
    if (!args.length) return reply(`🔞 NSFW is ${on ? 'on' : 'off'} on **${home.name}**. Turn it ${on ? 'off' : 'on'} with \`${prefix}nsfw ${on ? 'off' : 'on'}\`.`);
    const pick = args.length === 1 ? matchAnswer(args[0], ['on', 'off']) : null;
    if (!pick) return reply(`Usage: \`${prefix}nsfw\`, \`${prefix}nsfw on\` or \`${prefix}nsfw off\``);
    if (!db.setNsfw(home.key, pick === 'on')) return reply(`NSFW is already ${pick} on **${home.name}**.`);
    return reply(pick === 'on'
      ? `🔞 NSFW is now on for **${home.name}**: NSFW posts are allowed here. Other servers aren't affected.`
      : `🔞 NSFW is now off for **${home.name}**: NSFW posts are refused here again.`);
  },
};
