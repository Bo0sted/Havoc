// ?database: an admin's way round Havoc's data without typing any SQL.
// A server, then one of its tables (src/database.js says which), a page of
// its rows, one row's values, then one value: read-only, or with Edit for
// the few that are safe to change, which takes a new value in a form and
// holds it to that value's rule. Back (always far left) goes up one level.
// It's an ephemeral embed, so only the admin who asked ever sees it, and a
// temporary one that only answers them (src/embeds.js).
// A change only lands if the value is still what the admin was shown (each
// Edit carries a fingerprint of the row's key and that value), after a
// backup of the whole database, and goes in database_edits with who made it.
import { createHash } from 'node:crypto';
import { byline, ownerByline } from '../byline.js';
import { pageButtons, turnTo } from '../pager.js';
import { HIDDEN, EDITABLE, ORDER, ruleFor, shown, plain } from '../database.js';

const PER_PAGE = 25; // a dropdown's most options
const PRIVATE = 'Only you can see this. Rows are never added or removed here.';

const cut = (text, most) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
// Who a user id is on `server`: their name there, the one they last used
// in its command log, or just the id.
const namer = (server, db) => (id) => server.client?.members.get(id)?.name ?? db.loggedName(server.key, id) ?? `User ${id}`;
// The tables an admin can open: every one with a server column but the hidden.
const visible = (db) => db.browse.tables().filter((t) => !HIDDEN.has(t.name));
const tableOf = (db, name) => (HIDDEN.has(name) ? null : db.browse.table(name));

// Where a view is, carried in every custom_id it has:
// database:<level>:<server>:<table>:<page>:<rowid>:<column>:<stamp>:<action>.
const id = (at, action) => ['database', at.level, at.s ?? '', at.table ?? '', at.page ?? 0, at.rowid ?? '', at.col ?? '', at.stamp ?? '', action].join(':');
function parse(customId) {
  const [, level, s, table, page, rowid, col, stamp, action] = customId.split(':');
  return { level, s: s === '' ? null : Number(s), table: table || null, page: Number(page) || 0, rowid: rowid === '' ? null : Number(rowid), col: col || null, stamp: stamp || null, action };
}
const back = (at) => ({ type: 2, style: 2, label: '↩ Back', custom_id: id(at, 'back') });

// A fingerprint of a row's key and one of its values, so an edit can tell
// whether either changed since it was shown.
const stampOf = (t, row, col) => createHash('sha256').update(JSON.stringify([row._rowid, t.keys.map((k) => row[k]), row[col]])).digest('hex').slice(0, 12);

// One row on one line: its key (a person by name), then a value or two.
function label(t, row, nameOf) {
  const keys = t.keys.filter((k) => k !== 'server');
  const part = (k) => (k === 'id' ? `#${row.id}` : plain(k, row[k], nameOf));
  if (t.name === 'crew') return `#${row.id} · ${nameOf(row.user_id)} · ${row.job} · ${row.name}`;
  const rest = t.columns.map((c) => c.name).filter((c) => c !== 'server' && !keys.includes(c));
  const parts = keys.length ? keys.map(part) : [`row ${row._rowid}`];
  for (const c of rest.slice(0, Math.max(1, 3 - parts.length))) parts.push(`${c} ${plain(c, row[c], nameOf)}`);
  return cut(parts.join(' · '), 100);
}

function serversView(servers, top) {
  const at = { level: 'servers' };
  return {
    embeds: [{
      ...top,
      title: '🗄️ Database',
      description: ['Pick a server to look through its data.', '', ...servers.map((s) => `**${s.name}** (\`${s.key}\`)`)].join('\n'),
      footer: { text: PRIVATE },
    }],
    components: [{ type: 1, components: [{ type: 3, custom_id: id(at, 'pick'), placeholder: 'Pick a server', options: servers.slice(0, PER_PAGE).map((s, i) => ({ label: cut(s.name, 100), value: String(i), description: cut(s.key, 100) })) }] }],
  };
}

