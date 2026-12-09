import { randomInt } from 'node:crypto';
import { formatMoney } from '../items.js';
import { claimGame } from '../games.js';
import { green } from '../colors.js';
import { byline } from '../byline.js';
import { pickButtons, askPick, picked } from '../picks.js';
import { matchAnswer } from '../answers.js';
import { species, pokemon, nameOf, nameNow } from '../pokedex.js';
import { pictures, revealLink } from '../wtp-art.js';
import { imagesOn, onceLink } from '../images.js';

const TITLE = 'Who\'s That Pokémon?';
// Owner's modes. Easy picks from `choices` buttons; the others are typed.
const MODES = {
  easy: { label: 'Easy', style: 3, pays: 50_000, tries: 1, time: 15_000, hints: true, choices: 4, about: '4 names to pick from, with its type and weight' },
  medium: { label: 'Medium', style: 1, pays: 100_000, tries: 2, time: 20_000, hints: true, about: 'type its name, with its type and weight' },
  hard: { label: 'Hard', style: 4, pays: 250_000, tries: 3, time: 30_000, hints: false, about: 'type its name, no hints' },
};
const PICK_TIME = 15_000;
const WIN_COOLDOWN = 10_000;
const LOSS_COOLDOWN = 5 * 60_000; // owner's: a miss or running out of time
const NO_PICK_COOLDOWN = 30_000;

// How names are compared: letters and digits only, accents dropped, ♀/♂ as
// f/m ("Mr. Mime" and "mr-mime" are both "mrmime", "Nidoran♀" is "nidoranf").
const simple = (name) => name.normalize('NFD').replace(/♀/g, 'f').replace(/♂/g, 'm').toLowerCase().replace(/[^a-z0-9]/g, '');

const countdown = (ms) => ({ type: 'countdown', custom_id: 'timer', ends_at: new Date(Date.now() + ms).toISOString() });
const tries = (n) => `${n} ${n === 1 ? 'try' : 'tries'}`;
const kg = (weight) => `${weight.toLocaleString('en-US', { maximumFractionDigits: 1 })} kg`;

