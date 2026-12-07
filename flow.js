/* The Flow — scroll controller with a fluid motion layer.
 * Base layer (always, no libraries): one hand-authored SVG strip.
 * A single scroll-progress clock drives the whole chapter: irregular
 * marks arrive, the vermilion decision mark rises at validation and
 * bad data falls away, then the survivors align into ordered lanes.
 * One bold 3D moment at the decision: the strip swings ~14 degrees
 * while the vermilion mark stands in the foreground, then flattens
 * as routing resolves. The caption changes with the picture. Static
 * HTML is the source of truth: without JS the strip stays in arrival
 * form and every caption is visible in normal order.
 * Motion layer (GSAP + ScrollTrigger, self-hosted under vendor/):
 * hero settle, pause fade, proof-rule draw-in, hero-strip alignment
 * gesture, sequenced case reveals, and bars that grow through a
 * transform layer only. No smooth-scroll library: native scrolling
 * drives the single scrub controller. All motion is decorative:
 * every number and bar is correct in the HTML/CSS with JS off, and
 * the "Motion: on/off" toggle (or prefers-reduced-motion) kills
 * every bit of it, leaving a fully static, fully readable page.
 * Scroll never announces anything; only an explicit stage-button
 * press updates the status text. */
(function () {
  'use strict';

  var root = document.documentElement;
  /* Live gate: this fork runs only when the page carries
   * class="flow-v2"; without it, do nothing. */
  if (!root.classList.contains('flow-v2')) return;
  root.classList.add('js');

  var wrap = document.getElementById('flowWrap');
  var flowFigure = document.getElementById('flowFigure');
  var backSvg = document.querySelector('.flow-svg-back');
  var frontSvg = document.querySelector('.flow-svg-front');
  var decisionMark = document.getElementById('flowDecision');
  var phases = Array.prototype.slice.call(document.querySelectorAll('.strip-phase'));
  var markEls = Array.prototype.slice.call(document.querySelectorAll('#flowMarks line'));
  var marks = markEls.map(function (el) {
    return {
      el: el,
      x0: parseFloat(el.getAttribute('data-x0')),
      h0: parseFloat(el.getAttribute('data-h0')),
      x1: parseFloat(el.getAttribute('data-x1')),
      side: el.getAttribute('data-side') || 'l',
      stop: el.getAttribute('data-stop') === '1'
    };
  });
  var captions = Array.prototype.slice.call(document.querySelectorAll('.flow-caption'));
  var stageBtns = Array.prototype.slice.call(document.querySelectorAll('.stage-btn'));
  var motionToggle = document.getElementById('motionToggle');
  var statusEl = document.getElementById('flowStatus');
  var phrases = Array.prototype.slice.call(document.querySelectorAll('.phrase'));
  var proofRules = Array.prototype.slice.call(document.querySelectorAll('.proof-rule'));

  /* v2 additions: the scrub rail, the stage evidence readout, and the
   * ghost position preview. All of them read the same progress clock
   * as the strip. */
  var flowStageEl = document.getElementById('flowStage');
  var scrubTrack = document.getElementById('flowScrubTrack');
  var scrubFill = document.getElementById('flowScrubFill');
  var scrubHandle = document.getElementById('flowScrubHandle');
  var evidenceLines = Array.prototype.slice.call(document.querySelectorAll('.flow-evidence-line'));
  var ghost = document.getElementById('flowGhost');
  var ghostLabel = document.getElementById('flowGhostLabel');
  var flowHint = document.getElementById('flowHint');

  var STATE_NAMES = ['arrival', 'validation decision', 'routed outcome'];

  var motionMQ = window.matchMedia('(prefers-reduced-motion: reduce)');
  var reducedMotion = motionMQ.matches;
  var motionOff = reducedMotion;
  var manualMotion = null; // null = follow the OS; true/false = user's toggle
  var explicitStage = null; // set by a stage-button press; cleared on scroll
  var manualHold = false; // set by a drag or stage press; scroll clears it
  var currentP = 0; // the single progress clock, mirrored by every control
  var stageTween = null; // in-flight stage-button tween, if any
  var dragging = false; // a pointer drag is scrubbing the strip or rail
  var interactionSeq = 0; // increments on every manual Flow input; a
  // scroll frame queued before the latest manual input is stale
  var activePointerId = null; // the pointer that owns the current drag

  /* Vendor availability: the page must stay fully usable if a vendor
   * file fails to load — the base scrub, stage buttons, and toggle
   * below do not depend on any library. */
  var hasGsap = typeof window.gsap !== 'undefined';
  var hasST = hasGsap && typeof window.ScrollTrigger !== 'undefined';

  /* The proof-rule draw-in start state (scaleX 0) only applies when
   * GSAP is actually available to animate it back; otherwise the
   * rules stay visible, as they are without JS. */
  if (hasGsap && hasST) root.classList.add('gsap-on');

  /* Reduced motion is followed live: a preference change mid-visit
   * applies immediately, unless the user has toggled motion by hand. */
  function onMotionPreferenceChange() {
    if (manualMotion !== null) return;
    setMotionOff(motionMQ.matches, false);
  }
  if (typeof motionMQ.addEventListener === 'function') {
    motionMQ.addEventListener('change', onMotionPreferenceChange);
  } else if (typeof motionMQ.addListener === 'function') {
    motionMQ.addListener(onMotionPreferenceChange);
  }

  var motionCtx = null; // gsap.context holding every motion tween

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function ramp(p, a, b) { return clamp((p - a) / (b - a), 0, 1); }

  /* One progress clock: every visual in the Flow chapter derives from
   * the single bounded progress p in [0, 1] over the sticky interval.
   * Arrival hold [0, 0.22], validation transition [0.22, 0.34],
   * validation hold [0.34, 0.55], outcome transition [0.55, 0.67],
   * outcome hold [0.67, 1]. Marks, depth, labels, and captions all
   * read the same p, so nothing can trail or overrun the chapter, and
   * the last held state is fully resolved before exit. */
  var HELD_P = [0.12, 0.45, 0.85]; // stage-button stills

  /* v2: one setter for the clock. Every input — scroll, drag, rail,
   * stage button, keyboard — writes through here, so the strip, the
   * captions, the evidence readout, and the scrub rail can never
   * disagree. The tween is visual only: callers apply state (which
   * stage is selected) before animating, never after. */
  function stageFromP(p) { return p < 0.30 ? 0 : p < 0.64 ? 1 : 2; }

  function syncEvidence(stage) {
    evidenceLines.forEach(function (line, i) {
      line.classList.toggle('is-active', i === stage);
    });
  }

  function syncScrub(p) {
    var pct = (p * 100).toFixed(1) + '%';
    if (scrubFill) scrubFill.style.width = pct;
    if (scrubHandle) scrubHandle.style.left = pct;
    if (scrubTrack) {
      scrubTrack.setAttribute('aria-valuenow', String(Math.round(p * 100)));
      scrubTrack.setAttribute('aria-valuetext', STATE_NAMES[stageFromP(p)] + ' stage');
    }
  }

  function renderFlow(p) {
    currentP = clamp(p, 0, 1);
    p = currentP;
    var qAlign = ramp(p, 0.22, 0.34);  // right-side marks align at validation
    var qLane = ramp(p, 0.55, 0.67);   // survivors move into ordered lanes
    var qStop = ramp(p, 0.22, 0.34);   // stopped marks fall away
    var qDecide = ramp(p, 0.22, 0.34) * (1 - ramp(p, 0.55, 0.70)); // decision mark rises, then settles away
    var depth = ramp(p, 0.30, 0.40) * (1 - ramp(p, 0.52, 0.62));   // bold 3D moment, validation only

    marks.forEach(function (m) {
      var hVal = m.side === 'r' ? 26 : m.h0;
      var h = m.h0 + (hVal - m.h0) * qAlign + (24 - hVal) * qLane;
      var x = m.x0 + (m.x1 - m.x0) * qLane;
      if (m.stop) {
        h = m.h0 + (4 - m.h0) * qStop;
      }
      m.el.setAttribute('x1', String(x));
      m.el.setAttribute('x2', String(x));
      m.el.setAttribute('y2', String(200 - h));
      m.el.style.opacity = m.stop ? String(1 - 0.85 * qStop) : '';
    });

    if (decisionMark) {
      var dh = 52 * qDecide;
      decisionMark.setAttribute('y2', String(200 - dh));
      decisionMark.style.opacity = dh > 0.5 ? '1' : '0';
    }
    if (backSvg) {
      backSvg.style.transform = depth > 0 ? 'rotateY(' + (depth * 14).toFixed(2) + 'deg)' : '';
    }
    if (frontSvg) {
      frontSvg.style.transform = depth > 0 ? 'translateZ(' + Math.round(depth * 60) + 'px)' : '';
    }

    phases.forEach(function (g, i) {
      var op = i === 0 ? 1 - ramp(p, 0.24, 0.30)
        : i === 1 ? ramp(p, 0.26, 0.32) * (1 - ramp(p, 0.58, 0.64))
        : ramp(p, 0.60, 0.66);
      g.style.opacity = String(op);
    });

    /* Caption and evidence follow the SELECTED stage while one is
     * selected (a stage-button press or tween), not the tween's
     * intermediate progress: state applies at press, the strip alone
     * animates. While scrubbing or scrolling with no selection, they
     * follow p. */
    var displayStage = explicitStage !== null ? explicitStage : stageFromP(p);
    setCaptions(displayStage);
    syncEvidence(displayStage);
    syncScrub(p);
  }

  function setCaptions(active) {
    captions.forEach(function (cap, i) {
      cap.classList.toggle('is-active', i === active);
    });
    stageBtns.forEach(function (btn, i) {
      btn.setAttribute('aria-pressed', String(explicitStage === i));
    });
  }

  function applyScrub() {
    if (motionOff || explicitStage !== null || manualHold) return;
    var rect = wrap.getBoundingClientRect();
    var vh = window.innerHeight;
    var total = rect.height - vh;
    if (total <= 0) return;
    renderFlow(clamp(-rect.top / total, 0, 1));
  }

  function applyMotionOff() {
    if (flowFigure) flowFigure.classList.remove('flow-single');
    renderFlow(1); // resolved outcome, still
    captions.forEach(function (cap) { cap.classList.add('is-active'); });
    stageBtns.forEach(function (btn) { btn.setAttribute('aria-pressed', 'false'); });
    phrases.forEach(function (el) { el.classList.add('in-view'); });
  }

  /* ---------- motion layer: GSAP + ScrollTrigger ---------- */
  function initMotion() {
    if (!hasGsap || !hasST) return; // base layer keeps working
    if (motionCtx) return; // already running
    window.gsap.registerPlugin(window.ScrollTrigger);

    motionCtx = window.gsap.context(function () {
      var gsap = window.gsap;

      /* Hero settles in sequence after paint. Text is plain HTML and
       * paints first; the settle moves transforms only — opacity is
       * never touched, so text can never be hidden or flash before
       * paint. The h1 is excluded: the name gets its own mask
       * reveal below, so it is never animated twice. */
      gsap.fromTo(
        ['.hero .eyebrow', '.hero .lede', '.hero .plain',
         '.hero .hero-stack', '.hero .hero-fact', '.hero .cta-row'],
        { y: 14 },
        { y: 0, duration: 0.9, ease: 'power3.out', stagger: 0.08 }
      );

      /* Hero name mask reveal: the two authored lines rise out of
       * their masks. The hidden start state is applied only when
       * the tween plays (immediateRender: false), so before fonts
       * load, with no JS, or with motion off, the name is simply
       * there. The tween starts paused and plays once fonts are
       * ready (with a timeout fallback if fonts stall); the
       * play guard re-checks motion, so toggling motion off
       * before fonts resolve cannot animate a hidden name.
       * No line measurement: the lines are authored in HTML, so
       * resize and zoom cannot break the mask. */
      var maskInners = Array.prototype.slice.call(document.querySelectorAll('.mask-inner'));
      if (maskInners.length) {
        var nameTween = gsap.fromTo(maskInners,
          { yPercent: 110 },
          { yPercent: 0, duration: 0.9, ease: 'power3.out', stagger: 0.12, paused: true, immediateRender: false }
        );
        var playName = function () {
          if (!motionOff && nameTween) nameTween.play();
        };
        if (document.fonts && document.fonts.ready) {
          document.fonts.ready.then(playName);
          setTimeout(playName, 1200); // fallback if fonts stall
        } else {
          playName();
        }
      }

      /* Magnetic primary CTA targets are prepared here; the
       * listeners live outside the motion context (see below) and
       * check the motion state on every event. */
      setupMagnetic();

      /* Hero strip alignment: as the hero scrolls away, its
       * irregular ticks align to one height — a quiet preview of
       * the Flow's outcome lanes. Scrubbed with the scroll;
       * decorative only, and the strip is aria-hidden. */
      var heroTicks = Array.prototype.slice.call(
        document.querySelectorAll('.hero-strip line')
      ).filter(function (line) {
        return line.getAttribute('y1') !== line.getAttribute('y2');
      });
      heroTicks.forEach(function (tick) {
        var isDecision = tick.getAttribute('stroke') === '#FF5C9E';
        gsap.to(tick, {
          attr: { y2: isDecision ? 52 : 64 },
          ease: 'none',
          scrollTrigger: {
            trigger: '.hero',
            start: 'top top',
            end: 'bottom top',
            scrub: true
          }
        });
      });

      /* The pause sentence fades in as it arrives. */
      gsap.from('.pause p', {
        opacity: 0, y: 20, duration: 1, ease: 'power2.out',
        scrollTrigger: { trigger: '.pause', start: 'top 78%', once: true }
      });

      /* Proof-margin rules draw in from their number. */
      proofRules.forEach(function (rule) {
        gsap.fromTo(rule, { scaleX: 0 }, {
          scaleX: 1, duration: 0.9, ease: 'power3.out',
          transformOrigin: 'left center',
          scrollTrigger: { trigger: rule.closest('.proof'), start: 'top 88%', once: true }
        });
      });

      /* Bars grow through a transform layer only: the final width
       * lives in CSS (--w) and never changes; GSAP animates scaleX,
       * so no layout work happens per frame. The scaleX(0) start
       * state is gated behind html.gsap-on in CSS, so bars are full
       * width if GSAP never loads. Numbers are never rewritten per
       * frame — the final text stays in the HTML and is revealed
       * with transforms only. */

      /* Validation, choreographed as one sequence: decision sentence,
       * hold the 30% / 15% result, then the labeled comparison, then
       * the dense prose. */
      var validation = document.getElementById('validation');
      if (validation) {
        var vTl = gsap.timeline({
          scrollTrigger: { trigger: validation, start: 'top 72%', once: true }
        });
        vTl.from('.case-validation .decision-line', {
          opacity: 0, y: 14, duration: 0.6, ease: 'power2.out'
        });
        vTl.from('.case-validation .outcome-num', {
          opacity: 0, y: 18, scale: 0.96, duration: 0.7,
          ease: 'power3.out', stagger: 0.12
        }, '+=0.15');
        vTl.to({}, { duration: 0.35 }); // hold the result
        vTl.from('.case-validation .compare-figure figcaption', {
          opacity: 0, duration: 0.5
        }, '-=0.1');
        vTl.fromTo('.case-validation .bar', { scaleX: 0 }, {
          scaleX: 1, duration: 0.9, ease: 'power3.out', stagger: 0.08
        }, '<');
        vTl.from('.case-validation .compare-values', {
          opacity: 0, duration: 0.5, stagger: 0.08
        }, '<0.2');
        vTl.from('.case-validation .case-prose p', {
          opacity: 0, y: 12, duration: 0.6, ease: 'power2.out', stagger: 0.09
        }, '+=0.1');
      }

      /* Scheduler: one quick 1-to-3 reveal, nothing more. */
      var scheduler = document.getElementById('scheduler');
      if (scheduler) {
        var schedFigure = scheduler.querySelector('.compare-figure');
        gsap.fromTo('.case-scheduler .bar', { scaleX: 0 }, {
          scaleX: 1, duration: 0.6, ease: 'power3.out', stagger: 0.06,
          scrollTrigger: { trigger: schedFigure, start: 'top 85%', once: true }
        });
        gsap.from('.case-scheduler .compare-values', {
          opacity: 0, duration: 0.4, stagger: 0.06,
          scrollTrigger: { trigger: schedFigure, start: 'top 85%', once: true }
        });
      }

      /* Migration: a quieter, slower gesture than the other cases. */
      var migration = document.getElementById('migration');
      if (migration) {
        var migFigure = migration.querySelector('.migration-figure');
        gsap.fromTo('.case-migration .bar', { scaleX: 0 }, {
          scaleX: 1, duration: 1.4, ease: 'power2.inOut', stagger: 0.15,
          scrollTrigger: { trigger: migFigure, start: 'top 88%', once: true }
        });
        gsap.from('.case-migration .compare-values', {
          opacity: 0, duration: 0.8,
          scrollTrigger: { trigger: migFigure, start: 'top 85%', once: true }
        });
      }

      /* The Flow chapter itself runs on the single base-layer clock
       * (renderFlow); no separate GSAP scrub here, so depth can never
       * trail or overrun the chapter. Case figures get no rotation:
       * depth is reserved for the validation decision only. */
    });

    /* No smooth-scroll library: native scrolling drives
     * ScrollTrigger directly, and the Flow chapter runs on the
     * single base-layer clock. */

    window.ScrollTrigger.refresh();
  }

  function destroyMotion() {
    if (motionCtx) { motionCtx.revert(); motionCtx = null; }
    /* ctx.revert() restores every inline style the motion layer set,
     * including bar scaleX and hero offsets. Nothing else to undo:
     * numbers were never rewritten, only revealed. */
    teardownMagnetic();
  }

  /* ---------- magnetic primary CTA ----------
   * The hero email link leans a few pixels toward the pointer.
   * Fine-pointer devices only, transform-only, and dead while
   * motion is off or reduced motion is set. quickTo tweens are
   * created on motion init and reset on teardown; the listeners
   * attach once and guard on the motion state every event, so
   * toggling motion cannot leave a displaced link. */
  var finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  var magneticLink = document.querySelector('.hero .link-strong.magnetic');
  var magneticX = null;
  var magneticY = null;

  function setupMagnetic() {
    if (!hasGsap || !finePointer || !magneticLink) return;
    magneticX = window.gsap.quickTo(magneticLink, 'x', { duration: 0.4, ease: 'power3' });
    magneticY = window.gsap.quickTo(magneticLink, 'y', { duration: 0.4, ease: 'power3' });
  }

  function teardownMagnetic() {
    if (magneticX && magneticY && hasGsap) {
      window.gsap.set(magneticLink, { x: 0, y: 0 });
    }
    magneticX = null;
    magneticY = null;
  }

  if (finePointer && magneticLink) {
    magneticLink.addEventListener('pointermove', function (e) {
      if (motionOff || !magneticX || !magneticY) return;
      var rect = magneticLink.getBoundingClientRect();
      var dx = e.clientX - (rect.left + rect.width / 2);
      var dy = e.clientY - (rect.top + rect.height / 2);
      magneticX(Math.max(-8, Math.min(8, dx * 0.25)));
      magneticY(Math.max(-6, Math.min(6, dy * 0.25)));
    });
    magneticLink.addEventListener('pointerleave', function () {
      if (!magneticX || !magneticY) return;
      magneticX(0);
      magneticY(0);
    });
  }

  /* ---------- stack ticker: visible Pause/Resume control ----------
   * The button is the WCAG Pause, Stop, Hide mechanism: it toggles
   * a class that pauses the CSS animation, updates aria-pressed
   * and its label. It works whenever the animation runs; under
   * reduced motion or motion-off the animation is already stopped
   * by CSS and the button is a harmless no-op. */
  var tickerToggle = document.getElementById('tickerToggle');
  var ticker = document.getElementById('stackTicker');
  if (tickerToggle && ticker) {
    tickerToggle.addEventListener('click', function () {
      var paused = ticker.classList.toggle('is-paused');
      tickerToggle.setAttribute('aria-pressed', String(paused));
      tickerToggle.textContent = paused ? 'Resume ticker' : 'Pause ticker';
    });
  }

  function setMotionOff(off, announce) {
    motionOff = off;
    if (stageTween) { stageTween.kill(); stageTween = null; }
    manualHold = false;
    /* The all-states view selects nothing: the next stage-button
     * press must act as a fresh selection, not a toggle-off of a
     * selection the buttons no longer show. */
    explicitStage = null;
    root.classList.toggle('motion-off', off);
    if (motionToggle) {
      motionToggle.setAttribute('aria-pressed', String(off));
      motionToggle.textContent = off ? 'Motion: off' : 'Motion: on';
    }
    if (flowHint) {
      flowHint.textContent = off
        ? 'Motion off. Arrow keys move between stages; stage buttons show one stage at a time.'
        : 'Drag the strip or the handle to move events through the flow. Arrow keys step; Page Up and Page Down jump between stages.';
    }
    if (off) {
      destroyMotion();
      applyMotionOff();
    } else {
      if (flowFigure) flowFigure.classList.remove('flow-single');
      initMotion();
      applyScrub();
    }
    if (announce && statusEl) {
      statusEl.textContent = off ? 'Motion off. All three flow states are shown as still panels.' : 'Motion on.';
    }
  }

  /* ---------- stage buttons: explicit selection only ----------
   * They work in every state: with motion on they tween the clock to
   * a held still; with motion off they pick one still panel out of
   * the stacked three (click again to show all three). State applies
   * at press — caption, aria-pressed, status, evidence — so the
   * tween is visual only and navigation is never gated on it
   * finishing. */
  stageBtns.forEach(function (btn, i) {
    btn.addEventListener('click', function () {
      if (stageTween) { stageTween.kill(); stageTween = null; }
      interactionSeq++;
      if (explicitStage === i) {
        explicitStage = null;
        manualHold = false;
        if (motionOff) {
          applyMotionOff();
        } else {
          applyScrub();
        }
        if (statusEl) statusEl.textContent = '';
        return;
      }
      explicitStage = i;
      manualHold = true;
      setCaptions(i);
      syncEvidence(i); // evidence applies at press, not on the first tween frame
      if (statusEl) {
        statusEl.textContent = 'Showing ' + STATE_NAMES[i] + ' stage.';
      }
      if (motionOff) {
        if (flowFigure) flowFigure.classList.add('flow-single');
        renderFlow(HELD_P[i]);
      } else if (hasGsap) {
        var proxy = { p: currentP };
        stageTween = window.gsap.to(proxy, {
          p: HELD_P[i], duration: 0.6, ease: 'power2.inOut',
          onUpdate: function () { renderFlow(proxy.p); },
          onComplete: function () { stageTween = null; }
        });
      } else {
        renderFlow(HELD_P[i]);
      }
    });
  });

  /* ---------- v2: drag the strip, scrub the rail ----------
   * Pointer down on the strip (#flowStage) or the rail and drag
   * horizontally: the pointer's x maps to the same progress clock
   * the scroll drives. Desktop-first: this is the primary gesture.
   * Touch keeps vertical page scroll (touch-action: pan-y in CSS);
   * the rail and stage buttons stay usable there. While a pointer
   * owns the clock, scroll frames are ignored (the page still
   * scrolls); after release the held progress stands until the next
   * scroll event. The same ownership rule covers stage presses and
   * keyboard input: a scroll frame queued before the latest manual
   * input is stale. With motion off, a drag or rail press picks the
   * nearest stage still instead of scrubbing, so the static-panels
   * layout stays coherent. */
  function progressFromClientX(clientX, el) {
    var rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return clamp((clientX - rect.left) / rect.width, 0, 1);
  }

  function nearestStage(p) {
    var best = 0;
    HELD_P.forEach(function (held, i) {
      if (Math.abs(p - held) < Math.abs(p - HELD_P[best])) best = i;
    });
    return best;
  }

  function applyManualProgress(p) {
    interactionSeq++;
    if (stageTween) { stageTween.kill(); stageTween = null; }
    if (motionOff) {
      var stage = nearestStage(p);
      explicitStage = stage;
      manualHold = true;
      if (flowFigure) flowFigure.classList.add('flow-single');
      renderFlow(HELD_P[stage]);
      setCaptions(stage);
      if (statusEl) statusEl.textContent = 'Showing ' + STATE_NAMES[stage] + ' stage.';
      return;
    }
    explicitStage = null;
    manualHold = true;
    renderFlow(p);
  }

  function startDrag(e, el) {
    if (e.button !== undefined && e.button !== 0) return;
    if (dragging) return; // a second pointer never takes over a live drag
    dragging = true;
    activePointerId = (e.pointerId !== undefined) ? e.pointerId : null;
    manualHold = true;
    hideGhost();
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
    applyManualProgress(progressFromClientX(e.clientX, el));
  }

  function moveDrag(e, el) {
    if (!dragging) return;
    if (activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) return;
    applyManualProgress(progressFromClientX(e.clientX, el));
  }

  function endDrag(e) {
    if (e && e.pointerId !== undefined && activePointerId !== null && e.pointerId !== activePointerId) return;
    dragging = false;
    activePointerId = null;
    /* The drag's end is itself a manual input: bump the sequence so
     * a scroll frame queued during the drag goes stale instead of
     * executing after release and overwriting the held position. The
     * next scroll event queues a fresh frame and resumes scrub. */
    interactionSeq++;
  }

  [flowStageEl, scrubTrack].forEach(function (el) {
    if (!el) return;
    el.addEventListener('pointerdown', function (e) { startDrag(e, el); });
    el.addEventListener('pointermove', function (e) { moveDrag(e, el); });
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
    el.addEventListener('lostpointercapture', endDrag);
  });

  /* ---------- v2: ghost position preview ----------
   * Fine pointer + motion on only. A thin vermilion rule follows the
   * pointer across the strip, labeled with the stage at that x — a
   * preview of where a drag would land. Never a metaphor: it shows a
   * position on the same clock. */
  function showGhost(e) {
    if (!ghost || !finePointer || motionOff || dragging || !flowStageEl) return;
    var p = progressFromClientX(e.clientX, flowStageEl);
    var stage = stageFromP(p);
    ghost.style.left = (p * 100).toFixed(1) + '%';
    if (ghostLabel) {
      ghostLabel.textContent = stage === 0 ? 'Arrival'
        : stage === 1 ? 'Validation' : 'Orchestrate';
      var x = p * 100;
      ghostLabel.style.transform = x < 8 ? 'translateX(0)'
        : x > 92 ? 'translateX(-100%)' : 'translateX(-50%)';
    }
    ghost.classList.add('is-visible');
  }
  function hideGhost() { if (ghost) ghost.classList.remove('is-visible'); }
  if (flowStageEl) {
    flowStageEl.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'mouse') showGhost(e);
    });
    flowStageEl.addEventListener('pointerleave', hideGhost);
  }

  /* ---------- v2: the rail as a real slider ----------
   * Interactive attributes are added by JS only: without JS the rail
   * is a labeled static strip and promises no interaction. With
   * motion on, arrow keys step the clock by 0.05; with motion off
   * they move between the held stages (a 0.05 step would snap back
   * to the current still). Home/End jump to the ends, PageUp/
   * PageDown jump between stages in both modes. */
  if (scrubTrack) {
    scrubTrack.setAttribute('role', 'slider');
    scrubTrack.setAttribute('tabindex', '0');
    scrubTrack.setAttribute('aria-label', 'Scrub through the flow');
    scrubTrack.setAttribute('aria-valuemin', '0');
    scrubTrack.setAttribute('aria-valuemax', '100');
    scrubTrack.setAttribute('aria-orientation', 'horizontal');
    syncScrub(currentP);
    scrubTrack.addEventListener('keydown', function (e) {
      var p = currentP;
      var handled = true;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        p = motionOff
          ? HELD_P[Math.max(0, stageFromP(currentP) - 1)]
          : currentP - 0.05;
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        p = motionOff
          ? HELD_P[Math.min(2, stageFromP(currentP) + 1)]
          : currentP + 0.05;
      }
      else if (e.key === 'Home') p = 0;
      else if (e.key === 'End') p = 1;
      else if (e.key === 'PageDown') p = HELD_P[Math.max(0, stageFromP(currentP) - 1)];
      else if (e.key === 'PageUp') p = HELD_P[Math.min(2, stageFromP(currentP) + 1)];
      else handled = false;
      if (handled) {
        e.preventDefault();
        applyManualProgress(p);
      }
    });
  }

  if (motionToggle) {
    motionToggle.addEventListener('click', function () {
      var next = !motionOff;
      manualMotion = next; // the user's choice now overrides the OS
      setMotionOff(next, true);
    });
  }

  /* ---------- skip link: focus moves at click time ----------
   * Native anchor scrolling handles the jump and the URL hash;
   * focus moves immediately with preventScroll, never after a
   * glide. All other in-page links use the native jump untouched. */
  var skipLink = document.querySelector('.skip-link');
  if (skipLink) {
    skipLink.addEventListener('click', function () {
      var target = document.getElementById('main');
      if (!target) return;
      target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    });
  }

  /* ---------- scroll scrub (rAF-throttled, passive) ----------
   * A scroll frame is stale if a manual input took ownership after
   * the scroll event was queued, or while a drag owns the clock:
   * the reader's hand wins over the page position. Ending a drag
   * bumps the sequence, so a frame queued mid-drag goes stale
   * instead of executing after release. After release the held
   * progress stands until the next scroll event. */
  var scrollQueued = false;
  function onScroll() {
    if (scrollQueued || motionOff) return;
    scrollQueued = true;
    var seq = interactionSeq;
    requestAnimationFrame(function () {
      scrollQueued = false;
      if (dragging || interactionSeq !== seq) return; // stale frame
      if (stageTween) { stageTween.kill(); stageTween = null; }
      if (explicitStage !== null) explicitStage = null;
      manualHold = false;
      applyScrub();
    });
  }

  /* ---------- two-phrase headline reveal (decorative; text paints first) ---------- */
  if ('IntersectionObserver' in window && phrases.length) {
    var revealObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('in-view');
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.2 });
    phrases.forEach(function (el) { revealObserver.observe(el); });
  } else {
    phrases.forEach(function (el) { el.classList.add('in-view'); });
  }

  /* ---------- mobile nav: close the menu after choosing a section ---------- */
  var navMenu = document.querySelector('.nav-menu');
  if (navMenu) {
    navMenu.querySelectorAll('a').forEach(function (a) {
      a.addEventListener('click', function () { navMenu.open = false; });
    });
  }

  /* ---------- init ---------- */
  window.addEventListener('scroll', onScroll, { passive: true });
  /* Resize is not scrolling: a resize during a drag or a held still
   * must not masquerade as renewed reader scrolling. */
  window.addEventListener('resize', function () {
    if (dragging || manualHold) return;
    onScroll();
  }, { passive: true });
  if (reducedMotion) {
    setMotionOff(true, false);
  } else {
    initMotion();
    applyScrub();
  }
  window.addEventListener('load', function () {
    if (hasST) window.ScrollTrigger.refresh();
  });
})();