function tablesView(db, server, s, top) {
  const at = { level: 'tables', s };
  const tables = visible(db).map((t) => ({ t, n: db.browse.count(t.name, server.key), edits: Object.keys(EDITABLE[t.name] ?? {}).length > 0 }));
  const dropdowns = [];
  for (let i = 0; i < tables.length && dropdowns.length < 4; i += PER_PAGE) {
    const chunk = tables.slice(i, i + PER_PAGE);
    dropdowns.push({ type: 1, components: [{
      type: 3,
      custom_id: id(at, `pick${dropdowns.length}`),
      placeholder: `Tables ${chunk[0].t.name} to ${chunk.at(-1).t.name}`,
      options: chunk.map(({ t, n, edits }) => ({ label: t.name, value: t.name, description: `${n} ${n === 1 ? 'row' : 'rows'}${edits ? ' · has editable values' : ''}`, ...(edits && { emoji: { name: '✏️' } }) })),
    }] });
  }
  return {
    embeds: [{
      ...top,
      title: '🗄️ Database',
      description: [`## ${server.name}`, ...tables.map(({ t, n, edits }) => `${edits ? '✏️' : '🔒'} \`${t.name}\` · ${n} ${n === 1 ? 'row' : 'rows'}`)].join('\n'),
      footer: { text: `✏️ has values you can change · 🔒 read-only. ${PRIVATE}` },
    }],
    components: [...dropdowns, { type: 1, components: [back(at)] }],
  };
}

function rowsView(db, server, s, t, page, top) {
  const nameOf = namer(server, db);
  const n = db.browse.count(t.name, server.key);
  const pages = Math.max(1, Math.ceil(n / PER_PAGE));
  page = Math.min(Math.max(page, 0), pages - 1);
  const rows = db.browse.rows(t.name, server.key, PER_PAGE, page * PER_PAGE, ORDER[t.name]);
  const at = { level: 'rows', s, table: t.name, page };
  const lines = rows.map((r, i) => `**${page * PER_PAGE + i + 1}.** ${label(t, r, nameOf)}`);
  return {
    embeds: [{
      ...top,
      title: '🗄️ Database',
      description: [`## ${server.name} › ${t.name}`, `${n} ${n === 1 ? 'row' : 'rows'}`, '', ...(lines.length ? lines : ['Nothing here for this server.'])].join('\n'),
      footer: { text: PRIVATE },
    }],
    components: [
      ...(rows.length ? [{ type: 1, components: [{ type: 3, custom_id: id(at, 'pick'), placeholder: 'Open a row', options: rows.map((r, i) => ({ label: cut(`${page * PER_PAGE + i + 1}. ${label(t, r, nameOf)}`, 100), value: String(r._rowid) })) }] }] : []),
      { type: 1, components: [back(at), ...(pages > 1 ? pageButtons(page, pages, (action) => id(at, action)) : [])] },
    ],
  };
}

const marker = (t, col) => (ruleFor(t.name, col) ? '✏️' : t.keys.includes(col) ? '🔑' : '🔒');

function rowView(db, server, s, t, row, page, top) {
  const nameOf = namer(server, db);
  const at = { level: 'row', s, table: t.name, page, rowid: row._rowid };
  const columns = t.columns.filter((c) => c.name !== 'server');
  return {
    embeds: [{
      ...top,
      title: '🗄️ Database',
      description: [`## ${t.name} › ${label(t, row, nameOf)}`, ...columns.map((c) => `${marker(t, c.name)} **${c.name}**: ${shown(c.name, row[c.name], nameOf, t.name)}`)].join('\n'),
      footer: { text: `✏️ editable · 🔑 part of the row's key · 🔒 read-only. ${PRIVATE}` },
    }],
    components: [
      { type: 1, components: [{ type: 3, custom_id: id(at, 'pick'), placeholder: 'Open a value', options: columns.slice(0, PER_PAGE).map((c) => ({ label: c.name, value: c.name, emoji: { name: marker(t, c.name) }, description: ruleFor(t.name, c.name) ? 'Editable' : t.keys.includes(c.name) ? "Part of the row's key" : 'Read-only' })) }] },
      { type: 1, components: [back(at)] },
    ],
  };
}

