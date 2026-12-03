// The wheels for ?wheel (free and paid) and ?bet wheel: 20 equal slices each,
// so every slice is exactly 1 in 20 and what you see is the real odds.
// Slices are listed clockwise from the top. The art in assets/wheel is drawn
// from these by scripts/wheel-art.js: change a slice's emoji, label or
// colour (or their order) and run it again, or the GIF won't match.
// Money is in cents.
import { createHash } from 'node:crypto';

// Jewel tones (owner's pick).
const C = {
  cash: '#e0a106', good: '#00a36c', lucky: '#0e9fa8', misfortune: '#8b3dff', bad: '#e0174f', swing: '#1d6ff2',
  // The paid wheel is darker, with a gold jackpot.
  paidCash: '#b07d09', paidGood: '#0a7350', paidLucky: '#0b6874', paidMisfortune: '#5b1aa6', paidBad: '#931236',
  paidSwing: '#1a46a8', jackpot: '#ffc21a',
};

// Each wheel's trim: its rim, the lines between slices ([colour, opacity])
// and the glow around it in the GIF (owner's pick: a colour of its own each).
export const TRIM = {
  free: { rim: '#e5e7eb', lines: ['#ffffff', 0.55], glow: '#7dd3fc' },
  paid: { rim: '#facc15', lines: ['#facc15', 0.75], glow: '#facc15' },
  bet: { rim: '#e5e7eb', lines: ['#ffffff', 0.55], glow: '#c084fc' },
};

