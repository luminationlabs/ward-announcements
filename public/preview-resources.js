/**
 * Which resource pages go out with the announcements preview (the dashboard modal and
 * /admin/announcements/preview).
 *
 * The server appends every page marked for the export to the preview as one block
 * (`richPreviewHtml()`): `<div data-resources>`, a heading, and a `<section data-export-page="id">`
 * per page. The preview's script gives each a checkbox. This file is what an unticked box means:
 * the page's section is *not in the preview's markup*. Hiding it would not do — Copy reads the
 * markup and Save as PDF walks the same nodes — so the whole block is taken off the page and kept,
 * and the preview holds a copy with the unticked sections removed (and no block at all when none
 * is left, so no "Resources" heading stands over nothing).
 *
 * It is the one control that keeps a page out of an email, so it lives here rather than in the
 * page's inline script, where nothing could run it: kept dependency-free and to a few DOM
 * operations (childNodes, getAttribute/setAttribute, removeChild, appendChild, cloneNode), it runs
 * verbatim in a `vm` against a stub tree — see test/preview-resources.test.js. Creating the
 * checkboxes and listening to them stays with the page (`previewScript()` in src/views.ts).
 */
(function () {
  'use strict';

  var BLOCK = 'data-resources';
  // On the copy this file puts in the preview, so it is never mistaken for the whole set.
  var SHOWN = 'data-resources-shown';
  var PAGE = 'data-export-page';
  var PAGE_URL = '/admin/announcements/preview';

  function isElement(node) { return node.nodeType === 1; }
  function children(node) { return Array.prototype.slice.call(node.childNodes || []); }
  function has(node, name) { return isElement(node) && node.getAttribute(name) !== null; }

  /** The resources block among the preview's own children (where the server puts it), or null. */
  function blockIn(root) {
    return children(root).filter(function (child) { return has(child, BLOCK); })[0] || null;
  }

  /** Every page's section under a block, in order. */
  function sections(node, out) {
    out = out || [];
    children(node).forEach(function (child) {
      if (!isElement(child)) return;
      if (has(child, PAGE)) out.push(child);
      else sections(child, out);
    });
    return out;
  }

  function textOf(node) {
    if (node.nodeType === 3) return String(node.nodeValue || '');
    return children(node).map(textOf).join('');
  }

  function firstHeading(node) {
    var found = null;
    children(node).some(function (child) {
      if (!isElement(child)) return false;
      found = child.nodeName.toUpperCase() === 'H3' ? child : firstHeading(child);
      return !!found;
    });
    return found;
  }

  /**
   * Take the resources block out of the preview and say what the whole set now is. Markup fresh
   * from the server is the whole set (or null: no page is marked any more). The copy `show()` left
   * there is not — unticked pages are missing from it — so then the set is still `previous`.
   */
  function adopt(root, previous) {
    var found = blockIn(root);
    if (found) root.removeChild(found);
    if (found && has(found, SHOWN)) return previous || null;
    return found;
  }

  /** The pages of a set, for their checkboxes: `[{ id, title }]`. */
  function pages(all) {
    return (all ? sections(all) : []).map(function (section) {
      var heading = firstHeading(section);
      return { id: section.getAttribute(PAGE), title: heading ? textOf(heading).trim() : '' };
    });
  }

  /**
   * Put into the preview the pages of `all` that are not in `off` (a map of page id → true),
   * replacing whatever block is there, at the end — after the app link, when that is included.
   * Returns how many pages are showing.
   */
  function show(root, all, off) {
    var old = blockIn(root);
    if (old) root.removeChild(old);
    if (!all) return 0;
    var copy = all.cloneNode(true);
    copy.setAttribute(SHOWN, '');
    var left = 0;
    sections(copy).forEach(function (section) {
      if (off && off[section.getAttribute(PAGE)]) removeFrom(copy, section);
      else left++;
    });
    if (left) root.appendChild(copy);
    return left;
  }

  /** Remove `target` from wherever under `node` it is (a stub tree has no parentNode). */
  function removeFrom(node, target) {
    return children(node).some(function (child) {
      if (child === target) { node.removeChild(child); return true; }
      return isElement(child) && removeFrom(child, target);
    });
  }

  /** The ids left out, in a stable order. */
  function offIds(off) {
    return Object.keys(off || {}).filter(function (id) { return off[id]; });
  }

  /**
   * The address of the preview's own page ("Open as a Page") carrying the pages left out, so the
   * copy made from that tab leaves them out too. Read back by `offFromSearch`, never by the server.
   */
  function pageHref(off) {
    var ids = offIds(off);
    return PAGE_URL + (ids.length ? '?off=' + ids.join(',') : '');
  }

  /** The pages an address leaves out (`?off=7,9`), as the map `show()` takes. Digits only. */
  function offFromSearch(search) {
    var off = {};
    var m = /[?&]off=([0-9,]+)(?:&|$)/.exec(String(search || ''));
    (m ? m[1].split(',') : []).forEach(function (id) { if (id) off[id] = true; });
    return off;
  }

  window.PreviewResources = { adopt: adopt, pages: pages, show: show, pageHref: pageHref, offFromSearch: offFromSearch };
})();
