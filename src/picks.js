// Games answered with a button (?lottery's words, ?bet's coin, rps and
// dice): a manual-temporary embed waits for its player's click, so they
// can't run other commands meanwhile, and ends when the game does.
import { MANUAL_TEMPORARY } from './embeds.js';

// What each embed waiting on a click does with it, by server and message.
const waiting = new Map();

// Rows of buttons for `choices` ([{ value, label, emoji }]), `perRow` to a
// row, custom_ids `<command>:<value>`. Once the game is over, `style` gives
// each one's colour (1 blue, 2 grey, 3 green, 4 red).
export function pickButtons(command, choices, { perRow = 5, style = () => 1 } = {}) {
  const rows = [];
  for (let i = 0; i < choices.length; i += perRow) {
    rows.push({ type: 1, components: choices.slice(i, i + perRow).map(({ value, label, emoji }) => (
      { type: 2, style: style(value), label, ...(emoji && { emoji: { name: emoji } }), custom_id: `${command}:${value}` })) });
  }
  return rows;
}

// Posts `parts` and waits up to `ms` for the player to click one of
// `values`. Resolves with { pick, show, again, close }: the value picked
// (null when time ran out); show(parts) to change the embed; again(parts,
// values, ms) to change it and wait for another pick the same way (?wtp
// picks a mode, then a Pokémon); and close(parts) to grey the embed out
// showing `parts`. Null when it never posted.
export async function askPick({ server, embeds, replyParts }, parts, values, ms) {
  const messageId = await replyParts(parts, { status: MANUAL_TEMPORARY });
  if (!messageId) return null;
  const row = { message_id: messageId };
  const key = `${server.key}\n${messageId}`;
  // Listening starts before anything is shown, so a quick click isn't missed.
  const wait = (values, ms) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    waiting.set(key, (value) => { if (values.includes(value)) { clearTimeout(timer); resolve(value); } });
  }).finally(() => waiting.delete(key));
  const show = (next) => embeds.edit(server, row, next);
  return {
    pick: await wait(values, ms),
    show,
    again: async (next, values, ms) => {
      const pick = wait(values, ms);
      await show(next);
      return pick;
    },
    close: (last) => embeds.end(server, row, last),
  };
}

// A picking command's `interact`: hands the click to the game waiting on it.
export function picked({ home, interaction }) {
  waiting.get(`${home.key}\n${interaction.message_id}`)?.(interaction.custom_id.split(':')[1]);
}
