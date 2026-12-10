/* MAKFAST Motion & Polish Engine:
   - Floating neon particles canvas (60fps, pauses when tab hidden, respects reduced-motion)
   - 3D perspective tilt + cursor-following spotlight on Home tiles
   - Material-style ripple on button & chip clicks
   - Celebration neon spark burst on success toasts
   - Quick tool filter & search (Ctrl+K) on Home */
(function () {
  "use strict";
  const { $, $$ } = MF;
  const reducedMotion = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------------------------------------------------------------- particles */
  function initParticles() {
    const canvas = $("#bg-particles");
    if (!canvas || reducedMotion()) return;
    const ctx = canvas.getContext("2d");
    const COLORS = ["#8B5CF6", "#22D3EE", "#F472B6", "#34D399", "#FACC15"];
    let w = 0, h = 0, dpr = 1;
    let rafId = null;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);

    const COUNT = Math.min(42, Math.max(20, Math.round((w * h) / 38000)));
    const dots = Array.from({ length: COUNT }, (_, i) => ({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.34,
      vy: -0.15 - Math.random() * 0.32,
      r: 1.2 + Math.random() * 2.1,
      a: 0.25 + Math.random() * 0.45,
      color: COLORS[i % COLORS.length],
    }));

    const tick = () => {
      if (document.hidden) {
        rafId = null;
        return;
      }
      ctx.clearRect(0, 0, w, h);
      const isLight = document.documentElement.dataset.theme === "light" ||
        (!document.documentElement.dataset.theme && window.matchMedia("(prefers-color-scheme: light)").matches);

      for (const p of dots) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.y < -10) { p.y = h + 10; p.x = Math.random() * w; }
        if (p.x < -10) p.x = w + 10;
        if (p.x > w + 10) p.x = -10;

        ctx.globalAlpha = isLight ? p.a * 0.45 : p.a;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      rafId = requestAnimationFrame(tick);
    };

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && rafId === null) rafId = requestAnimationFrame(tick);
    });
    rafId = requestAnimationFrame(tick);
  }

  /* ---------------------------------------------------------------- 3D tilt + spotlight */
  function initTileTilt() {
    if (reducedMotion()) return;
    const tiles = $$(".tiles .tile");
    for (const tile of tiles) {
      tile.addEventListener("pointermove", (e) => {
        if (e.pointerType === "touch") return;
        const r = tile.getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        tile.style.setProperty("--mx", `${x}px`);
        tile.style.setProperty("--my", `${y}px`);
        const rx = ((y / r.height) - 0.5) * -7;
        const ry = ((x / r.width) - 0.5) * 7;
        tile.style.transform = `perspective(820px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translateY(-5px)`;
      });
      tile.addEventListener("pointerleave", () => {
        tile.style.transform = "";
      });
    }
  }

  /* ---------------------------------------------------------------- click ripples */
  function initRipples() {
    if (reducedMotion()) return;
    document.addEventListener("pointerdown", (e) => {
      const btn = e.target.closest(".btn, .chip");
      if (!btn || btn.disabled) return;
      const r = btn.getBoundingClientRect();
      const size = Math.max(r.width, r.height) * 1.4;
      const span = document.createElement("span");
      span.className = "ripple";
      span.style.width = span.style.height = size + "px";
      span.style.left = (e.clientX - r.left - size / 2) + "px";
      span.style.top = (e.clientY - r.top - size / 2) + "px";
      btn.appendChild(span);
      setTimeout(() => span.remove(), 550);
    });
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
      for (let i = 0; i < 18; i++) {
        const spark = document.createElement("i");
        const angle = (Math.PI * 2 * i) / 18 + (Math.random() - 0.5) * 0.25;
        const dist = 36 + Math.random() * 68;
        spark.style.setProperty("--dx", `${Math.cos(angle) * dist}px`);
        spark.style.setProperty("--dy", `${Math.sin(angle) * dist - 14}px`);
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
        const cat = tile.dataset.cat || "all";
        const text = (tile.textContent || "").toLowerCase();
        const matchCat = activeCat === "all" || cat === activeCat;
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

    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (location.hash && location.hash !== "#/home") location.hash = "#/home";
        setTimeout(() => { search.focus(); search.select(); }, 40);
      }
    });
  }

  window.addEventListener("DOMContentLoaded", () => {
    initParticles();
    initTileTilt();
    initRipples();
    initCelebration();
    initHomeFilter();
  });
})();
