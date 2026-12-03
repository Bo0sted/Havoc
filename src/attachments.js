// Haven writes each attachment into the message text on its own line:
//   /uploads/abc.png                        a picture
//   spoiler-img:/uploads/abc.png            a spoilered picture
//   [file:name.zip](/uploads/abc.zip|2 MB)  any other file
// In a DM the file itself is encrypted with the conversation's key:
//   e2e-img:image/png:/uploads/abc.png      a picture
//   e2e-file:{"mime","size","url","name"}  any other file
const ATTACHMENT_RE = /^(?:spoiler-img:)?(\/uploads\/\S+)$|^\[file:([^\]]*)\]\((\/uploads\/[^|)]+)(?:\|[^)]*)?\)$/;
const SEALED_PICTURE_RE = /^(?:spoiler-img:)?e2e-img:(image\/[\w.+-]+):(\/uploads\/[\w\-.]+)$/i;

// One line's attachment, or null.
function attachmentOf(line) {
  const m = ATTACHMENT_RE.exec(line);
  if (m) return m[1] ? { path: m[1], name: null } : { path: m[3], name: m[2] };
  const p = SEALED_PICTURE_RE.exec(line);
  if (p) return { path: p[2], name: null, mime: p[1], sealed: true };
  if (!line.startsWith('e2e-file:')) return null;
  try {
    const meta = JSON.parse(line.slice('e2e-file:'.length));
    return typeof meta?.url === 'string' && meta.url.startsWith('/uploads/') ? { path: meta.url, name: String(meta.name ?? 'file'), mime: meta.mime, sealed: true, meta } : null;
  } catch {
    return null;
  }
}

// A message's attachments as { path, name } (a picture has no name; an
// encrypted one is `sealed`, with its `mime`) and the rest of its lines.
export function partsOf(content) {
  const files = [];
  const lines = [];
  for (const line of String(content || '').split('\n')) {
    const file = attachmentOf(line.trim());
    if (file) files.push(file);
    else lines.push(line);
  }
  return { files, lines };
}

// A message's attachment paths (encrypted ones left out), and the rest of
// its text on one line.
export function attachmentsOf(content) {
  const { files, lines } = partsOf(content);
  return { paths: files.filter((f) => !f.sealed).map((f) => f.path), text: lines.join(' ') };
}
