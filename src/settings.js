// A settings embed (?sell settings, ?hunt settings, ?snipe settings): on/off
// choices, all off by default, shown under the caller's picture and name
// (src/byline.js) as a line per setting, a Haven toggle first, then its label
// and what it does. Flipping one saves it, keeps the embed in step, and
// answers with Success! and what it now does, in a message only they see.
// `settings` is { id: { label, description, flipped(on, server) } }; `get`
// and `set` read and save them (db.sellSettings / db.setSellSetting and the
// like). They're saved on the caller's profile, or with `perServer` for the
// whole server whose data the command uses (the other one, while remote),
// which each toggle's custom_id carries as its place in `servers`.
import { byline, ownerByline } from './byline.js';

export function settingsMenu({ title, settings, get, set, perServer = false }) {
  const entries = Object.entries(settings);
  const parts = (top, mine, tag) => ({
    embeds: [{
      ...top,
      title,
      description: entries.map(([id, s]) => `{{${id}${tag}}} **${s.label}:** ${s.description}`).join('\n'),
      widgets: entries.map(([id, s]) => ({ type: 'toggle', custom_id: id + tag, checked: mine.has(id), label: s.label })),
    }],
  });

  return {
    // The embed, for a command's run (temporary, and only its caller's flips
    // count). `user` is whoever asked.
    show: async ({ home, server, servers, user, channel, db, replyParts }) => {
      const tag = perServer ? `-${servers.indexOf(server)}` : '';
      return replyParts(parts(await byline(home.client, user, channel?.code), get(db, server.key, user.id), tag));
    },
    // A flip of one of its toggles, for the command's interact.
    interact: async ({ home, servers, embed, interaction, db, edit, ephemeral }) => {
      const at = perServer ? interaction.custom_id.lastIndexOf('-') : -1;
      const id = at < 0 ? interaction.custom_id : interaction.custom_id.slice(0, at);
      const tag = at < 0 ? '' : interaction.custom_id.slice(at);
      const server = perServer ? servers[Number(tag.slice(1))] : home;
      const setting = settings[id];
      if (interaction.component_type !== 'toggle' || !setting || !server) return;
      const on = interaction.value === true;
      set(db, server.key, embed.user_id, id, on);
      const top = await ownerByline(home.client, embed);
      await Promise.all([
        edit(parts(top, get(db, server.key, embed.user_id), tag)),
        ephemeral({ embeds: [{ ...top, title: 'Success!', description: setting.flipped(on, server) }] }),
      ]);
    },
  };
}
