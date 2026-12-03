// Haven writes each attachment into the message text on its own line:
//   /uploads/abc.png                        a picture
//   spoiler-img:/uploads/abc.png            a spoilered picture
//   [file:name.zip](/uploads/abc.zip|2 MB)  any other file
const ATTACHMENT_RE = /^(?:spoiler-img:)?(\/uploads\/\S+)$|^\[file:([^\]]*)\]\((\/uploads\/[^|)]+)(?:\|[^)]*)?\)$/;

// A message's attachments as { path, name } (a picture has no name) and
// the rest of its lines.
export function partsOf(content) {
  const files = [];
  const lines = [];
  for (const line of String(content || '').split('\n')) {
    const m = ATTACHMENT_RE.exec(line.trim());
    if (m) files.push(m[1] ? { path: m[1], name: null } : { path: m[3], name: m[2] });
    else lines.push(line);
  }
  return { files, lines };
}

// A message's attachment paths, and the rest of its text on one line.
export function attachmentsOf(content) {
  const { files, lines } = partsOf(content);
  return { paths: files.map((f) => f.path), text: lines.join(' ') };
}
