/* AI Background Remover Studio: remove image backgrounds locally in browser
   using Transformers.js AI models (MODNet / RMBG-1.4, cached on device after first load)
   plus an instant 100% offline solid-backdrop remover, background replacer, and batch ZIP export. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const MODES = [
    { id: "ai-fast", label: "AI Fast (Portrait)", model: "Xenova/modnet" },
    { id: "ai-pro", label: "AI Pro (Objects)", model: "briaai/RMBG-1.4" },
    { id: "solid", label: "Offline Backdrop", model: null },
  ];
  const BG_SWATCHES = [
    { id: "transparent", label: "Transparent" },
    { id: "#FFFFFF", label: "Pure White" },
    { id: "#DBEAFE", label: "Light Blue" },
    { id: "#60A5FA", label: "Passport Blue" },
    { id: "#0F172A", label: "Studio Dark" },
  ];
  const OUT_FORMATS = [
    { id: "png", label: "PNG", mime: "image/png", ext: "png", alpha: true },
    { id: "webp", label: "WEBP", mime: "image/webp", ext: "webp", alpha: true },
    { id: "jpg", label: "JPG", mime: "image/jpeg", ext: "jpg", alpha: false },
  ];
  const DEFAULT_SETTINGS = {
    mode: "ai-fast",
    bg: "transparent",
    feather: 0,
    tolerance: 28,
    format: "png",
  };

  let items = []; // [{id, file, name, size, width, height, url, img, maskCanvas, outBlob, outUrl, outName, outSize, status}]
  let activeId = null;
  let nextId = 1;
  let busy = false;
  let job = null;
  let compareMode = false;
  let splitPct = 50;

  let tfPromise = null;
  const pipeCache = new Map(); // modelId -> pipeline instance

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("bg_remover", {}));
  const saveSettings = () => MF.store.set("bg_remover", settings);

  function decodeImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, url });
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Could not decode ${file.name}`)); };
      img.src = url;
    });
  }

  /* ---------------------------------------------------------------- AI & offline segmentation */
  async function loadTransformers() {
    if (!tfPromise) {
      tfPromise = import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/+esm").then((mod) => {
        if (mod.env) {
          mod.env.allowLocalModels = false;
          mod.env.useBrowserCache = true;
        }
        return mod;
      }).catch((err) => {
        tfPromise = null;
        throw err;
      });
    }
    return tfPromise;
  }

  async function getAiPipeline(modelId, onProgress) {
    if (pipeCache.has(modelId)) return pipeCache.get(modelId);
    const tf = await loadTransformers();
    const { pipeline } = tf;

    const progressMap = new Map();
    const progress_callback = (info) => {
      if (!info) return;
      if (info.file && info.total) {
        progressMap.set(info.file, { loaded: info.loaded || 0, total: info.total });
        let loaded = 0, total = 0;
        for (const v of progressMap.values()) { loaded += v.loaded; total += v.total; }
        if (total > 0 && onProgress) {
          onProgress(Math.min(99, Math.round((loaded / total) * 100)), info.status || "downloading");
        }
      } else if (info.progress != null && onProgress) {
        onProgress(Math.min(99, Math.round(info.progress)), info.status || "loading");
      }
    };

    const seg = await pipeline("background-removal", modelId, { progress_callback });
    pipeCache.set(modelId, seg);
    return seg;
  }

  async function computeAiMaskCanvas(it, modelId, onProgress) {
    const seg = await getAiPipeline(modelId, onProgress);
    setStatus(`Running AI cutout on ${it.name}…`);
    const result = await seg(it.url);
    const raw = Array.isArray(result) ? result[0] : result;
    if (!raw || !raw.data) throw new Error("AI model returned empty output.");

    const w = raw.width;
    const h = raw.height;
    const ch = raw.channels || Math.round(raw.data.length / (w * h));
    const maskC = document.createElement("canvas");
    maskC.width = it.width;
    maskC.height = it.height;

    const tmp = document.createElement("canvas");
    tmp.width = w;
    tmp.height = h;
    const tctx = tmp.getContext("2d");
    const imgData = tctx.createImageData(w, h);
    const dst = imgData.data;
    const src = raw.data;

    if (ch >= 4) {
      for (let i = 0; i < w * h; i++) {
        const a = src[i * ch + 3];
        dst[i * 4] = 255;
        dst[i * 4 + 1] = 255;
        dst[i * 4 + 2] = 255;
        dst[i * 4 + 3] = a;
      }
    } else if (ch === 1) {
      for (let i = 0; i < w * h; i++) {
        dst[i * 4] = 255;
        dst[i * 4 + 1] = 255;
        dst[i * 4 + 2] = 255;
        dst[i * 4 + 3] = src[i];
      }
    } else {
      for (let i = 0; i < w * h; i++) {
        const a = src[i * ch];
        dst[i * 4] = 255;
        dst[i * 4 + 1] = 255;
        dst[i * 4 + 2] = 255;
        dst[i * 4 + 3] = a;
      }
    }
    tctx.putImageData(imgData, 0, 0);

    const mctx = maskC.getContext("2d");
    mctx.imageSmoothingEnabled = true;
    mctx.imageSmoothingQuality = "high";
    mctx.drawImage(tmp, 0, 0, it.width, it.height);
    tmp.width = 0;
    tmp.height = 0;
    return maskC;
  }

  /** Instant offline border flood-fill backdrop removal (works great for studio/solid backgrounds). */
  function computeSolidMaskCanvas(it, tolerance) {
    const w = it.width;
    const h = it.height;
    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = w;
    srcCanvas.height = h;
    const sctx = srcCanvas.getContext("2d", { willReadFrequently: true });
    sctx.drawImage(it.img, 0, 0, w, h);
    const src = sctx.getImageData(0, 0, w, h).data;

    // Average color of the 4 image corners as background key reference
    const corners = [
      0,
      (w - 1) * 4,
      ((h - 1) * w) * 4,
      ((h - 1) * w + (w - 1)) * 4,
    ];
    let bgR = 0, bgG = 0, bgB = 0;
    for (const idx of corners) { bgR += src[idx]; bgG += src[idx + 1]; bgB += src[idx + 2]; }
    bgR /= 4; bgG /= 4; bgB /= 4;

    const total = w * h;
    const maxDist = Math.max(8, tolerance * 2.4);
    const softDist = maxDist * 1.35;
    const visited = new Uint8Array(total);
    const alpha = new Uint8Array(total);
    alpha.fill(255);

    const distAt = (px) => {
      const p = px * 4;
      const dr = src[p] - bgR;
      const dg = src[p + 1] - bgG;
      const db = src[p + 2] - bgB;
      return Math.sqrt(dr * dr + dg * dg + db * db);
    };

    // BFS starting from all perimeter pixels that look like the backdrop
    const queue = new Int32Array(total);
    let qHead = 0, qTail = 0;
    const pushIfBg = (px) => {
      if (visited[px]) return;
      const d = distAt(px);
      if (d <= maxDist) {
        visited[px] = 1;
        alpha[px] = 0;
        queue[qTail++] = px;
      } else if (d <= softDist) {
        visited[px] = 1;
        alpha[px] = Math.round(((d - maxDist) / (softDist - maxDist)) * 255);
      }
    };

    for (let x = 0; x < w; x++) {
      pushIfBg(x);
      pushIfBg((h - 1) * w + x);
    }
    for (let y = 1; y < h - 1; y++) {
      pushIfBg(y * w);
      pushIfBg(y * w + (w - 1));
    }

    while (qHead < qTail) {
      const cur = queue[qHead++];
      const x = cur % w;
      const y = (cur - x) / w;
      if (x > 0) pushIfBg(cur - 1);
      if (x < w - 1) pushIfBg(cur + 1);
      if (y > 0) pushIfBg(cur - w);
      if (y < h - 1) pushIfBg(cur + w);
    }

    const maskC = document.createElement("canvas");
    maskC.width = w;
    maskC.height = h;
    const mctx = maskC.getContext("2d");
    const mImg = mctx.createImageData(w, h);
    const md = mImg.data;
    for (let i = 0; i < total; i++) {
      md[i * 4] = 255;
      md[i * 4 + 1] = 255;
      md[i * 4 + 2] = 255;
      md[i * 4 + 3] = alpha[i];
    }
    mctx.putImageData(mImg, 0, 0);
    srcCanvas.width = 0;
    srcCanvas.height = 0;
    return maskC;
  }

  /* ---------------------------------------------------------------- instant composite & export */
  function compositeToCanvas(it, targetCanvas) {
    const w = it.width;
    const h = it.height;
    targetCanvas.width = w;
    targetCanvas.height = h;
    const ctx = targetCanvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);

    if (!it.maskCanvas) {
      ctx.drawImage(it.img, 0, 0, w, h);
      return;
    }

    // Build feathered cutout on offscreen canvas
    const cut = document.createElement("canvas");
    cut.width = w;
    cut.height = h;
    const cctx = cut.getContext("2d");
    const feather = Number(settings.feather) || 0;
    if (feather > 0) cctx.filter = `blur(${feather}px)`;
    cctx.drawImage(it.maskCanvas, 0, 0, w, h);
    cctx.filter = "none";
    cctx.globalCompositeOperation = "source-in";
    cctx.drawImage(it.img, 0, 0, w, h);
    cctx.globalCompositeOperation = "source-over";

    const useOpaque = settings.format === "jpg" || (settings.bg && settings.bg !== "transparent");
    if (useOpaque) {
      ctx.fillStyle = settings.bg && settings.bg !== "transparent" ? settings.bg : "#FFFFFF";
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(cut, 0, 0);
    cut.width = 0;
    cut.height = 0;
  }

  async function rebuildItemBlob(it) {
    if (!it || !it.maskCanvas) return;
    const fmt = OUT_FORMATS.find((f) => f.id === settings.format) || OUT_FORMATS[0];
    const c = document.createElement("canvas");
    compositeToCanvas(it, c);
    const blob = await new Promise((res, rej) =>
      c.toBlob((b) => (b ? res(b) : rej(new Error("Encode failed"))), fmt.mime, fmt.id === "png" ? undefined : 0.94)
    );
    c.width = 0;
    c.height = 0;
    if (it.outUrl) URL.revokeObjectURL(it.outUrl);
    it.outBlob = blob;
    it.outUrl = URL.createObjectURL(blob);
    it.outName = `${MF.stem(it.name)}_nobg.${fmt.ext}`;
    it.outSize = blob.size;
  }

  let previewTimer = 0;
  function scheduleRecompositeAll() {
    paintActivePreview();
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      for (const it of items) {
        if (it.maskCanvas) await rebuildItemBlob(it);
      }
      renderControls();
    }, 80);
  }

  /* ---------------------------------------------------------------- actions */
  async function addFiles(fileList) {
    if (busy || !fileList || !fileList.length) return;
    const valid = Array.from(fileList).filter(MF.isImage);
    if (!valid.length) { toast("Choose JPG, PNG, WEBP, BMP, or AVIF images.", "err"); return; }

    let added = 0;
    for (const file of valid) {
      try {
        const d = await decodeImage(file);
        const item = {
          id: nextId++,
          file,
          name: file.name,
          size: file.size,
          width: d.width,
          height: d.height,
          url: d.url,
          img: d.img,
          maskCanvas: null,
          outBlob: null,
          outUrl: null,
          outName: "",
          outSize: 0,
          status: "waiting",
        };
        items.push(item);
        if (!activeId) activeId = item.id;
        added++;
      } catch (err) {
        toast(err.message, "err");
      }
    }
    renderAll();
    if (added) setStatus(`Loaded ${added} image${added === 1 ? "" : "s"}. Click Remove Background to start.`);
  }

  async function processItems(targetItems) {
    if (busy || !targetItems.length) return;
    busy = true;
    if (job) job.start();
    renderControls();

    const modeObj = MODES.find((m) => m.id === settings.mode) || MODES[0];
    let doneCount = 0;

    try {
      for (let i = 0; i < targetItems.length; i++) {
        if (job && !(await job.checkpoint())) break;
        const it = targetItems[i];
        activeId = it.id;
        it.status = "working";
        renderStrip();
        paintActivePreview();
        $("#bg-bar").style.width = `${Math.max(8, Math.round(((i + 0.2) / targetItems.length) * 100))}%`;

        if (modeObj.id === "solid") {
          setStatus(`Removing solid backdrop (${i + 1}/${targetItems.length}): ${it.name}…`);
          await new Promise((r) => setTimeout(r, 10));
          if (it.maskCanvas) { it.maskCanvas.width = 0; it.maskCanvas.height = 0; }
          it.maskCanvas = computeSolidMaskCanvas(it, Number(settings.tolerance) || 28);
        } else {
          if (!pipeCache.has(modeObj.model)) {
            setStatus(`Downloading ${modeObj.label} AI model (first time only, cached locally)…`);
          } else {
            setStatus(`Running ${modeObj.label} (${i + 1}/${targetItems.length}): ${it.name}…`);
          }
          const maskC = await computeAiMaskCanvas(it, modeObj.model, (pct) => {
            $("#bg-bar").style.width = `${Math.max(5, pct)}%`;
            setStatus(`Loading AI model (${pct}%) — cached after first run…`);
          });
          if (it.maskCanvas) { it.maskCanvas.width = 0; it.maskCanvas.height = 0; }
          it.maskCanvas = maskC;
        }

        await rebuildItemBlob(it);
        it.status = "done";
        doneCount++;
        renderStrip();
        paintActivePreview();
        renderStats();
      }

      if (job && job.isStopped()) {
        setStatus(`Stopped. ${doneCount} of ${targetItems.length} processed.`);
        toast("Background removal stopped.", "info");
        return;
      }
      $("#bg-bar").style.width = "100%";
      setStatus(`Done! Removed background from ${doneCount} image${doneCount === 1 ? "" : "s"}.`);
      if (doneCount) {
        MF.stats.record(doneCount, 0);
        toast(`Background removed for ${doneCount} image${doneCount === 1 ? "" : "s"}!`, "ok");
      }
    } catch (err) {
      console.error(err);
      const netErr = err && /fetch|network|import|gateway|load file|offline/i.test(String(err.message || ""));
      const friendly = netErr
        ? "Could not reach AI model server (check internet or switch to Offline Backdrop mode)."
        : `Background removal failed: ${err.message || err}`;
      setStatus(friendly);
      toast(friendly, "err");
      for (const it of targetItems) {
        if (it.status === "working") it.status = it.maskCanvas ? "done" : "waiting";
      }
    } finally {
      if (job) job.finish();
      busy = false;
      renderAll();
    }
  }

  async function downloadZip() {
    const ready = items.filter((x) => x.outBlob);
    if (!ready.length || busy) return;
    busy = true;
    renderControls();
    try {
      const res = await MF.exportZip({
        items: ready.map((x) => ({ name: x.outName, blob: x.outBlob })),
        zipName: "makfast-bg-removed.zip",
        onStatus: setStatus,
      });
      if (res.mode !== "cancelled") {
        toast(`Saved ${res.count} cutout${res.count === 1 ? "" : "s"} in ZIP!`, "ok");
      }
    } catch (err) {
      toast(err.message || "ZIP export failed.", "err");
    } finally {
      busy = false;
      renderControls();
    }
  }

  function resetAll() {
    if (busy) return;
    for (const it of items) {
      if (it.url) URL.revokeObjectURL(it.url);
      if (it.outUrl) URL.revokeObjectURL(it.outUrl);
      if (it.maskCanvas) { it.maskCanvas.width = 0; it.maskCanvas.height = 0; }
    }
    items = [];
    activeId = null;
    nextId = 1;
    compareMode = false;
    $("#bg-bar").style.width = "0%";
    setStatus("Ready. Drop photos to remove backgrounds locally.");
    renderAll();
  }

  /* ---------------------------------------------------------------- rendering */
  function paintActivePreview() {
    const it = items.find((x) => x.id === activeId);
    const has = !!it;
    $("#bg-empty").hidden = has;
    $("#bg-preview-wrap").hidden = !has;
    const outCanvas = $("#bg-canvas");
    const origCanvas = $("#bg-orig-canvas");
    if (!it) {
      if (outCanvas) { outCanvas.width = 0; outCanvas.height = 0; }
      if (origCanvas) { origCanvas.width = 0; origCanvas.height = 0; origCanvas.hidden = true; }
      $("#bg-preview-box").classList.remove("is-cmp");
      $("#bg-cmp-line").hidden = true;
      $("#bg-cmp-btn").classList.remove("on");
      $("#bg-preview-info").textContent = "";
      return;
    }
    compositeToCanvas(it, outCanvas);

    const canCompare = compareMode && !!it.maskCanvas;
    $("#bg-preview-box").classList.toggle("is-cmp", canCompare);
    $("#bg-preview-box").style.setProperty("--pos", `${splitPct}%`);
    origCanvas.hidden = !canCompare;
    $("#bg-cmp-line").hidden = !canCompare;
    $("#bg-cmp-btn").classList.toggle("on", compareMode);

    if (canCompare) {
      origCanvas.width = it.width;
      origCanvas.height = it.height;
      origCanvas.getContext("2d").drawImage(it.img, 0, 0, it.width, it.height);
    }

    const sizeNote = it.outBlob ? ` → Cutout: ${formatSize(it.outSize)}` : "";
    $("#bg-preview-info").textContent = `${it.name} · ${it.width}×${it.height}px${sizeNote}`;
  }

  function renderStrip() {
    const host = $("#bg-strip");
    if (!items.length) { host.replaceChildren(); return; }
    host.replaceChildren(...items.map((it) => el("div", {
      class: "imgitem" + (it.id === activeId ? " cur" : ""),
      onclick: () => { activeId = it.id; renderStrip(); paintActivePreview(); renderControls(); },
    }, [
      el("img", { src: it.outUrl || it.url, alt: "" }),
      el("span", {}, it.name),
      it.status === "done" ? el("b", { class: "ok" }, "✓") : null,
    ])));
  }

  function renderStats() {
    const done = items.filter((x) => x.status === "done").length;
    const modeLabel = MODES.find((m) => m.id === settings.mode)?.label || "AI Fast";
    $("#bg-stat-total").textContent = String(items.length);
    $("#bg-stat-done").textContent = String(done);
    $("#bg-stat-mode").textContent = modeLabel.split(" (")[0];
    $("#bg-stat-bg").textContent = settings.bg === "transparent" ? "Transparent" : settings.bg;
  }

  function renderControls() {
    for (const c of document.querySelectorAll("#bg-modes .chip")) c.classList.toggle("on", c.dataset.v === settings.mode);
    for (const c of document.querySelectorAll("#bg-outfmt .chip")) c.classList.toggle("on", c.dataset.v === settings.format);
    for (const s of document.querySelectorAll("#bg-swatches .sp-swatch")) s.classList.toggle("on", s.dataset.v === settings.bg);

    $("#bg-tol-wrap").hidden = settings.mode !== "solid";
    $("#bg-feather").value = String(settings.feather);
    $("#bg-feather-val").textContent = `${settings.feather} px`;
    $("#bg-tol").value = String(settings.tolerance);
    $("#bg-tol-val").textContent = String(settings.tolerance);
    $("#bg-color-hex").textContent = settings.bg === "transparent" ? "TRANSPARENT" : settings.bg;
    if (/^#[0-9a-f]{6}$/i.test(settings.bg)) $("#bg-color-pick").value = settings.bg;

    const it = items.find((x) => x.id === activeId);
    const hasDone = items.some((x) => x.outBlob);
    $("#bg-run").disabled = busy || !items.length;
    $("#bg-run-one").disabled = busy || !it;
    $("#bg-dl-one").disabled = busy || !it || !it.outBlob;
    $("#bg-zip").disabled = busy || !hasDone;
    $("#bg-send").disabled = busy || !hasDone;
    $("#bg-clear").disabled = busy || !items.length;
    $("#bg-cmp-btn").disabled = !it || !it.maskCanvas;
  }

  function renderAll() {
    renderStats();
    renderControls();
    renderStrip();
    paintActivePreview();
  }

  const setStatus = (m) => { const n = $("#bg-status"); if (n) n.textContent = m; };

  MF.tool("bg-remover", {
    mount() {
      const browse = async () => addFiles(await MF.pickFiles({ accept: "image/*", multiple: true }));
      $("#bg-open").addEventListener("click", browse);
      $("#bg-open2").addEventListener("click", browse);
      $("#bg-clear").addEventListener("click", resetAll);
      $("#bg-run").addEventListener("click", () => processItems(items));
      job = MF.createJob({ anchor: "#bg-run", hideTarget: $("#bg-run").closest(".row"), onStatus: setStatus });
      $("#bg-run-one").addEventListener("click", () => {
        const it = items.find((x) => x.id === activeId);
        if (it) processItems([it]);
      });
      $("#bg-dl-one").addEventListener("click", () => {
        const it = items.find((x) => x.id === activeId);
        if (it && it.outBlob) MF.download(it.outBlob, it.outName);
      });
      $("#bg-zip").addEventListener("click", downloadZip);
      $("#bg-send").addEventListener("click", () => {
        const ready = items.filter((x) => x.outBlob).map((x) => ({ name: x.outName, blob: x.outBlob }));
        MF.pickSendTarget("image", ready);
      });

      const mHost = $("#bg-modes");
      for (const m of MODES) {
        mHost.append(el("button", {
          class: "chip", type: "button", "data-v": m.id,
          onclick: () => {
            settings.mode = m.id;
            saveSettings();
            renderStats();
            renderControls();
          },
        }, m.label));
      }

      const swHost = $("#bg-swatches");
      for (const sw of BG_SWATCHES) {
        swHost.append(el("button", {
          class: "sp-swatch" + (sw.id === "transparent" ? " bg-swatch-trans" : ""),
          type: "button",
          "data-v": sw.id,
          title: sw.label,
          style: sw.id === "transparent" ? {} : { background: sw.id },
          onclick: () => {
            settings.bg = sw.id;
            saveSettings();
            renderStats();
            renderControls();
            scheduleRecompositeAll();
          },
        }));
      }

      $("#bg-color-pick").addEventListener("input", (e) => {
        settings.bg = e.target.value.toUpperCase();
        saveSettings();
        renderStats();
        renderControls();
        scheduleRecompositeAll();
      });

      const fHost = $("#bg-outfmt");
      for (const f of OUT_FORMATS) {
        fHost.append(el("button", {
          class: "chip", type: "button", "data-v": f.id,
          onclick: () => {
            settings.format = f.id;
            saveSettings();
            renderControls();
            scheduleRecompositeAll();
          },
        }, f.label));
      }

      $("#bg-feather").addEventListener("input", (e) => {
        settings.feather = Number(e.target.value);
        saveSettings();
        renderControls();
        scheduleRecompositeAll();
      });

      $("#bg-tol").addEventListener("input", (e) => {
        settings.tolerance = Number(e.target.value);
        saveSettings();
        renderControls();
        const it = items.find((x) => x.id === activeId);
        if (it && it.maskCanvas && settings.mode === "solid") {
          it.maskCanvas = computeSolidMaskCanvas(it, settings.tolerance);
          scheduleRecompositeAll();
        }
      });

      $("#bg-cmp-btn").addEventListener("click", () => {
        compareMode = !compareMode;
        paintActivePreview();
      });

      // Drag handle on split preview box
      const box = $("#bg-preview-box");
      let dragging = false;
      const moveCmp = (clientX) => {
        const r = box.getBoundingClientRect();
        if (!r.width) return;
        splitPct = Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100));
        box.style.setProperty("--pos", `${splitPct.toFixed(1)}%`);
      };
      box.addEventListener("pointerdown", (e) => {
        if (!compareMode) return;
        dragging = true;
        box.setPointerCapture(e.pointerId);
        moveCmp(e.clientX);
      });
      box.addEventListener("pointermove", (e) => { if (dragging && compareMode) moveCmp(e.clientX); });
      const endDrag = () => { dragging = false; };
      box.addEventListener("pointerup", endDrag);
      box.addEventListener("pointercancel", endDrag);

      const pSlot = el("div");
      const bPanel = $('.page[data-page="bg-remover"] .tool-body > .panel.glass');
      if (bPanel) bPanel.prepend(pSlot);
      MF.renderPresetBar(pSlot, {
        scope: "bg-remover",
        getData: () => ({ mode: settings.mode, bg: settings.bg, feather: settings.feather, tolerance: settings.tolerance, format: settings.format }),
        applyData: (d) => {
          Object.assign(settings, d);
          saveSettings();
          renderStats();
          renderControls();
          scheduleRecompositeAll();
        },
      });

      MF.dropZone($("#bg-drop"), addFiles);
      renderAll();
    },
    onKey(e) {
      if (MF.typing()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); $("#bg-open").click(); }
    },
  });
  MF.registerReceiver("bg-remover", "image", addFiles);
})();
