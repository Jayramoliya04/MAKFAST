/* MAKFAST Motion & Polish Engine (60fps GPU-friendly):
   - Floating neon particles canvas on Home only (30fps cap, pauses when hidden or on tool views)
   - rAF-throttled 3D perspective tilt + cursor spotlight on Home tiles
   - Material-style ripple on button & chip clicks
   - Celebration neon spark burst on success toasts
   - Quick tool filter & search (Ctrl+K) on Home */
(function () {
  "use strict";
  const { $, $$ } = MF;
  const reducedMotion = () =>
    document.documentElement.dataset.motion === "off" ||
    (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const isOnHome = () => {
    const h = (location.hash || "#/home").replace(/^#\/?/, "");
    return !h || h === "home";
  };

  /* ---------------------------------------------------------------- particles (Home only) */
  function initParticles() {
    const canvas = $("#bg-particles");
    if (!canvas || reducedMotion()) return;
    const ctx = canvas.getContext("2d");
    const COLORS = ["#8B5CF6", "#22D3EE", "#F472B6", "#34D399", "#FACC15"];
    let w = 0, h = 0;
    let rafId = null;
    let lastTs = 0;

    const resize = () => {
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = w;
      canvas.height = h;
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
    };
    resize();
    window.addEventListener("resize", resize);

    const COUNT = 18;
    const dots = Array.from({ length: COUNT }, (_, i) => ({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.45,
      vy: -0.25 - Math.random() * 0.4,
      r: 1.4 + Math.random() * 1.8,
      a: 0.28 + Math.random() * 0.4,
      color: COLORS[i % COLORS.length],
    }));

    const introShowing = () => document.documentElement.classList.contains("intro-active");
    const tick = (ts) => {
      if (document.hidden || !isOnHome() || introShowing()) {
        ctx.clearRect(0, 0, w, h);
        rafId = null;
        return;
      }
      if (ts - lastTs < 32) {
        rafId = requestAnimationFrame(tick);
        return;
      }
      lastTs = ts;

      ctx.clearRect(0, 0, w, h);
      const isLight = document.documentElement.dataset.theme === "light" ||
        (!document.documentElement.dataset.theme && window.matchMedia("(prefers-color-scheme: light)").matches);

      for (const p of dots) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.y < -10) { p.y = h + 10; p.x = Math.random() * w; }
        if (p.x < -10) p.x = w + 10;
        if (p.x > w + 10) p.x = -10;

        ctx.globalAlpha = isLight ? p.a * 0.4 : p.a;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      rafId = requestAnimationFrame(tick);
    };

    const resumeIfNeeded = () => {
      if (!document.hidden && isOnHome() && !reducedMotion() && !introShowing() && rafId === null) {
        rafId = requestAnimationFrame(tick);
      } else if ((reducedMotion() || introShowing()) && rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
        ctx.clearRect(0, 0, w, h);
      }
    };
    document.addEventListener("visibilitychange", resumeIfNeeded);
    window.addEventListener("hashchange", resumeIfNeeded);
    window.addEventListener("mf-motion-change", resumeIfNeeded);
    window.addEventListener("mf-intro-done", resumeIfNeeded);
    resumeIfNeeded();
  }

  /* ---------------------------------------------------------------- rAF 3D tilt + spotlight */
  function initTileTilt() {
    if (reducedMotion()) return;
    const tiles = $$(".tiles .tile");
    for (const tile of tiles) {
      let pending = false;
      let lastEvt = null;

      const update = () => {
        pending = false;
        if (!lastEvt) return;
        const r = tile.getBoundingClientRect();
        const x = lastEvt.clientX - r.left;
        const y = lastEvt.clientY - r.top;
        tile.style.setProperty("--mx", `${x.toFixed(1)}px`);
        tile.style.setProperty("--my", `${y.toFixed(1)}px`);
        const rx = ((y / r.height) - 0.5) * -6;
        const ry = ((x / r.width) - 0.5) * 6;
        tile.style.transform = `perspective(820px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translateY(-4px)`;
      };

      tile.addEventListener("pointermove", (e) => {
        if (e.pointerType === "touch") return;
        tile.classList.add("tilting");
        lastEvt = e;
        if (!pending) {
          pending = true;
          requestAnimationFrame(update);
        }
      });
      tile.addEventListener("pointerleave", () => {
        lastEvt = null;
        tile.classList.remove("tilting");
        tile.style.transform = "";
      });
    }
  }

  /* ---------------------------------------------------------------- global liquid glass click ripples */
  const CLICK_TARGET = ".btn, .chip, .nav a, .tabbar a, .tile, .accent-pill, .preset-chip, .ptile, .send-card, .cmd-item, .icon-btn, .te-page-btn, .imgitem, .intro-skip";
  function initRipples() {
    document.addEventListener("pointerdown", (e) => {
      if (e.button > 0 || reducedMotion()) return;
      const el = e.target.closest(CLICK_TARGET);
      if (!el || el.disabled || el.getAttribute("aria-disabled") === "true") return;
      const active = el.querySelectorAll(":scope > .ripple");
      if (active.length >= 2) active[0].remove();
      const r = el.getBoundingClientRect();
      const size = Math.min(440, Math.max(r.width, r.height, 44) * 1.25);
      const span = document.createElement("span");
      span.className = "ripple";
      span.setAttribute("aria-hidden", "true");
      span.style.width = span.style.height = size + "px";
      span.style.left = (e.clientX - r.left - size / 2) + "px";
      span.style.top = (e.clientY - r.top - size / 2) + "px";
      const cleanup = () => span.remove();
      span.addEventListener("animationend", cleanup, { once: true });
      setTimeout(cleanup, 540);
      el.appendChild(span);
    }, { passive: true });
  }

  /* ---------------------------------------------------------------- celebration sparks */
  function initCelebration() {
    const origToast = MF.toast;
    if (typeof origToast !== "function") return;

    MF.celebrate = function () {
      if (reducedMotion()) return;
      const host = document.createElement("div");
      host.className = "spark-layer";
      const colors = ["#FF2E93", "#22D3EE", "#34D399", "#A78BFA", "#FACC15"];
      for (let i = 0; i < 14; i++) {
        const spark = document.createElement("i");
        const angle = (Math.PI * 2 * i) / 14 + (Math.random() - 0.5) * 0.25;
        const dist = 34 + Math.random() * 60;
        spark.style.setProperty("--dx", `${Math.cos(angle) * dist}px`);
        spark.style.setProperty("--dy", `${Math.sin(angle) * dist - 12}px`);
        spark.style.background = colors[i % colors.length];
        host.appendChild(spark);
      }
      document.body.appendChild(host);
      setTimeout(() => host.remove(), 750);
    };

    MF.toast = function (message, kind) {
      origToast(message, kind);
      if (kind === "ok") MF.celebrate();
    };
  }

  /* ---------------------------------------------------------------- Home search & filter */
  function initHomeFilter() {
    const search = $("#home-search");
    const chips = $$("#home-filter .chip");
    const tiles = $$(".tiles .tile");
    if (!search || !chips.length || !tiles.length) return;

    let activeCat = "all";
    const apply = () => {
      const q = (search.value || "").trim().toLowerCase();
      let visible = 0;
      for (const tile of tiles) {
        const cats = (tile.dataset.cat || "all").split(/\s+/);
        const text = (tile.textContent || "").toLowerCase();
        const matchCat = activeCat === "all" || cats.includes(activeCat);
        const matchQuery = !q || text.includes(q);
        const show = matchCat && matchQuery;
        tile.hidden = !show;
        if (show) visible++;
      }
      const emptyMsg = $("#home-no-match");
      if (emptyMsg) emptyMsg.hidden = visible > 0;
    };

    for (const c of chips) {
      c.addEventListener("click", () => {
        activeCat = c.dataset.cat || "all";
        for (const x of chips) x.classList.toggle("on", x === c);
        apply();
      });
    }
    search.addEventListener("input", apply);
  }

  window.addEventListener("DOMContentLoaded", () => {
    initParticles();
    initTileTilt();
    initRipples();
    initCelebration();
    initHomeFilter();
  });
})();
