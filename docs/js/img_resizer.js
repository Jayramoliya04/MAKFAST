/* Image Resizer & Form Presets: batch resize images to Passport, Exam Form,
   Social Media, or custom px dimensions + optional KB target, locally in browser. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const PRESETS = [
    { id: "ssc-photo", label: "SSC Photo (20–50KB)", w: 413, h: 531, fit: "cover", minKb: 20, maxKb: 50 },
    { id: "ssc-sign", label: "SSC Sign (10–20KB)", w: 472, h: 236, fit: "contain", minKb: 10, maxKb: 20 },
    { id: "upsc-photo", label: "UPSC (20–300KB)", w: 350, h: 350, fit: "cover", minKb: 20, maxKb: 300 },
    { id: "ibps-photo", label: "Bank / IBPS 200×230", w: 200, h: 230, fit: "cover", minKb: 20, maxKb: 50 },
    { id: "ibps-sign", label: "Bank Sign 140×60", w: 140, h: 60, fit: "contain", minKb: 10, maxKb: 20 },
    { id: "pan-photo", label: "PAN Photo (≤30KB)", w: 213, h: 213, fit: "cover", minKb: 0, maxKb: 30 },
    { id: "pan-sign", label: "PAN Sign (≤60KB)", w: 400, h: 200, fit: "contain", minKb: 0, maxKb: 60 },
    { id: "passport", label: "Passport 413×531", w: 413, h: 531, fit: "cover", minKb: 0, maxKb: 0 },
    { id: "ig-post", label: "IG 1080×1080", w: 1080, h: 1080, fit: "cover", minKb: 0, maxKb: 0 },
    { id: "ig-story", label: "Story 1080×1920", w: 1080, h: 1920, fit: "cover", minKb: 0, maxKb: 0 },
    { id: "yt", label: "YT 1280×720", w: 1280, h: 720, fit: "cover", minKb: 0, maxKb: 0 },
    { id: "half", label: "50% Scale", scale: 0.5, minKb: 0, maxKb: 0 },
  ];

  const FIT_MODES = [
    { id: "contain", label: "Fit (Keep Full)" },
    { id: "cover", label: "Fill & Crop" },
    { id: "stretch", label: "Stretch" },
  ];

  const FORMATS = [
    { id: "jpg", label: "JPG", mime: "image/jpeg", ext: "jpg", opaque: true },
    { id: "png", label: "PNG", mime: "image/png", ext: "png", opaque: false },
    { id: "webp", label: "WEBP", mime: "image/webp", ext: "webp", opaque: false },
  ];

  const todayStr = () => {
    const d = new Date();
    return `${String(d.getDate()).padStart(2, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}-${d.getFullYear()}`;
  };

  const DEFAULT_SETTINGS = {
    preset: "ssc-photo",
    width: 413,
    height: 531,
    lock: false,
    fit: "cover",
    format: "jpg",
    minKb: 20,
    maxKb: 50,
    dopOn: false,
    dopName: "",
    dopDate: todayStr(),
  };

  let items = []; // [{id, file, name, size, origW, origH, url, status, outBlob, outUrl, outName, outW, outH, note}]
  let nextId = 1;
  let busy = false;
  let job = null;
  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("img_resizer", {}));
  const saveSettings = () => MF.store.set("img_resizer", settings);

  function decodeImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, url });
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Could not read ${file.name}`)); };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Encoding failed."))), mime, quality);
    });
  }

  async function addImages(fileList) {
    if (busy || !fileList || !fileList.length) return;
    const files = Array.from(fileList).filter(MF.isImage);
    if (!files.length) { toast("Please choose valid image files.", "err"); return; }

    let added = 0;
    const CHUNK = 8;
    for (let start = 0; start < files.length; start += CHUNK) {
      const slice = files.slice(start, start + CHUNK);
      const res = await Promise.all(slice.map(async (file) => {
        try {
          const bmp = await createImageBitmap(file);
          const w = bmp.width, h = bmp.height;
          bmp.close && bmp.close();
          return { file, width: w, height: h, url: URL.createObjectURL(file) };
        } catch (e) {
          try { return await decodeImage(file); }
          catch (err) { toast(err.message, "err"); return null; }
        }
      }));
      for (let k = 0; k < res.length; k++) {
        const d = res[k];
        if (!d) continue;
        const file = slice[k];
        items.push({
          id: nextId++, file, name: file.name, size: file.size,
          origW: d.width, origH: d.height, url: d.url,
          status: "waiting", outBlob: null, outUrl: null, outName: "", outW: 0, outH: 0, note: "",
        });
        added++;
      }
    }
    if (added) {
      renderAll();
      toast(`Added ${added} image${added === 1 ? "" : "s"}.`, "ok");
      setStatus(`Ready to resize ${items.length} image${items.length === 1 ? "" : "s"}.`);
    }
  }

  function removeItem(id) {
    if (busy) return;
    const idx = items.findIndex((x) => x.id === id);
    if (idx === -1) return;
    const [it] = items.splice(idx, 1);
    if (it.url) URL.revokeObjectURL(it.url);
    if (it.outUrl) URL.revokeObjectURL(it.outUrl);
    renderAll();
  }

  function resetAll() {
    if (busy) return;
    for (const it of items) {
      if (it.url) URL.revokeObjectURL(it.url);
      if (it.outUrl) URL.revokeObjectURL(it.outUrl);
    }
    items = [];
    Object.assign(settings, DEFAULT_SETTINGS, { dopDate: todayStr() });
    saveSettings();
    $("#ir-bar").style.width = "0%";
    renderAll();
    setStatus("Ready. Pick a preset or custom pixel dimensions and add images.");
  }

  function resolveDims(origW, origH) {
    if (settings.preset === "half") {
      return [Math.max(1, Math.round(origW * 0.5)), Math.max(1, Math.round(origH * 0.5))];
    }
    let w = Math.max(1, Math.min(8000, Math.round(Number(settings.width) || origW)));
    let h = Math.max(1, Math.min(8000, Math.round(Number(settings.height) || origH)));
    if (settings.lock && origW && origH) {
      h = Math.max(1, Math.round(w * (origH / origW)));
    }
    return [w, h];
  }

  async function resizeOne(it, fmtObj) {
    const d = await decodeImage(it.file);
    try {
      const [tw, th] = resolveDims(d.width, d.height);
      const canvas = el("canvas", { width: tw, height: th });
      const ctx = canvas.getContext("2d", { alpha: !fmtObj.opaque });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      if (fmtObj.opaque || settings.fit === "contain") {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, tw, th);
      }

      if (settings.fit === "stretch") {
        ctx.drawImage(d.img, 0, 0, tw, th);
      } else if (settings.fit === "contain") {
        const s = Math.min(tw / d.width, th / d.height);
        const dw = d.width * s;
        const dh = d.height * s;
        ctx.drawImage(d.img, (tw - dw) / 2, (th - dh) / 2, dw, dh);
      } else {
        // cover (center crop)
        const s = Math.max(tw / d.width, th / d.height);
        const sw = tw / s;
        const sh = th / s;
        const sx = (d.width - sw) / 2;
        const sy = (d.height - sh) / 2;
        ctx.drawImage(d.img, sx, sy, sw, sh, 0, 0, tw, th);
      }

      if (settings.dopOn && (settings.dopName.trim() || settings.dopDate.trim())) {
        const stripH = Math.max(28, Math.round(th * 0.17));
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, th - stripH, tw, stripH);
        ctx.fillStyle = "#cbd5e1";
        ctx.fillRect(0, th - stripH, tw, Math.max(1, Math.round(th * 0.004)));
        ctx.fillStyle = "#0f172a";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const nameTxt = settings.dopName.trim().toUpperCase();
        const dateTxt = settings.dopDate.trim() ? `DOP: ${settings.dopDate.trim()}` : "";
        if (nameTxt && dateTxt) {
          const f1 = Math.max(9, Math.min(22, Math.round(stripH * 0.34)));
          const f2 = Math.max(9, Math.min(20, Math.round(stripH * 0.31)));
          ctx.font = `700 ${f1}px Arial, sans-serif`;
          ctx.fillText(nameTxt, tw / 2, th - stripH * 0.66, tw - 12);
          ctx.font = `700 ${f2}px Arial, sans-serif`;
          ctx.fillText(dateTxt, tw / 2, th - stripH * 0.28, tw - 12);
        } else {
          const line = nameTxt || dateTxt;
          const f = Math.max(10, Math.min(24, Math.round(stripH * 0.44)));
          ctx.font = `700 ${f}px Arial, sans-serif`;
          ctx.fillText(line, tw / 2, th - stripH / 2, tw - 12);
        }
      }

      const maxBytes = Number(settings.maxKb) >= 5 ? Number(settings.maxKb) * 1024 : 0;
      const minBytes = Number(settings.minKb) >= 2 ? Number(settings.minKb) * 1024 : 0;
      let blob;
      if (maxBytes && fmtObj.id !== "png") {
        let lo = 0.2, hi = 0.98, best = null;
        for (let step = 0; step < 6; step++) {
          const mid = (lo + hi) / 2;
          const b = await canvasToBlob(canvas, fmtObj.mime, mid);
          if (b.size <= maxBytes) { best = b; lo = mid; }
          else { hi = mid; }
        }
        blob = best || await canvasToBlob(canvas, fmtObj.mime, 0.22);
      } else {
        blob = await canvasToBlob(canvas, fmtObj.mime, fmtObj.id === "png" ? undefined : 0.94);
      }

      if (minBytes && blob.size < minBytes && fmtObj.id === "jpg") {
        const hiBlob = await canvasToBlob(canvas, fmtObj.mime, 1.0);
        if (!maxBytes || hiBlob.size <= maxBytes) blob = hiBlob;
        if (blob.size < minBytes) {
          const targetTotal = maxBytes ? Math.min(maxBytes - 64, minBytes + 1024) : (minBytes + 1024);
          let need = Math.max(0, targetTotal - blob.size);
          if (need > 0) {
            const raw = new Uint8Array(await blob.arrayBuffer());
            if (raw[0] === 0xff && raw[1] === 0xd8) {
              const comChunks = [];
              while (need > 0) {
                const bodyLen = Math.min(60000, Math.max(16, need - 4));
                const seg = new Uint8Array(4 + bodyLen);
                seg[0] = 0xff; seg[1] = 0xfe;
                const segLen = bodyLen + 2;
                seg[2] = (segLen >> 8) & 0xff;
                seg[3] = segLen & 0xff;
                seg.fill(0x20, 4);
                comChunks.push(seg);
                need -= seg.length;
              }
              const extra = comChunks.reduce((s, c) => s + c.length, 0);
              const out = new Uint8Array(raw.length + extra);
              out.set(raw.subarray(0, 2), 0);
              let off = 2;
              for (const c of comChunks) { out.set(c, off); off += c.length; }
              out.set(raw.subarray(2), off);
              blob = new Blob([out], { type: "image/jpeg" });
            }
          }
        }
      }
      canvas.width = 0; canvas.height = 0;
      return { blob, width: tw, height: th };
    } finally {
      URL.revokeObjectURL(d.url);
    }
  }

  async function startResize() {
    if (busy || !items.length) return;
    busy = true;
    if (job) job.start();
    if (items.every((x) => x.status === "done")) {
      for (const x of items) {
        if (x.outUrl) { URL.revokeObjectURL(x.outUrl); x.outUrl = null; }
        x.outBlob = null; x.status = "waiting";
      }
    }
    const todo = items.filter((x) => x.status !== "done");
    renderAll();
    const fmtObj = FORMATS.find((f) => f.id === settings.format) || FORMATS[0];
    let done = 0, completed = items.length - todo.length, savedBytes = 0, idx = 0, uiRaf = 0;
    $("#ir-bar").style.width = `${Math.round((completed / items.length) * 100)}%`;
    const scheduleUi = () => {
      if (uiRaf) return;
      uiRaf = requestAnimationFrame(() => {
        uiRaf = 0;
        $("#ir-bar").style.width = `${Math.round((completed / items.length) * 100)}%`;
        paintStats();
        renderQueue();
      });
    };
    const concurrency = Math.min(6, Math.max(2, navigator.hardwareConcurrency || 4), todo.length);

    try {
      const work = async () => {
        while (idx < todo.length) {
          if (job && !(await job.checkpoint())) break;
          const i = idx++;
          const it = todo[i];
          it.status = "working";
          if (it.outUrl) { URL.revokeObjectURL(it.outUrl); it.outUrl = null; }
          it.outBlob = null;
          setStatus(`Resizing ${completed + 1} of ${items.length}: ${it.name}…`);

          try {
            const res = await resizeOne(it, fmtObj);
            it.outBlob = res.blob;
            it.outUrl = URL.createObjectURL(res.blob);
            it.outW = res.width;
            it.outH = res.height;
            it.outName = `${MF.stem(it.name)}_${res.width}x${res.height}.${fmtObj.ext}`;
            it.status = "done";
            done++;
            if (res.blob.size < it.size) savedBytes += (it.size - res.blob.size);
          } catch (err) {
            it.status = "failed";
            it.note = err.message || "Failed";
          }
          completed++;
          scheduleUi();
        }
      };
      await Promise.all(Array.from({ length: concurrency }, work));
      if (uiRaf) { cancelAnimationFrame(uiRaf); uiRaf = 0; }
      for (const x of items) if (x.status === "working") x.status = "waiting";

      if (job && job.isStopped()) {
        setStatus(`Stopped. ${items.filter((x) => x.status === "done").length} of ${items.length} resized.`);
        toast("Resize stopped.", "info");
        return;
      }
      $("#ir-bar").style.width = "100%";
      if (done) {
        MF.stats.record(done, savedBytes);
        setStatus(`Resized ${done} image${done === 1 ? "" : "s"} cleanly.`);
        toast(`Resized ${done} image${done === 1 ? "" : "s"}!`, "ok");
      } else {
        setStatus("Resize finished with errors.");
      }
    } finally {
      if (job) job.finish();
      busy = false;
      renderAll();
    }
  }

  async function downloadZip() {
    const ready = items.filter((x) => x.outBlob);
    if (!ready.length) return;
    const btn = $("#ir-zip");
    if (btn) btn.disabled = true;
    try {
      const res = await MF.exportZip({
        items: ready.map((it) => ({ name: it.outName, blob: it.outBlob })),
        zipName: "makfast_resized_images.zip",
        onStatus: setStatus,
      });
      if (res.mode === "single" || res.mode === "stream") {
        setStatus(`Downloaded ZIP (${res.count} image${res.count === 1 ? "" : "s"} · ${formatSize(res.size)}).`);
        toast(`Saved ZIP (${res.count} image${res.count === 1 ? "" : "s"}).`, "ok");
      } else if (res.mode === "parts") {
        setStatus(`Downloaded ${res.parts} ZIP parts (${res.count} images).`);
        toast(`Downloaded ${res.parts} ZIP parts (${res.count} images).`, "ok");
      }
    } catch (err) {
      console.error(err);
      setStatus("ZIP creation failed.");
      toast("ZIP failed: " + (err.message || err), "err");
    } finally {
      renderControls();
    }
  }

  function renderAll() {
    paintStats();
    renderControls();
    renderQueue();
  }

  function paintStats() {
    const done = items.filter((x) => x.status === "done");
    const totalOut = done.reduce((a, x) => a + x.outBlob.size, 0);
    $("#ir-stat-total").textContent = `${items.length}`;
    $("#ir-stat-target").textContent = settings.preset === "half" ? "50% Scale" : `${settings.width}×${settings.height}`;
    $("#ir-stat-done").textContent = `${done.length}`;
    $("#ir-stat-size").textContent = done.length ? formatSize(totalOut) : "—";
  }

  function renderControls() {
    for (const c of document.querySelectorAll("#ir-presets .chip")) c.classList.toggle("on", c.dataset.v === settings.preset);
    for (const c of document.querySelectorAll("#ir-fit .chip")) c.classList.toggle("on", c.dataset.v === settings.fit);
    for (const c of document.querySelectorAll("#ir-format .chip")) c.classList.toggle("on", c.dataset.v === settings.format);
    $("#ir-width").value = String(settings.width);
    $("#ir-height").value = String(settings.height);
    $("#ir-lock").checked = !!settings.lock;
    if ($("#ir-minkb")) $("#ir-minkb").value = settings.minKb ? String(settings.minKb) : "";
    $("#ir-maxkb").value = settings.maxKb ? String(settings.maxKb) : "";
    if ($("#ir-dop-on")) $("#ir-dop-on").checked = !!settings.dopOn;
    if ($("#ir-dop-fields")) $("#ir-dop-fields").hidden = !settings.dopOn;
    if ($("#ir-dop-name")) $("#ir-dop-name").value = settings.dopName || "";
    if ($("#ir-dop-date")) $("#ir-dop-date").value = settings.dopDate || "";
    const ready = items.filter((x) => x.outBlob);
    $("#ir-run").disabled = busy || !items.length;
    $("#ir-zip").disabled = busy || !ready.length;
    $("#ir-send").disabled = busy || !ready.length;
  }

  function renderQueue() {
    const empty = $("#ir-empty");
    const list = $("#ir-list");
    empty.hidden = items.length > 0;
    list.hidden = !items.length;
    if (!items.length) { list.replaceChildren(); return; }

    const rows = items.map((it) => {
      const done = it.status === "done";
      const sub = done
        ? `${it.origW}×${it.origH} → ${it.outW}×${it.outH} px · ${formatSize(it.outBlob.size)}`
        : `${it.origW}×${it.origH} px · ${formatSize(it.size)}${it.note ? " · " + it.note : ""}`;
      return el("div", { class: "qrow" + (done ? " done" : "") }, [
        el("img", { src: it.outUrl || it.url, alt: it.name }),
        el("div", { class: "meta" }, [
          el("div", { class: "name" }, done ? it.outName : it.name),
          el("div", { class: "sizes" }, sub),
        ]),
        el("span", { class: "pill " + it.status }, it.status),
        done ? el("button", {
          class: "btn small", type: "button",
          onclick: () => MF.download(it.outBlob, it.outName),
        }, "Save") : null,
        el("button", {
          class: "icon-btn", type: "button", "aria-label": "Remove",
          onclick: () => removeItem(it.id),
        }, "✕"),
      ]);
    });
    list.replaceChildren(...rows);
  }

  const setStatus = (m) => { const n = $("#ir-status"); if (n) n.textContent = m; };

  MF.registerReceiver("image-resizer", "image", addImages);

  MF.tool("image-resizer", {
    mount() {
      const pick = async () => addImages(await MF.pickFiles({ accept: "image/*", multiple: true }));
      const pickDir = async () => addImages(await MF.pickFiles({ directory: true }));
      $("#ir-open").addEventListener("click", pick);
      $("#ir-open2").addEventListener("click", pick);
      $("#ir-folder").addEventListener("click", pickDir);
      $("#ir-clear").addEventListener("click", resetAll);
      $("#ir-run").addEventListener("click", startResize);
      job = MF.createJob({ anchor: "#ir-run", onStatus: setStatus });
      $("#ir-zip").addEventListener("click", downloadZip);
      $("#ir-send").addEventListener("click", () => {
        const ready = items.filter((x) => x.outBlob).map((x) => ({ blob: x.outBlob, name: x.outName }));
        MF.pickSendTarget("image", ready);
      });

      const pHost = $("#ir-presets");
      for (const p of PRESETS) {
        pHost.append(el("button", {
          class: "chip", type: "button", "data-v": p.id,
          onclick: () => {
            settings.preset = p.id;
            if (p.w) settings.width = p.w;
            if (p.h) settings.height = p.h;
            if (p.fit) settings.fit = p.fit;
            settings.minKb = Number(p.minKb) || 0;
            settings.maxKb = Number(p.maxKb) || 0;
            saveSettings();
            renderAll();
          },
        }, p.label));
      }

      const fHost = $("#ir-fit");
      for (const f of FIT_MODES) {
        fHost.append(el("button", {
          class: "chip", type: "button", "data-v": f.id,
          onclick: () => { settings.fit = f.id; saveSettings(); renderAll(); },
        }, f.label));
      }

      const fmtHost = $("#ir-format");
      for (const f of FORMATS) {
        fmtHost.append(el("button", {
          class: "chip", type: "button", "data-v": f.id,
          onclick: () => { settings.format = f.id; saveSettings(); renderAll(); },
        }, f.label));
      }

      $("#ir-width").addEventListener("input", () => {
        const v = Math.max(1, Math.min(8000, Math.round(Number($("#ir-width").value) || 0)));
        if (v) { settings.width = v; settings.preset = "custom"; saveSettings(); paintStats(); }
      });
      $("#ir-height").addEventListener("input", () => {
        const v = Math.max(1, Math.min(8000, Math.round(Number($("#ir-height").value) || 0)));
        if (v) { settings.height = v; settings.preset = "custom"; saveSettings(); paintStats(); }
      });
      $("#ir-lock").addEventListener("change", (e) => { settings.lock = e.target.checked; saveSettings(); });
      if ($("#ir-minkb")) {
        $("#ir-minkb").addEventListener("change", () => {
          const v = Number($("#ir-minkb").value);
          settings.minKb = Number.isFinite(v) && v >= 2 ? Math.round(v) : 0;
          $("#ir-minkb").value = settings.minKb ? String(settings.minKb) : "";
          saveSettings();
        });
      }
      $("#ir-maxkb").addEventListener("change", () => {
        const v = Number($("#ir-maxkb").value);
        settings.maxKb = Number.isFinite(v) && v >= 5 ? Math.round(v) : 0;
        $("#ir-maxkb").value = settings.maxKb ? String(settings.maxKb) : "";
        saveSettings();
      });
      if ($("#ir-dop-on")) {
        $("#ir-dop-on").addEventListener("change", (e) => {
          settings.dopOn = e.target.checked;
          saveSettings();
          renderControls();
        });
      }
      if ($("#ir-dop-name")) {
        $("#ir-dop-name").addEventListener("input", (e) => {
          settings.dopName = e.target.value;
          saveSettings();
        });
      }
      if ($("#ir-dop-date")) {
        $("#ir-dop-date").addEventListener("input", (e) => {
          settings.dopDate = e.target.value;
          saveSettings();
        });
      }

      MF.dropZone($("#ir-drop"), addImages);
      const pSlot = el("div");
      const rPanel = $('.page[data-page="image-resizer"] .tool-body > .panel.glass');
      if (rPanel) rPanel.prepend(pSlot);
      MF.renderPresetBar(pSlot, {
        scope: "image-resizer",
        getData: () => ({ preset: settings.preset, width: settings.width, height: settings.height, lock: settings.lock, fit: settings.fit, format: settings.format, minKb: settings.minKb, maxKb: settings.maxKb, dopOn: settings.dopOn, dopName: settings.dopName, dopDate: settings.dopDate }),
        applyData: (d) => {
          Object.assign(settings, d);
          saveSettings();
          renderAll();
        },
      });
      renderAll();
      setStatus("Ready. Pick a preset or custom dimensions and drop images.");
    },
    onKey(e) {
      if (MF.typing()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); $("#ir-open").click(); }
    },
  });
})();
