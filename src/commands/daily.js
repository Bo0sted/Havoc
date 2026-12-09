import { formatMoney } from '../items.js';
import { green } from '../colors.js';
import { byline } from '../byline.js';

const DAY = 86_400_000;
const BASE = 100_000; // $1,000 on day one...
const BONUS = 25_000; // ...plus $250 for each day of the streak after that,
const MAX_STREAK_BONUS = 7; // up to day 7 ($2,500)
const pays = (streak) => BASE + BONUS * (Math.min(streak, MAX_STREAK_BONUS) - 1);

// Haven timestamps, shown in each reader's own time zone.
const stamp = (ms) => Math.ceil(ms / 1000);
// "ready in 19:59:12 (at 3:42 PM)" for the daily after a claim at `last`:
// a countdown each viewer's app ticks down, and the clock time.
const ready = (last) => `ready in {{next}} (at <t:${stamp(last + DAY)}:t>)`;
// The streak as a bar toward MAX_STREAK_BONUS (full from then on, while the
// text keeps counting) and the countdown, in the stripe's colours.
const streakLine = (streak) => `{{streak}} Day ${streak}${streak >= MAX_STREAK_BONUS ? ' · max pay' : ` of ${MAX_STREAK_BONUS}`}`;
const widgets = (top, streak, last) => [
  { type: 'progress', custom_id: 'streak', value: Math.min(streak, MAX_STREAK_BONUS), max: MAX_STREAK_BONUS, color: top.color, color2: top.color2 },
  { type: 'countdown', custom_id: 'next', ends_at: new Date(last + DAY).toISOString() },
];

// Claim times live in the database (not the in-memory cooldowns), so a
// restart doesn't hand out a second daily, and admins wait like everyone else.
export default {
  name: 'daily',
  category: 'economy',
  description: 'free cash every 24 hours; claim again within 48 hours to build a streak',
  economy: true,
  async run({ user, server, channel, db, track, replyParts, notHere }) {
    if (!user) return notHere();
    const now = Date.now();
    const prev = db.daily(server.key, user.id);
    // An embed under the player's picture and name, with nothing to click.
    const top = { ...(await byline(server.client, user, channel?.code)), title: 'Daily' };
    const show = (lines, streak, last) => replyParts({ embeds: [{ ...top, description: lines.join('\n'), widgets: widgets(top, streak, last) }] });
    if (prev && now - prev.last < DAY) {
      return show([
        '## ⏳ Already claimed today',
        streakLine(prev.streak),
        `Your next daily is **${formatMoney(pays(prev.streak + 1))}**, ${ready(prev.last)}.`,
      ], prev.streak, prev.last);
    }

    const streak = prev && now - prev.last < 2 * DAY ? prev.streak + 1 : 1;
    const cents = pays(streak);
    db.claimDaily(server.key, user.id, now, streak, cents);
    track.earned('daily', cents);
    const fire = streak > 1 ? `🔥 ${streak}-day streak!` : prev?.streak > 1 ? `Your ${prev.streak}-day streak ended.` : null;
    return show([
      `## 💵 ${green(`+${formatMoney(cents)}`)}`,
      ...(fire ? [fire] : []),
      streakLine(streak),
      `You now have ${formatMoney(db.cents(server.key, user.id))}.`,
      '',
      `Your next daily is **${formatMoney(pays(streak + 1))}**, ${ready(now)}.`,
      `Claim it before <t:${stamp(now + 2 * DAY)}:f> to keep your streak.`,
    ], streak, now);
  },
};
