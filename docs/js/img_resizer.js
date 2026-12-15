/* Image Resizer & Form Presets: batch resize images to Passport, Exam Form,
   Social Media, or custom px dimensions + optional KB target, locally in browser. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const PRESETS = [
    { id: "passport", label: "Passport 413×531", w: 413, h: 531, fit: "cover" },
    { id: "exam", label: "Form 200×230", w: 200, h: 230, fit: "cover" },
    { id: "sign", label: "Sign 300×100", w: 300, h: 100, fit: "contain" },
    { id: "square", label: "500×500", w: 500, h: 500, fit: "cover" },
    { id: "ig-post", label: "IG 1080×1080", w: 1080, h: 1080, fit: "cover" },
    { id: "ig-story", label: "Story 1080×1920", w: 1080, h: 1920, fit: "cover" },
    { id: "yt", label: "YT 1280×720", w: 1280, h: 720, fit: "cover" },
    { id: "half", label: "50% Scale", scale: 0.5 },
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

  const DEFAULT_SETTINGS = {
    preset: "passport",
    width: 413,
    height: 531,
    lock: false,
    fit: "cover",
    format: "jpg",
    maxKb: 0,
  };

  let items = []; // [{id, file, name, size, origW, origH, url, status, outBlob, outUrl, outName, outW, outH, note}]
  let nextId = 1;
  let busy = false;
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

      const maxBytes = Number(settings.maxKb) >= 5 ? Number(settings.maxKb) * 1024 : 0;
      let blob;
      if (maxBytes && fmtObj.id !== "png") {
        let lo = 0.2, hi = 0.96, best = null;
        for (let step = 0; step < 6; step++) {
          const mid = (lo + hi) / 2;
          const b = await canvasToBlob(canvas, fmtObj.mime, mid);
          if (b.size <= maxBytes) { best = b; lo = mid; }
          else { hi = mid; }
        }
        blob = best || await canvasToBlob(canvas, fmtObj.mime, 0.25);
      } else {
        blob = await canvasToBlob(canvas, fmtObj.mime, fmtObj.id === "png" ? undefined : 0.92);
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
    renderAll();
    $("#ir-bar").style.width = "0%";
    const fmtObj = FORMATS.find((f) => f.id === settings.format) || FORMATS[0];
    let done = 0, completed = 0, savedBytes = 0, idx = 0, uiRaf = 0;
    const scheduleUi = () => {
      if (uiRaf) return;
      uiRaf = requestAnimationFrame(() => {
        uiRaf = 0;
        $("#ir-bar").style.width = `${Math.round((completed / items.length) * 100)}%`;
        paintStats();
        renderQueue();
      });
    };
    const concurrency = Math.min(6, Math.max(2, navigator.hardwareConcurrency || 4), items.length);

    try {
      const work = async () => {
        while (idx < items.length) {
          const i = idx++;
          const it = items[i];
          it.status = "working";
          if (it.outUrl) { URL.revokeObjectURL(it.outUrl); it.outUrl = null; }
          it.outBlob = null;
          setStatus(`Resizing ${i + 1} of ${items.length}: ${it.name}…`);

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
      $("#ir-bar").style.width = "100%";
      if (done) {
        MF.stats.record(done, savedBytes);
        setStatus(`Resized ${done} image${done === 1 ? "" : "s"} cleanly.`);
        toast(`Resized ${done} image${done === 1 ? "" : "s"}!`, "ok");
      } else {
        setStatus("Resize finished with errors.");
      }
    } finally {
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
    $("#ir-maxkb").value = settings.maxKb ? String(settings.maxKb) : "";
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
      $("#ir-maxkb").addEventListener("change", () => {
        const v = Number($("#ir-maxkb").value);
        settings.maxKb = Number.isFinite(v) && v >= 5 ? Math.round(v) : 0;
        $("#ir-maxkb").value = settings.maxKb ? String(settings.maxKb) : "";
        saveSettings();
      });

      MF.dropZone($("#ir-drop"), addImages);
      renderAll();
      setStatus("Ready. Pick a preset or custom dimensions and drop images.");
    },
    onKey(e) {
      if (MF.typing()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); $("#ir-open").click(); }
    },
  });
})();
