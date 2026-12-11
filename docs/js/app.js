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
      e.stopPropagation();
      depth = 0;
      zone.classList.remove("over");
      hideGlobalDropOverlay();
      const files = await filesFromDrop(e.dataTransfer);
      if (files.length) onFiles(files);
    });
  };
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes("Files");

  /* -------------------------------------------------------------- global drop + clipboard paste */
  let globalDragDepth = 0;
  function showGlobalDropOverlay() {
    const ov = $("#global-drop-overlay");
    if (!ov) return;
    const rec = receivers[current];
    const meta = TOOL_META[current];
    const label = rec && meta ? `Drop anywhere to load into ${meta.name}` : "Drop anywhere to open in a MAKFAST tool";
    const sub = $("#global-drop-label");
    if (sub) sub.textContent = label;
    ov.hidden = false;
  }
  function hideGlobalDropOverlay() {
    globalDragDepth = 0;
    const ov = $("#global-drop-overlay");
    if (ov) ov.hidden = true;
  }

  window.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    globalDragDepth++;
    showGlobalDropOverlay();
  });
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener("dragleave", (e) => {
    if (!hasFiles(e) && !globalDragDepth) return;
    globalDragDepth = Math.max(0, globalDragDepth - 1);
    if (!globalDragDepth) hideGlobalDropOverlay();
  });
  window.addEventListener("drop", async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    hideGlobalDropOverlay();
    const files = await filesFromDrop(e.dataTransfer);
    if (files.length) routeIncomingFiles(files, "Dropped");
  });

  document.addEventListener("paste", (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const files = Array.from(dt.files || []).filter((f) => MF.isImage(f) || MF.isPdf(f));
    if (!files.length) return;
    e.preventDefault();
    // Normalize pasted image filenames like "image.png" to unique timestamps
    const named = files.map((f, idx) => {
      if (f.name && f.name !== "image.png") return f;
      const ext = (f.type && f.type.split("/")[1]) || "png";
      return new File([f], `pasted_${Date.now()}_${idx + 1}.${ext.replace("jpeg", "jpg")}`, { type: f.type || "image/png" });
    });
    routeIncomingFiles(named, "Pasted");
  });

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
    compressor: { name: "Image Compressor", desc: "Shrink images to a target KB size", icon: "#i-image", color: "var(--c-compressor)", kind: "image" },
    "image-resizer": { name: "Image Resizer", desc: "Passport, exam forms, social & custom pixel sizes", icon: "#i-resize", color: "var(--c-resizer)", kind: "image" },
    pdf: { name: "PDF Tools", desc: "Merge, rotate, reorder, delete and split PDFs", icon: "#i-pdf", color: "var(--c-pdf)", kind: "pdf" },
    "pdf-to-image": { name: "PDF to Image", desc: "Convert PDF pages to JPG or PNG", icon: "#i-pdf2img", color: "var(--c-pdf2img)", kind: "pdf" },
    "extract-images": { name: "Extract Images", desc: "Pull embedded photos & graphics out of PDFs", icon: "#i-extract", color: "var(--c-extract)", kind: "pdf" },
    "img-to-pdf": { name: "Images to PDF", desc: "Combine JPG, PNG & WEBP images into one PDF", icon: "#i-img2pdf", color: "var(--c-img2pdf)", kind: "image" },
    "compress-pdf": { name: "Compress PDF", desc: "Reduce PDF file size locally", icon: "#i-compress-pdf", color: "var(--c-pdfcompress)", kind: "pdf" },
    "sign-pdf": { name: "Sign & Stamp PDF", desc: "Draw, type, or upload signatures & stamps", icon: "#i-sign", color: "var(--c-signpdf)", kind: "pdf" },
    "pdf-watermark": { name: "PDF Page # & Stamp", desc: "Add Page Numbers & diagonal text watermarks to PDFs", icon: "#i-stamp-pdf", color: "var(--c-pdfstamp)", kind: "pdf" },
    "image-converter": { name: "Image Converter", desc: "Convert between JPG, PNG, WEBP, BMP & ICO", icon: "#i-convert", color: "var(--c-imgconvert)", kind: "image" },
    watermark: { name: "Watermark Studio", desc: "Text/logo watermarks, scan filters & corners", icon: "#i-studio", color: "var(--c-studio)", kind: "image" },
    crop: { name: "Image Crop", desc: "Crop images one by one with preset ratios", icon: "#i-crop", color: "var(--c-cropper)", kind: "image" },
  };

  /* -------------------------------------------------------------- stats, handoff & split compare */
  function renderLocalStats() {
    const elText = $("#home-stats-text");
    if (!elText) return;
    const s = MF.stats.get();
    if (!s.files) {
      elText.textContent = "Ready · 100% local on-device processing (0 uploads)";
      return;
    }
    const saved = s.savedBytes > 0 ? ` · ${MF.formatSize(s.savedBytes)} saved` : "";
    elText.textContent = `${s.files} file${s.files === 1 ? "" : "s"} processed locally${saved}`;
  }

  MF.stats = {
    get() {
      const s = MF.store.get("stats", { files: 0, savedBytes: 0 });
      return { files: Number(s.files) || 0, savedBytes: Math.max(0, Number(s.savedBytes) || 0) };
    },
    record(files = 0, savedBytes = 0) {
      const cur = this.get();
      MF.store.set("stats", {
        files: cur.files + Math.max(0, Number(files) || 0),
        savedBytes: cur.savedBytes + Math.max(0, Number(savedBytes) || 0),
      });
      renderLocalStats();
    },
    reset() {
      MF.store.set("stats", { files: 0, savedBytes: 0 });
      renderLocalStats();
    },
  };

  const receivers = {};
  MF.registerReceiver = function (toolId, acceptKind, fn) {
    receivers[toolId] = { accept: acceptKind, receive: fn };
  };

  function toFileList(items) {
    return (items || []).map((it, idx) => {
      if (it instanceof File) return it;
      const blob = it && (it.blob || it.outBlob || it.out || it.result);
      const name = (it && (it.name || it.filename || it.outName)) || `makfast_${idx + 1}`;
      const type = (blob && blob.type) || "application/octet-stream";
      return new File([blob], name, { type });
    });
  }

  MF.sendTo = function (targetId, items, verb = "Loaded") {
    const files = toFileList(items);
    if (!files.length) { MF.toast("No output files to send.", "info"); return; }
    location.hash = "#/" + targetId;
    setTimeout(() => {
      const rec = receivers[targetId];
      if (!rec) return;
      rec.receive(files);
      const name = TOOL_META[targetId]?.name || targetId;
      MF.toast(`${verb} ${files.length} file${files.length === 1 ? "" : "s"} into ${name}.`, "ok");
    }, 50);
  };

  MF.pickSendTarget = function (kind, items, verb = "Sent") {
    const files = toFileList(items);
    if (!files.length) { MF.toast("No ready files yet — process or convert first.", "info"); return; }
    const targets = toolOrder.filter((id) => id !== current && TOOL_META[id]?.kind === kind && receivers[id]);
    let close = null;
    const grid = MF.el("div", { class: "send-grid" }, targets.map((id) => {
      const meta = TOOL_META[id];
      const ico = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      ico.setAttribute("width", "18");
      ico.setAttribute("height", "18");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", meta.icon);
      ico.appendChild(use);
      return MF.el("button", {
        class: "send-card",
        type: "button",
        style: { "--tool": meta.color },
        onclick: () => { if (close) close(); MF.sendTo(id, files, verb); },
      }, [
        MF.el("div", { class: "st-ico" }, ico),
        MF.el("div", { class: "st-meta" }, [
          MF.el("b", {}, meta.name),
          MF.el("span", {}, meta.desc),
        ]),
      ]);
    }));
    const wrap = MF.el("div", {}, [
      MF.el("p", { class: "hint", style: { margin: "0 0 12px" } },
        `Send ${files.length} ${kind === "pdf" ? "PDF" : "image"} file${files.length === 1 ? "" : "s"} directly to another tool (no download needed):`),
      grid,
    ]);
    close = MF.modal(`Send to Tool (${files.length})`, wrap);
  };

  function routeIncomingFiles(files, verb) {
    const imgs = files.filter(MF.isImage);
    const pdfs = files.filter(MF.isPdf);
    const rec = receivers[current];
    if (rec) {
      if (rec.accept === "image" && imgs.length) {
        rec.receive(imgs);
        MF.toast(`${verb} ${imgs.length} image${imgs.length === 1 ? "" : "s"} into ${TOOL_META[current]?.name || current}.`, "ok");
        return;
      }
      if (rec.accept === "pdf" && pdfs.length) {
        rec.receive(pdfs);
        MF.toast(`${verb} ${pdfs.length} PDF${pdfs.length === 1 ? "" : "s"} into ${TOOL_META[current]?.name || current}.`, "ok");
        return;
      }
    }
    if (imgs.length) MF.pickSendTarget("image", imgs, verb);
    else if (pdfs.length) MF.pickSendTarget("pdf", pdfs, verb);
    else MF.toast("Unsupported file type.", "err");
  }

  /** Interactive draggable Before / After split curtain slider. */
  MF.compareSlider = function (beforeUrl, afterUrl, beforeLabel = "Before", afterLabel = "After") {
    const afterImg = MF.el("img", { src: afterUrl, alt: afterLabel, draggable: "false" });
    const beforeImg = MF.el("img", { src: beforeUrl, alt: beforeLabel, draggable: "false" });
    const beforeLayer = MF.el("div", { class: "cmp-before" }, [
      beforeImg,
      MF.el("span", { class: "cmp-tag cmp-tag-l" }, beforeLabel),
    ]);
    const handle = MF.el("div", { class: "cmp-handle", "aria-hidden": "true" }, "↔");
    const line = MF.el("div", { class: "cmp-line" }, handle);
    const wrap = MF.el("div", { class: "cmp-slider", style: { "--pos": "50%" } }, [
      afterImg,
      MF.el("span", { class: "cmp-tag cmp-tag-r" }, afterLabel),
      beforeLayer,
      line,
    ]);

    let dragging = false;
    const setFromClientX = (clientX) => {
      const r = wrap.getBoundingClientRect();
      if (!r.width) return;
      const pct = Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100));
      wrap.style.setProperty("--pos", pct.toFixed(2) + "%");
    };
    wrap.addEventListener("pointerdown", (e) => {
      dragging = true;
      wrap.setPointerCapture(e.pointerId);
      setFromClientX(e.clientX);
    });
    wrap.addEventListener("pointermove", (e) => { if (dragging) setFromClientX(e.clientX); });
    const end = () => { dragging = false; };
    wrap.addEventListener("pointerup", end);
    wrap.addEventListener("pointercancel", end);
    return wrap;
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
      "image-resizer": "Image Resizer & Forms · MAKFAST",
      pdf: "PDF Tools · MAKFAST",
      "pdf-to-image": "PDF to Image · MAKFAST",
      "extract-images": "Extract PDF Images · MAKFAST",
      "img-to-pdf": "Images to PDF · MAKFAST",
      "compress-pdf": "Compress PDF · MAKFAST",
      "sign-pdf": "Sign & Stamp PDF · MAKFAST",
      "pdf-watermark": "PDF Page # & Stamp · MAKFAST",
      "image-converter": "Image Converter · MAKFAST",
      watermark: "Watermark & Filters Studio · MAKFAST",
      crop: "Image Crop · MAKFAST",
      settings: "Settings · MAKFAST",
    };
    document.title = names[id] || names.home;
  }
  const route = () => show((location.hash.replace(/^#\/?/, "") || "home").split("?")[0]);
  window.addEventListener("hashchange", route);

  /* -------------------------------------------------------------- Command Palette (Ctrl+K) + PWA Install */
  let deferredInstall = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstall = e;
    for (const btn of $$("#install-btn, #st-install-btn")) btn.hidden = false;
  });
  window.addEventListener("appinstalled", () => {
    deferredInstall = null;
    for (const btn of $$("#install-btn, #st-install-btn")) btn.hidden = true;
    MF.toast("MAKFAST installed on your device!", "ok");
  });

  async function triggerInstall() {
    if (!deferredInstall) {
      MF.toast("Use your browser menu → Install App / Add to Home Screen.", "info");
      return;
    }
    deferredInstall.prompt();
    const res = await deferredInstall.userChoice.catch(() => null);
    if (res && res.outcome === "accepted") deferredInstall = null;
  }

  MF.openCommandPalette = function () {
    if ($("#cmd-palette-modal")) return;
    let close = null;
    const input = MF.el("input", { class: "field", id: "cmd-search", type: "search", placeholder: "Jump to any tool, theme, or action…", autofocus: true });
    const list = MF.el("div", { class: "cmd-list", id: "cmd-list" });
    let activeIdx = 0;

    const actions = [
      { id: "home", label: "Home Workspace", sub: "Dashboard & overview", badge: "Alt+1", color: "var(--c-home)", run: () => { location.hash = "#/home"; } },
      ...toolOrder.map((id, idx) => ({
        id,
        label: TOOL_META[id].name,
        sub: TOOL_META[id].desc,
        badge: shortcutLabel(idx) ? `Alt+${shortcutLabel(idx)}` : "",
        color: TOOL_META[id].color,
        run: () => { location.hash = "#/" + id; },
      })),
      { id: "settings", label: "Settings & Custom Order", sub: "Theme, motion, menu ordering", badge: "", color: "var(--accent)", run: () => { location.hash = "#/settings"; } },
      { id: "theme-dark", label: "Switch to Dark Mode", sub: "Theme preference", badge: "", color: "var(--cyan)", run: () => { applyThemeChoice("dark"); MF.toast("Theme set to Dark Mode.", "ok"); } },
      { id: "theme-light", label: "Switch to Light Mode", sub: "Theme preference", badge: "", color: "var(--warning)", run: () => { applyThemeChoice("light"); MF.toast("Theme set to Light Mode.", "ok"); } },
      ...(deferredInstall ? [{ id: "install", label: "Install MAKFAST App", sub: "Save as desktop / offline app", badge: "PWA", color: "var(--success)", run: triggerInstall }] : []),
    ];

    let visible = actions;
    const paint = () => {
      const q = (input.value || "").trim().toLowerCase();
      visible = q ? actions.filter((a) => (a.label + " " + a.sub + " " + a.id).toLowerCase().includes(q)) : actions;
      if (activeIdx >= visible.length) activeIdx = Math.max(0, visible.length - 1);
      if (!visible.length) {
        list.replaceChildren(MF.el("div", { class: "hint", style: { padding: "14px", textAlign: "center" } }, "No matching tools or commands."));
        return;
      }
      list.replaceChildren(...visible.map((a, i) => MF.el("button", {
        class: "cmd-item" + (i === activeIdx ? " active" : ""),
        type: "button",
        style: { "--tool": a.color },
        onclick: () => { if (close) close(); a.run(); },
      }, [
        MF.el("span", { class: "cmd-dot" }),
        MF.el("span", { class: "cmd-main" }, [MF.el("b", {}, a.label), MF.el("small", {}, a.sub)]),
        a.badge ? MF.el("span", { class: "pill" }, a.badge) : null,
      ])));
    };

    input.addEventListener("input", () => { activeIdx = 0; paint(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); activeIdx = (activeIdx + 1) % Math.max(1, visible.length); paint(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); activeIdx = (activeIdx - 1 + Math.max(1, visible.length)) % Math.max(1, visible.length); paint(); }
      else if (e.key === "Enter" && visible[activeIdx]) { e.preventDefault(); const fn = visible[activeIdx].run; if (close) close(); fn(); }
    });

    paint();
    const wrap = MF.el("div", { id: "cmd-palette-modal" }, [
      input,
      list,
      MF.el("div", { class: "hint", style: { marginTop: "8px", display: "flex", justifyContent: "space-between" } }, [
        MF.el("span", {}, "↑ ↓ navigate · Enter open · Esc close"),
        MF.el("span", {}, "Tip: Ctrl+V anywhere pastes files"),
      ]),
    ]);
    close = MF.modal("Quick Launch (Ctrl+K)", wrap);
    setTimeout(() => input.focus(), 20);
  };

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      MF.openCommandPalette();
      return;
    }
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
    renderLocalStats();
    for (const btn of $$("#install-btn, #st-install-btn")) btn.addEventListener("click", triggerInstall);
    if ($("#cmd-trigger")) $("#cmd-trigger").addEventListener("click", MF.openCommandPalette);
    if ($("#st-reset-stats")) {
      $("#st-reset-stats").addEventListener("click", () => {
        MF.stats.reset();
        MF.toast("Local usage stats cleared.", "info");
      });
    }
    route();
  });
})();
