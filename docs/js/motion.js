/* MAKFAST Motion & Polish Engine (60fps GPU-friendly):
   - Floating neon particles canvas on Home only (30fps cap, pauses when hidden or on tool views)
   - rAF-throttled 3D perspective tilt + cursor spotlight on Home tiles
   - Glass-fill click effect on everything clickable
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

  /* ---------------------------------------------------------------- global glass-fill click effect
     A frosted glass "liquid" fills the clicked element from the touch point, a light sheen sweeps
     across, then it fades. Drawn in a fixed overlay clipped to the element's box, so it works on any
     clickable thing without changing that element's layout or overflow. Only transform + opacity
     animate (GPU compositor), so it stays smooth even while a big file is being processed. */
  const CLICK_TARGET = [
    "button", "a[href]", "[role=button]", "[role=tab]", "summary", "select",
    "label.check", "label.accent-picker-lbl", "label.wm-native-wrap",
    ".btn", ".chip", ".tile", ".ptile", ".accent-pill", ".preset-chip", ".send-card", ".cmd-item",
    ".icon-btn", ".te-page-btn", ".imgitem", ".intro-skip", ".swatch", ".pill",
    ".drop", ".sp-drop", ".p2i-upload-box", "[data-fx]",
  ].join(",");
  const NO_FX = "[data-no-fx], canvas, input[type=range], input[type=text], input[type=number], input[type=password], textarea, .cmp-handle";
  const MAX_LIVE = 4;
  const live = [];

  function glassFill(el, x, y, pointerId) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return;
    if (live.length >= MAX_LIVE) live.shift().remove();

    const cs = getComputedStyle(el);
    const box = document.createElement("span");
    box.className = "gfx";
    box.setAttribute("aria-hidden", "true");
    const tool = cs.getPropertyValue("--tool").trim();
    if (tool) box.style.setProperty("--tool", tool);
    box.style.cssText += `;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;border-radius:${cs.borderRadius || "12px"}`;

    // circle big enough to reach the farthest corner from the click point
    const lx = x - r.left, ly = y - r.top;
    const dx = Math.max(lx, r.width - lx), dy = Math.max(ly, r.height - ly);
    const d = Math.ceil(Math.sqrt(dx * dx + dy * dy) * 2) + 2;
    const fill = document.createElement("span");
    fill.className = "gfx-fill";
    fill.style.cssText = `width:${d}px;height:${d}px;left:${lx - d / 2}px;top:${ly - d / 2}px`;
    const sheen = document.createElement("span");
    sheen.className = "gfx-sheen";
    box.append(fill, sheen);

    const done = () => {
      box.remove();
      const i = live.indexOf(box);
      if (i >= 0) live.splice(i, 1);
    };
    box.addEventListener("animationend", (e) => { if (e.target === box) done(); });
    setTimeout(done, 900);
    document.body.appendChild(box);
    live.push(box);

    // touch scroll started instead of a tap: melt away quickly
    if (pointerId != null) {
      const cancel = (e) => { if (e.pointerId === pointerId) box.classList.add("gfx-cancel"); };
      document.addEventListener("pointercancel", cancel, { once: true, passive: true });
      setTimeout(() => document.removeEventListener("pointercancel", cancel), 700);
    }
  }

  function targetFor(node) {
    if (!(node instanceof Element) || node.closest(NO_FX)) return null;
    const el = node.closest(CLICK_TARGET);
    if (!el || el.disabled || el.getAttribute("aria-disabled") === "true" || el.matches(".intro-active *:not(.intro-skip)")) return null;
    return el;
  }

  function initRipples() {
    document.addEventListener("pointerdown", (e) => {
      if (e.button > 0 || reducedMotion()) return;
      const el = targetFor(e.target);
      if (el) glassFill(el, e.clientX, e.clientY, e.pointerType === "mouse" ? null : e.pointerId);
    }, { passive: true, capture: true });
    // keyboard (Enter / Space): fill from the centre
    document.addEventListener("click", (e) => {
      if (e.detail !== 0 || reducedMotion()) return;
      const el = targetFor(e.target);
      if (!el) return;
      const r = el.getBoundingClientRect();
      glassFill(el, r.left + r.width / 2, r.top + r.height / 2, null);
    }, { passive: true, capture: true });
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
      const favSet = new Set(typeof MF.getFavorites === "function" ? MF.getFavorites() : []);
      let visible = 0;
      for (const tile of tiles) {
        const id = (tile.getAttribute("href") || "").replace(/^#\/?/, "");
        const cats = (tile.dataset.cat || "all").split(/\s+/);
        const text = (tile.textContent || "").toLowerCase();
        const matchCat = activeCat === "all"
          ? true
          : (activeCat === "pinned" ? favSet.has(id) : cats.includes(activeCat));
        const matchQuery = !q || text.includes(q);
        const show = matchCat && matchQuery;
        tile.hidden = !show;
        if (show) visible++;
      }
      const emptyMsg = $("#home-no-match");
      if (emptyMsg) {
        emptyMsg.hidden = visible > 0;
        if (activeCat === "pinned" && !favSet.size) {
          emptyMsg.textContent = "No pinned tools yet — click the ★ star on any tool card to pin it here.";
        } else {
          emptyMsg.textContent = "No matching tools found. Clear the search box to see all 24 tools.";
        }
      }
    };

    for (const c of chips) {
      c.addEventListener("click", () => {
        activeCat = c.dataset.cat || "all";
        for (const x of chips) x.classList.toggle("on", x === c);
        apply();
      });
    }
    search.addEventListener("input", apply);
    window.addEventListener("mf-pinned-change", apply);
    apply();
  }

  function initHeroSpotlight() {
    const hub = $("#home-drop-hub");
    if (!hub || reducedMotion()) return;
    let pending = false;
    let lastEvt = null;
    const paint = () => {
      pending = false;
      if (!lastEvt) return;
      const r = hub.getBoundingClientRect();
      hub.style.setProperty("--mx", `${(lastEvt.clientX - r.left).toFixed(1)}px`);
      hub.style.setProperty("--my", `${(lastEvt.clientY - r.top).toFixed(1)}px`);
    };
    hub.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      lastEvt = e;
      if (!pending) {
        pending = true;
        requestAnimationFrame(paint);
      }
    });
  }

  function initHeroEmojiStage() {
    const btn = $("#hero-emoji-btn");
    const svgEl = $("#hero-emoji-svg");
    const useEl = $("#hero-emoji-use");
    if (!btn || !svgEl || !useEl) return;

    const collectTools = () => {
      const list = [];
      for (const tile of $$(".tiles .tile")) {
        const useNode = tile.querySelector("use");
        const href = useNode ? useNode.getAttribute("href") : "";
        const toolVar = tile.style.getPropertyValue("--tool").trim();
        const name = tile.querySelector("h3")?.textContent.trim() || "MAKFAST Tool";
        if (href) list.push({ icon: href, color: toolVar || "var(--cyan)", name });
      }
      return list.length ? list : [{ icon: "#i-image", color: "var(--c-compressor)", name: "Image Compressor" }];
    };

    const toolsList = collectTools();
    let idx = 0;

    const setToolIcon = (nextIdx) => {
      idx = (nextIdx + toolsList.length) % toolsList.length;
      const item = toolsList[idx];
      useEl.setAttribute("href", item.icon);
      btn.style.setProperty("--tool", item.color);
      btn.title = `${item.name} — Click me!`;
      svgEl.classList.remove("is-swap");
      void svgEl.getBoundingClientRect();
      svgEl.classList.add("is-swap");
    };

    setToolIcon(0);

    let timer = setInterval(() => {
      if (document.hidden || !isOnHome()) return;
      setToolIcon(idx + 1);
    }, 1500);

    const spawnBurst = (item, cx, cy) => {
      let layer = document.querySelector(".emoji-burst-layer");
      if (!layer) {
        layer = document.createElement("div");
        layer.className = "emoji-burst-layer";
        document.body.appendChild(layer);
      }
      const COUNT = 16;
      const frag = document.createDocumentFragment();
      const created = [];
      const SVG_NS = "http://www.w3.org/2000/svg";
      for (let i = 0; i < COUNT; i++) {
        const wrap = document.createElement("span");
        wrap.className = "emoji-burst-item";
        wrap.dataset.icon = item.icon;
        wrap.style.setProperty("--tool", item.color);

        const s = document.createElementNS(SVG_NS, "svg");
        s.setAttribute("width", "24");
        s.setAttribute("height", "24");
        const u = document.createElementNS(SVG_NS, "use");
        u.setAttribute("href", item.icon);
        s.appendChild(u);
        wrap.appendChild(s);

        const angle = (Math.PI * 2 * i) / COUNT + (Math.random() - 0.5) * 0.35;
        const dist = 60 + Math.random() * 105;
        const ex = cx + Math.cos(angle) * dist;
        const ey = cy + Math.sin(angle) * dist - (20 + Math.random() * 32);
        const rot = Math.round((Math.random() - 0.5) * 140);
        const size = Math.round(16 + Math.random() * 13);
        const scale = (0.8 + Math.random() * 0.55).toFixed(2);
        const dur = (0.85 + Math.random() * 0.30).toFixed(2) + "s";

        wrap.style.setProperty("--sx", `${cx - size / 2}px`);
        wrap.style.setProperty("--sy", `${cy - size / 2}px`);
        wrap.style.setProperty("--ex", `${ex - size / 2}px`);
        wrap.style.setProperty("--ey", `${ey - size / 2}px`);
        wrap.style.setProperty("--erot", `${rot}deg`);
        wrap.style.setProperty("--es", `${size}px`);
        wrap.style.setProperty("--esc", scale);
        wrap.style.setProperty("--ed", dur);
        frag.appendChild(wrap);
        created.push(wrap);
      }
      layer.appendChild(frag);
      setTimeout(() => {
        for (const node of created) node.remove();
        if (layer && !layer.childElementCount) layer.remove();
      }, 1220);
    };

    btn.addEventListener("click", () => {
      const curItem = toolsList[idx] || { icon: useEl.getAttribute("href") || "#i-image", color: "var(--cyan)" };
      const r = btn.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      spawnBurst(curItem, cx, cy);

      btn.classList.remove("is-burst");
      void btn.offsetWidth;
      btn.classList.add("is-burst");

      clearInterval(timer);
      timer = setInterval(() => {
        if (document.hidden || !isOnHome()) return;
        setToolIcon(idx + 1);
      }, 1500);
    });
  }

  window.addEventListener("DOMContentLoaded", () => {
    initParticles();
    initTileTilt();
    initHeroSpotlight();
    initHeroEmojiStage();
    initRipples();
    initCelebration();
    initHomeFilter();
  });
})();
