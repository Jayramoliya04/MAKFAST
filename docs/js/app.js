/* MAKFAST web: shared helpers, navigation and theme.
   Every tool registers itself with MF.tool(id, {...}); the router shows one
   page at a time and only routes key presses to the visible tool. */
(function () {
  "use strict";

  const MF = (window.MF = {});
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  MF.$ = $;
  MF.$$ = $$;

  /** Create an element: el("div", {class: "x", onclick: fn}, [children]) */
  MF.el = function (tag, attrs, children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
      else if (k === "text") node.textContent = v;
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of [].concat(children || [])) {
      if (c == null) continue;
      node.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return node;
  };

  MF.formatSize = function (bytes) {
    if (!isFinite(bytes)) return "—";
    const neg = bytes < 0;
    let n = Math.abs(bytes);
    const units = ["B", "KB", "MB", "GB"];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    const s = (i === 0 ? n.toFixed(0) : n < 10 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : n.toFixed(0)) + " " + units[i];
    return neg ? "-" + s : s;
  };

  MF.formatTime = function (sec) {
    if (!isFinite(sec) || sec < 0) return "";
    sec = Math.round(sec);
    if (sec < 60) return sec + "s";
    return Math.floor(sec / 60) + "m " + String(sec % 60).padStart(2, "0") + "s";
  };

  /* -------------------------------------------------------------- storage */
  MF.store = {
    get(key, fallback) {
      try { const v = localStorage.getItem("mf-" + key); return v == null ? fallback : JSON.parse(v); }
      catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem("mf-" + key, JSON.stringify(value)); } catch (e) { /* private mode */ }
    },
  };

  /* -------------------------------------------------------------- toasts */
  MF.toast = function (message, kind) {
    const box = $("#toasts");
    const t = MF.el("div", { class: "toast glass " + (kind || "info"), role: "status" }, message);
    box.append(t);
    setTimeout(() => { t.style.transition = "opacity .3s"; t.style.opacity = "0"; }, 4200);
    setTimeout(() => t.remove(), 4600);
  };

  /* -------------------------------------------------------------- modal */
  MF.modal = function (title, content) {
    const close = () => { wrap.remove(); document.removeEventListener("keydown", onKey, true); };
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    const box = MF.el("div", { class: "box glass" }, [
      MF.el("div", { class: "row", style: { marginBottom: "10px" } }, [
        MF.el("h3", { class: "grow", style: { margin: 0 } }, title),
        MF.el("button", { class: "icon-btn", type: "button", "aria-label": "Close", onclick: close }, "✕"),
      ]),
      content,
    ]);
    const wrap = MF.el("div", { class: "modal", role: "dialog", "aria-modal": "true" }, box);
    wrap.addEventListener("click", (e) => { if (e.target === wrap) close(); });
    document.addEventListener("keydown", onKey, true);
    document.body.append(wrap);
    return close;
  };

  /* -------------------------------------------------------------- files */
  MF.download = function (blob, name) {
    const url = URL.createObjectURL(blob);
    const a = MF.el("a", { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  /** Open the browser's file picker. Resolves with a list of File objects. */
  MF.pickFiles = function ({ accept, multiple = true, directory = false } = {}) {
    return new Promise((resolve) => {
      const input = MF.el("input", { type: "file", accept: accept || null, multiple: multiple || null });
      if (directory) { input.webkitdirectory = true; input.removeAttribute("accept"); }
      input.style.display = "none";
      input.addEventListener("change", () => { resolve(Array.from(input.files || [])); input.remove(); });
      input.addEventListener("cancel", () => { resolve([]); input.remove(); });
      document.body.append(input);
      input.click();
    });
  };

  /** Read every file from a drop event, walking into dropped folders. */
  async function filesFromDrop(dt) {
    const entries = Array.from(dt.items || [])
      .map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null))
      .filter(Boolean);
    if (!entries.length) return Array.from(dt.files || []);
    const out = [];
    const walk = async (entry, path) => {
      if (entry.isFile) {
        const file = await new Promise((res, rej) => entry.file(res, rej)).catch(() => null);
        if (file) { try { Object.defineProperty(file, "relPath", { value: path + file.name }); } catch (e) {} out.push(file); }
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((res) => reader.readEntries(res, () => res([])));
          for (const child of batch) await walk(child, path + entry.name + "/");
        } while (batch.length);
      }
    };
    for (const e of entries) await walk(e, "");
    return out;
  }

  /** Make `zone` accept dropped files and folders: onFiles(fileList). */
  MF.dropZone = function (zone, onFiles) {
    let depth = 0;
    zone.addEventListener("dragenter", (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; zone.classList.add("over"); });
    zone.addEventListener("dragover", (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
    zone.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove("over"); });
    zone.addEventListener("drop", async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      zone.classList.remove("over");
      const files = await filesFromDrop(e.dataTransfer);
      if (files.length) onFiles(files);
    });
  };
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes("Files");

  /** Stop the browser from opening files dropped outside a drop zone. */
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener("drop", (e) => { if (hasFiles(e)) e.preventDefault(); });

  MF.isImage = (f) => /^image\/(jpeg|png|webp|gif|bmp|avif|x-ms-bmp)$/i.test(f.type) ||
    /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name);
  MF.isPdf = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

  MF.stem = (name) => name.replace(/\.[^.]+$/, "");

  /** A short "done" chime. */
  MF.beep = function () {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const now = ctx.currentTime;
      [660, 880].forEach((f, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, now + i * 0.14);
        g.gain.exponentialRampToValueAtTime(0.15, now + i * 0.14 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + 0.25);
        o.connect(g).connect(ctx.destination);
        o.start(now + i * 0.14);
        o.stop(now + i * 0.14 + 0.3);
      });
      setTimeout(() => ctx.close(), 1000);
    } catch (e) { /* no audio */ }
  };

  /** True when the keyboard focus is in a text field (so shortcuts should not fire). */
  MF.typing = () => {
    const a = document.activeElement;
    return a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable) && a.type !== "checkbox";
  };

  /* -------------------------------------------------------------- theme & motion */
  function savedThemeChoice() {
    try {
      const t = localStorage.getItem("mf-theme");
      return t === "dark" || t === "light" ? t : "auto";
    } catch (e) { return "auto"; }
  }
  function effectiveTheme() {
    const choice = savedThemeChoice();
    if (choice === "dark" || choice === "light") return choice;
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  function applyThemeChoice(choice) {
    if (choice === "dark" || choice === "light") {
      document.documentElement.dataset.theme = choice;
      try { localStorage.setItem("mf-theme", choice); } catch (e) {}
    } else {
      delete document.documentElement.dataset.theme;
      try { localStorage.removeItem("mf-theme"); } catch (e) {}
    }
    paintThemeUI();
  }
  function paintThemeUI() {
    const choice = savedThemeChoice();
    const dark = effectiveTheme() === "dark";
    $('meta[name="theme-color"]').setAttribute("content", dark ? "#070818" : "#ECEEFA");
    for (const c of $$("#st-themes [data-theme-choice]")) {
      c.classList.toggle("on", c.dataset.themeChoice === choice);
    }
    const note = $("#st-theme-note");
    if (note) {
      note.textContent = choice === "auto"
        ? `Following system theme (currently ${dark ? "Dark" : "Light"}).`
        : `${choice === "dark" ? "Dark" : "Light"} mode active.`;
    }
  }
  for (const c of $$("#st-themes [data-theme-choice]")) {
    c.addEventListener("click", () => {
      applyThemeChoice(c.dataset.themeChoice);
      MF.toast(`Theme set to ${c.textContent}.`, "ok");
    });
  }
  paintThemeUI();

  function initMotionPref() {
    const toggle = $("#st-anim-toggle");
    if (!toggle) return;
    let enabled = true;
    try { enabled = localStorage.getItem("mf-motion") !== "false"; } catch (e) {}
    toggle.checked = enabled;
    toggle.addEventListener("change", () => {
      const on = toggle.checked;
      if (on) delete document.documentElement.dataset.motion;
      else document.documentElement.dataset.motion = "off";
      try { localStorage.setItem("mf-motion", on ? "true" : "false"); } catch (e) {}
      window.dispatchEvent(new Event("mf-motion-change"));
      MF.toast(on ? "Smooth animations enabled." : "Animations turned off.", "info");
    });
  }

  /* -------------------------------------------------------------- tool order customizer */
  const TOOL_META = {
    compressor: { name: "Image Compressor", desc: "Shrink images to a target KB size", icon: "#i-image", color: "var(--c-compressor)" },
    pdf: { name: "PDF Tools", desc: "Merge, rotate, reorder, delete and split PDFs", icon: "#i-pdf", color: "var(--c-pdf)" },
    "pdf-to-image": { name: "PDF to Image", desc: "Convert PDF pages to JPG or PNG", icon: "#i-pdf2img", color: "var(--c-pdf2img)" },
    "extract-images": { name: "Extract Images", desc: "Pull embedded photos & graphics out of PDFs", icon: "#i-extract", color: "var(--c-extract)" },
    "img-to-pdf": { name: "Images to PDF", desc: "Combine JPG, PNG & WEBP images into one PDF", icon: "#i-img2pdf", color: "var(--c-img2pdf)" },
    "compress-pdf": { name: "Compress PDF", desc: "Reduce PDF file size locally", icon: "#i-compress-pdf", color: "var(--c-pdfcompress)" },
    "sign-pdf": { name: "Sign & Stamp PDF", desc: "Draw, type, or upload signatures & stamps", icon: "#i-sign", color: "var(--c-signpdf)" },
    "image-converter": { name: "Image Converter", desc: "Convert between JPG, PNG, WEBP, BMP & ICO", icon: "#i-convert", color: "var(--c-imgconvert)" },
    watermark: { name: "Watermark Studio", desc: "Text/logo watermarks, scan filters & corners", icon: "#i-studio", color: "var(--c-studio)" },
    crop: { name: "Image Crop", desc: "Crop images one by one with preset ratios", icon: "#i-crop", color: "var(--c-cropper)" },
  };
  const DEFAULT_ORDER = Object.keys(TOOL_META);
  let toolOrder = normalizeOrder(MF.store.get("tool-order", DEFAULT_ORDER));

  function normalizeOrder(list) {
    const valid = new Set(DEFAULT_ORDER);
    const out = [];
    for (const id of Array.isArray(list) ? list : []) {
      if (valid.has(id) && !out.includes(id)) out.push(id);
    }
    for (const id of DEFAULT_ORDER) {
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }

  function shortcutLabel(idx) {
    return idx < 8 ? String(idx + 2) : (idx === 8 ? "0" : "");
  }

  function applyToolOrder() {
    const nav = $(".sidebar .nav");
    const tilesHost = $(".tiles");
    const tabbar = $(".tabbar");

    if (nav) {
      const homeLink = nav.querySelector('a[data-page="home"]');
      const byPage = new Map();
      for (const a of nav.querySelectorAll('a[data-page]')) {
        if (a.dataset.page !== "home") byPage.set(a.dataset.page, a);
      }
      const frag = document.createDocumentFragment();
      if (homeLink) frag.appendChild(homeLink);
      toolOrder.forEach((id, idx) => {
        const a = byPage.get(id);
        if (!a) return;
        let num = a.querySelector(".num");
        const keyLabel = shortcutLabel(idx);
        if (keyLabel) {
          if (!num) {
            num = MF.el("span", { class: "num" });
            a.appendChild(num);
          }
          num.textContent = keyLabel;
        } else if (num) {
          num.remove();
        }
        frag.appendChild(a);
      });
      nav.replaceChildren(frag);
    }

    if (tilesHost) {
      const byHref = new Map();
      for (const tile of tilesHost.querySelectorAll(".tile")) {
        const id = (tile.getAttribute("href") || "").replace(/^#\/?/, "");
        if (id) byHref.set(id, tile);
      }
      const frag = document.createDocumentFragment();
      toolOrder.forEach((id, idx) => {
        const tile = byHref.get(id);
        if (!tile) return;
        tile.style.setProperty("--i", String(idx));
        frag.appendChild(tile);
      });
      tilesHost.replaceChildren(frag);
    }

    if (tabbar) {
      const homeTab = tabbar.querySelector('a[data-page="home"]');
      const byPage = new Map();
      for (const a of tabbar.querySelectorAll('a[data-page]')) {
        if (a.dataset.page !== "home") byPage.set(a.dataset.page, a);
      }
      const frag = document.createDocumentFragment();
      if (homeTab) frag.appendChild(homeTab);
      for (const id of toolOrder) {
        const a = byPage.get(id);
        if (a) frag.appendChild(a);
      }
      tabbar.replaceChildren(frag);
    }

    renderSettingsOrderList();
  }

  function moveTool(id, delta) {
    const i = toolOrder.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= toolOrder.length) return;
    [toolOrder[i], toolOrder[j]] = [toolOrder[j], toolOrder[i]];
    MF.store.set("tool-order", toolOrder);
    applyToolOrder();
  }

  function reorderToolDrop(dragId, targetId) {
    if (!dragId || !targetId || dragId === targetId) return;
    const from = toolOrder.indexOf(dragId);
    const to = toolOrder.indexOf(targetId);
    if (from < 0 || to < 0) return;
    toolOrder.splice(from, 1);
    const insertAt = toolOrder.indexOf(targetId);
    toolOrder.splice(from < to ? insertAt + 1 : insertAt, 0, dragId);
    MF.store.set("tool-order", toolOrder);
    applyToolOrder();
  }

  let dragRowId = null;
  function renderSettingsOrderList() {
    const host = $("#st-order-list");
    if (!host) return;
    const rows = toolOrder.map((id, idx) => {
      const meta = TOOL_META[id];
      const sc = shortcutLabel(idx);
      const posText = sc ? `#${idx + 2} · Alt+${sc}` : `#${idx + 2}`;

      const icoSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icoSvg.setAttribute("width", "18");
      icoSvg.setAttribute("height", "18");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", meta.icon);
      icoSvg.appendChild(use);

      const row = MF.el("div", { class: "st-row", draggable: "true", style: { "--tool": meta.color } }, [
        MF.el("span", { class: "st-grip", "aria-hidden": "true" }, "⋮⋮"),
        MF.el("div", { class: "st-ico" }, icoSvg),
        MF.el("div", { class: "st-meta" }, [
          MF.el("b", {}, meta.name),
          MF.el("span", {}, meta.desc),
        ]),
        MF.el("span", { class: "pill" }, posText),
        MF.el("div", { class: "st-btns" }, [
          MF.el("button", {
            class: "btn small",
            type: "button",
            title: `Move ${meta.name} up`,
            "aria-label": `Move ${id} up`,
            disabled: idx === 0,
            onclick: () => moveTool(id, -1),
          }, "↑"),
          MF.el("button", {
            class: "btn small",
            type: "button",
            title: `Move ${meta.name} down`,
            "aria-label": `Move ${id} down`,
            disabled: idx === toolOrder.length - 1,
            onclick: () => moveTool(id, 1),
          }, "↓"),
        ]),
      ]);

      row.addEventListener("dragstart", (e) => {
        dragRowId = id;
        row.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", id);
      });
      row.addEventListener("dragend", () => {
        dragRowId = null;
        for (const r of host.querySelectorAll(".st-row")) r.classList.remove("dragging", "drop-over");
      });
      row.addEventListener("dragover", (e) => {
        if (!dragRowId || dragRowId === id) return;
        e.preventDefault();
        for (const r of host.querySelectorAll(".st-row")) r.classList.remove("drop-over");
        row.classList.add("drop-over");
      });
      row.addEventListener("drop", (e) => {
        if (!dragRowId) return;
        e.preventDefault();
        row.classList.remove("drop-over");
        reorderToolDrop(dragRowId, id);
      });
      return row;
    });
    host.replaceChildren(...rows);
  }

  function initSettingsControls() {
    initMotionPref();
    const btnReset = $("#st-reset-order");
    if (btnReset) {
      btnReset.addEventListener("click", () => {
        toolOrder = DEFAULT_ORDER.slice();
        MF.store.set("tool-order", toolOrder);
        applyToolOrder();
        MF.toast("Tool order reset to default.", "info");
      });
    }
    applyToolOrder();
  }

  /* -------------------------------------------------------------- router */
  const tools = {};
  MF.tool = function (id, def) { tools[id] = def; };
  let current = null;

  function show(id) {
    if (!$$(".page").find((p) => p.dataset.page === id)) id = "home";
    if (id === current) return;
    if (current === "home" && id !== "home") {
      const hs = $("#home-search");
      if (hs && hs.value) {
        hs.value = "";
        hs.dispatchEvent(new Event("input"));
      }
    }
    if (current && tools[current]?.onHide) tools[current].onHide();
    current = id;
    for (const p of $$(".page")) p.classList.toggle("active", p.dataset.page === id);
    for (const a of $$("[data-page]")) if (a.tagName === "A") a.classList.toggle("active", a.dataset.page === id);
    const activeTab = $(".tabbar a.active");
    if (activeTab && typeof activeTab.scrollIntoView === "function") {
      activeTab.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
    }
    const t = tools[id];
    if (t && !t._mounted) { t._mounted = true; t.mount && t.mount(); }
    if (t?.onShow) t.onShow();
    if ($("#main")) $("#main").scrollTop = 0;
    window.scrollTo(0, 0);
    const names = {
      home: "MAKFAST: File Workspace",
      compressor: "Image Compressor · MAKFAST",
      pdf: "PDF Tools · MAKFAST",
      "pdf-to-image": "PDF to Image · MAKFAST",
      "extract-images": "Extract PDF Images · MAKFAST",
      "img-to-pdf": "Images to PDF · MAKFAST",
      "compress-pdf": "Compress PDF · MAKFAST",
      "sign-pdf": "Sign & Stamp PDF · MAKFAST",
      "image-converter": "Image Converter · MAKFAST",
      watermark: "Watermark & Filters Studio · MAKFAST",
      crop: "Image Crop · MAKFAST",
      settings: "Settings · MAKFAST",
    };
    document.title = names[id] || names.home;
  }
  const route = () => show((location.hash.replace(/^#\/?/, "") || "home").split("?")[0]);
  window.addEventListener("hashchange", route);

  document.addEventListener("keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[0-9]$/.test(e.code)) {
      e.preventDefault();
      const d = Number(e.code.slice(5));
      if (d === 1) { location.hash = "#/home"; return; }
      const idx = d === 0 ? 8 : d - 2;
      const target = toolOrder[idx];
      if (target) location.hash = "#/" + target;
      return;
    }
    const t = tools[current];
    if (t?.onKey && !document.querySelector(".modal")) t.onKey(e);
  });

  /* -------------------------------------------------------------- offline */
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").catch((err) => console.warn("SW registration failed:", err));
    });
  }

  // tools register in their own files; route once everything has loaded
  window.addEventListener("DOMContentLoaded", () => {
    initSettingsControls();
    route();
  });
})();
