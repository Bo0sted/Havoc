// DMs and group DMs are switched off until the community server runs a Haven
// release that puts a bot's embeds, buttons and files inside the encrypted
// text (ancsemi/Haven#5990). Until then Havoc ignores everything there,
// sends nothing there, joins no groups and leaves group keys to the members.
export const DMS_ON = false;
