// A settings embed (?sell settings, ?hunt settings): on/off choices saved on
// someone's profile, all off by default, shown under their picture and name
// (src/byline.js) as a line per setting, a Haven toggle first, then its label
// and what it does. Flipping one saves it, keeps the embed in step, and
// answers with Success! and what it now does, in a message only they see.
// `settings` is { id: { label, description, flipped(on) } }; `get` and `set`
// read and save them (db.sellSettings / db.setSellSetting and the like).
import { byline, ownerByline } from './byline.js';

export function settingsMenu({ title, settings, get, set }) {
  const entries = Object.entries(settings);
  const parts = (top, mine) => ({
    embeds: [{
      ...top,
      title,
      description: entries.map(([id, s]) => `{{${id}}} **${s.label}:** ${s.description}`).join('\n'),
      widgets: entries.map(([id, s]) => ({ type: 'toggle', custom_id: id, checked: mine.has(id), label: s.label })),
    }],
  });

  return {
    // The embed, for a command's run (temporary, and only its caller's flips count).
    show: async ({ server, user, channel, db, replyParts }) =>
      replyParts(parts(await byline(server.client, user, channel?.code), get(db, server.key, user.id))),
    // A flip of one of its toggles, for the command's interact.
    interact: async ({ home, embed, interaction, db, edit, ephemeral }) => {
      const setting = settings[interaction.custom_id];
      if (interaction.component_type !== 'toggle' || !setting) return;
      const on = interaction.value === true;
      set(db, home.key, embed.user_id, interaction.custom_id, on);
      const top = await ownerByline(home.client, embed);
      await Promise.all([
        edit(parts(top, get(db, home.key, embed.user_id))),
        ephemeral({ embeds: [{ ...top, title: 'Success!', description: setting.flipped(on) }] }),
      ]);
    },
  };
}