export const WHEELS = {
  // Two free spins a day: mild, and pays a little on average.
  free: [
    { emoji: '🤑', label: '$25,000', color: C.cash, kind: 'cash', cents: 2_500_000 },
    { emoji: '🧾', label: 'IRS', color: C.bad, kind: 'irs', rate: 0.10, max: 500_000 },
    { emoji: '🍀', label: 'MILD', color: C.lucky, kind: 'charm', type: 'lucky', severity: 'mild' },
    { emoji: '💵', label: '$1,250', color: C.cash, kind: 'cash', cents: 125_000 },
    { emoji: '💀', label: 'MILD', color: C.misfortune, kind: 'charm', type: 'misfortune', severity: 'mild' },
    { emoji: '⚡', label: 'ENERGY', color: C.good, kind: 'surge' },
    { emoji: '🐍', label: 'SNAKE', color: C.bad, kind: 'snake', scale: 0.25 },
    { emoji: '🍀', label: 'STRONG', color: C.lucky, kind: 'charm', type: 'lucky', severity: 'strong' },
    { emoji: '💵', label: '$2,500', color: C.cash, kind: 'cash', cents: 250_000 },
    { emoji: '👛', label: 'WALLET', color: C.bad, kind: 'wallet', rate: 0.05, max: 250_000 },
    { emoji: '🃏', label: 'WILD', color: C.swing, kind: 'wild', options: [
      { kind: 'cash', cents: 2_500_000, name: 'the $25,000 jackpot' },
      { kind: 'irs', rate: 0.10, max: 500_000, name: 'an IRS audit' },
      { kind: 'again', name: 'a free spin' },
    ] },
    { emoji: '🍀', label: 'MILD', color: C.lucky, kind: 'charm', type: 'lucky', severity: 'mild' },
    { emoji: '💎', label: '2 EPICS', color: C.good, kind: 'items', tier: 'epic', count: 2 },
    { emoji: '💵', label: '$1,250', color: C.cash, kind: 'cash', cents: 125_000 },
    { emoji: '🍀', label: 'MILD', color: C.lucky, kind: 'charm', type: 'lucky', severity: 'mild' },
    { emoji: '🔄', label: 'AGAIN', color: C.good, kind: 'again' },
    { emoji: '🥷', label: 'THIEF', color: C.bad, kind: 'pickpocket' },
    { emoji: '💰', label: '$5,000', color: C.cash, kind: 'cash', cents: 500_000 },
    { emoji: '💀', label: 'STRONG', color: C.misfortune, kind: 'charm', type: 'misfortune', severity: 'strong' },
    { emoji: '🎟️', label: 'COUPON', color: C.lucky, kind: 'charm', type: 'lucky', severity: 'strong', charm: 'coupon' },
  ],
  // Paid spins: high risk, high reward. The first one each day gives back a
  // little more than it costs on average (about what a free spin pays), rich
  // or poor, since the IRS and hospital bills are capped; the price going up
  // by half each time makes the rest lose.
  paid: [
    { emoji: '🎰', label: '$100,000', color: C.jackpot, kind: 'cash', cents: 10_000_000 },
    { emoji: '💰', label: '$12,500', color: C.paidCash, kind: 'cash', cents: 1_250_000 },
    { emoji: '🍀', label: 'STRONG', color: C.paidLucky, kind: 'charm', type: 'lucky', severity: 'strong' },
    { emoji: '💰', label: '$12,500', color: C.paidCash, kind: 'cash', cents: 1_250_000 },
    { emoji: '💀', label: 'STRONG', color: C.paidMisfortune, kind: 'charm', type: 'misfortune', severity: 'strong' },
    { emoji: '🏆', label: '2 LEGENDARIES', color: C.paidGood, kind: 'items', tier: 'legendary', count: 2 },
    { emoji: '🧾', label: 'IRS', color: C.paidBad, kind: 'irs', rate: 0.25, max: 2_500_000 },
    { emoji: '🍀', label: 'INSANE', color: C.paidLucky, kind: 'charm', type: 'lucky', severity: 'insane' },
    { emoji: '🦹', label: 'ROBBED', color: C.paidBad, kind: 'robbed' },
    { emoji: '🤑', label: '$25,000', color: C.paidCash, kind: 'cash', cents: 2_500_000 },
    { emoji: '💀', label: 'SEVERE', color: C.paidMisfortune, kind: 'charm', type: 'misfortune', severity: 'severe' },
    { emoji: '🎫', label: 'COUPON', color: C.paidLucky, kind: 'charm', type: 'lucky', severity: 'insane', charm: 'golden_coupon' },
    { emoji: '💎', label: '5 EPICS', color: C.paidGood, kind: 'items', tier: 'epic', count: 5 },
    { emoji: '🏥', label: 'HOSPITAL', color: C.paidBad, kind: 'hospital' },
    { emoji: '🍀', label: 'STRONG', color: C.paidLucky, kind: 'charm', type: 'lucky', severity: 'strong' },
    { emoji: '💸', label: '-$12,500', color: C.paidBad, kind: 'lose', cents: 1_250_000 },
    { emoji: '💰', label: '$12,500', color: C.paidCash, kind: 'cash', cents: 1_250_000 },
    { emoji: '🍀', label: 'STRONG', color: C.paidLucky, kind: 'charm', type: 'lucky', severity: 'strong' },
    { emoji: '🏆', label: '2 LEGENDARIES', color: C.paidGood, kind: 'items', tier: 'legendary', count: 2 },
    { emoji: '🃏', label: 'WILD', color: C.paidSwing, kind: 'wild', options: [
      { kind: 'cash', cents: 2_500_000, name: '$25,000' },
      { kind: 'robbed', name: 'a robbery' },
      { kind: 'again', name: 'a free spin' },
    ] },
  ],
  // ?bet wheel: what the wager is multiplied by. Exactly fair: the 20
  // multipliers add up to 20, so on average you get your bet back. It wins
  // as often as it loses (8 slices each, 4 ties), so it feels fair too
  // (owner's call). Just the numbers, with an emoji only on the 4× jackpot.
  bet: [4, 0, 1.5, 1, 0.5, 1.5, 0, 1, 1.5, 0.5, 0, 1.5, 1, 1.5, 0, 0.5, 1.5, 1, 1.5, 0].map((x) => ({
    emoji: x === 4 ? '🎰' : null,
    label: `${x}×`,
    size: 22, // a bigger label: the number is all there is
    color: { 0: '#2a2f3d', 0.5: '#cc5a14', 1: '#1d6ff2', 1.5: '#00a36c', 4: '#ffc21a' }[x],
    kind: 'multiplier',
    times: x,
  })),
};

// On the prize wheels only the charm slices (whose labels just say how
// strong) and the jackpot show their emoji, with bigger labels elsewhere:
// owner's call, one on every slice was too much. Chat messages still use them all.
for (const name of ['free', 'paid']) {
  const jackpot = Math.max(...WHEELS[name].filter((s) => s.kind === 'cash').map((s) => s.cents));
  for (const s of WHEELS[name]) {
    if (s.kind === 'charm' || (s.kind === 'cash' && s.cents === jackpot)) continue;
    s.bare = true;
    s.size = 16;
  }
}

// What the art shows, as a fingerprint: the GIF code refuses art drawn from
// different slices than these.
export const artFingerprint = (slices) =>
  createHash('sha256').update(JSON.stringify(slices.map((s) => [s.emoji, s.label, s.color, s.size, !!s.bare]))).digest('hex').slice(0, 16);
