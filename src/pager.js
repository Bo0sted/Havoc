// The controls under an embed shown one page at a time (?help, ?shop): a
// dropdown of every page (`pages`: { title, emoji }), then Previous, the page
// counter and Next, greyed out at the ends. `id(action)` gives each its
// custom_id (pick, prev, count, next).
export function pager(pages, page, id) {
  return [
    { type: 1, components: [{ type: 3, custom_id: id('pick'), options: pages.map((p, i) => ({ label: p.title, value: String(i), emoji: { name: p.emoji }, default: i === page })) }] },
    { type: 1, components: [
      { type: 2, style: 1, label: '◀ Previous', custom_id: id('prev'), disabled: page === 0 },
      { type: 2, style: 2, label: `Page ${page + 1} of ${pages.length}`, custom_id: id('count'), disabled: true },
      { type: 2, style: 1, label: 'Next ▶', custom_id: id('next'), disabled: page === pages.length - 1 },
    ] },
  ];
}

// The page a click on those controls turns to from page `shown` of `count`:
// the one picked from the dropdown, or the one before or after. A page
// number from before the list changed is kept in range.
export function turnTo(interaction, action, shown, count) {
  const to = action === 'pick' ? Number(interaction.values?.[0]) : Number(shown) + (action === 'next' ? 1 : -1);
  return Math.min(Math.max(Number.isInteger(to) ? to : 0, 0), count - 1);
}