function columnView(db, server, s, t, row, page, col, top, note) {
  const nameOf = namer(server, db);
  const rule = ruleFor(t.name, col);
  const stamp = stampOf(t, row, col);
  const at = { level: 'column', s, table: t.name, page, rowid: row._rowid, col, stamp };
  const type = t.columns.find((c) => c.name === col).type;
  const how = rule
    ? `✏️ Editable: ${rule.describe}.${rule.unique ? ' No two rows that share its owner can have the same one.' : ''}`
    : t.keys.includes(col) ? "🔑 Part of the row's key, so it can't be changed." : "🔒 Read-only: it isn't on ?database's list of values that are safe to change.";
  return {
    embeds: [{
      ...top,
      title: '🗄️ Database',
      description: [
        ...(note ? [note, ''] : []),
        `## ${t.name}.${col}`,
        `**Row:** ${label(t, row, nameOf)}`,
        `**Value:** ${shown(col, row[col], nameOf, t.name)}`,
        `**Type:** ${type || 'any'}`,
        '',
        how,
      ].join('\n'),
      footer: { text: PRIVATE },
    }],
    components: [{ type: 1, components: [back(at), ...(rule ? [{ type: 2, style: 1, label: '✏️ Edit', custom_id: id(at, 'edit') }] : [])] }],
  };
}

// The form for a new value, filled in with the current one when it fits.
function editForm(at, t, row, rule) {
  const now = rule.input(row[at.col]);
  return {
    custom_id: id(at, 'form'),
    title: cut(`Edit ${t.name}.${at.col}`, 45),
    components: [{ type: 1, components: [{
      type: 4, custom_id: 'value', label: 'New value', style: 1, min_length: 1, max_length: rule.max,
      placeholder: cut(rule.describe, 100), ...(now.length <= rule.max && { value: now }),
    }] }],
  };
}

