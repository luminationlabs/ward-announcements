/**
 * The preview's per-page checkboxes: a resource page marked for the export follows the
 * announcements unless its box is unticked, and unticked means *gone from the markup* — Copy reads
 * the preview's HTML and Save as PDF walks its nodes, so a section that was merely hidden would
 * still be pasted into the email. `public/preview-resources.js` is that rule; it runs here verbatim
 * in a `vm` against a stub tree parsed from the markup `richPreviewHtml()` emits (whose shape
 * test/roles.test.js pins from the server's side).
 *
 * Node only, and deliberately in process. Run with: npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/preview-resources.js', import.meta.url), 'utf8');

/** A node with only what the script is allowed to use. */
function element(name, attrs = {}, childNodes = []) {
  const el = {
    nodeType: 1,
    nodeName: name,
    attrs,
    childNodes,
    getAttribute: (k) => (k in el.attrs ? el.attrs[k] : null),
    setAttribute: (k, v) => { el.attrs[k] = String(v); },
    removeChild(child) {
      const i = el.childNodes.indexOf(child);
      assert.ok(i >= 0, 'removeChild of a node that is not a child');
      el.childNodes.splice(i, 1);
      return child;
    },
    appendChild(child) { el.childNodes.push(child); return child; },
    cloneNode(deep) {
      assert.equal(deep, true, 'only deep clones are made');
      return element(name, { ...el.attrs }, el.childNodes.map((c) => (c.nodeType === 3 ? { ...c } : c.cloneNode(true))));
    },
  };
  return el;
}

