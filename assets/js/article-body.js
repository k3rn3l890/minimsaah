/**
 * MINIMSAAH — article-body.js
 * Safe renderer for article bodies.
 *
 * Paragraphs are plain text (one per line, as before). Inline images are
 * written as Markdown image lines, on their own line, between paragraphs:
 *
 *   ![Caption text](https://example.com/photo.jpg)
 *
 * Any number of images can be placed anywhere in the story. No HTML is ever
 * trusted: every text node is escaped and image URLs must pass the same
 * https-or-root-relative gate used for covers (see media.js cleanCover).
 * Pure functions at load — no DOM access.
 */
(function (global) {
  // Whole line only: ![caption](url). The URL may hold parentheses (common on
  // Wikimedia), but not whitespace; captions may hold parentheses too.
  var IMAGE_LINE_RE = /^\s*!\[([^\]]*)\]\(\s*(.+?)\s*\)\s*$/;

  function esc(s) {
    if (s === null || s === undefined) return '';
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // https:// or a site-relative /path. Delegates to media.js when loaded so
  // inline images and covers can never disagree about what is safe.
  function cleanUrl(url) {
    var v = String(url == null ? '' : url).trim();
    if (global.MinimsaahMedia && global.MinimsaahMedia.cleanCover) {
      try { v = global.MinimsaahMedia.cleanCover(url); } catch (e) { v = ''; }
      return v && !/\s/.test(v) ? v : '';
    }
    if (!v || /[\u0000-\u001f\u007f]/.test(v) || /\s/.test(v)) return '';
    if (v.indexOf('https://') === 0) return v;
    if (v.charAt(0) === '/' && v.charAt(1) !== '/') return v;
    return '';
  }

  // Body text -> ordered blocks: {type:'paragraph', text} or
  // {type:'image', src, caption}. Malformed or unsafe image lines stay as
  // escaped paragraphs so nothing is silently lost and nothing unsafe renders.
  function parse(body) {
    var lines = String(body == null ? '' : body).split(/\r?\n/);
    var blocks = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/^\s+|\s+$/g, '');
      if (!line) continue;
      var m = line.match(IMAGE_LINE_RE);
      if (m) {
        var src = cleanUrl(m[2]);
        if (src) {
          blocks.push({ type: 'image', src: src, caption: m[1].trim() });
          continue;
        }
      }
      blocks.push({ type: 'paragraph', text: line });
    }
    return blocks;
  }

  function renderImage(block) {
    var caption = block.caption || '';
    return '<figure class="article-figure">' +
      '<div class="article-figure-frame">' +
        '<img src="' + esc(block.src) + '" alt="' + esc(caption) + '" width="1200" height="675" loading="lazy" decoding="async" data-media-type="article">' +
      '</div>' +
      (caption ? '<figcaption>' + esc(caption) + '</figcaption>' : '') +
      '</figure>';
  }

  function render(body) {
    var blocks = parse(body);
    if (!blocks.length) return '<p class="text-gray-500">No content.</p>';
    return blocks.map(function (block) {
      return block.type === 'image'
        ? renderImage(block)
        : '<p>' + esc(block.text) + '</p>';
    }).join('');
  }

  global.MinimsaahArticleBody = {
    IMAGE_LINE_RE: IMAGE_LINE_RE,
    esc: esc,
    cleanUrl: cleanUrl,
    parse: parse,
    render: render,
  };
})(typeof window !== 'undefined' ? window : globalThis);