export default {
  name: 'database',
  description: 'look through any server\'s data, a table, a row and a value at a time, and safely change the few values that are allowed (only you see it)',
  admin: true,
  cooldown: 5_000,
  async run({ message, home, servers, channel, replyParts }) {
    const top = await byline(home.client, { id: message.user_id, name: message.username, avatar: message.avatar }, channel?.code);
    return replyParts({ ...serversView(servers, top), ephemeral: true, recipientId: message.user_id });
  },
  // Every click and sent form is checked against what's really there: the
  // server, a table that isn't hidden, a row of that server's, a real
  // column, and for an edit, the column's rule. Anything else is ignored,
  // or answered with why nothing changed.
  async interact({ home, servers, embed, interaction, db, edit, ephemeral, modal }) {
    if (!home.admins.has(interaction.user?.id)) return;
    const at = parse(interaction.custom_id);
    const sent = interaction.type === 'modal_submit';
    if (sent !== (at.action === 'form')) return;
    const top = () => ownerByline(home.client, embed);
    const oops = (text) => ephemeral({ content: text });

    if (at.level === 'servers') {
      const s = Number(interaction.values?.[0]);
      if (at.action === 'pick' && servers[s]) await edit(tablesView(db, servers[s], s, await top()));
      return;
    }
    const server = Number.isInteger(at.s) ? servers[at.s] : null;
    if (!server) return;
    if (at.level === 'tables') {
      if (at.action === 'back') return edit(serversView(servers, await top()));
      const t = /^pick\d$/.test(at.action) ? tableOf(db, interaction.values?.[0]) : null;
      if (t) await edit(rowsView(db, server, at.s, t, 0, await top()));
      return;
    }
    const t = tableOf(db, at.table);
    if (!t) return;
    if (at.level === 'rows') {
      if (at.action === 'back') return edit(tablesView(db, server, at.s, await top()));
      if (at.action === 'prev' || at.action === 'next') return edit(rowsView(db, server, at.s, t, turnTo(interaction, at.action, at.page, Infinity), await top()));
      if (at.action !== 'pick') return;
      const row = db.browse.row(t.name, server.key, Number(interaction.values?.[0]));
      if (!row) return oops("That row isn't there anymore.");
      return edit(rowView(db, server, at.s, t, row, at.page, await top()));
    }
    const row = Number.isSafeInteger(at.rowid) ? db.browse.row(t.name, server.key, at.rowid) : null;
    if (!row) {
      await edit(rowsView(db, server, at.s, t, at.page, await top()));
      return oops("That row isn't there anymore, so you're back at the list.");
    }
    if (at.level === 'row') {
      if (at.action === 'back') return edit(rowsView(db, server, at.s, t, at.page, await top()));
      const col = interaction.values?.[0];
      if (at.action === 'pick' && t.columns.some((c) => c.name === col) && col !== 'server') await edit(columnView(db, server, at.s, t, row, at.page, col, await top()));
      return;
    }
    if (at.level !== 'column' || !t.columns.some((c) => c.name === at.col)) return;
    if (at.action === 'back') return edit(rowView(db, server, at.s, t, row, at.page, await top()));
    const rule = ruleFor(t.name, at.col);
    if (!rule || at.col === 'server' || t.keys.includes(at.col)) return;
    const refresh = async (note) => edit(columnView(db, server, at.s, t, db.browse.row(t.name, server.key, row._rowid) ?? row, at.page, at.col, await top(), note));
    const moved = stampOf(t, row, at.col) !== at.stamp;
    const nameOf = namer(server, db);

    // Edit opens the form at once (Haven gives a click 5 seconds to get one).
    if (at.action === 'edit') {
      if (!moved) return modal(editForm(at, t, row, rule));
      await refresh();
      return oops(`It changed since this was shown: it's now ${shown(at.col, row[at.col], nameOf, t.name)}. Press **Edit** again.`);
    }
    if (at.action !== 'form') return;
    const typed = String(interaction.fields?.[0]?.value ?? '').trim();
    const parsed = rule.parse(typed);
    if (parsed.error) return oops(`❌ ${parsed.error} Nothing was changed.`);
    if (moved) {
      await refresh();
      return oops(`❌ It changed while you were typing: it's now ${shown(at.col, row[at.col], nameOf, t.name)}. Nothing was changed.`);
    }
    if (parsed.value === row[at.col]) return oops("That's already its value. Nothing was changed.");
    if (rule.unique && db.browse.taken(t.name, at.col, rule.unique, row, parsed.value)) return oops(`❌ Another row with the same owner already has \`${typed.replace(/`/g, "'")}\`. Nothing was changed.`);
    let changed;
    try {
      changed = db.browse.edit({ name: t.name, server: server.key, rowid: row._rowid, col: at.col, before: row[at.col], after: parsed.value, by: interaction.user.id });
    } catch (err) {
      console.error(`[${home.name}] ?database couldn't change ${t.name}.${at.col}:`, err);
      return oops("❌ That didn't go through (a backup comes first, and it or the change failed; the console has why), so nothing was changed.");
    }
    if (!changed) {
      await refresh();
      return oops('❌ It changed at the same moment, so nothing was changed. Have a look and try again.');
    }
    console.log(`[${home.name}] ${interaction.user.username} changed ${server.key} ${t.name}.${at.col} (row ${row._rowid}) from ${JSON.stringify(row[at.col])} to ${JSON.stringify(parsed.value)}`);
    return refresh(`✅ Changed from ${shown(at.col, row[at.col], nameOf, t.name)} to ${shown(at.col, parsed.value, nameOf, t.name)}.`);
  },
};