/** The preview element, parsed from well-formed, double-quoted markup. Not a general HTML parser. */
function parse(html) {
  const root = element('DIV');
  const stack = [root];
  const re = /<\/?([a-zA-Z0-9]+)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    const parent = stack[stack.length - 1];
    if (m[3] !== undefined) {
      parent.childNodes.push({ nodeType: 3, nodeValue: m[3].replace(/&amp;/g, '&').replace(/&quot;/g, '"') });
      continue;
    }
    const name = m[1].toUpperCase();
    if (m[0].startsWith('</')) {
      assert.equal(parent.nodeName, name, `mismatched </${name}>`);
      stack.pop();
      continue;
    }
    const attrs = {};
    for (const a of m[2].matchAll(/([a-zA-Z-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? '';
    const el = element(name, attrs);
    parent.childNodes.push(el);
    stack.push(el);
  }
  assert.equal(stack.length, 1, 'unclosed elements');
  return root;
}

/** What Copy would put on the clipboard: the preview's markup, attributes and all. */
function markup(node) {
  if (node.nodeType === 3) return node.nodeValue;
  const attrs = Object.entries(node.attrs).map(([k, v]) => ` ${k}="${v}"`).join('');
  return `<${node.nodeName.toLowerCase()}${attrs}>${node.childNodes.map(markup).join('')}</${node.nodeName.toLowerCase()}>`;
}
const inner = (root) => root.childNodes.map(markup).join('');
/** The preview's own children, by what they are. */
const order = (root) =>
  root.childNodes
    .filter((c) => c.nodeType === 1)
    .map((c) => (c.getAttribute('data-resources') !== null ? 'resources' : c.getAttribute('data-app-link') !== null ? 'link' : 'announcements'));

function load() {
  const window = {};
  const context = { window, Object, Array, String, RegExp };
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'preview-resources.js' });
  return window.PreviewResources;
}

const ANNOUNCEMENTS = `<div style="font-size:16px"><h3 style="color:#1f3a5f">Temple Trip</h3><p style="margin:0 0 0.6em">Saturday morning.</p></div>`;
const LINK = `<p data-app-link style="margin:1.6em 0 0"><a href="https://ward.example.org/#i=abc">Get these announcements on your phone each week</a>.</p>`;
const section = (id, title, body) =>
  `<section data-export-page="${id}"><h3 style="color:#1f3a5f">${title}</h3><p style="margin:0 0 0.6em">${body}</p></section>`;
const resources = (...parts) => `<div data-resources style="font-size:16px"><h2 style="font-size:20px">Resources</h2>${parts.join('')}</div>`;
const BOTH = resources(section(7, 'Building Schedule', 'Gym on Tuesdays.'), section(9, 'Ward Contacts &amp; Callings', 'Call the clerk.'));

describe("the preview's resource pages", () => {
  test('every marked page is in the preview to begin with, each with a box to name it', () => {
    const api = load();
    const root = parse(ANNOUNCEMENTS + BOTH);
    const all = api.adopt(root, null);
    assert.deepEqual(order(root), ['announcements'], 'the whole set is taken off the page and kept');
    assert.deepEqual(JSON.parse(JSON.stringify(api.pages(all))), [
      { id: '7', title: 'Building Schedule' },
      { id: '9', title: 'Ward Contacts & Callings' },
    ]);
    assert.equal(api.show(root, all, {}), 2);
    assert.deepEqual(order(root), ['announcements', 'resources']);
    assert.match(inner(root), /Resources<\/h2>.*Building Schedule.*Gym on Tuesdays\..*Ward Contacts.*Call the clerk\./u);
  });

  test('an unticked page is gone from the markup, not hidden in it', () => {
    const api = load();
    const root = parse(ANNOUNCEMENTS + BOTH);
    const all = api.adopt(root, null);
    assert.equal(api.show(root, all, { 9: true }), 1);
    const copied = inner(root);
    assert.doesNotMatch(copied, /Ward Contacts|Call the clerk|data-export-page="9"/u, 'nothing of the page is left to copy');
    assert.match(copied, /Resources<\/h2>.*Building Schedule.*Gym on Tuesdays\./u, 'the other page and the heading stay');
    assert.match(copied, /Temple Trip/u, 'and the announcements are untouched');
    assert.equal(root.childNodes.filter((c) => c.getAttribute?.('data-resources') !== null).length, 1, 'one block, not one per press');
  });

  test('with every page unticked there is no Resources section at all', () => {
    const api = load();
    const root = parse(ANNOUNCEMENTS + BOTH);
    const all = api.adopt(root, null);
    api.show(root, all, {});
    assert.equal(api.show(root, all, { 7: true, 9: true }), 0);
    assert.deepEqual(order(root), ['announcements']);
    assert.doesNotMatch(inner(root), /Resources|Building Schedule|Ward Contacts|data-resources/u, 'no heading over nothing');
  });

  test('ticking a page again brings it back whole, in its place', () => {
    const api = load();
    const root = parse(ANNOUNCEMENTS + BOTH);
    const all = api.adopt(root, null);
    api.show(root, all, { 7: true, 9: true });
    api.show(root, all, { 7: true });
    assert.doesNotMatch(inner(root), /Building Schedule/u);
    assert.equal(api.show(root, all, { 7: false, 9: false }), 2);
    const copied = inner(root);
    assert.ok(copied.indexOf('Building Schedule') < copied.indexOf('Ward Contacts'), 'in the order the tab lists them');
    assert.match(copied, /Gym on Tuesdays\..*Call the clerk\./u);
    assert.equal(api.pages(all).length, 2, 'the kept set was never cut down');
  });

  test('the pages follow the app link, which closes the announcements', () => {
    const api = load();
    // As the modal's refetch leaves it: fresh markup, then the link carried across and appended.
    const root = parse(ANNOUNCEMENTS + BOTH + LINK);
    assert.deepEqual(order(root), ['announcements', 'resources', 'link']);
    const all = api.adopt(root, null);
    api.show(root, all, {});
    assert.deepEqual(order(root), ['announcements', 'link', 'resources']);
    api.show(root, all, { 7: true });
    assert.deepEqual(order(root), ['announcements', 'link', 'resources'], 'and stay there when one is unticked');
  });

  test('a refreshed preview keeps the choice, and follows what the server now sends', () => {
    const api = load();
    const off = { 9: true };
    const root = parse(ANNOUNCEMENTS + BOTH);
    let all = api.adopt(root, null);
    api.show(root, all, off);

    // The modal reopened: fresh markup with every page in it again; the unticked one stays out.
    const again = parse(ANNOUNCEMENTS + BOTH);
    all = api.adopt(again, all);
    assert.equal(api.pages(all).length, 2, 'the fresh block is the whole set');
    assert.equal(api.show(again, all, off), 1);
    assert.doesNotMatch(inner(again), /Ward Contacts/u);

    // A page added since: its box starts ticked, the old choice still holds.
    const more = parse(ANNOUNCEMENTS + resources(section(7, 'Building Schedule', 'x'), section(9, 'Ward Contacts', 'y'), section(12, 'Cleaning', 'z')));
    all = api.adopt(more, all);
    assert.equal(api.show(more, all, off), 2);
    assert.match(inner(more), /Building Schedule.*Cleaning/u);
    assert.doesNotMatch(inner(more), /Ward Contacts/u);

    // No page marked any more: nothing is kept from before.
    const none = parse(ANNOUNCEMENTS);
    all = api.adopt(none, all);
    assert.equal(all, null);
    assert.equal(api.pages(all).length, 0);
    assert.equal(api.show(none, all, off), 0);
    assert.deepEqual(order(none), ['announcements']);
  });

  test('its own cut-down copy is never taken for the whole set', () => {
    const api = load();
    const root = parse(ANNOUNCEMENTS + BOTH);
    const all = api.adopt(root, null);
    api.show(root, all, { 9: true });
    // Asked again with nothing new from the server: what is on the page lacks the unticked page.
    const kept = api.adopt(root, all);
    assert.equal(kept, all, 'the set it already had');
    assert.equal(api.pages(kept).length, 2, 'the unticked page can still be ticked again');
    assert.equal(api.show(root, kept, {}), 2);
    assert.match(inner(root), /Ward Contacts/u);
  });

  test('the choice rides to the page the modal opens, and only as page numbers', () => {
    const api = load();
    assert.equal(api.pageHref({}), '/admin/announcements/preview');
    assert.equal(api.pageHref({ 7: false }), '/admin/announcements/preview', 'a page ticked again is not left out');
    assert.equal(api.pageHref({ 7: true, 9: true, 12: false }), '/admin/announcements/preview?off=7,9');
    const back = (search) => Object.keys(api.offFromSearch(search));
    assert.deepEqual(back(api.pageHref({ 7: true, 9: true }).split('preview')[1]), ['7', '9'], 'and is read back as it was written');
    assert.deepEqual(back('?msg=x&off=9'), ['9']);
    assert.deepEqual(back('?off=7&msg=x'), ['7']);
    assert.deepEqual(back(''), []);
    assert.deepEqual(back('?off='), []);
    assert.deepEqual(back('?off=7,,9,'), ['7', '9']);
    for (const junk of ['?off=abc', '?off=7;x', '?off=__proto__', '?buff=7', '?off=7x']) {
      assert.deepEqual(back(junk), [], `${junk} leaves nothing out`);
    }
  });
});