// crypto.randomInt: every Pokémon (and every place among the choices) is
// exactly as likely as the next.
function shuffle(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// A random Pokémon with its pictures drawn, and Easy's choices: it and 3
// others (names only), in a random order. Done while the player picks a mode.
async function prepare() {
  const all = await species();
  const answer = all[randomInt(all.length)];
  const others = shuffle(all.filter((s) => s.id !== answer.id)).slice(0, MODES.easy.choices - 1);
  const [mon, names] = await Promise.all([pokemon(answer.id), Promise.all(others.map((s) => nameOf(s.id)))]);
  const files = await pictures(mon);
  const choices = shuffle([{ id: mon.id, name: mon.name }, ...others.map((s, i) => ({ id: s.id, name: names[i] }))]);
  return { all, mon, files, choices };
}

export default {
  name: 'wtp',
  category: 'economy',
  description: 'Who\'s That Pokémon? Name it from its silhouette: $500 on Easy, $1,000 on Medium, $2,500 on Hard',
  cooldown: LOSS_COOLDOWN,
  cooldownText: (wait) => `🔴 Your Pokédex is recharging. Try again in ${wait}.`,
  rateLimit: { max: 30, per: 60_000 }, // PokeAPI publishes no limit: a courtesy cap
  economy: true,
  async run({ cmd, prefix, user, server, channel, db, cooldowns, track, embeds, awaitAnswer, replyParts, reply, notHere }) {
    if (!user) return notHere();
    // Its pictures are served from here (IMAGES_URL, src/images.js).
    if (!imagesOn()) {
      cooldowns.setRemaining(server.key, cmd, user.id, 0);
      return reply(`\`${prefix}wtp\` isn't set up yet.`);
    }
    const release = claimGame(server.key, user.id);
    if (!release) return;
    let link = null;
    try {
      const ready = prepare();
      ready.catch(() => {}); // a failure is dealt with once a mode is picked
      // An embed under the player's picture and name (manual-temporary: they
      // can't run other commands until the game is over, src/picks.js).
      const top = { ...(await byline(server.client, user, channel?.code)), title: TITLE };
      // An admin's ?cooldown override replaces these.
      const wait = (ms) => cooldowns.setRemaining(server.key, cmd, user.id, db.overrides(server.key).get(cmd.name) ?? ms);

      const modes = Object.keys(MODES);
      const modeButtons = pickButtons('wtp', modes.map((value) => ({ value, label: MODES[value].label })), { style: (value) => MODES[value].style });
      const asked = await askPick({ server, embeds, replyParts }, {
        embeds: [{
          ...top,
          description: [
            '## Pick a difficulty',
            ...modes.map((m) => `**${MODES[m].label}** · ${MODES[m].about} · ${tries(MODES[m].tries)} · Pays ${green(formatMoney(MODES[m].pays))}`),
            '⏳ {{timer}}',
          ].join('\n'),
          widgets: [countdown(PICK_TIME)],
        }],
        components: modeButtons,
      }, modes, PICK_TIME);
      // Never posted: nothing to play, so the cooldown goes back.
      if (!asked) return cooldowns.setRemaining(server.key, cmd, user.id, 0);
      if (!asked.pick) {
        wait(NO_PICK_COOLDOWN);
        return asked.close({ embeds: [{ ...top, description: '⌛ No difficulty was picked in time.' }] });
      }

      const mode = MODES[asked.pick];
      let game;
      try {
        game = await ready;
      } catch (err) {
        cooldowns.setRemaining(server.key, cmd, user.id, 0);
        await asked.close();
        throw err;
      }
      const { all, mon, files, choices } = game;

      // The silhouette gets a link of its own for this game only (src/images.js).
      link = onceLink(files.hidden);
      const ms = mode.time;
      const timer = countdown(ms);
      let left = mode.tries;
      const misses = [];
      const playing = () => ({
        embeds: [{
          ...top,
          description: [
            `**${mode.label}** · ${tries(left)}${left < mode.tries ? ' left' : ''} · Pays ${green(formatMoney(mode.pays))}`,
            ...(mode.hints ? [`Type: ${mon.types.join(' / ')} · Weight: ${kg(mon.weight)}`] : []),
            '⏳ {{timer}}',
            ...misses.map((name) => `Not **${name}**.`),
          ].join('\n'),
          image: { url: link.url },
          widgets: [timer],
          ...(!mode.choices && { footer: { text: 'Type its name' } }),
        }],
        components: mode.choices ? pickButtons('wtp', choices.map((c) => ({ value: String(c.id), label: c.name }))) : [],
      });
      // The end: the reveal in place of the silhouette, and Easy's answer
      // green (a wrong pick red).
      const finish = (text, cooldown, picked) => {
        wait(cooldown);
        return asked.close({
          embeds: [{ ...top, description: text, image: { url: revealLink(mon.id) } }],
          components: mode.choices
            ? pickButtons('wtp', choices.map((c) => ({ value: String(c.id), label: c.name })),
              { style: (value) => (value === String(mon.id) ? 3 : value === picked ? 4 : 2) })
            : [],
        });
      };
      const win = () => {
        db.addCents(server.key, user.id, mode.pays);
        track.earned('wtp', mode.pays);
        return finish(`🎉 It's **${mon.name}**! ${green(`+${formatMoney(mode.pays)}`)}. You now have ${formatMoney(db.cents(server.key, user.id))}.`, WIN_COOLDOWN);
      };
      const timeUp = () => finish(`⌛ Time's up! It's **${mon.name}**.`, LOSS_COOLDOWN);

      if (mode.choices) {
        const pick = await asked.again(playing(), choices.map((c) => String(c.id)), ms);
        if (pick === null) return timeUp();
        if (pick === String(mon.id)) return win();
        return finish(`It's **${mon.name}**, not **${choices.find((c) => String(c.id) === pick).name}**.`, LOSS_COOLDOWN, pick);
      }

      // Typed guesses: forgiving like every game (case, spaces, punctuation,
      // small typos), but only a Pokémon's name counts; other chat, and
      // commands, are ignored. "Nidoran" counts for either Nidoran.
      const options = all.map((s) => simple(s.slug));
      const answer = simple(mon.slug);
      const aliases = /^nidoran[fm]$/.test(answer) ? { nidoran: answer } : {};
      const guessOf = (text) => (text.trim().toLowerCase().startsWith(prefix.toLowerCase()) ? null : matchAnswer(simple(text), options, aliases));
      const end = Date.now() + ms;
      const listen = () => awaitAnswer((text) => guessOf(text) !== null, end - Date.now());
      await asked.show(playing());
      for (let said = await listen(); said !== null;) {
        const guess = guessOf(said);
        if (guess === answer) return win();
        left -= 1;
        if (!left) return finish(`Out of tries! It's **${mon.name}**.`, LOSS_COOLDOWN);
        // The next guess is listened for while the miss's name is looked up.
        const next = listen();
        const missed = all[options.indexOf(guess)];
        misses.push(await nameOf(missed.id).catch(() => nameNow(missed)));
        await asked.show(playing());
        said = await next;
      }
      return timeUp();
    } finally {
      link?.drop();
      release();
    }
  },
  interact: picked,
};
