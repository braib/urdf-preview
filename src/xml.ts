/** Small XML parser that remembers where every element and attribute came from. */
export interface Src { file: string; line: number; endLine: number }
export interface El {
  tag: string;
  attrs: Record<string, string>;
  /** 1-based source line of each attribute */
  attrLines: Record<string, number>;
  children: El[];
  /** Concatenated direct text content */
  text: string;
  src: Src;
  /** Macro call sites this element was generated from, innermost first */
  via?: Src[];
}
/** Where the text of each attribute value starts and ends in its file. */
export const attrSpan = new WeakMap<El, Record<string, [number, number]>>();
export class SourceError extends Error {
  constructor(message: string, public src?: Src) { super(message); }
}

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
export function decode(s: string): string {
  return s.indexOf('&') < 0 ? s : s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] !== '#') return ENT[e] ?? m;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

export function parseXml(text: string, file: string): El {
  let pos = 0, line = 1;
  const fail = (m: string, l = line): never => { throw new SourceError(m, { file, line: l, endLine: l }); };
  const advance = (to: number) => { for (; pos < to; pos++) if (text.charCodeAt(pos) === 10) line++; };
  const until = (s: string, what: string) => {
    const i = text.indexOf(s, pos);
    if (i < 0) fail(`Unclosed ${what}`);
    advance(i + s.length);
    return i;
  };
  const NAME = /[^\s/>=<"']+/y;
  const name = () => {
    NAME.lastIndex = pos;
    const m = NAME.exec(text);
    if (!m) return fail('Expected a name');
    pos += m[0].length;
    return m[0];
  };
  const ws = () => { while (pos < text.length && /\s/.test(text[pos])) advance(pos + 1); };

  if (text.charCodeAt(0) === 0xfeff) pos = 1;
  let root: El | undefined;
  const stack: El[] = [];
  while (pos < text.length) {
    const top = stack[stack.length - 1];
    if (text[pos] !== '<') {
      const next = text.indexOf('<', pos);
      const end = next < 0 ? text.length : next;
      const chunk = text.slice(pos, end);
      if (top) top.text += decode(chunk);
      else if (chunk.trim()) fail('Text outside of the root element');
      advance(end);
    } else if (text.startsWith('<!--', pos)) until('-->', 'comment');
    else if (text.startsWith('<![CDATA[', pos)) {
      const s = pos + 9, e = until(']]>', 'CDATA');
      if (top) top.text += text.slice(s, e);
    } else if (text.startsWith('<?', pos)) until('?>', 'processing instruction');
    else if (text.startsWith('<!', pos)) until('>', 'declaration');
    else if (text[pos + 1] === '/') {
      pos += 2;
      const n = name(); ws();
      if (text[pos] !== '>') fail(`Malformed closing tag </${n}`);
      pos++;
      if (!top) fail(`Unexpected closing tag </${n}>`);
      if (top.tag !== n) fail(`Closing tag </${n}> does not match <${top.tag}> opened on line ${top.src.line}`);
      top.src.endLine = line;
      stack.pop();
    } else {
      const start = line;
      pos++;
      const el: El = { tag: name(), attrs: {}, attrLines: {}, children: [], text: '', src: { file, line: start, endLine: start } }, spans: Record<string, [number, number]> = {};
      attrSpan.set(el, spans);
      for (;;) {
        ws();
        if (pos >= text.length) fail(`Unclosed tag <${el.tag}>`, start);
        if (text[pos] === '>') { pos++; stack.push(el); break; }
        if (text.startsWith('/>', pos)) { pos += 2; el.src.endLine = line; break; }
        const l = line, a = name(); ws();
        if (text[pos] !== '=') fail(`Attribute "${a}" in <${el.tag}> has no value`);
        pos++; ws();
        const q = text[pos];
        if (q !== '"' && q !== "'") fail(`Value of attribute "${a}" in <${el.tag}> must be quoted`);
        const e = text.indexOf(q, pos + 1);
        if (e < 0) fail(`Unclosed value of attribute "${a}" in <${el.tag}>`);
        const raw = text.slice(pos + 1, e);
        if (raw.includes('<')) fail(`Unclosed value of attribute "${a}" in <${el.tag}>`);
        if (a in el.attrs) fail(`Duplicate attribute "${a}" in <${el.tag}>`);
        el.attrs[a] = decode(raw.replace(/[\r\n\t]/g, ' '));
        el.attrLines[a] = l;
        spans[a] = [pos + 1, e];
        advance(e + 1);
      }
      if (top) top.children.push(el);
      else if (root) fail('More than one root element', start);
      else root = el;
    }
  }
  if (stack.length) { const t = stack[stack.length - 1]; fail(`<${t.tag}> is never closed`, t.src.line); }
  return root ?? fail('The file has no XML content');
}

export function serialize(el: El, ind = ''): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const a = Object.entries(el.attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  const t = el.text.trim();
  if (!el.children.length) return t ? `${ind}<${el.tag}${a}>${esc(t)}</${el.tag}>\n` : `${ind}<${el.tag}${a}/>\n`;
  return `${ind}<${el.tag}${a}>${esc(t)}\n${el.children.map(c => serialize(c, ind + '  ')).join('')}${ind}</${el.tag}>\n`;
}
