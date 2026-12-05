/**
 * "Save as PDF" builds a pdfmake document from the preview's markup — the same inline-styled HTML
 * `richPreviewHtml()` renders for the modal and the standalone page — so the PDF can only ever say
 * what the copy says. `public/preview-pdf.js` runs verbatim in a `vm` against a stub DOM parsed
 * from that markup; pdfmake itself is stubbed so the test sees the document definition. The last
 * block then renders a few of those definitions through the real pdfmake and reads the bytes back
 * with the real pdf.js, so a dependency bump that breaks the export fails here.
 *
 * Node only, and deliberately in process. Run with: npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/preview-pdf.js', import.meta.url), 'utf8');

/**
 * The smallest DOM the converter needs, parsed from the well-formed, double-quoted markup the
 * renderer emits (markdown-it + the preview's inline-style rewrite). Not a general HTML parser.
 */
function parse(html) {
  const VOID = new Set(['BR', 'IMG', 'HR']);
  const root = { nodeType: 1, nodeName: 'DIV', attrs: {}, childNodes: [] };
  const stack = [root];
  const re = /<\/?([a-zA-Z0-9]+)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    const parent = stack[stack.length - 1];
    if (m[3] !== undefined) {
      parent.childNodes.push({ nodeType: 3, nodeValue: decode(m[3]) });
      continue;
    }
    const name = m[1].toUpperCase();
    if (m[0].startsWith('</')) {
      assert.equal(parent.nodeName, name, `mismatched </${name}>`);
      stack.pop();
      continue;
    }
    const attrs = {};
    for (const a of m[2].matchAll(/([a-zA-Z-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = decode(a[2] ?? '');
    const el = {
      nodeType: 1,
      nodeName: name,
      attrs,
      childNodes: [],
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
    };
    parent.childNodes.push(el);
    if (!VOID.has(name)) stack.push(el);
  }
  assert.equal(stack.length, 1, 'unclosed elements');
  return root;
}
function decode(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

function load({ fontBytes = null } = {}) {
  const created = [];
  const registered = { vfs: {}, fonts: {} };
  const fetched = [];
  const window = {
    pdfMake: {
      createPdf(doc) {
        created.push(doc);
        return { download: async () => undefined };
      },
      addVirtualFileSystem(vfs) { Object.assign(registered.vfs, vfs); },
      addFonts(fonts) { Object.assign(registered.fonts, fonts); },
    },
  };
  const context = {
    window,
    document: { createElement: () => { throw new Error('no DOM in the test'); }, head: {} },
    // The only fetch the converter makes outside an image is the emoji font.
    fetch: async (url) => {
      fetched.push(url);
      if (!fontBytes) return { ok: false, status: 404 };
      return { ok: true, arrayBuffer: async () => fontBytes.buffer.slice(fontBytes.byteOffset, fontBytes.byteOffset + fontBytes.byteLength) };
    },
    btoa: (s) => Buffer.from(s, 'latin1').toString('base64'),
    Uint8Array,
    RegExp,
    Promise,
    Object,
    Array,
    String,
    Number,
    Math,
    Date,
    Error,
    console,
  };
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'preview-pdf.js' });
  return { api: window.PreviewPdf, created, registered, fetched };
}

/** Every text run in a pdfmake content item, joined — what the PDF would say. */
function textOf(item) {
  if (item == null) return '';
  if (typeof item === 'string') return item;
  if (Array.isArray(item)) return item.map(textOf).join('');
  if (item.text !== undefined) return textOf(item.text);
  if (item.stack) return item.stack.map(textOf).join('\n');
  if (item.ul) return item.ul.map(textOf).join('\n');
  if (item.ol) return item.ol.map(textOf).join('\n');
  if (item.table) return item.table.body.map((r) => r.map(textOf).join(' | ')).join('\n');
  return '';
}

// Exactly the shape richPreviewHtml() emits: a font-styled wrapper, an <h3> per announcement, the
// body with class→style rewrites, a leader row flattened to "left … right", and an image paragraph.
const PREVIEW = `<div style="font-family:-apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#111">
<h3 style="font-family:-apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;font-size:17px;font-weight:600;margin:1.1em 0 0.3em;color:#1f3a5f">Ward Temple Day &amp; Potluck</h3>
<h2 style="text-align:center">Centered heading</h2>
<p style="text-align:center;margin-top:1.8em;margin-bottom:0.6em">Centered line</p>
<p style="margin:0 0 0.6em">A <strong>bold</strong> word, an <em>italic</em> one and a <a href="https://example.com/x">link</a>.<br>
Second line after a break.</p>
<p style="margin:0 0 0.6em">Speaker … Jane Doe</p>
<ul>
<li>tight <strong>one</strong></li>
<li>two</li>
</ul>
<p style="margin:0.4em 0 0.6em"><a href="https://example.com/images/k1"><img src="https://example.com/images/k1" alt="" style="max-height:220px"></a><a href="https://example.com/images/k2"><img src="https://example.com/images/k2" alt="" style="max-height:220px"></a></p>
<h3 style="font-size:17px;color:#1f3a5f">Second announcement</h3>
<p style="margin:0 0 0.6em">Body two.</p>
</div>`;

describe('the preview-to-PDF converter', () => {
  test('carries the preview into pdfmake text runs with its formatting', async () => {
    const { api } = load();
    const loaded = [];
    const doc = await api.build(parse(PREVIEW), {
      title: 'Ward Announcements',
      now: new Date(2026, 8, 27),
      loadImage: async (src) => {
        loaded.push(src);
        return src.endsWith('k2') ? null : 'data:image/jpeg;base64,AAAA';
      },
    });
    assert.equal(doc.pageSize, 'LETTER');
    assert.equal(doc.defaultStyle.font, 'Roboto');
    const c = doc.content;
    assert.equal(textOf(c[0]), 'Ward Announcements', 'the app name heads the page');
    assert.match(textOf(c[1]), /September 27, 2026/u, 'then the date');

    const h3 = c[2];
    assert.equal(textOf(h3), 'Ward Temple Day & Potluck', 'entities are decoded, not printed');
    assert.equal(h3.bold, true);
    assert.equal(h3.fontSize, 14);

    const centeredHeading = c[3];
    assert.equal(textOf(centeredHeading), 'Centered heading');
    assert.equal(centeredHeading.alignment, 'center');
    const centeredLine = c[4];
    assert.equal(centeredLine.alignment, 'center');
    assert.ok(centeredLine.margin[1] > 12, 'the gap class became a top margin');

    const para = c[5];
    assert.equal(textOf(para), 'A bold word, an italic one and a link.\nSecond line after a break.');
    const runs = para.text;
    assert.equal(runs.find((r) => r.text === 'bold').bold, true);
    assert.equal(runs.find((r) => r.text === 'italic').italics, true);
    const link = runs.find((r) => r.text === 'link');
    assert.equal(link.link, 'https://example.com/x');
    assert.equal(link.decoration, 'underline');
    assert.ok(!runs.some((r) => r.text.includes('<')), 'no markup leaks into the text');

    assert.equal(textOf(c[6]), 'Speaker … Jane Doe', 'a flattened leader row reads as one line');

    const list = c[7];
    assert.ok(list.ul, 'a list is a pdfmake ul');
    assert.equal(list.ul.length, 2);
    assert.equal(textOf(list.ul[0]), 'tight one', 'a tight item is one text block, bold word and all');
    assert.equal(list.ul[0].text.find((r) => r.text === 'one').bold, true);

    // Both images were asked for; the one that failed to load is dropped rather than failing the
    // export (pdfmake throws on a missing image), and no <img> src is left in the document.
    assert.deepEqual(loaded, ['https://example.com/images/k1', 'https://example.com/images/k2']);
    const images = c.filter((item) => item.image);
    assert.equal(images.length, 1);
    assert.equal(images[0].image, 'data:image/jpeg;base64,AAAA');
    assert.ok(Array.isArray(images[0].fit));

    assert.equal(textOf(c[c.length - 2]), 'Second announcement');
    assert.equal(textOf(c[c.length - 1]), 'Body two.');
    assert.equal(doc.footer(1, 1), null, 'no page number on a one-page handout');
    assert.match(textOf(doc.footer(2, 3)), /2 of 3/u);
  });

  const EMOJI_HTML = '<div><h3>Welcome 👋</h3><p>Potluck <strong>🍲🥧</strong> on Friday 👨‍👩‍👧‍👦 — bring a dish ✅ 🇺🇸.</p><p>© 2026 Ward™ ‼ 1️⃣</p></div>';

  test('emoji become their own runs in the emoji font, one per cluster', async () => {
    // Roboto has no emoji glyphs and pdfmake cannot fall back to a font that does, so each emoji
    // cluster is set in Noto Emoji — and a ZWJ family or a skin-toned hand must stay *one* run, or
    // the font's ligature shaping never sees the whole sequence.
    const { api } = load();
    const doc = await api.build(parse(EMOJI_HTML), { now: new Date(2026, 0, 4), emojiFont: 'NotoEmoji' });
    assert.equal(textOf(doc.content[1]), 'Welcome 👋');
    assert.equal(doc.content[1].text[1].font, 'NotoEmoji');
    const runs = doc.content[2].text;
    const emoji = runs.filter((r) => r.font === 'NotoEmoji').map((r) => r.text);
    assert.deepEqual([...emoji], ['🍲🥧', '👨‍👩‍👧‍👦', '✅', '🇺🇸']);
    assert.equal(runs.find((r) => r.text === '🍲🥧').bold, true, 'the emoji run keeps its formatting');
    assert.ok(runs.every((r) => r.font === 'NotoEmoji' || !/\p{Extended_Pictographic}/u.test(r.text)), 'no emoji in a Roboto run');
    // Unicode calls © ® ‼ ™ pictographic too, but Roboto has them, and an announcement may well.
    // A keycap's selector and combining mark are in neither font and go; the digit stays.
    assert.equal(textOf(doc.content[3]), '© 2026 Ward™ ‼ 1');
    assert.ok(doc.content[3].text.every((r) => !r.font), 'those stay in the default font');
  });

  test('without the emoji font, emoji are dropped rather than printed as boxes', async () => {
    const { api } = load();
    const doc = await api.build(parse(EMOJI_HTML), { now: new Date(2026, 0, 4) });
    assert.equal(textOf(doc.content[1]), 'Welcome');
    assert.equal(textOf(doc.content[2]), 'Potluck on Friday — bring a dish .');
    assert.equal(textOf(doc.content[3]), '© 2026 Ward™ ‼ 1');
  });

  test('download registers the emoji font with pdfmake and reports its progress', async () => {
    const bytes = new Uint8Array([0x77, 0x4f, 0x46, 0x46, 0, 1, 2, 3]); // "wOFF" + a little
    const { api, created, registered, fetched } = load({ fontBytes: bytes });
    const seen = [];
    const name = await api.download(parse('<div><p>Hi 👋</p></div>'), {
      title: 'Ward',
      now: new Date(2026, 8, 27),
      loadImage: async () => null,
      onStatus: (t) => seen.push(t),
    });
    assert.equal(name, 'ward-announcements-2026-09-27.pdf');
    assert.deepEqual(fetched, ['/vendor/noto-emoji/NotoEmoji-Regular.woff']);
    assert.equal(registered.vfs['NotoEmoji.woff'], Buffer.from(bytes).toString('base64'));
    assert.equal(registered.fonts.NotoEmoji.normal, 'NotoEmoji.woff');
    assert.equal(created[0].content[created[0].content.length - 1].text[1].font, 'NotoEmoji', 'the run was set in it');
    assert.equal(seen.length, 2, 'a "getting the tools" message, then a "building" one');
    assert.match(seen[1], /Building/u);

    // A second download does not fetch the font again.
    await api.download(parse('<div><p>x</p></div>'), { title: 'Ward', loadImage: async () => null });
    assert.equal(fetched.length, 1);
  });

  test('download survives the emoji font being unavailable', async () => {
    const { api, created, fetched } = load(); // fetch answers 404
    await api.download(parse('<div><p>Hi 👋</p></div>'), { title: 'Ward', loadImage: async () => null });
    assert.equal(fetched.length, 1);
    assert.equal(textOf(created[0].content[created[0].content.length - 1]), 'Hi', 'the emoji was dropped instead');
  });

  test('a code block keeps its line breaks and indent', async () => {
    const { api } = load();
    const doc = await api.build(parse('<div><pre><code>line one\n  line two\n</code></pre></div>'), {
      now: new Date(2026, 0, 4),
    });
    assert.equal(doc.content[1].text, 'line one\n  line two');
    assert.equal(doc.content[1].preserveLeadingSpaces, true);
  });

  test('a small image is not blown up to the page width', async () => {
    const { api } = load();
    const doc = await api.build(parse('<div><p><img src="/images/k1"></p><p><img src="/images/k2"></p></div>'), {
      now: new Date(2026, 0, 4),
      loadImage: async (src) => ({ data: 'data:image/jpeg;base64,AAAA', width: src.endsWith('k1') ? 200 : 1600, height: src.endsWith('k1') ? 100 : 1200 }),
    });
    const [small, big] = doc.content.filter((i) => i.image);
    assert.deepEqual([...small.fit], [150, 75], '200×100 px is 150×75 pt, well inside the page');
    assert.equal(big.fit[0], 504, 'a big flyer is capped at the content width');
    assert.equal(big.fit[1], 260);
  });

  test('portrait flyers side by side share a row; a wide picture keeps its own, centred', async () => {
    const { api } = load();
    const sizes = { tall1: [1200, 1600], tall2: [900, 1400], tall3: [1000, 1500], wide: [2400, 900] };
    const doc = await api.build(
      parse('<div><p><img src="/images/tall1"><img src="/images/tall2"></p><p>text</p><p><img src="/images/tall3"><img src="/images/wide"></p></div>'),
      {
        now: new Date(2026, 0, 4),
        loadImage: async (src) => {
          const [width, height] = sizes[src.split('/').pop()];
          return { data: `data:image/jpeg;base64,${src.split('/').pop()}`, width, height };
        },
      },
    );
    const row = doc.content.find((i) => i.columns);
    assert.ok(row.unbreakable, 'a pair never splits across a page');
    assert.deepEqual([...row.columns.map((c) => c.image)], ['data:image/jpeg;base64,tall1', 'data:image/jpeg;base64,tall2']);
    assert.ok(row.columns.every((c) => c.fit[0] <= (504 - 14) / 2 && c.alignment === 'center'));
    const alone = doc.content.filter((i) => i.image);
    assert.deepEqual([...alone.map((i) => i.image)], ['data:image/jpeg;base64,tall3', 'data:image/jpeg;base64,wide'], 'a wide picture is not halved, so its neighbour stands alone too');
    assert.ok(alone.every((i) => i.alignment === 'center'));
    assert.equal(doc.content.filter((i) => i.columns).length, 1, 'pictures with text between them are not paired');
  });

  // "Include a link to the app" appends one marked paragraph to the preview. In the PDF it closes
  // the document under a rule, with a QR of the same address beside it.
  test('an image is embedded at the size the page prints it, not the size it was uploaded', () => {
    const { api } = load();
    const size = (w, h) => { const s = api.embedSize(w, h); return [s.width, s.height].join('x'); };
    // The box is 504 x 260pt and the target 4px per point: a portrait flyer is bound by the height.
    assert.equal(size(1200, 1600), '780x1040', 'a portrait upload shrinks to the 260pt it is given');
    assert.equal(size(1600, 1200), '1387x1040', 'a landscape one too');
    assert.equal(size(1600, 400), '1600x400', 'a banner already has fewer than the page width could use');
    assert.equal(size(300, 200), '300x200', 'a small image is never enlarged');
    assert.equal(size(4000, 1), '2016x1', 'and never rounds away to nothing');
  });

  test('the app link closes the document, as a panel with a QR of the same address', async () => {
    const { api } = load();
    const url = 'https://ward.example.org/#i=abc-DEF_123';
    const invite =
      `<p data-app-link style="margin:1.6em 0 0">` +
      `<a href="${url}" style="font-weight:600">Get these announcements on your phone each week</a>. ` +
      `<span style="color:#666">This link works through October 20.</span></p>`;
    const doc = await api.build(parse(PREVIEW + invite), {
      title: 'Ward Announcements',
      now: new Date(2026, 8, 27),
      loadImage: async () => null,
    });
    const c = doc.content;
    assert.equal(textOf(c[0]), 'Ward Announcements', 'the heading is as it was');
    assert.equal(textOf(c[2]), 'Ward Temple Day & Potluck');
    const foot = c[c.length - 1];
    assert.equal(foot.unbreakable, true, 'the words and the QR stay on one page');
    assert.ok(foot.layout.fillColor(), 'a tinted panel sets it apart from the announcements');
    assert.equal(foot.layout.hLineWidth() + foot.layout.vLineWidth(), 0, 'with no rules of its own');
    const [qr, text] = foot.table.body[0];
    assert.equal(qr.qr, url, 'the QR is the same address');
    // pdfmake draws floor(fit / modules) points a module; a link is 37 to 45 modules.
    assert.ok(Math.floor(qr.fit / 45) >= 2, 'two points a module, so it scans from paper');
    assert.equal(text.verticalAlignment, 'middle', 'the words sit beside the middle of the code');
    const [heading, how, until] = text.stack;
    assert.equal(textOf(heading), 'Get these announcements on your phone each week', 'the invitation heads it');
    assert.equal(heading.text.length, 1);
    assert.equal(heading.text[0].link, url, 'and is the link, fragment intact');
    assert.ok(heading.bold && heading.fontSize > how.fontSize);
    assert.match(textOf(how), /^Scan the code with your phone’s camera, or tap the line above\.$/u);
    assert.equal(textOf(until), 'This link works through October 20.', 'the day it lapses, without the stray full stop');
    assert.equal(text.stack.flatMap((part) => part.text).filter((r) => typeof r === 'object' && r.link).length, 1, 'one link');

    // A link with no last day (none is minted that way today) is the panel without that line.
    const open = await api.build(parse(`${PREVIEW}<p data-app-link><a href="${url}">Get these announcements on your phone each week</a>.</p>`), {
      title: 'Ward Announcements',
      loadImage: async () => null,
    });
    assert.equal(open.content[open.content.length - 1].table.body[0][1].stack.length, 2);
    assert.ok(!c.slice(0, -1).some((item) => /on your phone/u.test(textOf(item))), 'and it is said once');
  });

  test('a heading is never left at the foot of a page without its text', async () => {
    const { api } = load();
    const doc = await api.build(parse(PREVIEW), { title: 'Example Ward', loadImage: async () => null });
    const headings = doc.content.filter((c) => c.headlineLevel);
    assert.equal(headings.map((h) => h.headlineLevel).join(), '3,2,3', 'every heading is marked for the rule');

    // pdfmake asks about each node with the nodes laid out around it, the page's footer among them.
    const footer = doc.footer(1, 2);
    assert.ok(doc.styles[footer.style], 'the footer is styled by the name the rule knows it by');
    const ask = (node, following, next) =>
      doc.pageBreakBefore(node, { getFollowingNodesOnPage: () => following, getNodesOnNextPage: () => next });
    const h3 = { headlineLevel: 3 };
    const h2 = { headlineLevel: 2 };
    const para = { text: 'body' };
    assert.equal(ask(h3, [footer], [para, footer]), true, 'alone above the footer, its text overleaf');
    assert.equal(ask(h2, [h3, footer], [para, footer]), true, 'a run of headings moves together');
    assert.equal(ask(h3, [para, footer], [para, footer]), false, 'its text starts on the same page');
    assert.equal(ask(h3, [footer], []), false, 'a heading that closes the document stays put');
    const forced = { headlineLevel: 2, pageBreak: 'before' };
    assert.equal(ask(h3, [footer], [forced, para, footer]), false, 'and so does one that closes the page before a forced break');
    assert.equal(ask(h2, [h3, footer], [forced, para, footer]), false, 'a run of headings there too');
    assert.equal(ask(para, [footer], [para, footer]), false, 'only headings move');
  });

  test('an empty preview still makes a document', async () => {
    const { api } = load();
    const doc = await api.build(
      parse('<div style="font-size:16px"><p><em>No current announcements.</em></p></div>'),
      { now: new Date(2026, 0, 4) },
    );
    assert.equal(textOf(doc.content[doc.content.length - 1]), 'No current announcements.');
    assert.equal(doc.content[doc.content.length - 1].text[0].italics, true);
  });

  test('download names the file after the title and the day', async () => {
    const { api, created } = load();
    const name = await api.download(parse('<div><p>x</p></div>'), {
      title: 'Ward Announcements',
      now: new Date(2026, 8, 27),
      loadImage: async () => null,
    });
    assert.equal(name, 'ward-announcements-2026-09-27.pdf');
    assert.equal(created.length, 1);
    assert.equal(textOf(created[0].content[created[0].content.length - 1]), 'x');
  });

  // A ward's app is often named for the ward alone, and a handout headed "Maple Grove Ward" does
  // not say what it is. The word is added once: under the name, in the file's name and its title.
  test('says "Announcements" under a name that does not, and only then', async () => {
    const { api, created } = load();
    const opts = (title) => ({ title, now: new Date(2026, 8, 27), loadImage: async () => null });
    const bare = await api.build(parse(PREVIEW), opts('Maple Grove Ward'));
    assert.equal(textOf(bare.content[0]), 'Maple Grove Ward', 'the name is still the heading');
    assert.match(textOf(bare.content[1]), /^Announcements\s+·\s+Sunday, September 27, 2026$/u);
    assert.equal(bare.content[1].text[0].bold, true);
    assert.match(bare.info.title, /^Maple Grove Ward Announcements — Sunday/u);
    assert.equal(await api.download(parse(PREVIEW), opts('Maple Grove Ward')), 'maple-grove-ward-announcements-2026-09-27.pdf');

    for (const title of ['Ward Announcements', 'Maple Grove announcements']) {
      const named = await api.build(parse(PREVIEW), opts(title));
      assert.match(textOf(named.content[1]), /^Sunday, September 27, 2026$/u, `${title}: the date alone`);
      assert.doesNotMatch(named.info.title, /nnouncements.*nnouncements/u);
    }
    assert.equal(await api.download(parse(PREVIEW), opts('Ward Announcements')), 'ward-announcements-2026-09-27.pdf');
    assert.equal(created.length, 2);
  });

  // The resource pages marked for the export are a `data-resources` block after the announcements
  // (richPreviewHtml), less any the preview's checkboxes took out.
  test('resource pages start a new page under their heading, after the app link', async () => {
    const { api } = load();
    const invite = `<p data-app-link style="margin:1.6em 0 0"><a href="https://ward.example.org/#i=abc">Get these announcements on your phone each week</a>.</p>`;
    const resources = `<div data-resources style="font-size:16px">
<h2 style="font-size:20px;border-top:1px solid #bbb">Resources</h2>
<section data-export-page="7">
<h3 style="font-size:17px">Building Schedule</h3>
<p style="margin:0 0 0.6em">Gym: <strong>Tuesdays</strong>.</p>
<p style="margin:0.4em 0 0.6em"><a href="https://example.com/images/r1"><img src="https://example.com/images/r1" alt=""></a><a href="https://example.com/images/map.pdf" title="PDF" data-pdf="https://example.com/images/map.pdf" data-pages="3"><img src="https://example.com/images/t" alt="PDF"></a></p>
</section>
<section data-export-page="9">
<h3 style="font-size:17px">Contacts</h3>
<p style="margin:0 0 0.6em">Call the clerk.</p>
</section>
</div>`;
    const loaded = [];
    const build = (markup, pdfsAtEnd) =>
      api.build(parse(markup), {
        title: 'Maple Grove Ward',
        now: new Date(2026, 8, 27),
        pdfsAtEnd,
        loadImage: async (src) => {
          loaded.push(src);
          return 'data:image/jpeg;base64,AAAA';
        },
        loadPdf: async (url, full) =>
          full
            ? { count: 3, first: null, pages: [1, 2, 3].map((n) => ({ data: `data:image/jpeg;base64,P${n}`, width: 816, height: 1056 })) }
            : { count: 3, first: { data: 'data:image/jpeg;base64,FIRST', width: 816, height: 1056 }, pages: [] },
      });

    // The preview holds the announcements, the link the checkbox added, then the resources.
    const doc = await build(PREVIEW + invite + resources, false);
    const c = doc.content;
    const at = c.findIndex((item) => textOf(item) === 'Resources');
    assert.ok(at > 0);
    assert.equal(c.filter((item) => item.pageBreak === 'before').length, 1, 'one break, at the section');
    assert.equal(c[at].pageBreak, 'before');
    assert.equal(c[at].fontSize, 20, 'headed like the document');
    assert.equal(c[at].headlineLevel, 2);
    assert.ok(c[at - 1].unbreakable && c[at - 1].table.body[0][0].qr, 'the app link closes the announcements, before the break');
    assert.equal(textOf(c[at - 2]), 'Body two.', 'and nothing of the resources is among them');
    assert.deepEqual(
      Array.from(c.slice(at + 1), (item) => textOf(item) || (item.image ? 'picture' : '?')),
      // The page's image, then its PDF's first page, each drawn like an announcement's.
      ['Building Schedule', 'Gym: Tuesdays.', 'picture', 'picture', 'Contacts', 'Call the clerk.'],
    );
    assert.ok(loaded.includes('https://example.com/images/r1'), "a page's image is fetched like an announcement's");

    // A page's multi-page PDF goes to the end with the rest, after the resources.
    const full = await build(PREVIEW + resources, true);
    const f = full.content;
    const start = f.findIndex((item) => textOf(item) === 'Resources');
    assert.match(textOf(f.find((item) => /^PDF \(3 pages\)/u.test(textOf(item)))), /printed in full at the end/u);
    assert.deepEqual(Array.from(f.slice(-3), (item) => item.image), ['data:image/jpeg;base64,P1', 'data:image/jpeg;base64,P2', 'data:image/jpeg;base64,P3']);
    assert.ok(start < f.length - 3);

    // With no announcements at all the pages still follow, on their own page.
    const empty = await build('<div><p><em>No current announcements.</em></p></div>' + resources, false);
    assert.equal(textOf(empty.content[2]), 'No current announcements.');
    assert.equal(empty.content[3].pageBreak, 'before');
  });

  test('the date is the Sunday the handout is for, not the day it was exported', async () => {
    const { api, created } = load();
    const dated = async (now) => {
      const doc = await api.build(parse(PREVIEW), { title: 'Ward', now, loadImage: async () => null });
      return textOf(doc.content[1]);
    };
    assert.match(await dated(new Date(2026, 8, 24, 21)), /Sunday, September 27, 2026/u, 'a Thursday export');
    assert.match(await dated(new Date(2026, 8, 27, 23, 59)), /Sunday, September 27, 2026/u, 'on the Sunday itself');
    assert.match(await dated(new Date(2026, 8, 28)), /Sunday, October 4, 2026/u, 'Monday belongs to the next one');
    assert.match(await dated(new Date(2026, 11, 30)), /Sunday, January 3, 2027/u, 'across a year end');

    const name = await api.download(parse(PREVIEW), { title: 'Ward', now: new Date(2026, 8, 24), loadImage: async () => null });
    assert.equal(name, 'ward-announcements-2026-09-27.pdf', 'the file is named for the same day');
    assert.match(created[created.length - 1].info.title, /September 27, 2026/u);
  });

  // An attached PDF is its thumbnail in the preview, in a link marked `data-pdf` (richPreviewHtml).
  // The export draws it from the PDF itself: a one-page flyer beside its announcement like an
  // image, and a longer one the same way — or, with "Print multi-page PDFs in full at the end"
  // ticked, as a note there and its pages after everything else.
  const WITH_PDFS = `<div>
<h3>Flyer</h3>
<p><a href="/images/one.pdf" data-pdf="/images/one.pdf" data-pages="1"><img src="/images/one.jpg" alt="PDF"></a><a href="/images/pic"><img src="/images/pic" alt=""></a></p>
<h3>Packet</h3>
<p><a href="/images/three.pdf" data-pdf="/images/three.pdf" data-pages="3"><img src="/images/three.jpg" alt="PDF"></a></p>
<h3>Packet again</h3>
<p><a href="/images/three.pdf" data-pdf="/images/three.pdf" data-pages="3"><img src="/images/three.jpg" alt="PDF"></a></p>
<p data-app-link><a href="https://ward.example/#i=x">Get these announcements on your phone each week</a>.</p>
</div>`;
  const page = (name) => ({ data: `data:image/jpeg;base64,${name}`, width: 816, height: 1056 }); // letter, in CSS px
  const pdfLoader = (asked) => async (url, full) => {
    asked.push([url, full]);
    const count = url.includes('three') ? 3 : 1;
    if (full && count > 1) return { count, first: null, pages: [page('p1'), page('p2'), page('p3')] };
    return { count, first: page(url.includes('three') ? 'three-first' : 'one-first'), pages: [] };
  };
  const imageLoader = async () => ({ data: 'data:image/jpeg;base64,PIC', width: 400, height: 300 });

  test("unticked, every attached PDF prints its first page beside its announcement, drawn from the PDF", async () => {
    const { api } = load();
    const asked = [];
    const doc = await api.build(parse(WITH_PDFS), { now: new Date(2026, 0, 4), loadImage: imageLoader, loadPdf: pdfLoader(asked) });
    // Spread: arrays born in the vm have their own Array prototype, which deepEqual tells apart.
    const images = [...doc.content.filter((i) => i.image).map((i) => i.image)];
    assert.deepEqual(images, [
      'data:image/jpeg;base64,one-first',
      'data:image/jpeg;base64,PIC',
      'data:image/jpeg;base64,three-first',
      'data:image/jpeg;base64,three-first',
    ], 'in place, in order, never the small thumbnail');
    assert.ok(!doc.content.some((i) => i.pageBreak), 'nothing is added at the end');
    assert.deepEqual(asked, [['/images/one.pdf', false], ['/images/three.pdf', false]], 'each PDF read once');
  });

  test('ticked, a multi-page PDF prints in full at the end, and a one-page flyer stays beside its announcement', async () => {
    const { api } = load();
    const asked = [];
    const doc = await api.build(parse(WITH_PDFS), { now: new Date(2026, 0, 4), loadImage: imageLoader, loadPdf: pdfLoader(asked), pdfsAtEnd: true });
    const c = doc.content;
    assert.equal(c.filter((i) => i.image === 'data:image/jpeg;base64,one-first').length, 1, 'the one-page flyer is still beside its announcement');
    const notes = c.filter((i) => /printed in full at the end/u.test(textOf(i)));
    assert.equal(notes.length, 2, 'each announcement with the packet says where it went');
    assert.match(textOf(notes[0]), /3 pages/u);
    const appendix = c.filter((i) => i.pageBreak === 'before');
    assert.deepEqual([...appendix.map((i) => i.image)], ['p1', 'p2', 'p3'].map((n) => `data:image/jpeg;base64,${n}`), 'its pages once, in order');
    assert.ok(c.indexOf(appendix[0]) > c.findIndex((i) => i.unbreakable), 'after the app link that closes the handout');
    assert.ok(appendix.every((i) => i.fit[0] <= 504 && i.fit[1] <= 792 - 112), 'each fits a page');
  });

  test('a very long PDF prints only its first pages at the end, and says so', async () => {
    const { api } = load();
    // What loadPdfAttachment returns for a 120-page PDF: the count, and the 30 pages it drew.
    const doc = await api.build(parse(WITH_PDFS), {
      now: new Date(2026, 0, 4),
      loadImage: imageLoader,
      loadPdf: async (url, full) =>
        url.includes('three') && full
          ? { count: 120, first: null, pages: Array.from({ length: 30 }, (_, i) => page('p' + i)) }
          : { count: 1, first: page('one-first'), pages: [] },
      pdfsAtEnd: true,
    });
    assert.equal(doc.content.filter((i) => i.pageBreak === 'before').length, 30);
    assert.match(textOf(doc.content.find((i) => /at the end/u.test(textOf(i)))), /120 pages\): its first 30 are printed at the end/u);
  });

  test('a PDF that cannot be read is left out, and the rest still prints', async () => {
    const { api } = load();
    const doc = await api.build(parse(WITH_PDFS), {
      now: new Date(2026, 0, 4),
      loadImage: imageLoader,
      loadPdf: async () => null,
      pdfsAtEnd: true,
    });
    assert.deepEqual([...doc.content.filter((i) => i.image).map((i) => i.image)], ['data:image/jpeg;base64,PIC']);
    assert.ok(doc.content.some((i) => /Packet/u.test(textOf(i))), 'the announcements are all there');
  });

  test('parseStyle reads only what the preview writes', () => {
    const { api } = load();
    // Objects born in the vm have their own Object prototype; compare structure, not identity.
    const parseStyle = (v) => JSON.parse(JSON.stringify(api.parseStyle(v)));
    assert.deepEqual(parseStyle('text-align:center;margin-top:1.8em;margin-bottom:0.6em'), {
      align: 'center',
      marginTop: 1.8 * 11,
    });
    assert.deepEqual(parseStyle('font-size:17px;color:#1f3a5f'), {});
    assert.deepEqual(parseStyle(null), {});
  });
});

// ---------------------------------------------------------------------------
// The bytes. Everything above checks the document definition the converter hands pdfmake; these
// hand it to the real pdfmake (the devDependency the browser copy is vendored from) and read the
// PDF back with the real pdf.js (likewise), so a bump of either that breaks a table, a link, an
// image or the text itself fails here — in CI, where Dependabot's PR lands — rather than on a
// clerk's laptop. Pixels are not compared: font rasterisation differs between machines, and the
// text, the links, the page count and the page size are what a regression would change.
// ---------------------------------------------------------------------------

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = new URL('../', import.meta.url);
const ROBOTO = new URL('node_modules/pdfmake/build/fonts/Roboto/', ROOT).pathname;
const EMOJI_WOFF = new URL('public/vendor/noto-emoji/NotoEmoji-Regular.woff', ROOT).pathname;
const PDFJS_DIST = new URL('node_modules/pdfjs-dist/', ROOT).pathname;
// A real one-pixel JPEG: pdfkit reads its header to embed it, and pdf.js decodes it when the page
// is read back (the header-only fixtures in helpers/image-fixtures.js draw a warning there).
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

/** The document through the real pdfmake, with the fonts the browser registers, as bytes. */
async function render(doc) {
  const pdfmake = require('pdfmake');
  const roboto = { normal: `${ROBOTO}Roboto-Regular.ttf`, bold: `${ROBOTO}Roboto-Medium.ttf`, italics: `${ROBOTO}Roboto-Italic.ttf`, bolditalics: `${ROBOTO}Roboto-MediumItalic.ttf` };
  const emoji = { normal: EMOJI_WOFF, bold: EMOJI_WOFF, italics: EMOJI_WOFF, bolditalics: EMOJI_WOFF };
  pdfmake.addFonts({ Roboto: roboto, NotoEmoji: emoji });
  // Only those fonts; the document itself may reach for no file and no URL (its images are data URLs).
  pdfmake.setLocalAccessPolicy((path) => path.startsWith(ROBOTO) || path === EMOJI_WOFF);
  pdfmake.setUrlAccessPolicy(() => false);
  // Not cloned (the footer is a function); each test builds its own definition for pdfmake to mark up.
  return new Uint8Array(await pdfmake.createPdf(doc).getBuffer());
}

/**
 * The PDF read back with pdf.js: for each page its size in points, its text (runs joined with a
 * space, as a reader would see them), how many images it paints and the link annotations it carries.
 */
async function readBack(bytes) {
  const pdfjs = await import(`${PDFJS_DIST}legacy/build/pdf.mjs`);
  const task = pdfjs.getDocument({
    data: bytes,
    disableRange: true,
    disableStream: true,
    standardFontDataUrl: `${PDFJS_DIST}standard_fonts/`,
    cMapUrl: `${PDFJS_DIST}cmaps/`,
    cMapPacked: true,
  });
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const { width, height } = page.getViewport({ scale: 1 });
      const text = (await page.getTextContent()).items.map((i) => i.str).filter(Boolean).join(' ').replace(/\s+/gu, ' ').trim();
      const ops = await page.getOperatorList();
      const images = ops.fnArray.filter((f) => f === pdfjs.OPS.paintImageXObject).length;
      const links = (await page.getAnnotations()).filter((a) => a.url).map((a) => a.url);
      pages.push({ width, height, text, images, links });
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

describe('the PDF itself, through the real pdfmake and read back with the real pdf.js', () => {
  const invite =
    `<p data-app-link><a href="https://ward.example.org/#i=abc-DEF_123">Get these announcements on your phone each week</a>. ` +
    `<span>This link works through October 20.</span></p>`;

  test('the handout says what the preview says, links where it links, and carries its picture', async () => {
    const { api } = load({ fontBytes: readFileSync(EMOJI_WOFF) });
    const doc = await api.build(parse(`${PREVIEW}<h3>Farewell 👋</h3><p>Bring a dish 🍲.</p>${invite}`), {
      title: 'Ward Announcements',
      now: new Date(2026, 8, 27),
      emojiFont: 'NotoEmoji',
      loadImage: async (src) => (src.endsWith('k2') ? null : JPEG),
    });
    const bytes = await render(doc);
    assert.equal(Buffer.from(bytes.subarray(0, 5)).toString('latin1'), '%PDF-');
    const pages = await readBack(bytes);
    assert.ok(pages.length <= 2, `a short handout is a page or two, not ${pages.length}`);
    assert.ok(pages.every((p) => p.width === 612 && p.height === 792), 'US letter');
    // Read as one: where pdfmake breaks the page is its business, what is on them is ours.
    const page = {
      text: pages.map((p) => p.text).join(' '),
      images: pages.reduce((n, p) => n + p.images, 0),
      // pdfmake writes one annotation per word of a linked run; what matters is where they go.
      links: [...new Set(pages.flatMap((p) => p.links))],
    };
    assert.ok(pages[0].text.startsWith('Ward Announcements Sunday, September 27, 2026'), `the title and date head the first page: ${pages[0].text}`);
    for (const said of [
      'Ward Announcements',
      'September 27, 2026',
      'Ward Temple Day & Potluck',
      'A bold word, an italic one and a link.',
      'Second line after a break.',
      'Speaker … Jane Doe',
      'tight one',
      'Second announcement',
      'Body two.',
      'Farewell',
      'Bring a dish',
      'Get these announcements on your phone each week',
      'Scan the code with your phone’s camera, or tap the line above.',
      'This link works through October 20.',
    ]) {
      assert.ok(page.text.includes(said), `the page says "${said}" — it reads: ${page.text}`);
    }
    assert.ok(!/[<>]/u.test(page.text), 'no markup on the page');
    assert.equal(page.images, 1, 'the picture that loaded, and not the one that did not');
    assert.deepEqual(page.links, ['https://example.com/x', 'https://ward.example.org/#i=abc-DEF_123'], 'the body link and the app link, fragment intact');
  });

  test('a long handout runs to several numbered pages, and nothing is lost between them', async () => {
    const { api } = load();
    const body = Array.from({ length: 24 }, (_, i) => `<h3>Announcement ${i + 1}</h3><p>Paragraph ${i + 1}: ${'the quick brown fox jumps over the lazy dog. '.repeat(4)}</p>`).join('');
    // The app link sits after the wrapper, as the dashboard appends it (`appLinkHtml()`), not inside it.
    const doc = await api.build(parse(`<div>${body}</div>${invite}`), { title: 'Ward Announcements', now: new Date(2026, 8, 27), loadImage: async () => null });
    const pages = await readBack(await render(doc));
    assert.ok(pages.length >= 2, `more than one page (${pages.length})`);
    const all = pages.map((p) => p.text).join(' ');
    for (let i = 1; i <= 24; i++) assert.ok(all.includes(`Announcement ${i}`) && all.includes(`Paragraph ${i}:`), `announcement ${i} is printed`);
    for (let n = 1; n <= pages.length; n++) assert.ok(pages[n - 1].text.includes(`${n} of ${pages.length}`), `page ${n} says "${n} of ${pages.length}"`);
    assert.ok(pages[pages.length - 1].links.includes('https://ward.example.org/#i=abc-DEF_123'), `the app link closes the last page: ${JSON.stringify(pages.map((p) => p.links))}`);
  });

  // A title with no text under it is allowed, and the last announcement can be one. With the
  // resources overleaf, pdfmake's "keep a heading with its text" rule saw a heading whose text was
  // on the next page and moved it there — onto a page of its own, since the resources start one.
  test('an announcement that is only a title stays on its page when resource pages follow', async () => {
    const { api } = load();
    const resources = `<div data-resources><h2>Resources</h2><section data-export-page="7"><h3>Building Schedule</h3><p>Gym on Tuesdays.</p></section></div>`;
    const doc = await api.build(parse(`<div><h3>First</h3><p>Body one.</p><h3>Fast Sunday</h3></div>${resources}`), {
      title: 'Maple Grove Ward',
      now: new Date(2026, 8, 27),
      loadImage: async () => null,
    });
    const pages = await readBack(await render(doc));
    assert.equal(pages.length, 2, `the announcements, then the resources: ${JSON.stringify(pages.map((p) => p.text))}`);
    assert.ok(pages[0].text.includes('Fast Sunday') && !pages[0].text.includes('Resources'));
    assert.ok(pages[1].text.includes('Resources') && pages[1].text.includes('Gym on Tuesdays.'));
  });

  test('an attached PDF printed in full at the end is one full-size page per page, after the handout', async () => {
    const { api } = load();
    const html = `<div><h3>Packet</h3><p>Read it all.</p>` +
      `<p><a href="/images/three.pdf" data-pdf="/images/three.pdf" data-pages="3"><img src="/images/three.jpg" alt="PDF"></a></p></div>${invite}`;
    const drawn = { data: JPEG, width: 816, height: 1056 }; // what drawPdfPage returns for a letter page
    const doc = await api.build(parse(html), {
      title: 'Ward Announcements',
      now: new Date(2026, 0, 4),
      loadImage: async () => null,
      loadPdf: async () => ({ count: 3, first: null, pages: [drawn, drawn, drawn] }),
      pdfsAtEnd: true,
    });
    const pages = await readBack(await render(doc));
    assert.equal(pages.length, 4, 'the handout, then the packet');
    assert.ok(pages[0].text.includes('Read it all.'));
    assert.match(pages[0].text, /printed in full at the end/u);
    assert.equal(pages[0].images, 0, 'no thumbnail where the packet was');
    assert.ok(pages[0].links.includes('https://ward.example.org/#i=abc-DEF_123'), 'the app link closes the handout, before the packet');
    for (const n of [2, 3, 4]) {
      assert.equal(pages[n - 1].images, 1, `page ${n} is one drawn page`);
      assert.ok(!/Read it all/u.test(pages[n - 1].text), `page ${n} carries no handout text`);
    }
  });

  test('the browser gets the same pdfmake and pdf.js the tests ran', () => {
    // The vendored copies are what a clerk's browser loads (scripts/vendor-*.mjs); they are rebuilt
    // from node_modules by `npm run assets`, so a stale copy here means a bump CI passed was never
    // what shipped.
    const same = (vendored, installed) =>
      assert.ok(readFileSync(new URL(vendored, ROOT)).equals(readFileSync(new URL(installed, ROOT))), `${vendored} is ${installed}`);
    same('public/vendor/pdfjs/pdf.min.js', 'node_modules/pdfjs-dist/legacy/build/pdf.min.mjs');
    same('public/vendor/pdfjs/pdf.worker.min.js', 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs');
    same('public/vendor/pdfmake/pdfmake.min.js', 'node_modules/pdfmake/build/pdfmake.min.js');
  });
});
