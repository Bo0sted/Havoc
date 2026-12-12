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
// `choices` are settings with one of several values, picked from a dropdown
// under the embed (Haven has no dropdown inside the text): { id: { label,
// description, placeholder, options: { value: label }, picked(value) } },
// read and saved with `getChoices` (→ { id: value }) and `setChoice`.
import { byline, ownerByline } from './byline.js';

export function settingsMenu({ title, settings, get, set, choices = {}, getChoices, setChoice, perServer = false }) {
  const entries = Object.entries(settings);
  const picks = Object.entries(choices);
  const parts = (top, mine, chosen, tag) => ({
    embeds: [{
      ...top,
      title,
      description: [
        ...entries.map(([id, s]) => `{{${id}${tag}}} **${s.label}:** ${s.description}`),
        ...picks.map(([id, c]) => `**${c.label}:** ${c.description}`),
      ].join('\n'),
      widgets: entries.map(([id, s]) => ({ type: 'toggle', custom_id: id + tag, checked: mine.has(id), label: s.label })),
    }],
    ...(picks.length && { components: picks.map(([id, c]) => ({ type: 1, components: [{
      type: 3,
      custom_id: id + tag,
      placeholder: c.placeholder,
      options: Object.entries(c.options).map(([value, label]) => ({ label, value, default: chosen[id] === value })),
    }] })) }),
  });
  const view = (top, db, server, userId, tag) =>
    parts(top, get(db, server.key, userId), picks.length ? getChoices(db, server.key, userId) : {}, tag);

  return {
    // The embed, for a command's run (temporary, and only its caller's flips
    // count). `user` is whoever asked.
    show: async ({ home, server, servers, user, channel, db, replyParts }) => {
      const tag = perServer ? `-${servers.indexOf(server)}` : '';
      return replyParts(view(await byline(home.client, user, channel?.code), db, server, user.id, tag));
    },
    // A flip of one of its toggles or a pick from a dropdown, for the
    // command's interact.
    interact: async ({ home, servers, embed, interaction, db, edit, ephemeral }) => {
      const at = perServer ? interaction.custom_id.lastIndexOf('-') : -1;
      const id = at < 0 ? interaction.custom_id : interaction.custom_id.slice(0, at);
      const tag = at < 0 ? '' : interaction.custom_id.slice(at);
      const server = perServer ? servers[Number(tag.slice(1))] : home;
      if (!server) return;
      let done;
      if (interaction.component_type === 'toggle' && settings[id]) {
        const on = interaction.value === true;
        set(db, server.key, embed.user_id, id, on);
        done = settings[id].flipped(on, server);
      } else if (interaction.component_type === 3 && Object.hasOwn(choices[id]?.options ?? {}, interaction.values?.[0])) {
        const value = interaction.values[0];
        setChoice(db, server.key, embed.user_id, id, value);
        done = choices[id].picked(value);
      } else return;
      const top = await ownerByline(home.client, embed);
      await Promise.all([
        edit(view(top, db, server, embed.user_id, tag)),
        ephemeral({ embeds: [{ ...top, title: 'Success!', description: done }] }),
      ]);
    },
  };
}
