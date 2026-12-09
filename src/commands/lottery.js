import { randomInt } from 'node:crypto';
import { formatMoney } from '../items.js';
import { claimGame } from '../games.js';
import { green } from '../colors.js';
import { byline } from '../byline.js';
import { MANUAL_TEMPORARY } from '../embeds.js';

// Simple, friendly nouns; each round shows CHOICES of them. The odds only
// depend on CHOICES (1 in 4), never on how long this list is.
const WORDS = [
  'apple', 'banana', 'bread', 'cheese', 'cookie', 'pizza', 'carrot', 'lemon',
  'cat', 'dog', 'horse', 'rabbit', 'duck', 'frog', 'tiger', 'whale',
  'chair', 'table', 'lamp', 'clock', 'pillow', 'mirror', 'window', 'door',
  'boat', 'train', 'bike', 'plane', 'rocket', 'truck',
  'tree', 'flower', 'cloud', 'river', 'mountain', 'island', 'star', 'moon',
  'guitar', 'drum', 'piano', 'ball', 'kite', 'robot', 'crown', 'key',
  'hat', 'shoe', 'book', 'candle',
];
const CHOICES = 4;
const TIME = 10_000;
const WIN_COOLDOWN = 10_000; // a loss or timeout keeps the full cooldown below
const BASE = 100_000; // $1,000, doubled for every win in a row before this one

// crypto.randomInt draws from the OS's secure random source with no modulo
// bias, so every word (and every winner) is exactly as likely as the next.
function draw() {
  const pool = [...WORDS];
  for (let i = 0; i < CHOICES; i++) {
    const j = i + randomInt(pool.length - i);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const shown = pool.slice(0, CHOICES);
  return { shown, answer: shown[randomInt(CHOICES)] };
}

const pays = (streak) => BASE * 2 ** streak; // what the next win pays

// Rounds waiting on the player's click, by server and message.
const rounds = new Map();

const title = (word) => word[0].toUpperCase() + word.slice(1);
// A button per word; once the round is over, the answer is green and a wrong pick red.
const buttons = (shown, answer, guess) => [{ type: 1, components: shown.map((word) => ({
  type: 2, style: !answer ? 1 : word === answer ? 3 : word === guess ? 4 : 2, label: title(word), custom_id: `lottery:${word}`,
})) }];

export default {
  name: 'lottery',
  category: 'economy',
  description: 'pick the winning word out of 4 within 10 seconds; $1,000 a win, doubling for every win in a row',
  cooldown: 30 * 60_000,
  cooldownText: (wait) => `🎟️ Your next ticket is ready in ${wait}.`,
  economy: true,
  async run({ cmd, user, server, channel, db, cooldowns, track, embeds, replyParts, notHere }) {
    if (!user) return notHere();
    const release = claimGame(server.key, user.id);
    if (!release) return;
    try {
      const { shown, answer } = draw();
      const streak = db.lotteryStreak(server.key, user.id);
      // An embed under the player's picture and name with a countdown, which
      // waits on them (manual-temporary) until they pick or time runs out.
      const top = { ...(await byline(server.client, user, channel?.code)), title: 'Lottery' };
      const description = [
        '## Pick the winning word!',
        `Pays ${green(formatMoney(pays(streak)))}${streak ? ` · ${streak} in a row so far` : ''}`,
        '⏳ {{timer}}',
      ].join('\n');
      const widgets = [{ type: 'countdown', custom_id: 'timer', ends_at: new Date(Date.now() + TIME).toISOString() }];
      const messageId = await replyParts({ embeds: [{ ...top, description, widgets }], components: buttons(shown) }, { status: MANUAL_TEMPORARY });
      // Never posted: nothing to play, so the ticket goes back.
      if (!messageId) return cooldowns.setRemaining(server.key, cmd, user.id, 0);

      const key = `${server.key}\n${messageId}`;
      const guess = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), TIME);
        rounds.set(key, (word) => { if (shown.includes(word)) { clearTimeout(timer); resolve(word); } });
      }).finally(() => rounds.delete(key));
      const close = (text) => embeds.end(server, { message_id: messageId }, { embeds: [{ ...top, description: text }], components: buttons(shown, answer, guess) });

      if (guess === answer) {
        const cents = pays(streak);
        db.lotteryWin(server.key, user.id, streak + 1, cents);
        track.earned('lottery', cents);
        cooldowns.setRemaining(server.key, cmd, user.id, WIN_COOLDOWN);
        const row = streak ? ` That's ${streak + 1} in a row!` : '';
        return close(`🎉 Congrats **${user.name}**, the word was **${answer}**! ${green(`+${formatMoney(cents)}`)}.${row} Your next win pays **${formatMoney(pays(streak + 1))}**.`);
      }

      db.lotteryLoss(server.key, user.id);
      const lost = streak > 1 ? ` Your ${streak}-win streak is over.` : '';
      return close(guess
        ? `🎟️ Sorry **${user.name}**, the word was **${answer}** (you picked **${guess}**).${lost}`
        : `⌛ Timed out, the word was **${answer}**.${lost}`);
    } finally {
      release();
    }
  },
  interact({ home, interaction }) {
    rounds.get(`${home.key}\n${interaction.message_id}`)?.(interaction.custom_id.split(':')[1]);
  },
};
