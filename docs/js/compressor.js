/* Image Compressor: shrinks each image until it fits a maximum size (KB).
   Lossy formats (JPG, WEBP): binary-search the quality, then make the image
   smaller if even low quality is too big. PNG is lossless, so only the size
   (dimensions) changes. Everything happens in the browser. */
(function () {
  "use strict";
  const { $, el, formatSize, formatTime, store, toast } = MF;

  const FORMATS = [
    { id: "jpg", label: "JPG", mime: "image/jpeg", ext: "jpg" },
    { id: "png", label: "PNG", mime: "image/png", ext: "png" },
    { id: "webp", label: "WEBP", mime: "image/webp", ext: "webp" },
  ];
  const PRESETS = [100, 200, 500, 1000];
  const MIN_Q = 0.3, MAX_Q = 0.95;
  const WORKER_COUNT = Math.min(8, Math.max(2, navigator.hardwareConcurrency || 4));
  const MAX_LOG_LINES = 100;

  let items = [];           // {id, file, status, out, outName, url, outUrl, note, row}
  let nextId = 1;
  let running = false, paused = false, stopped = false;
  let startedAt = 0;
  let clearToken = 0;
  let refreshRaf = 0;
  let logScrollRaf = 0;
  const settings = Object.assign({ kb: 200, format: "jpg", sound: true }, store.get("compressor", {}));
  const save = () => store.set("compressor", settings);

  /* ---------------------------------------------------------------- encode + multi-core Web Worker */
  const WORKER_SRC = `"use strict";
  const MIN_Q = 0.3, MAX_Q = 0.95;
  function draw(bitmap, scale, mime) {
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext("2d");
    if (mime === "image/jpeg") { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); }
    ctx.imageSmoothingQuality = (w > 1600 || h > 1600) ? "medium" : "high";
    ctx.drawImage(bitmap, 0, 0, w, h);
    return c;
  }
  async function bestQuality(canvas, mime, target) {
    if (mime === "image/png") {
      const b = await canvas.convertToBlob({ type: mime });
      return { blob: b, fits: b.size <= target };
    }
    const top = await canvas.convertToBlob({ type: mime, quality: MAX_Q });
    if (top.size <= target) return { blob: top, fits: true };
    const low = await canvas.convertToBlob({ type: mime, quality: MIN_Q });
    if (low.size > target) return { blob: low, fits: false };
    let lo = MIN_Q, hi = MAX_Q, loSz = low.size, hiSz = top.size, best = low;
    for (let i = 0; i < 4; i++) {
      // Secant + midpoint blend converges in ~3 steps instead of 6+
      const span = hiSz - loSz;
      const frac = span > 0 ? Math.max(0.15, Math.min(0.85, (target - loSz) / span)) : 0.5;
      const q = lo + (hi - lo) * (0.65 * frac + 0.35 * 0.5);
      const b = await canvas.convertToBlob({ type: mime, quality: q });
      if (b.size <= target) { best = b; lo = q; loSz = b.size; }
      else { hi = q; hiSz = b.size; }
      if (best.size >= target * 0.92 && best.size <= target) break;
    }
    return { blob: best, fits: true };
  }
  async function compressOne(file, target, mime) {
    if (file.size <= target && file.type === mime) return { blob: file, note: "already small" };
    const bitmap = await createImageBitmap(file);
    try {
      let scale = 1;
      // Estimate smart starting scale for oversized PNGs to avoid slow full-res re-encodes
      if (mime === "image/png" && file.size > target * 1.15) {
        scale = Math.min(1, Math.max(0.25, Math.pow((target * 0.95) / file.size, 0.58)));
      }
      for (let step = 0; step < 10; step++) {
        const canvas = draw(bitmap, scale, mime);
        const { blob, fits } = await bestQuality(canvas, mime, target);
        canvas.width = 0; canvas.height = 0;
        if (fits) return { blob, note: scale < 1 ? "resized to " + Math.round(scale * 100) + "%" : "" };
        const ratio = Math.sqrt(target / blob.size) * 0.93;
        scale *= Math.min(0.88, Math.max(0.45, ratio));
        if (bitmap.width * scale < 24 || bitmap.height * scale < 24) break;
      }
      throw new Error("cannot reach the target size");
    } finally {
      bitmap.close && bitmap.close();
    }
  }
  self.onmessage = async (e) => {
    const { id, file, target, mime } = e.data;
    try {
      const res = await compressOne(file, target, mime);
      self.postMessage({ id, ok: true, blob: res.blob, note: res.note });
    } catch (err) {
      self.postMessage({ id, ok: false, error: (err && err.message) || "failed" });
    }
  };`;

  function createWorkerPool(count) {
    if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return null;
    try {
      const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: "application/javascript" }));
      const workers = [];
      let jobSeq = 1;
      for (let i = 0; i < count; i++) {
        const w = new Worker(url);
        const pending = new Map();
        w.onmessage = (e) => {
          const cb = pending.get(e.data.id);
          if (!cb) return;
          pending.delete(e.data.id);
          if (e.data.ok) cb.resolve({ blob: e.data.blob, note: e.data.note });
          else cb.reject(new Error(e.data.error));
        };
        w.onerror = (err) => {
          for (const cb of pending.values()) cb.reject(new Error(err.message || "worker error"));
          pending.clear();
        };
        workers.push({
          run(file, target, mime) {
            return new Promise((resolve, reject) => {
              const id = jobSeq++;
              pending.set(id, { resolve, reject });
              w.postMessage({ id, file, target, mime });
            });
          },
          terminate() { w.terminate(); },
        });
      }
      return {
        workers,
        destroy() {
          for (const w of workers) w.terminate();
          URL.revokeObjectURL(url);
        },
      };
    } catch (e) {
      return null;
    }
  }

  function makeCanvas(w, h) {
    if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
    return Object.assign(document.createElement("canvas"), { width: w, height: h });
  }
  function toBlob(canvas, mime, quality) {
    if (canvas.convertToBlob) return canvas.convertToBlob({ type: mime, quality });
    return new Promise((res) => canvas.toBlob(res, mime, quality));
  }
  function draw(bitmap, scale, mime) {
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const c = makeCanvas(w, h);
    const ctx = c.getContext("2d");
    if (mime === "image/jpeg") { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); }   // JPG has no transparency
    ctx.imageSmoothingQuality = (w > 1600 || h > 1600) ? "medium" : "high";
    ctx.drawImage(bitmap, 0, 0, w, h);
    return c;
  }

  /** Best blob <= target for one canvas, or {blob: smallest, fits: false}. */
  async function bestQuality(canvas, mime, target) {
    if (mime === "image/png") {
      const b = await toBlob(canvas, mime);
      return { blob: b, fits: b.size <= target };
    }
    const top = await toBlob(canvas, mime, MAX_Q);
    if (top.size <= target) return { blob: top, fits: true };
    const low = await toBlob(canvas, mime, MIN_Q);
    if (low.size > target) return { blob: low, fits: false };
    let lo = MIN_Q, hi = MAX_Q, loSz = low.size, hiSz = top.size, best = low;
    for (let i = 0; i < 4; i++) {
      const span = hiSz - loSz;
      const frac = span > 0 ? Math.max(0.15, Math.min(0.85, (target - loSz) / span)) : 0.5;
      const q = lo + (hi - lo) * (0.65 * frac + 0.35 * 0.5);
      const b = await toBlob(canvas, mime, q);
      if (b.size <= target) { best = b; lo = q; loSz = b.size; }
      else { hi = q; hiSz = b.size; }
      if (best.size >= target * 0.92 && best.size <= target) break;
    }
    return { blob: best, fits: true };
  }

  async function compress(file, target, fmt) {
    if (file.size <= target && file.type === fmt.mime) return { blob: file, note: "already small" };
    const bitmap = await createImageBitmap(file);
    try {
      let scale = 1;
      if (fmt.mime === "image/png" && file.size > target * 1.15) {
        scale = Math.min(1, Math.max(0.25, Math.pow((target * 0.95) / file.size, 0.58)));
      }
      for (let step = 0; step < 10; step++) {
        const canvas = draw(bitmap, scale, fmt.mime);
        const { blob, fits } = await bestQuality(canvas, fmt.mime, target);
        canvas.width = 0;
        canvas.height = 0;
        if (fits) return { blob, note: scale < 1 ? `resized to ${Math.round(scale * 100)}%` : "" };
        // too big even at the lowest quality: shrink, guided by how far off we are
        const ratio = Math.sqrt(target / blob.size) * 0.93;
        scale *= Math.min(0.88, Math.max(0.45, ratio));
        if (bitmap.width * scale < 24 || bitmap.height * scale < 24) break;
      }
      throw new Error("cannot reach the target size");
    } finally {
      bitmap.close && bitmap.close();
    }
  }

  /* ---------------------------------------------------------------- queue UI */
  function addFiles(files) {
    if (!files || !files.length) return;
    const imgs = files.filter(MF.isImage);
    const skipped = files.length - imgs.length;
    if (!imgs.length) { toast("No images found. Use JPG, PNG, WEBP, GIF, BMP or AVIF files.", "err"); return; }
    const frag = document.createDocumentFragment();
    for (const file of imgs) {
      const it = { id: nextId++, file, status: "waiting" };
      it.url = URL.createObjectURL(file);
      items.push(it);
      frag.append(renderRow(it));
    }
    $("#c-queue").append(frag);
    log(`Added ${imgs.length} image${imgs.length > 1 ? "s" : ""}${skipped ? ` (${skipped} other file${skipped > 1 ? "s" : ""} ignored)` : ""}.`);
    refresh();
  }

  function renderRow(it) {
    const row = el("div", { class: "qrow", title: it.file.name });
    row.append(
      el("img", { src: it.url, alt: "", loading: "lazy" }),
      el("div", { style: { minWidth: 0 } }, [el("div", { class: "name" }, it.file.name), el("div", { class: "sizes" })]),
      el("span", { class: "pill" }),
      el("button", { class: "icon-btn", type: "button", title: "Download", "aria-label": "Download " + it.file.name, hidden: true,
        onclick: (e) => { e.stopPropagation(); MF.download(it.out, it.outName); } })
    );
    // innerHTML on an HTML element parses <svg> into a real SVG element
    row.querySelector(".icon-btn").innerHTML = '<svg width="16" height="16"><use href="#i-download"/></svg>';
    row.addEventListener("click", () => { if (it.status === "done") compare(it); });
    it.row = row;
    paintRow(it);
    return row;
  }

  function paintRow(it) {
    const r = it.row;
    if (!r) return;
    r.classList.toggle("done", it.status === "done");
    const pill = r.querySelector(".pill");
    pill.className = "pill " + it.status;
    pill.textContent = it.status === "working" ? "working…" : it.status;
    const sizes = r.querySelector(".sizes");
    sizes.innerHTML = "";
    sizes.append(formatSize(it.file.size));
    if (it.out) sizes.append(" → ", el("span", { class: "after" }, formatSize(it.out.size)), it.note ? ` · ${it.note}` : "");
    else if (it.note) sizes.append(" · " + it.note);
    r.querySelector(".icon-btn").hidden = it.status !== "done";
  }

  function compare(it) {
    if (!it.outUrl) it.outUrl = URL.createObjectURL(it.out);
    const saved = it.file.size - it.out.size;
    let mode = "slider";
    const stageHost = el("div", {});
    const btnSlider = el("button", { class: "chip on", type: "button", onclick: () => setMode("slider") }, "Split Slider");
    const btnSide = el("button", { class: "chip", type: "button", onclick: () => setMode("side") }, "Side by Side");
    const setMode = (m) => {
      mode = m;
      btnSlider.classList.toggle("on", m === "slider");
      btnSide.classList.toggle("on", m === "side");
      if (m === "slider") {
        stageHost.replaceChildren(
          MF.compareSlider(it.url, it.outUrl, `Before · ${formatSize(it.file.size)}`, `After · ${formatSize(it.out.size)}`),
          el("p", { class: "hint", style: { textAlign: "center", marginTop: "8px" } }, `Drag slider left/right · Saved ${formatSize(saved)}`)
        );
      } else {
        stageHost.replaceChildren(el("div", { class: "compare" }, [
          el("figure", {}, [el("img", { src: it.url, alt: "Before" }), el("figcaption", {}, `Before · ${formatSize(it.file.size)}`)]),
          el("figure", {}, [el("img", { src: it.outUrl, alt: "After" }), el("figcaption", {}, `After · ${formatSize(it.out.size)} · saved ${formatSize(saved)}`)]),
        ]));
      }
    };
    setMode("slider");
    let close = null;
    close = MF.modal(it.file.name, el("div", {}, [
      el("div", { class: "row", style: { marginBottom: "10px", justifyContent: "space-between" } }, [
        el("div", { class: "chips" }, [btnSlider, btnSide]),
        el("button", {
          class: "btn small", type: "button",
          onclick: () => { if (close) close(); MF.pickSendTarget("image", [{ blob: it.out, name: it.outName }]); },
        }, "Send to →"),
      ]),
      stageHost,
      el("div", { class: "row", style: { marginTop: "14px", justifyContent: "flex-end" } }, [
        el("button", { class: "btn primary", type: "button", onclick: () => MF.download(it.out, it.outName) }, "Download"),
      ]),
    ]));
  }

  function refresh() {
    const n = items.length;
    const done = items.filter((i) => i.status === "done");
    const bad = items.filter((i) => i.status === "failed" || i.status === "skipped").length;
    const saved = done.reduce((s, i) => s + (i.file.size - i.out.size), 0);
    $("#c-total").textContent = n;
    $("#c-done").textContent = done.length;
    $("#c-failed").textContent = bad;
    $("#c-saved").textContent = formatSize(Math.max(0, saved));
    $("#c-count").textContent = `${n} image${n === 1 ? "" : "s"}`;
    $("#c-empty").hidden = n > 0;
    $("#c-start").disabled = running || !items.some((i) => i.status === "waiting");
    $("#c-zip").disabled = running || !done.length;
    if ($("#c-send")) $("#c-send").disabled = running || !done.length;
    const finished = done.length + bad;
    $("#c-bar").style.width = n ? (100 * finished / n) + "%" : "0";
    if (running && finished > 0) {
      const rate = (performance.now() - startedAt) / 1000 / Math.max(1, finished - startCount);
      const left = items.filter((i) => i.status === "waiting" || i.status === "working").length;
      $("#c-eta").textContent = left ? "≈ " + formatTime(rate * left) + " left" : "";
    } else if (!running) $("#c-eta").textContent = "";
  }
  let startCount = 0;

  function scheduleRefresh() {
    if (refreshRaf) return;
    refreshRaf = requestAnimationFrame(() => {
      refreshRaf = 0;
      refresh();
    });
  }

  function log(msg, kind) {
    const box = $("#c-log");
    box.append(el("div", { class: kind || "" }, `${new Date().toLocaleTimeString()}  ${msg}`));
    while (box.childElementCount > MAX_LOG_LINES) box.firstElementChild.remove();
    if (!logScrollRaf) {
      logScrollRaf = requestAnimationFrame(() => {
        logScrollRaf = 0;
        box.scrollTop = box.scrollHeight;
      });
    }
  }
  const status = (msg) => { $("#c-status").textContent = msg; };

  /* ---------------------------------------------------------------- run */
  async function start() {
    const kb = Number($("#c-kb").value);
    if (!(kb >= 5)) { toast("Enter a maximum size of at least 5 KB.", "err"); $("#c-kb").focus(); return; }
    settings.kb = kb; save();
    const target = kb * 1024;
    const fmt = FORMATS.find((f) => f.id === settings.format) || FORMATS[0];
    const runToken = clearToken;
    running = true; paused = false; stopped = false;
    startedAt = performance.now();
    startCount = items.filter((i) => i.status === "done" || i.status === "failed" || i.status === "skipped").length;
    $("#c-start").hidden = true; $("#c-running").hidden = false; $("#c-pause").textContent = "Pause"; $("#c-pause").classList.remove("primary");
    log(`Started: max ${kb} KB, ${fmt.label} (${WORKER_COUNT} parallel workers).`);
    refresh();

    const queue = items.filter((i) => i.status === "waiting");
    const pool = createWorkerPool(Math.min(WORKER_COUNT, Math.max(1, queue.length)));
    const concurrency = pool ? pool.workers.length : Math.min(4, Math.max(1, queue.length));
    let index = 0;
    const work = async (workerIdx) => {
      const worker = pool ? pool.workers[workerIdx] : null;
      while (index < queue.length && !stopped) {
        while (paused && !stopped) await new Promise((r) => setTimeout(r, 150));
        if (stopped) break;
        const it = queue[index++];
        if (!items.includes(it)) continue;   // cleared meanwhile
        it.status = "working"; paintRow(it);
        if (!paused && !stopped) status(`Compressing (${index}/${queue.length}) ${it.file.name}…`);
        try {
          const { blob, note } = worker
            ? await worker.run(it.file, target, fmt.mime)
            : await compress(it.file, target, fmt);
          it.out = blob;
          it.note = note;
          it.outName = MF.stem(it.file.name) + "." + fmt.ext;
          it.status = "done";
          log(`✓ ${it.file.name}: ${formatSize(it.file.size)} → ${formatSize(blob.size)}`, "ok");
        } catch (err) {
          it.status = "failed";
          it.note = /decode|source image|InvalidState/i.test(String(err)) ? "cannot read this image" : err.message || "failed";
          log(`✕ ${it.file.name}: ${it.note}`, "err");
        }
        paintRow(it);
        scheduleRefresh();
      }
    };
    try {
      await Promise.all(Array.from({ length: concurrency }, (_, i) => work(i)));
    } finally {
      if (pool) pool.destroy();
    }
    for (const it of queue) if (it.status === "working") { it.status = "waiting"; paintRow(it); }

    if (runToken !== clearToken) return;
    running = false;
    $("#c-start").hidden = false; $("#c-running").hidden = true;
    const done = queue.filter((i) => i.status === "done").length;
    const took = formatTime((performance.now() - startedAt) / 1000) || "0s";
    status(stopped ? `Stopped. ${done} image${done === 1 ? "" : "s"} done.` : `Finished in ${took}: ${done} of ${queue.length} done.`);
    log(stopped ? "Stopped." : `Finished in ${took}.`);
    refresh();
    if (!stopped && done) {
      const batchSaved = queue.filter((i) => i.status === "done").reduce((s, i) => s + Math.max(0, i.file.size - i.out.size), 0);
      MF.stats.record(done, batchSaved);
      if (settings.sound) MF.beep();
      toast(`All done! ${done} image${done === 1 ? "" : "s"} compressed. Click “Download all (ZIP)”.`, "ok");
    }
  }

  async function downloadZip() {
    const done = items.filter((i) => i.status === "done" && i.out);
    if (!done.length) {
      toast("No compressed images ready yet.", "info");
      return;
    }
    const zipBtn = $("#c-zip");
    if (zipBtn) zipBtn.disabled = true;
    try {
      const res = await MF.exportZip({
        items: done.map((it) => ({ name: it.outName || (MF.stem(it.file.name) + ".jpg"), blob: it.out })),
        zipName: "compressed-images.zip",
        onStatus: status,
      });
      if (res.mode === "single" || res.mode === "stream") {
        status(`Downloaded ${res.count} image${res.count === 1 ? "" : "s"} as a ZIP (${formatSize(res.size)}).`);
        toast(`Saved compressed-images.zip (${res.count} image${res.count === 1 ? "" : "s"})!`, "ok");
      } else if (res.mode === "parts") {
        status(`Downloaded ${res.count} images across ${res.parts} ZIP parts (${formatSize(res.size)}).`);
        toast(`Downloaded ${res.parts} ZIP parts (${res.count} images)!`, "ok");
      }
    } catch (err) {
      console.error(err);
      status("ZIP creation failed.");
      toast("ZIP failed: " + (err.message || err), "err");
    } finally {
      refresh();
    }
  }

  function clearAll() {
    clearToken++;
    running = false; stopped = true; paused = false;
    $("#c-start").hidden = false;
    $("#c-running").hidden = true;
    $("#c-pause").textContent = "Pause";
    $("#c-pause").classList.remove("primary");
    for (const it of items) { URL.revokeObjectURL(it.url); if (it.outUrl) URL.revokeObjectURL(it.outUrl); }
    items = [];
    $("#c-queue").innerHTML = "";
    $("#c-log").innerHTML = "";
    status("Ready. Choose images to compress.");
    refresh();
  }

  /* ---------------------------------------------------------------- mount */
  MF.registerReceiver("compressor", "image", addFiles);
  MF.tool("compressor", {
    mount() {
      $("#c-threads").textContent = `${WORKER_COUNT} workers at a time · multi-core local`;
      $("#c-kb").value = settings.kb;
      $("#c-kb").addEventListener("change", () => {
        const raw = Number($("#c-kb").value);
        const clamped = Number.isFinite(raw) ? Math.max(5, Math.round(raw)) : settings.kb;
        if (raw !== clamped) toast("Minimum target size is 5 KB.", "info");
        $("#c-kb").value = clamped;
        settings.kb = clamped;
        save();
        paintPresets();
      });
      $("#c-kb").addEventListener("input", paintPresets);
      const presets = $("#c-presets");
      for (const kb of PRESETS) presets.append(el("button", { class: "chip", type: "button", "data-kb": kb, onclick: () => { $("#c-kb").value = kb; settings.kb = kb; save(); paintPresets(); } }, String(kb)));
      const fmts = $("#c-format");
      for (const f of FORMATS) fmts.append(el("button", { class: "chip", type: "button", "data-f": f.id, onclick: () => { settings.format = f.id; save(); paintFormats(); } }, f.label));
      paintPresets(); paintFormats();
      $("#c-sound").checked = settings.sound;
      $("#c-sound").addEventListener("change", (e) => { settings.sound = e.target.checked; save(); });

      $("#c-files").addEventListener("click", async () => addFiles(await MF.pickFiles({ accept: "image/*" })));
      $("#c-folder").addEventListener("click", async () => addFiles(await MF.pickFiles({ directory: true })));
      $("#c-start").addEventListener("click", start);
      $("#c-pause").addEventListener("click", () => {
        paused = !paused;
        $("#c-pause").textContent = paused ? "Resume" : "Pause";
        $("#c-pause").classList.toggle("primary", paused);
        status(paused ? "Paused — click Resume to continue or Stop to cancel." : "Resuming…");
      });
      $("#c-stop").addEventListener("click", () => { stopped = true; status("Stopping…"); });
      $("#c-clear").addEventListener("click", clearAll);
      $("#c-zip").addEventListener("click", downloadZip);
      if ($("#c-send")) $("#c-send").addEventListener("click", () => {
        const done = items.filter((i) => i.status === "done").map((i) => ({ blob: i.out, name: i.outName }));
        MF.pickSendTarget("image", done);
      });
      MF.dropZone($("#c-drop"), addFiles);
      const pSlot = el("div");
      const cPanel = $('.page[data-page="compressor"] .tool-body > .panel.glass');
      if (cPanel) cPanel.prepend(pSlot);
      MF.renderPresetBar(pSlot, {
        scope: "compressor",
        getData: () => ({ kb: settings.kb, format: settings.format, sound: settings.sound }),
        applyData: (d) => {
          Object.assign(settings, d);
          save();
          $("#c-kb").value = settings.kb;
          $("#c-sound").checked = !!settings.sound;
          paintPresets();
          paintFormats();
        },
      });
      refresh();
    },
    onKey(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); $("#c-files").click(); }
    },
  });

  function paintPresets() {
    for (const c of document.querySelectorAll("#c-presets .chip")) c.classList.toggle("on", Number(c.dataset.kb) === Number($("#c-kb").value));
  }
  function paintFormats() {
    for (const c of document.querySelectorAll("#c-format .chip")) c.classList.toggle("on", c.dataset.f === settings.format);
  }
})();
