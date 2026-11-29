import { GLOBAL } from '../embeds.js';
import { tag } from './botchannel.js';

export default {
  name: 'embeds',
  description: "Havoc's live embeds here: command, owner, channel, status and a link to each",
  admin: true,
  async run({ prefix, server, embeds, reply }) {
    const rows = embeds.live(server);
    if (!rows.length) return reply('No live embeds here.');
    const client = server.client;
    const names = await client.namesOf([...new Set(rows.map((r) => r.user_id))]);
    const lines = rows.map((r) => {
      const channel = client.channelById(r.channel_id);
      const where = channel ? `${tag(channel)}${r.thread_id ? ' (thread)' : ''}` : '*unknown channel*';
      const link = channel ? ` · [jump](${client.url}/app.html?channel=${encodeURIComponent(channel.code)}&message=${r.message_id})` : '';
      const who = r.responds === GLOBAL ? 'anyone' : 'owner only';
      return `\`${prefix}${r.command}\` · **${names.get(r.user_id) ?? `User ${r.user_id}`}** · ${where} · ${r.status}, ${who} · last used <t:${Math.floor(r.active / 1000)}:R>${link}`;
    });
    return reply(`**Live embeds (${rows.length})**\n${lines.join('\n')}`);
  },
};
