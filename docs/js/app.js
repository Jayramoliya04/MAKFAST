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

  /* -------------------------------------------------------------- theme */
  function currentTheme() {
    const set = document.documentElement.dataset.theme;
    if (set) return set;
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  function paintThemeButtons() {
    const dark = currentTheme() === "dark";
    for (const b of $$(".theme-toggle")) {
      b.innerHTML = `<svg width="16" height="16"><use href="#i-${dark ? "sun" : "moon"}"/></svg>${dark ? "Light" : "Dark"} mode`;
    }
    $('meta[name="theme-color"]').setAttribute("content", dark ? "#070818" : "#ECEEFA");
  }
  for (const b of $$(".theme-toggle")) {
    b.addEventListener("click", () => {
      const next = currentTheme() === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem("mf-theme", next); } catch (e) {}
      paintThemeButtons();
    });
  }
  paintThemeButtons();

  /* -------------------------------------------------------------- router */
  const tools = {};
  MF.tool = function (id, def) { tools[id] = def; };
  let current = null;

  function show(id) {
    if (!$(`.page[data-page="${id}"]`)) id = "home";
    if (id === current) return;
    if (current && tools[current]?.onHide) tools[current].onHide();
    current = id;
    for (const p of $$(".page")) p.classList.toggle("active", p.dataset.page === id);
    for (const a of $$("[data-page]")) if (a.tagName === "A") a.classList.toggle("active", a.dataset.page === id);
    const t = tools[id];
    if (t && !t._mounted) { t._mounted = true; t.mount && t.mount(); }
    if (t?.onShow) t.onShow();
    $("#main").scrollTop = 0;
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
    };
    document.title = names[id] || names.home;
  }
  const route = () => show((location.hash.replace(/^#\/?/, "") || "home").split("?")[0]);
  window.addEventListener("hashchange", route);

  document.addEventListener("keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[0-9]$/.test(e.code)) {
      e.preventDefault();
      const map = {
        "1": "home", "2": "compressor", "3": "pdf", "4": "pdf-to-image",
        "5": "extract-images", "6": "img-to-pdf", "7": "compress-pdf",
        "8": "sign-pdf", "9": "image-converter", "0": "watermark",
      };
      const target = map[e.code.slice(5)];
      if (target) location.hash = "#/" + target;
      return;
    }
    const t = tools[current];
    if (t?.onKey && !document.querySelector(".modal")) t.onKey(e);
  });

  /* -------------------------------------------------------------- offline */
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
  }

  // tools register in their own files; route once everything has loaded
  window.addEventListener("DOMContentLoaded", route);
})();
