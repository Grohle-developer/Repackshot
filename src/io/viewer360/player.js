// The 360 viewer of a Repackshot package: plain JavaScript, no library, nothing asked of any other address.
// What it shows is in the JSON block of the page (#v360-data).
(function () {
  'use strict';
  var cfg = JSON.parse(document.getElementById('v360-data').textContent);
  var el = function (id) {
    return document.getElementById(id);
  };
  var root = el('v360');
  var stage = el('v360-stage');
  var canvas = el('v360-view');
  var poster = el('v360-poster');
  var bar = el('v360-bar');
  var status = el('v360-status');
  var ctx = canvas.getContext('2d');
  var N = cfg.views;
  var R = cfg.rings;
  var total = cfg.files.length;
  var MAX_ZOOM = 4;
  // One turn by itself, milliseconds.
  var TURN_MS = 12000;

  var images = new Array(total);
  var done = 0;
  var failed = 0;
  // The turn (a fraction of a view while something moves it), the height, and what is on the canvas.
  var turn = 0;
  var ring = 0;
  var shown = -1;
  var zoom = 1;
  var panX = 0;
  var panY = 0;
  var playing = false;
  var touched = false;
  var ticket = 0;

  var mod = function (a, n) {
    return ((a % n) + n) % n;
  };
  var clamp = function (v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  };
  var say = function (text, values) {
    return text.replace(/\{(\w+)\}/g, function (m, k) {
      return k in values ? String(values[k]) : m;
    });
  };
  var viewNow = function () {
    return mod(Math.round(turn), N);
  };

  // ------------------------------------------------------------------ the picture
  /** The loaded picture nearest to the one asked for: along the turn first, then the other heights; -1 when none is. */
  function nearest(r, v) {
    for (var dr = 0; dr < R; dr++) {
      for (var d = 0; d <= N / 2; d++) {
        var tries = [
          [r - dr, v + d],
          [r - dr, v - d],
          [r + dr, v + d],
          [r + dr, v - d],
        ];
        for (var i = 0; i < 4; i++) {
          var row = tries[i][0];
          var at = row * N + mod(tries[i][1], N);
          if (row >= 0 && row < R && images[at]) return at;
        }
      }
    }
    return -1;
  }

  function draw() {
    var v = viewNow();
    var at = nearest(ring, v);
    stage.dataset.frame = String(ring * N + v);
    if (at >= 0 && at !== shown) {
      shown = at;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(images[at], 0, 0, canvas.width, canvas.height);
      stage.dataset.shown = String(at);
      if (poster) poster.hidden = true;
    }
    // While it turns by itself the slider keeps quiet: a screen reader would read every view.
    if (!playing) {
      stage.setAttribute('aria-valuenow', String(v + 1));
      var text = say(cfg.text.view, { i: v + 1, n: N });
      if (R > 1) text += ', ' + say(cfg.text.height, { i: ring + 1, n: R });
      stage.setAttribute('aria-valuetext', text);
    }
  }

  function place() {
    var w = stage.clientWidth;
    var h = stage.clientHeight;
    panX = clamp(panX, (-w * (zoom - 1)) / 2, (w * (zoom - 1)) / 2);
    panY = clamp(panY, (-h * (zoom - 1)) / 2, (h * (zoom - 1)) / 2);
    canvas.style.transform = zoom === 1 ? '' : 'translate(' + panX + 'px,' + panY + 'px) scale(' + zoom + ')';
    // With one height, a finger going up or down scrolls the page the viewer is in.
    stage.style.touchAction = R === 1 && zoom === 1 ? 'pan-y' : 'none';
    stage.dataset.zoom = String(Math.round(zoom * 100) / 100);
    el('v360-out').disabled = zoom <= 1;
    el('v360-in').disabled = zoom >= MAX_ZOOM;
  }

  /** Zooms to `z` keeping the point (x, y), from the middle of the stage, where it is. */
  function zoomTo(z, x, y) {
    var next = clamp(z, 1, MAX_ZOOM);
    var k = next / zoom;
    panX = (x || 0) - ((x || 0) - panX) * k;
    panY = (y || 0) - ((y || 0) - panY) * k;
    zoom = next;
    place();
  }

  // ------------------------------------------------------------------ loading: the first view, then finer and finer
  function order(n) {
    var out = [0];
    var has = { 0: true };
    for (var stride = Math.max(1, Math.floor(n / 4)); ; stride = Math.max(1, Math.floor(stride / 2))) {
      for (var i = 0; i < n; i += stride) {
        if (!has[i]) {
          has[i] = true;
          out.push(i);
        }
      }
      if (stride === 1) return out;
    }
  }

  var queue = [];
  for (var r0 = 0; r0 < R; r0++) {
    order(N).forEach(function (i) {
      queue.push(r0 * N + i);
    });
  }

  function settled() {
    bar.value = done + failed;
    root.dataset.loaded = String(done);
    if (done + failed < total) return;
    bar.hidden = true;
    status.textContent = failed > 0 ? say(cfg.text.failed, { n: failed }) : '';
    root.dataset.ready = '1';
    if (cfg.auto && !touched && !still.matches && done > 1) play(true);
  }

  function next() {
    if (queue.length === 0) return;
    var at = queue.shift();
    var img = new Image();
    var finish = function (ok) {
      if (ok) {
        images[at] = img;
        done++;
        // The view asked for, or one nearer to it than the one on the canvas.
        if (shown !== ring * N + viewNow()) draw();
      } else failed++;
      settled();
      next();
    };
    img.onload = function () {
      // Decoded before it is needed, so turning does not wait for it.
      if (!img.decode) finish(true);
      else
        img.decode().then(
          function () {
            finish(true);
          },
          function () {
            finish(img.naturalWidth > 0);
          },
        );
    };
    img.onerror = function () {
      finish(false);
    };
    img.src = cfg.files[at];
  }

  // ------------------------------------------------------------------ turning
  function play(on) {
    if (playing === on) return;
    playing = on;
    var b = el('v360-play');
    b.setAttribute('aria-label', on ? cfg.text.pause : cfg.text.play);
    b.title = on ? cfg.text.pause : cfg.text.play;
    b.dataset.on = on ? '1' : '0';
    stage.dataset.playing = on ? '1' : '0';
    var mine = ++ticket;
    if (!on) {
      turn = viewNow();
      draw();
      return;
    }
    var last = 0;
    var frame = function (now) {
      if (mine !== ticket) return;
      // A tab that was away goes on from where it was.
      if (last) turn = mod(turn + (Math.min(now - last, 100) / TURN_MS) * N, N);
      last = now;
      draw();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  /** Someone takes the viewer in hand: it stops turning by itself. */
  function take() {
    touched = true;
    play(false);
  }

  function turnBy(views) {
    take();
    turn = mod(viewNow() + views, N);
    draw();
  }

  function heightBy(d) {
    if (R < 2) return;
    take();
    ring = clamp(ring + d, 0, R - 1);
    draw();
  }

  // ------------------------------------------------------------------ pointer: drag turns (or moves the zoomed picture)
  var pointers = new Map();
  var drag = null;
  var fromMiddle = function (x, y) {
    var b = stage.getBoundingClientRect();
    return [x - b.left - b.width / 2, y - b.top - b.height / 2];
  };
  var pinch = function () {
    var p = Array.from(pointers.values());
    return { gap: Math.max(1, Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y)), x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 };
  };
  function grab() {
    var p = Array.from(pointers.values());
    if (p.length === 1) drag = { x: p[0].x, y: p[0].y, turn: turn, ring: ring, panX: panX, panY: panY };
    else if (p.length === 2) drag = { pinch: pinch(), zoom: zoom };
    else drag = null;
  }
  stage.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    take();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      stage.setPointerCapture(e.pointerId);
    } catch (err) {
      // A pointer that is gone already.
    }
    stage.dataset.grab = '1';
    grab();
  });
  stage.addEventListener('pointermove', function (e) {
    var p = pointers.get(e.pointerId);
    if (!p || !drag) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (drag.pinch) {
      var now = pinch();
      var at = fromMiddle(now.x, now.y);
      zoomTo((drag.zoom * now.gap) / drag.pinch.gap, at[0], at[1]);
    } else if (zoom > 1) {
      panX = drag.panX + p.x - drag.x;
      panY = drag.panY + p.y - drag.y;
      place();
    } else {
      // The whole width is one turn; the front of the product follows the hand.
      turn = mod(drag.turn + ((p.x - drag.x) / Math.max(200, stage.clientWidth)) * N, N);
      if (R > 1) ring = clamp(drag.ring + Math.round((p.y - drag.y) / (stage.clientHeight / (R + 1))), 0, R - 1);
      draw();
    }
  });
  var release = function (e) {
    if (!pointers.delete(e.pointerId)) return;
    if (pointers.size === 0) {
      stage.dataset.grab = '0';
      turn = viewNow();
    }
    grab();
  };
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);
  stage.addEventListener('dblclick', function (e) {
    var at = fromMiddle(e.clientX, e.clientY);
    zoomTo(zoom > 1 ? 1 : 2, at[0], at[1]);
  });

  // ------------------------------------------------------------------ wheel: turns; with Ctrl (or a pinch) it zooms
  var wheeled = 0;
  stage.addEventListener(
    'wheel',
    function (e) {
      // Inside a shop's page the wheel scrolls the page until the visitor has clicked the viewer (or gone full screen).
      if (!e.ctrlKey && window.top !== window.self && !document.hasFocus()) return;
      e.preventDefault();
      // Lines and pages to pixels.
      var unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      if (e.ctrlKey) {
        take();
        var at = fromMiddle(e.clientX, e.clientY);
        zoomTo(zoom * Math.exp((-e.deltaY * unit) / 300), at[0], at[1]);
        return;
      }
      wheeled += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * unit;
      // A notch of a wheel (100 px) is a thirtieth of a turn, one view at least.
      var per = Math.min(100, 3000 / N);
      var steps = Math.trunc(wheeled / per);
      if (steps !== 0) {
        wheeled -= steps * per;
        turnBy(steps);
      }
    },
    { passive: false },
  );

  // ------------------------------------------------------------------ keyboard
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var onButton = e.target && e.target.tagName === 'BUTTON';
    var quarter = Math.max(1, Math.round(N / 4));
    switch (e.key) {
      case 'ArrowRight':
        turnBy(1);
        break;
      case 'ArrowLeft':
        turnBy(-1);
        break;
      case 'ArrowUp':
        if (R < 2) return;
        heightBy(1);
        break;
      case 'ArrowDown':
        if (R < 2) return;
        heightBy(-1);
        break;
      case 'PageUp':
        turnBy(quarter);
        break;
      case 'PageDown':
        turnBy(-quarter);
        break;
      case 'Home':
        turnBy(-viewNow());
        break;
      case 'End':
        turnBy(N - 1 - viewNow());
        break;
      case '+':
      case '=':
        zoomTo(zoom * 1.5);
        break;
      case '-':
        zoomTo(zoom / 1.5);
        break;
      case '0':
        zoomTo(1);
        break;
      case 'f':
      case 'F':
        if (canFill) fill();
        break;
      case ' ':
        if (onButton) return;
        touched = true;
        play(!playing);
        break;
      default:
        return;
    }
    e.preventDefault();
  });

  // ------------------------------------------------------------------ buttons
  var on = function (id, fn) {
    el(id).addEventListener('click', fn);
  };
  on('v360-left', function () {
    turnBy(-Math.max(1, Math.round(N / 12)));
  });
  on('v360-right', function () {
    turnBy(Math.max(1, Math.round(N / 12)));
  });
  on('v360-play', function () {
    touched = true;
    play(!playing);
  });
  on('v360-in', function () {
    zoomTo(zoom * 1.5);
  });
  on('v360-out', function () {
    zoomTo(zoom / 1.5);
  });
  if (R > 1) {
    on('v360-up', function () {
      heightBy(1);
    });
    on('v360-down', function () {
      heightBy(-1);
    });
  }
  var canFill = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
  var filling = function () {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  };
  function fill() {
    var p = filling() ? (document.exitFullscreen || document.webkitExitFullscreen).call(document) : (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
    if (p && p.catch) p.catch(function () {});
  }
  var full = el('v360-full');
  full.hidden = !canFill;
  on('v360-full', fill);
  var filled = function () {
    var text = filling() ? cfg.text.exit : cfg.text.full;
    full.setAttribute('aria-label', text);
    full.title = text;
    place();
  };
  document.addEventListener('fullscreenchange', filled);
  document.addEventListener('webkitfullscreenchange', filled);
  window.addEventListener('resize', place);

  // ------------------------------------------------------------------ start
  var still = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (still.addEventListener)
    still.addEventListener('change', function () {
      if (still.matches) play(false);
    });
  bar.max = total;
  bar.value = 0;
  status.textContent = cfg.text.loading;
  el('v360-controls').hidden = false;
  place();
  draw();
  // The first view alone, so it comes as soon as it can; then six at a time.
  var first = next;
  first();
  for (var k = 1; k < 6; k++) setTimeout(next, 50);
})();
