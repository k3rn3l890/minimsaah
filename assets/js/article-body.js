/**
 * MINIMSAAH — article-body.js
 * Safe renderer for article bodies.
 *
 * Body text is plain text: one non-empty line per paragraph. Inline figures
 * are whole-line Markdown image lines:
 *
 *   ![Alt text](https://example.com/photo.jpg "Optional caption"){width=1600 height=900}
 *
 * Legacy lines without a title or size attributes still render:
 *
 *   ![Caption](https://example.com/photo.jpg)
 *
 * Any number of figures can be placed anywhere in the story. No HTML is ever
 * trusted: every text node is escaped and image URLs must pass the same
 * https-or-root-relative gate used for covers (see media.js cleanCover).
 * Pure helpers at load; hydrate is the only DOM-touching function.
 */
(function (global) {
  // Retained for callers that only need to spot a figure-shaped line. The
  // real parser below is deliberately stricter and handles titles, escaped
  // characters and size attributes.
  var IMAGE_LINE_RE = /^\s*!\[([^\]]*)\]\(\s*(.+?)\s*\)\s*$/;
  var FIGURE_LIMIT = 30;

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
    if (!v || /[\u0000-\u001f\u007f]/.test(v) || /\s/.test(v) || v.indexOf('"') !== -1) return '';
    if (global.MinimsaahMedia && global.MinimsaahMedia.cleanCover) {
      try { return global.MinimsaahMedia.cleanCover(v); } catch (e) { return ''; }
    }
    if (v.indexOf('https://') === 0) return v;
    if (v.charAt(0) === '/' && v.charAt(1) !== '/') return v;
    return '';
  }

  function dimension(value) {
    if (value === null || value === undefined || value === '') return null;
    var n = parseInt(String(value), 10);
    if (!isFinite(n) || n < 1 || n > 20000) return null;
    return n;
  }

  // Parse one whole-line figure token. Returns null when the line is not a
  // well-formed figure, so the caller can keep it as escaped paragraph text.
  function parseFigureLine(line) {
    var s = String(line == null ? '' : line).replace(/^\s+|\s+$/g, '');
    if (s.slice(0, 2) !== '![') return null;

    var len = s.length;
    var i = 2;
    var alt = '';
    var altClosed = false;
    while (i < len) {
      var c = s.charAt(i);
      if (c === '\\' && i + 1 < len) {
        alt += s.charAt(i + 1);
        i += 2;
        continue;
      }
      if (c === ']') { altClosed = true; i++; break; }
      alt += c;
      i++;
    }
    if (!altClosed || s.charAt(i) !== '(') return null;
    i++;
    while (i < len && /\s/.test(s.charAt(i))) i++;
    if (i >= len) return null;

    var url = '';
    var depth = 0;
    var closedParen = false;
    while (i < len) {
      var ch = s.charAt(i);
      if (ch === '\\' && i + 1 < len && (s.charAt(i + 1) === '(' || s.charAt(i + 1) === ')')) {
        url += s.charAt(i + 1);
        i += 2;
        continue;
      }
      if (ch === '(') {
        depth += 1;
        url += ch;
        i += 1;
        continue;
      }
      if (ch === ')') {
        if (depth > 0) {
          depth -= 1;
          url += ch;
          i += 1;
          continue;
        }
        i += 1;
        closedParen = true;
        break;
      }
      if (/\s/.test(ch)) break;
      url += ch;
      i += 1;
    }
    if (!url || url.indexOf('"') !== -1) return null;

    var caption = '';
    var hasCaption = false;
    if (!closedParen) {
      while (i < len && /\s/.test(s.charAt(i))) i++;
      if (s.charAt(i) === '"') {
        i += 1;
        var captionClosed = false;
        while (i < len) {
          var cc = s.charAt(i);
          if (cc === '\\' && i + 1 < len) {
            caption += s.charAt(i + 1);
            i += 2;
            continue;
          }
          if (cc === '"') { i += 1; captionClosed = true; break; }
          caption += cc;
          i += 1;
        }
        if (!captionClosed) return null;
        hasCaption = true;
      }
      while (i < len && /\s/.test(s.charAt(i))) i++;
      if (s.charAt(i) !== ')') return null;
      i += 1;
    }

    var width = null;
    var height = null;
    while (i < len && /\s/.test(s.charAt(i))) i++;
    if (i < len && s.charAt(i) === '{') {
      var endBrace = s.indexOf('}', i + 1);
      if (endBrace === -1) return null;
      var attrs = s.slice(i + 1, endBrace);
      var attrRe = /([A-Za-z][A-Za-z0-9_-]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s}]+))/g;
      var found = {};
      var m;
      while ((m = attrRe.exec(attrs))) {
        var value = m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : m[5]);
        found[m[1].toLowerCase()] = value;
      }
      width = dimension(found.width);
      height = dimension(found.height);
      i = endBrace + 1;
    }
    while (i < len && /\s/.test(s.charAt(i))) i++;
    if (i !== len) return null;

    // A line without a title is the legacy form: its caption also serves as
    // alt text. A title, even an empty one, keeps alt and caption separate.
    if (!hasCaption) {
      caption = alt;
      hasCaption = alt.trim() !== '';
    }

    return {
      type: 'image',
      url: url,
      src: cleanUrl(url),
      alt: alt,
      caption: caption,
      hasCaption: hasCaption,
      width: width,
      height: height,
      line: s,
    };
  }

  // Body text -> ordered blocks. Malformed or unsafe figure lines stay as
  // escaped paragraphs so nothing is silently lost and nothing unsafe renders.
  function parse(body) {
    var lines = String(body == null ? '' : body).split(/\r?\n/);
    var blocks = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/^\s+|\s+$/g, '');
      if (!line) continue;
      var fig = parseFigureLine(line);
      if (fig && fig.src) {
        fig.lineIndex = i;
        blocks.push(fig);
        continue;
      }
      blocks.push({ type: 'paragraph', text: line, lineIndex: i });
    }
    return blocks;
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function renderImage(block, number) {
    var width = block.width || 1200;
    var height = block.height || 675;
    // Only tokens that carried explicit dimensions may lock the frame ratio.
    // Legacy fallback keeps the old intrinsic-ratio behavior.
    var exact = !!(block.width && block.height);
    var portrait = height > width * 1.1;
    var classes = 'article-figure' + (portrait ? ' article-figure--portrait' : '');
    var frameClass = 'article-figure-frame' + (exact ? ' is-ratio-locked' : '');
    var frameStyle = exact ? ' style="aspect-ratio:' + width + ' / ' + height + '"' : '';
    var caption = block.caption ? String(block.caption).trim() : '';
    var alt = block.alt === null || block.alt === undefined ? caption : block.alt;
    return '<figure class="' + classes + '">' +
      '<div class="' + frameClass + '"' + frameStyle + '>' +
        '<img src="' + esc(block.src) + '" alt="' + esc(alt) + '" width="' + width + '" height="' + height + '" loading="lazy" decoding="async" data-article-figure="1">' +
        '<span class="article-figure-status" hidden>Image unavailable</span>' +
      '</div>' +
      (caption ? '<figcaption><span class="article-figure-label">Fig. ' + pad2(number) + '</span> ' + esc(caption) + '</figcaption>' : '') +
      '</figure>';
  }

  function render(body) {
    var blocks = parse(body);
    if (!blocks.length) return '<p class="text-gray-500">No content.</p>';
    var figureNumber = 0;
    return blocks.map(function (block) {
      if (block.type !== 'image') return '<p>' + esc(block.text) + '</p>';
      figureNumber += 1;
      return renderImage(block, figureNumber);
    }).join('');
  }

  // Figures in document order, with their source line index. Used by the
  // admin list and by the media audit.
  function listFigures(body) {
    var lines = String(body == null ? '' : body).split(/\r?\n/);
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var fig = parseFigureLine(lines[i]);
      if (!fig) continue;
      fig.lineIndex = i;
      fig.index = out.length;
      out.push(fig);
    }
    return out;
  }

  function eolFor(body) {
    return /\r\n/.test(String(body || '')) ? '\r\n' : '\n';
  }

  function serializeFigure(fig) {
    fig = fig || {};
    var fallbackCaption = fig.caption === null || fig.caption === undefined ? '' : String(fig.caption);
    var alt = String(fig.alt === null || fig.alt === undefined ? fallbackCaption : fig.alt)
      .replace(/[\r\n]+/g, ' ')
      .replace(/\\/g, '\\\\')
      .replace(/\]/g, '\\]');
    var url = String(fig.url || fig.src || '')
      .replace(/[\r\n\t ]+/g, '')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
    var caption = String(fallbackCaption)
      .replace(/[\r\n]+/g, ' ')
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"');
    var width = dimension(fig.width);
    var height = dimension(fig.height);
    var showTitle = fig.hasCaption === true || (width && height);
    var token = '![' + alt + '](' + url;
    if (caption || showTitle) token += ' "' + caption + '"';
    token += ')';
    if (width && height) token += '{width=' + width + ' height=' + height + '}';
    return token;
  }

  function updateFigure(body, figureIndex, patch) {
    var source = String(body == null ? '' : body);
    var lines = source.split(/\r?\n/);
    var figs = listFigures(source);
    var current = figs[figureIndex];
    if (!current) return source;
    var merged = {
      url: current.url,
      alt: current.alt,
      caption: current.caption,
      hasCaption: current.hasCaption,
      width: current.width,
      height: current.height,
    };
    for (var key in patch) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) merged[key] = patch[key];
    }
    lines[current.lineIndex] = serializeFigure(merged);
    return lines.join(eolFor(source));
  }

  function contentLineIndices(body) {
    var lines = String(body == null ? '' : body).split(/\r?\n/);
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].trim()) out.push(i);
    }
    return out;
  }

  function moveFigure(body, figureIndex, direction) {
    var source = String(body == null ? '' : body);
    var lines = source.split(/\r?\n/);
    var occupied = contentLineIndices(source);
    var figureLines = occupied.filter(function (lineIndex) {
      return !!parseFigureLine(lines[lineIndex]);
    });
    var lineIndex = figureLines[figureIndex];
    if (lineIndex === undefined) return source;
    var position = occupied.indexOf(lineIndex);
    var targetPosition = position + direction;
    if (targetPosition < 0 || targetPosition >= occupied.length) return source;
    var targetLine = occupied[targetPosition];
    var swap = lines[lineIndex];
    lines[lineIndex] = lines[targetLine];
    lines[targetLine] = swap;
    return lines.join(eolFor(source));
  }

  function removeFigure(body, figureIndex) {
    var source = String(body == null ? '' : body);
    var lines = source.split(/\r?\n/);
    var figs = listFigures(source);
    var current = figs[figureIndex];
    if (!current) return source;
    lines.splice(current.lineIndex, 1);
    // Collapse one leftover blank line when the figure sat between two gaps.
    if (current.lineIndex > 0 && current.lineIndex < lines.length &&
        !lines[current.lineIndex - 1].trim() && !lines[current.lineIndex].trim()) {
      lines.splice(current.lineIndex, 1);
    }
    return lines.join(eolFor(source));
  }

  // One-time error wiring for figures already in the DOM. Keeps the reserved
  // box (visibility, not display) and swaps in the neutral inline status.
  function hydrate(scope) {
    var root = scope || (global.document || null);
    if (!root || typeof root.querySelectorAll !== 'function') return 0;
    var imgs = root.querySelectorAll('img[data-article-figure]');
    var wired = 0;
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (img.getAttribute('data-figure-wired') === '1') continue;
      img.setAttribute('data-figure-wired', '1');
      wired += 1;
      (function (el) {
        function markBroken() {
          var fig = el.closest ? el.closest('.article-figure') : null;
          if (!fig) return;
          fig.classList.add('is-broken');
          var status = fig.querySelector('.article-figure-status');
          if (status) status.hidden = false;
        }
        el.addEventListener('error', markBroken);
        try {
          if (el.complete && el.naturalWidth === 0) markBroken();
        } catch (e) {}
      })(img);
    }
    return wired;
  }

  global.MinimsaahArticleBody = {
    IMAGE_LINE_RE: IMAGE_LINE_RE,
    FIGURE_LIMIT: FIGURE_LIMIT,
    esc: esc,
    cleanUrl: cleanUrl,
    parseFigureLine: parseFigureLine,
    parse: parse,
    listFigures: listFigures,
    serializeFigure: serializeFigure,
    updateFigure: updateFigure,
    moveFigure: moveFigure,
    removeFigure: removeFigure,
    render: render,
    hydrate: hydrate,
  };
})(typeof window !== 'undefined' ? window : globalThis);
