/**
 * MINIMSAAH — article-reader.js
 * Dependency-free reader layer for the public article page.
 *
 * Progressive enhancement only; no DOM access at load time so the script can
 * be imported in tests. `MinimsaahArticleReader.init(root)`:
 *   • adds a fixed top reading-progress bar (role="progressbar") scoped to the
 *     article body;
 *   • activates adjacent-figure galleries ([data-article-gallery]) with a
 *     native <dialog> lightbox: keyboard, swipe, zoom, focus restore, and
 *     graceful fallback to the plain image link when <dialog> is unsupported.
 *
 * Idempotent per root. Safe to call after dynamic content renders.
 */
(function (global) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var roots = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
  var progressWired = false;
  var activeRoot = null;
  var dialog = null;
  var dialogWired = false;
  var state = {
    items: [],
    index: 0,
    trigger: null,
    lastFocus: null,
    touchStartX: 0,
    touchStartY: 0,
    touchTracking: false,
  };

  function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }

  function isElement(node) {
    return !!(node && node.nodeType === 1);
  }

  function rafThrottle(fn) {
    var pending = false;
    var lastArgs = null;
    return function () {
      lastArgs = arguments;
      if (pending) return;
      pending = true;
      var schedule = global.requestAnimationFrame || function (cb) { return global.setTimeout(cb, 16); };
      schedule(function () {
        pending = false;
        fn.apply(null, lastArgs);
      });
    };
  }

  /* ─── Reading progress ─────────────────────────────────────────────── */

  function ensureProgressBar() {
    var doc = global.document;
    if (!doc || !doc.body) return null;
    var existing = doc.getElementById('mm-reading-progress');
    if (existing) return existing;
    var bar = doc.createElement('div');
    bar.id = 'mm-reading-progress';
    bar.className = 'mm-reading-progress';
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', 'Reading progress');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', '0');
    var fill = doc.createElement('span');
    fill.className = 'mm-reading-progress-bar';
    bar.appendChild(fill);
    doc.body.appendChild(bar);
    return bar;
  }

  function updateProgress(root) {
    var doc = global.document;
    var bar = doc && (doc.getElementById('mm-reading-progress') || ensureProgressBar());
    if (!bar || !root) return;
    var rect = root.getBoundingClientRect ? root.getBoundingClientRect() : null;
    if (!rect) return;
    var win = global;
    var viewport = win.innerHeight || (doc.documentElement && doc.documentElement.clientHeight) || 0;
    var scrollY = win.scrollY || win.pageYOffset || (doc.documentElement && doc.documentElement.scrollTop) || 0;
    var start = rect.top + scrollY - viewport * 0.15;
    var span = Math.max(1, rect.height - viewport * 0.55);
    var ratio = clamp((scrollY - start) / span, 0, 1);
    var pct = Math.round(ratio * 100);
    var fill = bar.querySelector ? bar.querySelector('.mm-reading-progress-bar') : null;
    if (fill) fill.style.width = pct + '%';
    bar.setAttribute('aria-valuenow', String(pct));
  }

  function hasContent(root) {
    if (!root) return false;
    if (typeof root.textContent === 'string' && root.textContent.trim()) return true;
    return !!(root.children && root.children.length);
  }

  function initProgress(root) {
    if (!hasContent(root)) return;
    var bar = ensureProgressBar();
    if (!bar) return;
    activeRoot = root;
    if (!progressWired) {
      progressWired = true;
      var update = rafThrottle(function () {
        if (activeRoot) updateProgress(activeRoot);
      });
      global.addEventListener('scroll', update, { passive: true });
      global.addEventListener('resize', update, { passive: true });
    }
    updateProgress(root);
    rafThrottle(function () { updateProgress(root); })();
  }

  /* ─── Lightbox ─────────────────────────────────────────────────────── */

  function dialogSupported() {
    return typeof global.HTMLDialogElement !== 'undefined' &&
      !!global.HTMLDialogElement.prototype &&
      typeof global.HTMLDialogElement.prototype.showModal === 'function';
  }

  function svgIcon(paths) {
    var doc = global.document;
    var svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    paths.forEach(function (d) {
      var p = doc.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    });
    return svg;
  }

  function button(cls, label, iconPaths) {
    var doc = global.document;
    var b = doc.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.setAttribute('aria-label', label);
    b.appendChild(svgIcon(iconPaths));
    return b;
  }

  function ensureDialog() {
    if (dialog) return dialog;
    var doc = global.document;
    if (!doc || !doc.body) return null;
    var d = doc.createElement('dialog');
    d.id = 'mm-lightbox';
    d.className = 'mm-lightbox';
    d.setAttribute('aria-label', 'Image viewer');

    var shell = doc.createElement('div');
    shell.className = 'mm-lightbox-shell';

    var top = doc.createElement('div');
    top.className = 'mm-lightbox-top';

    var counter = doc.createElement('span');
    counter.className = 'mm-lightbox-counter';
    counter.id = 'mm-lightbox-counter';
    counter.setAttribute('aria-live', 'polite');
    top.appendChild(counter);

    var actions = doc.createElement('div');
    actions.className = 'mm-lightbox-actions';

    var zoom = button('mm-lightbox-btn', 'Zoom image', [
      'M15 3h6v6', 'M9 21H3v-6', 'M21 3l-7 7', 'M3 21l7-7',
    ]);
    zoom.setAttribute('data-lightbox-zoom', '');
    zoom.setAttribute('aria-pressed', 'false');
    zoom.setAttribute('aria-label', 'Zoom image');
    actions.appendChild(zoom);

    var close = button('mm-lightbox-btn', 'Close image viewer', ['M18 6L6 18', 'M6 6l12 12']);
    close.setAttribute('data-lightbox-close', '');
    actions.appendChild(close);

    top.appendChild(actions);
    shell.appendChild(top);

    var stage = doc.createElement('div');
    stage.className = 'mm-lightbox-stage';

    var prev = button('mm-lightbox-nav mm-lightbox-prev', 'Previous image', ['M15 18l-6-6 6-6']);
    prev.setAttribute('data-lightbox-prev', '');
    stage.appendChild(prev);

    var figure = doc.createElement('div');
    figure.className = 'mm-lightbox-figure';

    var img = doc.createElement('img');
    img.className = 'mm-lightbox-img';
    img.id = 'mm-lightbox-img';
    img.alt = '';
    img.draggable = false;
    figure.appendChild(img);

    var caption = doc.createElement('p');
    caption.className = 'mm-lightbox-caption';
    caption.id = 'mm-lightbox-caption';
    figure.appendChild(caption);

    stage.appendChild(figure);

    var next = button('mm-lightbox-nav mm-lightbox-next', 'Next image', ['M9 18l6-6-6-6']);
    next.setAttribute('data-lightbox-next', '');
    stage.appendChild(next);

    shell.appendChild(stage);
    d.appendChild(shell);
    doc.body.appendChild(d);

    wireDialog(d);
    dialog = d;
    return d;
  }

  function dialogParts(d) {
    return {
      img: d.querySelector('#mm-lightbox-img'),
      caption: d.querySelector('#mm-lightbox-caption'),
      counter: d.querySelector('#mm-lightbox-counter'),
      prev: d.querySelector('[data-lightbox-prev]'),
      next: d.querySelector('[data-lightbox-next]'),
      zoom: d.querySelector('[data-lightbox-zoom]'),
      close: d.querySelector('[data-lightbox-close]'),
      stage: d.querySelector('.mm-lightbox-stage'),
    };
  }

  function setZoom(d, on) {
    if (!d) return;
    d.classList.toggle('is-zoomed', !!on);
    var parts = dialogParts(d);
    if (parts.zoom) {
      parts.zoom.setAttribute('aria-pressed', on ? 'true' : 'false');
      parts.zoom.setAttribute('aria-label', on ? 'Zoom out' : 'Zoom image');
    }
  }

  function renderLightbox() {
    var d = dialog;
    if (!d) return;
    var parts = dialogParts(d);
    var item = state.items[state.index];
    if (!item) return;
    if (parts.img) {
      parts.img.src = item.src;
      parts.img.alt = item.alt || '';
    }
    if (parts.caption) {
      var text = item.caption || item.alt || '';
      parts.caption.textContent = text;
      parts.caption.hidden = !text;
    }
    if (parts.counter) {
      parts.counter.textContent = (state.index + 1) + ' / ' + state.items.length;
    }
    var multi = state.items.length > 1;
    if (parts.prev) parts.prev.hidden = !multi;
    if (parts.next) parts.next.hidden = !multi;
    setZoom(d, false);
  }

  function stepLightbox(delta) {
    if (!state.items.length) return;
    if (state.items.length === 1) return;
    state.index = (state.index + delta + state.items.length) % state.items.length;
    renderLightbox();
  }

  function setBackgroundInert(on) {
    var doc = global.document;
    if (!doc || !doc.documentElement) return;
    doc.documentElement.classList.toggle('mm-lightbox-open', !!on);
    var body = doc.body;
    if (!body) return;
    var children = body.children || [];
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (child === dialog) continue;
      if (on) {
        if (child.getAttribute && !child.hasAttribute('data-mm-pre-inert')) {
          if (child.inert) child.setAttribute('data-mm-pre-inert', '1');
          child.inert = true;
        }
      } else if (child.removeAttribute) {
        if (child.hasAttribute('data-mm-pre-inert')) {
          child.removeAttribute('data-mm-pre-inert');
          child.inert = false;
        } else if (child.inert) {
          child.inert = false;
        }
      }
    }
  }

  function restoreFocus() {
    var target = state.lastFocus || state.trigger;
    state.lastFocus = null;
    state.trigger = null;
    if (target && typeof target.focus === 'function' && target.isConnected !== false) {
      try { target.focus({ preventScroll: true }); } catch (e) {
        try { target.focus(); } catch (e2) {}
      }
    }
  }

  function closeLightbox() {
    var d = dialog;
    if (!d || !d.open) return;
    if (typeof d.close === 'function') d.close();
    else {
      d.removeAttribute('open');
      onDialogClosed();
    }
  }

  function onDialogClosed() {
    var d = dialog;
    if (d) setZoom(d, false);
    setBackgroundInert(false);
    state.items = [];
    state.index = 0;
    restoreFocus();
  }

  function openLightbox(items, index, trigger) {
    var d = ensureDialog();
    if (!d) return;
    state.items = items;
    state.index = clamp(index, 0, items.length - 1);
    state.trigger = trigger || null;
    state.lastFocus = global.document ? global.document.activeElement : null;
    renderLightbox();
    setBackgroundInert(true);
    try {
      if (!d.open) d.showModal();
    } catch (e) {
      setBackgroundInert(false);
      return;
    }
    var parts = dialogParts(d);
    if (parts.close) {
      try { parts.close.focus(); } catch (e2) {}
    }
  }

  function focusables(d) {
    if (!d || !d.querySelectorAll) return [];
    var nodes = d.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.hidden || n.disabled) continue;
      if (n.getAttribute && n.getAttribute('aria-hidden') === 'true') continue;
      out.push(n);
    }
    return out;
  }

  function onDialogKeydown(e) {
    var d = dialog;
    if (!d || !d.open) return;
    var key = e.key;
    if (key === 'Escape') {
      e.preventDefault();
      closeLightbox();
      return;
    }
    if (key === 'ArrowLeft') {
      e.preventDefault();
      stepLightbox(-1);
      return;
    }
    if (key === 'ArrowRight') {
      e.preventDefault();
      stepLightbox(1);
      return;
    }
    if (key === 'Tab') {
      var list = focusables(d);
      if (!list.length) {
        e.preventDefault();
        return;
      }
      var first = list[0];
      var last = list[list.length - 1];
      var active = global.document.activeElement;
      if (e.shiftKey) {
        if (active === first || !d.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !d.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  function wireDialog(d) {
    if (dialogWired) return;
    dialogWired = true;
    var parts = dialogParts(d);

    if (parts.close) {
      parts.close.addEventListener('click', function () { closeLightbox(); });
    }
    if (parts.prev) {
      parts.prev.addEventListener('click', function () { stepLightbox(-1); });
    }
    if (parts.next) {
      parts.next.addEventListener('click', function () { stepLightbox(1); });
    }
    if (parts.zoom) {
      parts.zoom.addEventListener('click', function () {
        setZoom(d, !d.classList.contains('is-zoomed'));
      });
    }
    if (parts.img) {
      parts.img.addEventListener('click', function () {
        setZoom(d, !d.classList.contains('is-zoomed'));
      });
    }
    if (parts.stage) {
      parts.stage.addEventListener('wheel', function (e) {
        if (!d.open) return;
        e.preventDefault();
        if (e.deltaY < 0) setZoom(d, true);
        else if (e.deltaY > 0) setZoom(d, false);
      }, { passive: false });
    }

    // Backdrop click: clicks landing on the dialog element itself are outside
    // the shell; anything inside the shell is ignored.
    d.addEventListener('click', function (e) {
      if (e.target === d) closeLightbox();
    });
    d.addEventListener('cancel', function (e) {
      e.preventDefault();
      closeLightbox();
    });
    d.addEventListener('close', onDialogClosed);
    d.addEventListener('keydown', onDialogKeydown);

    // Touch swipe navigation.
    d.addEventListener('touchstart', function (e) {
      if (!d.open || !e.touches || e.touches.length !== 1) return;
      state.touchStartX = e.touches[0].clientX;
      state.touchStartY = e.touches[0].clientY;
      state.touchTracking = true;
    }, { passive: true });
    d.addEventListener('touchend', function (e) {
      if (!d.open || !state.touchTracking) return;
      state.touchTracking = false;
      var t = e.changedTouches && e.changedTouches[0];
      if (!t) return;
      var dx = t.clientX - state.touchStartX;
      var dy = t.clientY - state.touchStartY;
      if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(dy)) return;
      stepLightbox(dx < 0 ? 1 : -1);
    }, { passive: true });
    d.addEventListener('touchcancel', function () { state.touchTracking = false; }, { passive: true });
  }

  /* ─── Gallery wiring ───────────────────────────────────────────────── */

  function galleryItems(gallery) {
    var links = gallery.querySelectorAll('[data-gallery-open]');
    var items = [];
    for (var i = 0; i < links.length; i++) {
      var link = links[i];
      var img = link.querySelector('img');
      var fig = link.closest ? link.closest('.article-gallery-item') : null;
      // Do not hijack broken images: fall back to the plain link.
      var broken = img && img.complete && img.naturalWidth === 0;
      if (!img || !img.getAttribute('src') || broken) continue;
      var capEl = fig && fig.querySelector ? fig.querySelector('figcaption') : null;
      var caption = '';
      if (capEl) {
        // Remove the leading "Fig. NN" label from the caption copy.
        var label = capEl.querySelector ? capEl.querySelector('.article-figure-label') : null;
        var cloneText = capEl.textContent || '';
        if (label && label.textContent) cloneText = cloneText.replace(label.textContent, '');
        caption = cloneText.replace(/\s+/g, ' ').trim();
      }
      items.push({
        src: img.getAttribute('src'),
        alt: img.getAttribute('alt') || '',
        caption: caption,
        trigger: link,
      });
    }
    return items;
  }

  function findLink(target, root) {
    var node = target;
    while (node && node !== root) {
      if (node.nodeType === 1 && node.hasAttribute && node.hasAttribute('data-gallery-open')) return node;
      node = node.parentNode;
    }
    return null;
  }

  function initGalleries(root) {
    if (!dialogSupported()) return 0;
    var galleries = root.querySelectorAll ? root.querySelectorAll('[data-article-gallery]') : [];
    if (!galleries.length) return 0;
    if (root.__mmReaderGalleriesBound) return 0;
    root.__mmReaderGalleriesBound = true;

    root.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button > 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var link = findLink(e.target, root);
      if (!link) return;
      var gallery = link.closest ? link.closest('[data-article-gallery]') : null;
      if (!gallery || !root.contains(gallery)) return;
      var items = galleryItems(gallery);
      if (items.length < 2) return;
      var index = -1;
      for (var i = 0; i < items.length; i++) {
        if (items[i].trigger === link) { index = i; break; }
      }
      if (index < 0) {
        var links = gallery.querySelectorAll('[data-gallery-open]');
        for (var j = 0; j < links.length; j++) {
          if (links[j] === link) { index = j; break; }
        }
      }
      if (index < 0) return;
      e.preventDefault();
      openLightbox(items, index, link);
    });

    // Space activates a gallery link like Enter does on a native link.
    root.addEventListener('keydown', function (e) {
      if (e.key !== ' ' && e.key !== 'Spacebar') return;
      var link = findLink(e.target, root);
      if (!link) return;
      var gallery = link.closest ? link.closest('[data-article-gallery]') : null;
      if (!gallery) return;
      e.preventDefault();
      link.click();
    });

    var links = root.querySelectorAll('[data-gallery-open]');
    for (var i = 0; i < links.length; i++) {
      if (links[i].setAttribute) links[i].setAttribute('aria-haspopup', 'dialog');
    }
    return galleries.length;
  }

  /* ─── Public API ───────────────────────────────────────────────────── */

  function init(root) {
    if (!root || !global.document) return { galleries: 0, progress: false };
    if (roots && roots.has(root)) return { galleries: 0, progress: false, reused: true };
    if (roots) roots.add(root);
    initProgress(root);
    var galleries = initGalleries(root);
    return { galleries: galleries, progress: true };
  }

  global.MinimsaahArticleReader = {
    init: init,
    close: closeLightbox,
    _isDialogSupported: dialogSupported,
  };
})(typeof window !== 'undefined' ? window : globalThis);
