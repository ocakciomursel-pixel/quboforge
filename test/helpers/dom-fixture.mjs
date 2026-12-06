// Minimal DOM fixture for executing the actual classic bundle without a browser.
// Deliberately has no layout engine: this verifies startup/events, never pixels.
const decode = s => String(s).replace(/&(amp|quot|apos|lt|gt|nbsp);/g, (_, k) => ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' })[k]);
const camel = s => s.replace(/-([a-z])/g, (_, x) => x.toUpperCase());
const VOID = new Set(['input','meta','link','img','br','hr','source','area','wbr']);
export class DomNode {
  constructor(tag = 'div', attrs = {}) {
    this.tagName = tag.toUpperCase(); this.attrs = { ...attrs }; this.children = []; this.parentElement = null;
    this.dataset = Object.fromEntries(Object.entries(attrs).filter(([k]) => k.startsWith('data-')).map(([k, v]) => [camel(k.slice(5)), v]));
    this.listeners = {}; this.style = {}; this.clientWidth = 0; this.clientHeight = 0;
    this.hidden = 'hidden' in attrs; this.checked = 'checked' in attrs; this.disabled = 'disabled' in attrs;
    this.classList = { add: c => this.changeClass(c, true), remove: c => this.changeClass(c, false), toggle: (c, on) => this.changeClass(c, on ?? !this.className.split(' ').includes(c)) };
  }
  changeClass(c, on) { const s = new Set(this.className.split(' ').filter(Boolean)); if (on) s.add(c); else s.delete(c); this.className = [...s].join(' '); return on; }
  get className() { return this.attrs.class || ''; }
  set className(v) { this.attrs.class = v; }
  get id() { return this.attrs.id || ''; }
  get value() { return this._value ?? this.attrs.value ?? (this.tagName === 'SELECT' ? (this.children.find(c => c.tagName === 'OPTION' && 'selected' in c.attrs) || this.children.find(c => c.tagName === 'OPTION'))?.value ?? '' : this.tagName === 'OPTION' ? this.textContent : ''); }
  set value(v) { this._value = String(v); }
  get textContent() { return this.tagName === '#TEXT' ? this.text || '' : this.children.map(c => c.textContent).join(''); }
  set textContent(v) { const child = new DomNode('#text'); child.text = String(v); this.children = [child]; child.parentElement = this; }
  get innerHTML() { return this._html || ''; }
  set innerHTML(v) { this._html = String(v); this.children = []; parseInto(this, String(v)); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  append(...nodes) { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
  replaceChildren(...nodes) { this.children = []; this._html = ''; this.append(...nodes); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  async fire(type, extra = {}) { const e = { target: this, preventDefault() {}, ...extra }; for (const fn of this.listeners[type] || []) await fn(e); if (type === 'click' && this.onclick) await this.onclick(e); }
  click() { return this.fire('click'); }
  focus() {} scrollIntoView() {}
  matches(selector) {
    const tag = /^[a-z][\w-]*/i.exec(selector)?.[0];
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    for (const [, cl] of selector.matchAll(/\.([\w-]+)/g)) if (!this.className.split(/\s+/).includes(cl)) return false;
    for (const [, id] of selector.matchAll(/#([\w-]+)/g)) if (this.id !== id) return false;
    for (const [, name, value] of selector.matchAll(/\[([\w:-]+)(?:=["']([^"']*)["'])?\]/g)) {
      if (!(name in this.attrs)) return false;
      if (value !== undefined && this.attrs[name] !== value) return false;
    }
    return this.tagName !== '#TEXT';
  }
  querySelectorAll(s) {
    const out = [];
    const walk = n => { for (const c of n.children) { if (s.split(',').some(sel => c.matches(sel.trim()))) out.push(c); walk(c); } };
    walk(this); return out;
  }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  closest(s) { for (let n = this; n; n = n.parentElement) if (n.matches(s)) return n; return null; }
}
function parseInto(parent, html) {
  const stack = [parent];
  for (const token of html.matchAll(/<!--[\s\S]*?-->|<![^>]*>|<\/?[a-z][^>]*>|[^<]+/gi)) {
    const raw = token[0];
    if (raw.startsWith('<!')) continue;
    if (raw.startsWith('</')) { const tag = /^<\/([\w-]+)/.exec(raw)?.[1].toUpperCase(); for (let i = stack.length - 1; i > 0; i--) if (stack[i].tagName === tag) { stack.length = i; break; } continue; }
    if (raw.startsWith('<')) {
      const tag = /^<([\w-]+)/.exec(raw)[1], attrs = {};
      for (const m of raw.slice(tag.length + 1, -1).matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) attrs[m[1]] = decode(m[2] ?? m[3] ?? m[4] ?? '');
      const node = new DomNode(tag, attrs); stack.at(-1).append(node);
      if (!VOID.has(tag) && !raw.endsWith('/>')) stack.push(node);
    } else { const n = new DomNode('#text'); n.text = decode(raw); stack.at(-1).append(n); }
  }
}
export function fixtureDocument(html) {
  const doc = new DomNode('document'); parseInto(doc, html);
  doc.documentElement = doc.querySelector('html'); doc.body = doc.querySelector('body');
  doc.getElementById = id => doc.querySelectorAll('[id]').find(n => n.id === id) || null;
  doc.createElement = tag => new DomNode(tag);
  return doc;
}
