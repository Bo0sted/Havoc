// Havoc's embeds with buttons, dropdowns, sliders or toggles, and when each
// stops answering.
// A live embed has a row in the embeds table; a click on any other message
// of Havoc's (one from before a restart, say) is ignored. Every embed has
//   a status   temporary (the default): ends when its owner runs another
//              command on that server, after IDLE without a click, and on
//              restart
//              manual-temporary: waits on its players' input (a duel), so
//              while it's live none of them can run another command; ends
//              when its command ends it, after IDLE, and on restart
//              permanent: never ends by itself, only when its command ends it
//   responds   owner (the default): only its players, meaning whoever ran
//              the command plus anyone its command adds (`players`)
//              global: anyone's clicks (a role menu, say)
// An embed that ends is greyed out for everyone and its row deleted.

export const TEMPORARY = 'temporary';
export const MANUAL_TEMPORARY = 'manual-temporary';
export const PERMANENT = 'permanent';
export const OWNER = 'owner';
export const GLOBAL = 'global';

export const IDLE = 5 * 60_000;

// The same components with every button and dropdown greyed out.
export const greyed = (rows) => rows.map((row) => ({ ...row, components: row.components.map((c) => ({ ...c, disabled: true })) }));

// Widgets that answer, which sit in an embed's text rather than its components.
const CONTROLS = new Set(['slider', 'toggle']);
const hasControls = (embeds = []) => embeds.some((e) => e.widgets?.some((w) => CONTROLS.has(w.type)));
// The same embeds with every slider and toggle greyed out.
const greyedEmbeds = (embeds) => embeds.map((e) => (e.widgets ? { ...e, widgets: e.widgets.map((w) => (CONTROLS.has(w.type) ? { ...w, disabled: true } : w)) } : e));

const isLive = (row, now = Date.now()) => row.status === PERMANENT || row.active >= now - IDLE;

export function createEmbeds({ db, servers }) {
  // Havoc just started, so every embed that isn't permanent has ended; the
  // sweep greys each one out once its server is connected.
  db.restartEmbeds();

  // Posts `fields` ({ content, embeds, components }) as a reply to `message`
  // where it was typed, and keeps it live for `command` when it has
  // components, sliders or toggles (one without has nothing to click, so
  // nothing to keep). Resolves with its message id, or null if it wasn't
  // sent or Haven never echoed it (then nothing is kept and clicks are ignored).
  async function post(home, { channelCode, threadId, message, command }, fields, { status = TEMPORARY, responds = OWNER, players = [] } = {}) {
    const messageId = await home.client.postForEdit(channelCode, fields, { replyTo: message.id, threadId });
    if (!messageId || !(fields.components?.length || hasControls(fields.embeds))) return messageId;
    db.addEmbed(home.key, {
      messageId, channelId: home.client.channel(channelCode)?.id ?? null, threadId: threadId ?? null,
      userId: message.user_id, command, status, responds, components: fields.components ?? [], embeds: fields.embeds ?? [], players, at: Date.now(),
    });
    return messageId;
  }

  // The live embed a click is on, when the click should be answered (it then
  // counts as activity), else null.
  function click(home, interaction) {
    const row = db.embed(home.key, interaction.message_id);
    if (!row || !isLive(row)) return null;
    const id = interaction.user?.id;
    if (row.responds !== GLOBAL && id !== row.user_id && !JSON.parse(row.players).includes(id)) return null;
    db.touchEmbed(home.key, row.message_id, Date.now());
    return row;
  }

  // The live manual-temporary embed waiting on this person, if any: none of
  // their commands run meanwhile.
  const busy = (home, userId) => db.busyEmbed(home.key, userId, Date.now() - IDLE);

  // Changes a live embed's parts and keeps the stored ones current.
  async function edit(home, row, parts) {
    const ok = await home.client.editParts(row.message_id, parts);
    if (ok) db.setEmbedParts(home.key, row.message_id, parts);
    return ok;
  }

  // Forgets an embed first, so no click gets through meanwhile, then greys
  // it out for everyone. `parts` can give its last embeds, and the
  // components to grey out when they changed since the last edit. Sliders
  // and toggles in its embeds are greyed out too (Haven refuses them then).
  async function end(home, row, parts = {}) {
    const current = db.embed(home.key, row.message_id);
    if (!current) return;
    db.deleteEmbed(home.key, current.message_id);
    const components = greyed(parts.components ?? JSON.parse(current.components));
    const embeds = parts.embeds ?? JSON.parse(current.embeds);
    await home.client.editParts(current.message_id, { ...parts, components, ...(hasControls(embeds) && { embeds: greyedEmbeds(embeds) }) });
  }

  // Another command from this person on this server ends their temporary embeds.
  async function endFor(home, userId) {
    for (const row of db.userEmbeds(home.key, userId, TEMPORARY)) await end(home, row);
  }

  // Ends every embed idle past IDLE (after a restart, every one that isn't
  // permanent) on each connected server, one at a time.
  let sweeping = false;
  async function sweep() {
    if (sweeping) return;
    sweeping = true;
    try {
      for (const server of servers) {
        if (!server.client?.socket?.connected) continue;
        for (const row of db.idleEmbeds(server.key, Date.now() - IDLE)) await end(server, row);
      }
    } finally {
      sweeping = false;
    }
  }

  // This server's live embeds, most recently active first.
  const live = (server) => db.serverEmbeds(server.key).filter((row) => isLive(row));

  return { post, click, busy, edit, end, endFor, sweep, live };
}
