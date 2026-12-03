// The top-left corner of an embed about someone (?help, ?stats): their
// picture and name, with the embed's stripe in the colour their name shows
// in (none without a coloured role). The colour comes from the member list,
// which is loaded first if they haven't been seen in it yet.
export async function byline(client, who, channelCode) {
  if (client.members.get(who.id)?.color === undefined) await client.loadOnline(channelCode);
  const known = client.members.get(who.id);
  const icon = picture(who.avatar ?? known?.avatar);
  return {
    author: { name: who.name, ...(icon && { icon_url: icon }) },
    ...(Number.isInteger(known?.color) && { color: known.color }),
  };
}

// The byline of whoever an embed (its row in the embeds table) belongs to,
// for redrawing it after a click; none when they're not in the member list.
export async function ownerByline(client, embed) {
  const who = client.members.get(embed.user_id);
  return who ? byline(client, who, client.channelById(embed.channel_id)?.code) : {};
}

// A picture Haven takes in an embed, or null: one of its /uploads/ files or
// an https link, as its own check has it. Haven refuses the whole message
// over a picture it doesn't take, so anything else is left out.
export function picture(url) {
  if (typeof url !== 'string' || !url || url.length > 512) return null;
  if (url.startsWith('/uploads/')) {
    const parts = url.slice('/uploads/'.length).split('/');
    return parts.every((p) => /^[A-Za-z0-9._-]+$/.test(p) && p !== '.' && p !== '..') ? url : null;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname && !parsed.username && !parsed.password ? url : null;
  } catch {
    return null;
  }
}
