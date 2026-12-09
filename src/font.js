// Text as SVG paths, read straight from a TrueType font file, so pictures
// with words in them can be drawn on a server with no fonts installed (sharp
// draws paths without fontconfig; its text renderer prints pages of warnings
// there). Only what plain TrueType fonts need: the character map (format 4),
// simple and composite glyphs, and advance widths. No kerning.
import { readFileSync } from 'node:fs';

export function loadFont(file) {
  const buf = readFileSync(file);
  const tables = {};
  for (let i = 0; i < buf.readUInt16BE(4); i++) {
    const at = 12 + i * 16;
    tables[buf.toString('latin1', at, at + 4)] = buf.readUInt32BE(at + 8);
  }
  for (const tag of ['cmap', 'head', 'hhea', 'hmtx', 'loca', 'glyf', 'maxp']) {
    if (tables[tag] === undefined) throw new Error(`${file} has no ${tag} table (not a TrueType font?)`);
  }
  const units = buf.readUInt16BE(tables.head + 18);
  const longLoca = buf.readInt16BE(tables.head + 50) === 1;
  const glyphs = buf.readUInt16BE(tables.maxp + 4);
  const ascent = buf.readInt16BE(tables.hhea + 4);
  const descent = buf.readInt16BE(tables.hhea + 6);
  const metrics = buf.readUInt16BE(tables.hhea + 34);

  const advance = (g) => buf.readUInt16BE(tables.hmtx + 4 * Math.min(g, metrics - 1));
  const start = (g) => (longLoca ? buf.readUInt32BE(tables.loca + 4 * g) : buf.readUInt16BE(tables.loca + 2 * g) * 2);

  // Character → glyph, from the Windows Unicode map (platform 3, encoding 1).
  const map = new Map();
  for (let i = 0; i < buf.readUInt16BE(tables.cmap + 2); i++) {
    const rec = tables.cmap + 4 + i * 8;
    const sub = tables.cmap + buf.readUInt32BE(rec + 4);
    if (buf.readUInt16BE(rec) !== 3 || buf.readUInt16BE(rec + 2) !== 1 || buf.readUInt16BE(sub) !== 4) continue;
    const segs = buf.readUInt16BE(sub + 6) / 2;
    const ends = sub + 14, starts = ends + segs * 2 + 2, deltas = starts + segs * 2, ranges = deltas + segs * 2;
    for (let s = 0; s < segs; s++) {
      const first = buf.readUInt16BE(starts + s * 2), last = buf.readUInt16BE(ends + s * 2);
      const delta = buf.readInt16BE(deltas + s * 2), range = buf.readUInt16BE(ranges + s * 2);
      for (let c = first; c <= last && c !== 0xffff; c++) {
        let g = c;
        if (range) {
          g = buf.readUInt16BE(ranges + s * 2 + range + (c - first) * 2);
          if (!g) continue;
        }
        g = (g + delta) & 0xffff;
        if (g) map.set(c, g);
      }
    }
  }

  // A glyph's outline: contours of [x, y, onCurve] points, in font units.
  function contours(g) {
    if (g >= glyphs) return [];
    const at = tables.glyf + start(g);
    if (start(g + 1) === start(g)) return []; // empty (a space)
    const count = buf.readInt16BE(at);
    if (count >= 0) {
      const ends = Array.from({ length: count }, (_, i) => buf.readUInt16BE(at + 10 + i * 2));
      const total = count ? ends[count - 1] + 1 : 0;
      let p = at + 10 + count * 2;
      p += 2 + buf.readUInt16BE(p); // skip the hinting instructions
      const flags = [];
      while (flags.length < total) {
        const f = buf[p++];
        flags.push(f);
        if (f & 8) for (let r = buf[p++]; r > 0; r--) flags.push(f);
      }
      const coords = (short, same) => {
        let v = 0;
        return flags.map((f) => {
          if (f & short) v += f & same ? buf[p++] : -buf[p++];
          else if (!(f & same)) { v += buf.readInt16BE(p); p += 2; }
          return v;
        });
      };
      const xs = coords(2, 16), ys = coords(4, 32);
      const points = flags.map((f, i) => [xs[i], ys[i], (f & 1) === 1]);
      return ends.map((end, i) => points.slice(i ? ends[i - 1] + 1 : 0, end + 1));
    }
    // Composite (é is e plus an accent): each part moved and scaled.
    const out = [];
    let p = at + 10;
    for (let more = true; more;) {
      const flags = buf.readUInt16BE(p), part = buf.readUInt16BE(p + 2);
      p += 4;
      const words = flags & 1;
      const a1 = words ? buf.readInt16BE(p) : buf.readInt8(p), a2 = words ? buf.readInt16BE(p + 2) : buf.readInt8(p + 1);
      p += words ? 4 : 2;
      const [dx, dy] = flags & 2 ? [a1, a2] : [0, 0]; // point matching isn't supported
      const f2 = () => { const v = buf.readInt16BE(p) / 16384; p += 2; return v; };
      let [a, b, c, d] = [1, 0, 0, 1];
      if (flags & 8) a = d = f2();
      else if (flags & 0x40) { a = f2(); d = f2(); }
      else if (flags & 0x80) { a = f2(); b = f2(); c = f2(); d = f2(); }
      for (const contour of contours(part)) out.push(contour.map(([x, y, on]) => [a * x + c * y + dx, b * x + d * y + dy, on]));
      more = flags & 0x20;
    }
    return out;
  }

  // SVG path data for contours (quadratic curves; two off-curve points in a
  // row have an on-curve point halfway between them), y pointing up.
  const r = (n) => Math.round(n * 10) / 10;
  function pathOf(list) {
    let d = '';
    for (const pts of list) {
      if (pts.length < 2) continue;
      const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, true];
      const first = pts.findIndex((q) => q[2]);
      const ring = first >= 0 ? [...pts.slice(first), ...pts.slice(0, first)] : [mid(pts[pts.length - 1], pts[0]), ...pts];
      d += `M${r(ring[0][0])} ${r(ring[0][1])}`;
      for (let i = 1; i <= ring.length; i++) {
        const q = ring[i % ring.length];
        if (q[2]) { d += `L${r(q[0])} ${r(q[1])}`; continue; }
        const next = ring[(i + 1) % ring.length];
        const end = next[2] ? next : mid(q, next);
        d += `Q${r(q[0])} ${r(q[1])} ${r(end[0])} ${r(end[1])}`;
        if (next[2]) i++;
      }
      d += 'Z';
    }
    return d;
  }

  return {
    units, ascent, descent,
    has: (char) => map.has(char.codePointAt(0)),
    // A character's { d, advance } in font units, or null when the font lacks it.
    glyph(char) {
      const g = map.get(char.codePointAt(0));
      return g === undefined ? null : { d: pathOf(contours(g)), advance: advance(g) };
    },
  };
}
