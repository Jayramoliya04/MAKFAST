/* Image Watermark & Filters Studio: apply custom text/logo watermarks,
   scan/photo filters, brightness/contrast, and rounded corners locally. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const FILTERS = [
    { id: "none", label: "Original" },
    { id: "scan", label: "Doc Scan" },
    { id: "vivid", label: "Crisp" },
    { id: "bw", label: "Grayscale" },
    { id: "warm", label: "Warm" },
    { id: "cool", label: "Cool" },
  ];
  const WM_MODES = [
    { id: "text", label: "Text" },
    { id: "logo", label: "Logo" },
    { id: "none", label: "No Watermark" },
  ];
  const WM_POSITIONS = [
    { id: "br", label: "Bottom Right" },
    { id: "bl", label: "Bottom Left" },
    { id: "tr", label: "Top Right" },
    { id: "tl", label: "Top Left" },
    { id: "center", label: "Center" },
    { id: "tile", label: "Tiled Grid" },
  ];
  const WM_COLORS = ["#FFFFFF", "#0F172A", "#FF2E93", "#22D3EE", "#FBBF24"];

  function hslToHex(h, s, l) {
    s /= 100; l /= 100;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => {
      const k = (n + h / 30) % 12;
      const col = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
      return Math.round(255 * col).toString(16).padStart(2, "0");
    };
    return `#${f(0)}${f(8)}${f(4)}`.toUpperCase();
  }

  function buildPaletteColors() {
    // 16 columns (14 rainbow hues + brown + gray) x 9 lightness rows
    const rainbowHues = [0, 18, 36, 52, 76, 118, 152, 182, 206, 232, 260, 288, 316, 340];
    const lightSteps = [92, 82, 70, 58, 48, 39, 30, 21, 12];
    const graySteps = [100, 88, 76, 64, 52, 40, 28, 16, 0];
    const out = [];
    for (let r = 0; r < lightSteps.length; r++) {
      const l = lightSteps[r];
      for (const h of rainbowHues) {
        const sat = r === 0 ? 86 : r >= 7 ? 88 : 94;
        out.push(hslToHex(h, sat, l));
      }
      // Column 15: Brown
      out.push(hslToHex(26, r === 0 ? 48 : 54, Math.max(10, l - 2)));
      // Column 16: Grayscale (White -> Black)
      out.push(hslToHex(0, 0, graySteps[r]));
    }
    return out;
  }
  const WM_PALETTE = buildPaletteColors();

  function normHex(col) {
    return /^#[0-9a-f]{6}$/i.test(String(col || "").trim()) ? String(col).trim().toUpperCase() : "#FFFFFF";
  }
  const OUT_FORMATS = [
    { id: "png", label: "PNG", mime: "image/png", ext: "png" },
    { id: "jpg", label: "JPG", mime: "image/jpeg", ext: "jpg" },
    { id: "webp", label: "WEBP", mime: "image/webp", ext: "webp" },
  ];
  const DEFAULT_SETTINGS = {
    filter: "none",
    brightness: 100,
    contrast: 100,
    radius: 0,
    wmMode: "text",
    wmText: "© MAKFAST Studio",
    wmColor: "#ffffff",
    wmOpacity: 65,
    wmSize: 36,
    wmPos: "br",
    wmAngle: -25,
    format: "png",
  };

  let items = []; // [{id, file, name, size, width, height, url}]
  let activeId = null;
  let nextId = 1;
  let logoImg = null;
  let logoName = "";
  let outputs = []; // [{id, name, blob, url, size}]
  let busy = false;
  let job = null;
  let previewCache = null; // {id, canvas, w, h}
  let previewRaf = null;
  let compareMode = false;

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("img_studio", {}));
  const saveSettings = () => MF.store.set("img_studio", settings);

  function decodeImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, url });
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Could not load ${file.name}`)); };
      img.src = url;
    });
  }

  async function addImages(fileList) {
    if (busy || !fileList || !fileList.length) return;
    const files = Array.from(fileList).filter(MF.isImage);
    if (!files.length) {
      toast("Please choose valid image files.", "err");
      return;
    }

    let added = 0;
    for (const file of files) {
      try {
        const d = await decodeImage(file);
        const id = nextId++;
        items.push({ id, file, name: file.name, size: file.size, width: d.width, height: d.height, url: d.url });
        if (activeId == null) activeId = id;
        added++;
      } catch (err) {
        toast(err.message, "err");
      }
    }

    if (added) {
      revokeOutputs();
      renderAll();
      await paintLivePreview();
      toast(`Added ${added} image${added === 1 ? "" : "s"}.`, "ok");
    }
  }

  function revokeOutputs() {
    for (const o of outputs) if (o.url) URL.revokeObjectURL(o.url);
    outputs = [];
  }

  function resetAll() {
    if (busy) return;
    for (const it of items) if (it.url) URL.revokeObjectURL(it.url);
    items = [];
    activeId = null;
    previewCache = null;
    compareMode = false;
    revokeOutputs();
    logoImg = null;
    logoName = "";
    Object.assign(settings, DEFAULT_SETTINGS);
    saveSettings();
    $("#wm-text").value = settings.wmText;
    $("#wm-logo-name").textContent = "No logo loaded";
    $("#wm-bar").style.width = "0%";
    if ($("#wm-strip")) $("#wm-strip").replaceChildren();
    renderAll();
    paintLivePreview();
    setStatus("Ready. Open images to apply watermarks, filters & rounded corners.");
  }

  function cssFilterString() {
    const b = settings.brightness;
    const c = settings.contrast;
    switch (settings.filter) {
      case "scan": return `grayscale(100%) contrast(${Math.round(c * 1.45)}%) brightness(${Math.round(b * 1.08)}%)`;
      case "vivid": return `saturate(135%) contrast(${Math.round(c * 1.12)}%) brightness(${b}%)`;
      case "bw": return `grayscale(100%) brightness(${b}%) contrast(${c}%)`;
      case "warm": return `sepia(28%) saturate(125%) brightness(${b}%) contrast(${c}%)`;
      case "cool": return `hue-rotate(12deg) saturate(110%) brightness(${b}%) contrast(${c}%)`;
      default: return `brightness(${b}%) contrast(${c}%)`;
    }
  }

  function renderProcessedCanvas(sourceImg, width, height, targetFormat) {
    const canvas = el("canvas", { width, height });
    const ctx = canvas.getContext("2d");

    if (targetFormat === "jpg") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
    }

    // Rounded clipping mask
    const r = Math.min(Number(settings.radius) || 0, Math.min(width, height) / 2);
    if (r > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(0, 0, width, height, r);
      ctx.clip();
    }

    ctx.filter = cssFilterString();
    ctx.drawImage(sourceImg, 0, 0, width, height);
    ctx.filter = "none";

    // Draw watermark
    const alpha = Math.max(0.05, Math.min(1, Number(settings.wmOpacity) / 100));
    const pad = Math.max(16, Math.round(Math.min(width, height) * 0.035));

    if (settings.wmMode === "text" && (settings.wmText || "").trim()) {
      const text = settings.wmText.trim();
      const fontSize = Math.max(12, Math.round((Number(settings.wmSize) / 1000) * Math.max(width, height) * 1.2));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = settings.wmColor || "#ffffff";
      ctx.font = `800 ${fontSize}px "Segoe UI", Arial, sans-serif`;
      ctx.shadowColor = "rgba(0,0,0,0.45)";
      ctx.shadowBlur = Math.max(4, Math.round(fontSize * 0.16));

      if (settings.wmPos === "tile") {
        const angle = (Number(settings.wmAngle) * Math.PI) / 180;
        const stepX = Math.max(fontSize * text.length * 0.8, 180);
        const stepY = Math.max(fontSize * 3.2, 110);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (let y = -height * 0.3; y < height * 1.3; y += stepY) {
          for (let x = -width * 0.3; x < width * 1.3; x += stepX) {
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(angle);
            ctx.fillText(text, 0, 0);
            ctx.restore();
          }
        }
      } else {
        let x = width - pad, y = height - pad;
        ctx.textAlign = "right";
        ctx.textBaseline = "bottom";
        if (settings.wmPos === "bl") { x = pad; y = height - pad; ctx.textAlign = "left"; }
        else if (settings.wmPos === "tr") { x = width - pad; y = pad; ctx.textBaseline = "top"; }
        else if (settings.wmPos === "tl") { x = pad; y = pad; ctx.textAlign = "left"; ctx.textBaseline = "top"; }
        else if (settings.wmPos === "center") { x = width / 2; y = height / 2; ctx.textAlign = "center"; ctx.textBaseline = "middle"; }
        ctx.fillText(text, x, y);
      }
      ctx.restore();
    } else if (settings.wmMode === "logo" && logoImg) {
      ctx.save();
      ctx.globalAlpha = alpha;
      const logoW = Math.max(24, Math.round(width * (Number(settings.wmSize) / 220)));
      const logoH = Math.round(logoW * (logoImg.height / Math.max(1, logoImg.width)));

      if (settings.wmPos === "tile") {
        const stepX = logoW * 2.2;
        const stepY = logoH * 2.4;
        for (let y = pad; y < height; y += stepY) {
          for (let x = pad; x < width; x += stepX) {
            ctx.drawImage(logoImg, x, y, logoW, logoH);
          }
        }
      } else {
        let x = width - logoW - pad, y = height - logoH - pad;
        if (settings.wmPos === "bl") { x = pad; y = height - logoH - pad; }
        else if (settings.wmPos === "tr") { x = width - logoW - pad; y = pad; }
        else if (settings.wmPos === "tl") { x = pad; y = pad; }
        else if (settings.wmPos === "center") { x = (width - logoW) / 2; y = (height - logoH) / 2; }
        ctx.drawImage(logoImg, x, y, logoW, logoH);
      }
      ctx.restore();
    }

    if (r > 0) ctx.restore();
    return canvas;
  }

  async function paintLivePreview() {
    const previewCanvas = $("#wm-preview-canvas");
    const empty = $("#wm-empty");
    const wrap = $("#wm-preview-wrap");
    const cur = items.find((x) => x.id === activeId);
    if (!cur) {
      previewCache = null;
      if (previewCanvas) { previewCanvas.width = 0; previewCanvas.height = 0; }
      const origCanvas = $("#wm-orig-canvas");
      if (origCanvas) { origCanvas.width = 0; origCanvas.height = 0; origCanvas.hidden = true; }
      wrap.classList.remove("is-cmp");
      if ($("#wm-cmp-line")) $("#wm-cmp-line").hidden = true;
      empty.hidden = false;
      wrap.hidden = true;
      return;
    }
    empty.hidden = true;
    wrap.hidden = false;

    if (!previewCache || previewCache.id !== cur.id) {
      const d = await decodeImage(cur.file);
      try {
        const maxDim = 820;
        const ratio = Math.min(1, maxDim / Math.max(d.width, d.height));
        const pw = Math.max(1, Math.round(d.width * ratio));
        const ph = Math.max(1, Math.round(d.height * ratio));
        const cached = el("canvas", { width: pw, height: ph });
        cached.getContext("2d").drawImage(d.img, 0, 0, pw, ph);
        previewCache = { id: cur.id, canvas: cached, w: pw, h: ph };
      } finally {
        URL.revokeObjectURL(d.url);
      }
    }

    const rendered = renderProcessedCanvas(previewCache.canvas, previewCache.w, previewCache.h, settings.format);
    previewCanvas.width = rendered.width;
    previewCanvas.height = rendered.height;
    previewCanvas.getContext("2d").drawImage(rendered, 0, 0);
    rendered.width = 0; rendered.height = 0;

    const origCanvas = $("#wm-orig-canvas");
    if (origCanvas) {
      origCanvas.width = previewCache.w;
      origCanvas.height = previewCache.h;
      origCanvas.getContext("2d").drawImage(previewCache.canvas, 0, 0);
    }
    wrap.classList.toggle("is-cmp", compareMode);
    if ($("#wm-cmp-line")) $("#wm-cmp-line").hidden = !compareMode;
    if (origCanvas) origCanvas.hidden = !compareMode;
  }

  function schedulePreview() {
    if (previewRaf !== null) return;
    previewRaf = requestAnimationFrame(() => {
      previewRaf = null;
      paintLivePreview();
    });
  }

  function canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Encoding failed."))), mime, quality);
    });
  }

  async function processAll() {
    if (busy || !items.length) return;
    busy = true;
    if (job) job.start();
    revokeOutputs();
    renderControls();
    $("#wm-bar").style.width = "0%";

    const fmtObj = OUT_FORMATS.find((f) => f.id === settings.format) || OUT_FORMATS[0];
    const results = new Array(items.length);
    let idx = 0, completed = 0;
    const concurrency = Math.min(4, Math.max(2, navigator.hardwareConcurrency || 4), items.length);

    try {
      const work = async () => {
        while (idx < items.length) {
          if (job && !(await job.checkpoint())) break;
          const i = idx++;
          const it = items[i];
          setStatus(`Processing ${i + 1} of ${items.length}: ${it.name}…`);
          const d = await decodeImage(it.file);
          try {
            const canvas = renderProcessedCanvas(d.img, d.width, d.height, fmtObj.id);
            const blob = await canvasToBlob(canvas, fmtObj.mime, fmtObj.id === "png" ? undefined : 0.92);
            canvas.width = 0; canvas.height = 0;
            results[i] = {
              id: it.id,
              name: `${MF.stem(it.name)}_studio.${fmtObj.ext}`,
              blob,
              url: URL.createObjectURL(blob),
              size: blob.size,
            };
          } finally {
            URL.revokeObjectURL(d.url);
          }
          completed++;
          $("#wm-bar").style.width = `${Math.round((completed / items.length) * 100)}%`;
        }
      };
      await Promise.all(Array.from({ length: concurrency }, work));
      outputs = results.filter(Boolean);
      if (job && job.isStopped()) {
        setStatus(`Stopped. ${outputs.length} of ${items.length} processed.`);
        toast("Processing stopped.", "info");
        return;
      }
      MF.stats.record(outputs.length, 0);
      setStatus(`Processed ${outputs.length} image${outputs.length === 1 ? "" : "s"} (${fmtObj.label}).`);
      toast(`Processed ${outputs.length} image${outputs.length === 1 ? "" : "s"}!`, "ok");
    } catch (err) {
      console.error(err);
      toast("Processing error: " + (err.message || err), "err");
    } finally {
      if (job) job.finish();
      busy = false;
      renderAll();
    }
  }

  async function downloadZip() {
    if (!outputs.length) return;
    const btn = $("#wm-zip");
    if (btn) btn.disabled = true;
    try {
      const res = await MF.exportZip({
        items: outputs.map((o) => ({ name: o.name, blob: o.blob })),
        zipName: "makfast_studio_images.zip",
        onStatus: setStatus,
      });
      if (res.mode === "single" || res.mode === "stream") {
        toast(`Saved ZIP (${res.count} image${res.count === 1 ? "" : "s"}).`, "ok");
      } else if (res.mode === "parts") {
        toast(`Downloaded ${res.parts} ZIP parts (${res.count} images).`, "ok");
      }
    } catch (err) {
      console.error(err);
      toast("ZIP failed: " + (err.message || err), "err");
    } finally {
      renderControls();
    }
  }

  /* ---------------------------------------------------------------- UI */
  function renderAll() {
    paintStats();
    renderControls();
    renderItemList();
  }

  function paintStats() {
    $("#wm-stat-count").textContent = `${items.length}`;
    $("#wm-stat-filter").textContent = FILTERS.find((f) => f.id === settings.filter)?.label || "Original";
    $("#wm-stat-wm").textContent = settings.wmMode === "none" ? "Off" : settings.wmMode.toUpperCase();
    $("#wm-stat-done").textContent = `${outputs.length}`;
  }

  function renderControls() {
    for (const c of document.querySelectorAll("#wm-filters .chip")) c.classList.toggle("on", c.dataset.v === settings.filter);
    for (const c of document.querySelectorAll("#wm-modes .chip")) c.classList.toggle("on", c.dataset.v === settings.wmMode);
    for (const c of document.querySelectorAll("#wm-pos .chip")) c.classList.toggle("on", c.dataset.v === settings.wmPos);
    for (const c of document.querySelectorAll("#wm-outfmt .chip")) c.classList.toggle("on", c.dataset.v === settings.format);
    const curCol = normHex(settings.wmColor);
    for (const c of document.querySelectorAll("#wm-colors .sp-swatch")) c.classList.toggle("on", normHex(c.dataset.v) === curCol);
    for (const c of document.querySelectorAll("#wm-palette .wm-cell")) c.classList.toggle("on", c.dataset.v === curCol);
    if ($("#wm-color-picker")) $("#wm-color-picker").value = curCol.toLowerCase();
    if ($("#wm-color-hex")) $("#wm-color-hex").textContent = curCol;

    $("#wm-text-wrap").hidden = settings.wmMode !== "text";
    $("#wm-logo-wrap").hidden = settings.wmMode !== "logo";
    $("#wm-pos-wrap").hidden = settings.wmMode === "none";
    $("#wm-opacity-wrap").hidden = settings.wmMode === "none";
    $("#wm-size-wrap").hidden = settings.wmMode === "none";

    $("#wm-bright").value = String(settings.brightness);
    $("#wm-bright-val").textContent = `${settings.brightness}%`;
    $("#wm-contrast").value = String(settings.contrast);
    $("#wm-contrast-val").textContent = `${settings.contrast}%`;
    $("#wm-radius").value = String(settings.radius);
    $("#wm-radius-val").textContent = `${settings.radius} px`;
    $("#wm-opacity").value = String(settings.wmOpacity);
    $("#wm-opacity-val").textContent = `${settings.wmOpacity}%`;
    $("#wm-size").value = String(settings.wmSize);
    $("#wm-size-val").textContent = `${settings.wmSize}`;

    $("#wm-run").disabled = busy || !items.length;
    $("#wm-zip").disabled = busy || !outputs.length;
    if ($("#wm-send")) $("#wm-send").disabled = busy || !outputs.length;
    const curOut = outputs.find((o) => o.id === activeId);
    $("#wm-dl-one").hidden = !curOut;
    if ($("#wm-compare-toggle")) {
      $("#wm-compare-toggle").disabled = !items.length;
      $("#wm-compare-toggle").classList.toggle("on", compareMode);
    }
  }

  function renderItemList() {
    const host = $("#wm-list");
    if (!items.length) {
      host.replaceChildren(el("div", { class: "hint", style: { margin: 0 } }, "No images loaded."));
      return;
    }
    host.replaceChildren(...items.map((it) => {
      const done = outputs.find((o) => o.id === it.id);
      return el("div", {
        class: "imgitem" + (it.id === activeId ? " cur" : ""),
        onclick: () => { activeId = it.id; renderAll(); paintLivePreview(); },
      }, [
        el("img", { src: it.url, alt: it.name }),
        el("span", { title: it.name }, it.name),
        done ? el("b", { class: "ok" }, "✓") : null,
      ]);
    }));
  }

  const setStatus = (msg) => {
    const node = $("#wm-status");
    if (node) node.textContent = msg;
  };

  /* ---------------------------------------------------------------- mount */
  MF.registerReceiver("watermark", "image", addImages);
  MF.tool("watermark", {
    mount() {
      const pick = async () => addImages(await MF.pickFiles({ accept: "image/*", multiple: true }));
      $("#wm-open").addEventListener("click", pick);
      $("#wm-open2").addEventListener("click", pick);
      $("#wm-clear").addEventListener("click", resetAll);
      $("#wm-run").addEventListener("click", processAll);
      job = MF.createJob({ anchor: "#wm-run", onStatus: setStatus });
      $("#wm-zip").addEventListener("click", downloadZip);
      if ($("#wm-send")) $("#wm-send").addEventListener("click", () => {
        MF.pickSendTarget("image", outputs.map((o) => ({ blob: o.blob, name: o.name })));
      });
      if ($("#wm-compare-toggle")) {
        $("#wm-compare-toggle").addEventListener("click", () => {
          compareMode = !compareMode;
          renderControls();
          paintLivePreview();
        });
      }
      const wrap = $("#wm-preview-wrap");
      if (wrap) {
        let cmpDrag = false;
        const setPos = (cx) => {
          const r = wrap.getBoundingClientRect();
          if (!r.width) return;
          const pct = Math.max(0, Math.min(100, ((cx - r.left) / r.width) * 100));
          wrap.style.setProperty("--pos", pct.toFixed(2) + "%");
        };
        wrap.addEventListener("pointerdown", (e) => {
          if (!compareMode) return;
          cmpDrag = true;
          wrap.setPointerCapture(e.pointerId);
          setPos(e.clientX);
        });
        wrap.addEventListener("pointermove", (e) => { if (cmpDrag && compareMode) setPos(e.clientX); });
        wrap.addEventListener("pointerup", () => { cmpDrag = false; });
        wrap.addEventListener("pointercancel", () => { cmpDrag = false; });
      }
      $("#wm-dl-one").addEventListener("click", () => {
        const curOut = outputs.find((o) => o.id === activeId);
        if (curOut) MF.download(curOut.blob, curOut.name);
      });

      const fHost = $("#wm-filters");
      for (const f of FILTERS) {
        fHost.append(el("button", {
          class: "chip", type: "button", "data-v": f.id,
          onclick: () => { settings.filter = f.id; saveSettings(); paintStats(); renderControls(); paintLivePreview(); },
        }, f.label));
      }

      const mHost = $("#wm-modes");
      for (const m of WM_MODES) {
        mHost.append(el("button", {
          class: "chip", type: "button", "data-v": m.id,
          onclick: () => { settings.wmMode = m.id; saveSettings(); paintStats(); renderControls(); paintLivePreview(); },
        }, m.label));
      }

      const pHost = $("#wm-pos");
      for (const p of WM_POSITIONS) {
        pHost.append(el("button", {
          class: "chip", type: "button", "data-v": p.id,
          onclick: () => { settings.wmPos = p.id; saveSettings(); renderControls(); paintLivePreview(); },
        }, p.label));
      }

      const setWmColor = (hex) => {
        settings.wmColor = normHex(hex);
        saveSettings();
        renderControls();
        paintLivePreview();
      };

      const cHost = $("#wm-colors");
      for (const col of WM_COLORS) {
        cHost.append(el("button", {
          class: "sp-swatch", type: "button", "data-v": col, title: col, style: { background: col },
          onclick: () => setWmColor(col),
        }));
      }

      const palHost = $("#wm-palette");
      for (const hex of WM_PALETTE) {
        palHost.append(el("button", {
          class: "wm-cell", type: "button", "data-v": hex, title: hex, "aria-label": `Color ${hex}`,
          style: { background: hex },
          onclick: () => setWmColor(hex),
        }));
      }

      $("#wm-color-picker").addEventListener("input", (e) => setWmColor(e.target.value));
      $("#wm-palette-toggle").addEventListener("click", () => {
        const box = $("#wm-palette-box");
        box.hidden = !box.hidden;
        const open = !box.hidden;
        $("#wm-palette-toggle").setAttribute("aria-expanded", String(open));
        $("#wm-palette-toggle").textContent = open ? "Palette ▴" : "Palette ▾";
      });

      const oHost = $("#wm-outfmt");
      for (const o of OUT_FORMATS) {
        oHost.append(el("button", {
          class: "chip", type: "button", "data-v": o.id,
          onclick: () => { settings.format = o.id; saveSettings(); renderControls(); paintLivePreview(); },
        }, o.label));
      }

      $("#wm-text").value = settings.wmText;
      $("#wm-text").addEventListener("input", (e) => {
        settings.wmText = e.target.value;
        saveSettings();
        paintLivePreview();
      });

      $("#wm-logo-pick").addEventListener("click", async () => {
        const files = await MF.pickFiles({ accept: "image/*", multiple: false });
        if (!files[0]) return;
        const d = await decodeImage(files[0]);
        logoImg = d.img;
        logoName = files[0].name;
        $("#wm-logo-name").textContent = `Logo: ${logoName}`;
        paintLivePreview();
      });

      const bindSlider = (sel, key) => {
        $(sel).addEventListener("input", (e) => {
          settings[key] = Number(e.target.value);
          saveSettings();
          renderControls();
          schedulePreview();
        });
      };
      bindSlider("#wm-bright", "brightness");
      bindSlider("#wm-contrast", "contrast");
      bindSlider("#wm-radius", "radius");
      bindSlider("#wm-opacity", "wmOpacity");
      bindSlider("#wm-size", "wmSize");

      MF.dropZone($("#wm-drop"), addImages);
      const pSlot = el("div");
      const wPanel = $('.page[data-page="watermark"] .tool-body > .panel.glass');
      if (wPanel) wPanel.prepend(pSlot);
      MF.renderPresetBar(pSlot, {
        scope: "watermark",
        getData: () => ({
          filter: settings.filter, brightness: settings.brightness, contrast: settings.contrast, radius: settings.radius,
          wmMode: settings.wmMode, wmText: settings.wmText, wmColor: settings.wmColor, wmOpacity: settings.wmOpacity,
          wmSize: settings.wmSize, wmPos: settings.wmPos, wmAngle: settings.wmAngle, format: settings.format,
        }),
        applyData: (d) => {
          Object.assign(settings, d);
          saveSettings();
          $("#wm-text").value = settings.wmText || "";
          paintStats();
          renderControls();
          paintLivePreview();
        },
      });
      renderAll();
      setStatus("Ready. Open images to apply watermarks, filters & rounded corners.");
    },
    onKey(e) {
      if (MF.typing()) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === "o") { e.preventDefault(); $("#wm-open").click(); }
    },
  });
})();
