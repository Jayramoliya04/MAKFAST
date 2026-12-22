/* Image Converter: converts any browser-readable image (JPG, PNG, WEBP, GIF,
   BMP, AVIF, SVG, ICO) plus iPhone HEIC/HEIF into JPG, PNG, WEBP, BMP, or ICO in browser. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const TARGET_FORMATS = [
    { id: "jpg", label: "JPG", ext: "jpg", mime: "image/jpeg", lossy: true, opaque: true },
    { id: "png", label: "PNG", ext: "png", mime: "image/png", lossy: false, opaque: false },
    { id: "webp", label: "WEBP", ext: "webp", mime: "image/webp", lossy: true, opaque: false },
    { id: "bmp", label: "BMP", ext: "bmp", mime: "image/bmp", lossy: false, opaque: true },
    { id: "ico", label: "ICO", ext: "ico", mime: "image/x-icon", lossy: false, opaque: false },
  ];
  const SCALES = [
    { id: 100, label: "Original (100%)" },
    { id: 75, label: "75%" },
    { id: 50, label: "50%" },
    { id: 25, label: "25%" },
  ];
  const ICO_SIZES = [32, 64, 128, 256];
  const DEFAULT_SETTINGS = { format: "png", quality: 92, bg: "#ffffff", scale: 100, icoSize: 256 };

  let items = []; // [{id, file, name, srcExt, size, width, height, srcUrl, status, outBlob, outUrl, outName, outSize, outW, outH, note}]
  let nextId = 1;
  let busy = false;
  let job = null;

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("img_convert", {}));
  const saveSettings = () => MF.store.set("img_convert", settings);

  const isHeicFile = (file) => file && (/^image\/hei[cf]$/i.test(file.type) || /\.(heic|heif)$/i.test(file.name));

  function isConvertibleImage(file) {
    if (!file) return false;
    if (MF.isImage(file) || isHeicFile(file)) return true;
    return /^image\/(svg\+xml|x-icon|vnd\.microsoft\.icon|tiff)$/i.test(file.type) ||
      /\.(svg|ico)$/i.test(file.name);
  }

  let heicLoader = null;
  function loadHeic2Any() {
    if (window.heic2any) return Promise.resolve(window.heic2any);
    if (!heicLoader) {
      heicLoader = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js";
        s.onload = () => window.heic2any ? resolve(window.heic2any) : reject(new Error("HEIC decoder unavailable."));
        s.onerror = () => { heicLoader = null; reject(new Error("Could not download iPhone HEIC decoder (check internet).")); };
        document.head.appendChild(s);
      });
    }
    return heicLoader;
  }

  function extLabel(name, type) {
    const m = /\.([^.]+)$/.exec(name || "");
    if (m) return m[1].toUpperCase();
    if (type && type.includes("/")) return type.split("/")[1].toUpperCase();
    return "IMG";
  }

  function decodeFileToDrawable(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, url });
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error(`Unsupported or corrupted image: ${file.name}`));
      };
      img.src = url;
    });
  }

  /* ---------------------------------------------------------------- encoders */
  function encodeBmpBlob(canvas) {
    const w = canvas.width;
    const h = canvas.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const pixels = ctx.getImageData(0, 0, w, h).data;

    const rowStride = (w * 3 + 3) & ~3;
    const pixelDataSize = rowStride * h;
    const fileSize = 54 + pixelDataSize;
    const buf = new ArrayBuffer(fileSize);
    const view = new DataView(buf);
    const bytes = new Uint8Array(buf);

    // BITMAPFILEHEADER (14 bytes)
    view.setUint8(0, 0x42); // 'B'
    view.setUint8(1, 0x4d); // 'M'
    view.setUint32(2, fileSize, true);
    view.setUint32(6, 0, true);
    view.setUint32(10, 54, true);

    // BITMAPINFOHEADER (40 bytes)
    view.setUint32(14, 40, true);
    view.setInt32(18, w, true);
    view.setInt32(22, h, true); // positive = bottom-up
    view.setUint16(26, 1, true);
    view.setUint16(28, 24, true);
    view.setUint32(30, 0, true); // BI_RGB
    view.setUint32(34, pixelDataSize, true);
    view.setInt32(38, 2835, true);
    view.setInt32(42, 2835, true);

    for (let y = 0; y < h; y++) {
      const srcRow = (h - 1 - y) * w * 4;
      const dstRow = 54 + y * rowStride;
      for (let x = 0; x < w; x++) {
        const s = srcRow + x * 4;
        const d = dstRow + x * 3;
        bytes[d] = pixels[s + 2];     // B
        bytes[d + 1] = pixels[s + 1]; // G
        bytes[d + 2] = pixels[s];     // R
      }
    }
    return new Blob([buf], { type: "image/bmp" });
  }

  function canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error(`Browser could not encode ${mime}.`))),
        mime,
        quality
      );
    });
  }

  async function encodeIcoBlob(canvas) {
    const pngBlob = await canvasToBlob(canvas, "image/png");
    const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
    const w = canvas.width >= 256 ? 0 : canvas.width;
    const h = canvas.height >= 256 ? 0 : canvas.height;

    const total = 6 + 16 + pngBytes.length;
    const buf = new ArrayBuffer(total);
    const view = new DataView(buf);

    // ICONDIR (6 bytes)
    view.setUint16(0, 0, true); // reserved
    view.setUint16(2, 1, true); // type 1 = ICO
    view.setUint16(4, 1, true); // count = 1 image

    // ICONDIRENTRY (16 bytes)
    view.setUint8(6, w);
    view.setUint8(7, h);
    view.setUint8(8, 0);
    view.setUint8(9, 0);
    view.setUint16(10, 1, true);  // color planes
    view.setUint16(12, 32, true); // bits per pixel
    view.setUint32(14, pngBytes.length, true);
    view.setUint32(18, 22, true); // offset 6 + 16

    new Uint8Array(buf, 22).set(pngBytes);
    return new Blob([buf], { type: "image/x-icon" });
  }

  /* ---------------------------------------------------------------- files */
  async function addFiles(fileList) {
    if (busy || !fileList || !fileList.length) return;
    const files = Array.from(fileList).filter(isConvertibleImage);
    if (!files.length) {
      toast("Please choose valid image files (JPG, PNG, WEBP, HEIC, GIF, BMP, AVIF, SVG, ICO).", "err");
      return;
    }

    let added = 0;
    for (const file of files) {
      try {
        let workFile = file;
        let decoded;
        try {
          decoded = await decodeFileToDrawable(workFile);
        } catch (nativeErr) {
          if (!isHeicFile(file)) throw nativeErr;
          setStatus(`Decoding iPhone HEIC: ${file.name}…`);
          const heic2any = await loadHeic2Any();
          const out = await heic2any({ blob: file, toType: "image/png" });
          const pngBlob = Array.isArray(out) ? out[0] : out;
          workFile = new File([pngBlob], file.name, { type: "image/png" });
          decoded = await decodeFileToDrawable(workFile);
        }
        items.push({
          id: nextId++,
          file: workFile,
          name: file.name,
          srcExt: extLabel(file.name, file.type),
          size: file.size,
          width: Math.max(1, decoded.width),
          height: Math.max(1, decoded.height),
          srcUrl: decoded.url,
          status: "pending",
          outBlob: null,
          outUrl: null,
          outName: "",
          outSize: 0,
          outW: 0,
          outH: 0,
          note: isHeicFile(file) ? "iPhone HEIC decoded" : "",
        });
        added++;
      } catch (err) {
        toast(err.message || `Skipped ${file.name}`, "err");
      }
    }

    if (added) {
      renderAll();
      toast(`Added ${added} image${added === 1 ? "" : "s"}.`, "ok");
      setStatus(`${items.length} image${items.length === 1 ? "" : "s"} queued. Choose target format and click Convert.`);
    }
  }

  function removeItem(id) {
    if (busy) return;
    const idx = items.findIndex((x) => x.id === id);
    if (idx === -1) return;
    const it = items[idx];
    if (it.srcUrl) URL.revokeObjectURL(it.srcUrl);
    if (it.outUrl) URL.revokeObjectURL(it.outUrl);
    items.splice(idx, 1);
    renderAll();
  }

  function resetAll() {
    if (busy) return;
    for (const it of items) {
      if (it.srcUrl) URL.revokeObjectURL(it.srcUrl);
      if (it.outUrl) URL.revokeObjectURL(it.outUrl);
    }
    items = [];
    Object.assign(settings, DEFAULT_SETTINGS);
    saveSettings();
    $("#icv-bar").style.width = "0%";
    renderAll();
    setStatus("Ready. Drop images in any format and pick the output format you want.");
  }

  /* ---------------------------------------------------------------- convert */
  async function convertOne(it, fmtObj) {
    const decoded = await decodeFileToDrawable(it.file);
    try {
      let targetW, targetH;
      if (fmtObj.id === "ico") {
        const s = Number(settings.icoSize) || 256;
        targetW = s;
        targetH = s;
      } else {
        const scale = Number(settings.scale) / 100;
        targetW = Math.max(1, Math.round(decoded.width * scale));
        targetH = Math.max(1, Math.round(decoded.height * scale));
      }

      const canvas = el("canvas", { width: targetW, height: targetH });
      const ctx = canvas.getContext("2d", { alpha: !fmtObj.opaque });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      if (fmtObj.opaque) {
        ctx.fillStyle = settings.bg || "#ffffff";
        ctx.fillRect(0, 0, targetW, targetH);
      }

      if (fmtObj.id === "ico") {
        // Fit image proportionally centered inside square ICO canvas
        const ratio = Math.min(targetW / decoded.width, targetH / decoded.height);
        const dw = decoded.width * ratio;
        const dh = decoded.height * ratio;
        ctx.drawImage(decoded.img, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh);
      } else {
        ctx.drawImage(decoded.img, 0, 0, targetW, targetH);
      }

      let blob;
      if (fmtObj.id === "bmp") {
        blob = encodeBmpBlob(canvas);
      } else if (fmtObj.id === "ico") {
        blob = await encodeIcoBlob(canvas);
      } else {
        const q = fmtObj.lossy ? Number(settings.quality) / 100 : undefined;
        blob = await canvasToBlob(canvas, fmtObj.mime, q);
      }
      canvas.width = 0;
      canvas.height = 0;

      return { blob, width: targetW, height: targetH };
    } finally {
      URL.revokeObjectURL(decoded.url);
    }
  }

  async function startConversion() {
    if (busy || !items.length) return;
    busy = true;
    if (job) job.start();
    const fmtObj = TARGET_FORMATS.find((f) => f.id === settings.format) || TARGET_FORMATS[1];
    const fmtChanged = items.some((x) => x.status === "done" && x.outFmt !== fmtObj.label);
    const allDone = items.every((x) => x.status === "done");
    if (fmtChanged || allDone) {
      for (const x of items) {
        if (x.outUrl) { URL.revokeObjectURL(x.outUrl); x.outUrl = null; }
        x.outBlob = null; x.status = "waiting";
      }
    }
    const todo = items.filter((x) => x.status !== "done");
    renderAll();
    $("#icv-bar").style.width = `${Math.round(((items.length - todo.length) / items.length) * 100)}%`;

    let doneCount = 0;
    let failedCount = 0;
    let completed = items.length - todo.length;
    let idx = 0;
    let uiRaf = 0;
    const scheduleUi = () => {
      if (uiRaf) return;
      uiRaf = requestAnimationFrame(() => {
        uiRaf = 0;
        $("#icv-bar").style.width = `${Math.round((completed / items.length) * 100)}%`;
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
          setStatus(`Converting ${completed + 1} of ${items.length}: ${it.name} → ${fmtObj.label}…`);

          try {
            const res = await convertOne(it, fmtObj);
            it.outBlob = res.blob;
            it.outUrl = URL.createObjectURL(res.blob);
            it.outName = `${MF.stem(it.name)}.${fmtObj.ext}`;
            it.outFmt = fmtObj.label;
            it.outSize = res.blob.size;
            it.outW = res.width;
            it.outH = res.height;
            it.status = "done";
            doneCount++;
          } catch (err) {
            it.status = "failed";
            it.note = err.message || "Failed";
            failedCount++;
          }
          completed++;
          scheduleUi();
        }
      };
      await Promise.all(Array.from({ length: concurrency }, work));
      if (uiRaf) { cancelAnimationFrame(uiRaf); uiRaf = 0; }
      for (const x of items) if (x.status === "working") x.status = "waiting";

      if (job && job.isStopped()) {
        setStatus(`Stopped. ${items.filter((x) => x.status === "done").length} of ${items.length} converted.`);
        toast("Conversion stopped.", "info");
        return;
      }
      $("#icv-bar").style.width = "100%";

      if (doneCount) {
        const saved = items.filter((i) => i.status === "done").reduce((s, i) => s + Math.max(0, i.size - i.outSize), 0);
        MF.stats.record(doneCount, saved);
        setStatus(`Converted ${doneCount} image${doneCount === 1 ? "" : "s"} to ${fmtObj.label}${failedCount ? ` (${failedCount} failed)` : ""}.`);
        toast(`Converted ${doneCount} image${doneCount === 1 ? "" : "s"} to ${fmtObj.label}!`, "ok");
      } else {
        setStatus("Conversion finished with errors.");
      }
    } finally {
      if (job) job.finish();
      busy = false;
      renderAll();
    }
  }

  async function downloadAllZip() {
    const ready = items.filter((x) => x.outBlob);
    if (!ready.length) return;
    const btn = $("#icv-zip");
    if (btn) btn.disabled = true;
    try {
      const res = await MF.exportZip({
        items: ready.map((it) => ({ name: it.outName, blob: it.outBlob })),
        zipName: `makfast_converted_${settings.format}.zip`,
        onStatus: setStatus,
      });
      if (res.mode === "single" || res.mode === "stream") {
        toast(`Saved ZIP (${res.count} image${res.count === 1 ? "" : "s"}).`, "ok");
        setStatus(`ZIP downloaded (${formatSize(res.size)}).`);
      } else if (res.mode === "parts") {
        toast(`Downloaded ${res.parts} ZIP parts (${res.count} images).`, "ok");
        setStatus(`Downloaded ${res.parts} ZIP parts.`);
      }
    } catch (err) {
      toast("ZIP failed: " + (err.message || err), "err");
    } finally {
      renderControls();
    }
  }

  function previewCompareModal(it) {
    if (!it.outUrl) return;
    const fmtLabel = it.outFmt || (TARGET_FORMATS.find((f) => f.id === settings.format) || {}).label || settings.format.toUpperCase();
    const content = el("div", {}, [
      el("div", { class: "compare" }, [
        el("figure", {}, [
          el("img", { src: it.srcUrl, alt: it.name }),
          el("figcaption", {}, `Original (${it.srcExt}) · ${it.width} × ${it.height} px · ${formatSize(it.size)}`),
        ]),
        el("figure", {}, [
          el("img", { src: it.outUrl, alt: it.outName }),
          el("figcaption", {}, `Converted (${fmtLabel}) · ${it.outW} × ${it.outH} px · ${formatSize(it.outSize)}`),
        ]),
      ]),
      el("div", { style: { marginTop: "14px", textAlign: "right" } },
        el("button", {
          class: "btn primary small",
          type: "button",
          onclick: () => MF.download(it.outBlob, it.outName),
        }, `Download ${it.outName}`)
      ),
    ]);
    MF.modal(`${it.name} → ${it.outName}`, content);
  }

  /* ---------------------------------------------------------------- UI */
  function renderAll() {
    paintStats();
    renderControls();
    renderQueue();
  }

  function paintStats() {
    const done = items.filter((x) => x.status === "done");
    const fmtLabel = (TARGET_FORMATS.find((f) => f.id === settings.format) || {}).label || "PNG";
    const totalOut = done.reduce((a, x) => a + x.outSize, 0);
    $("#icv-stat-total").textContent = `${items.length}`;
    $("#icv-stat-target").textContent = fmtLabel;
    $("#icv-stat-done").textContent = `${done.length}`;
    $("#icv-stat-size").textContent = done.length ? formatSize(totalOut) : "—";
  }

  function renderControls() {
    const fmtObj = TARGET_FORMATS.find((f) => f.id === settings.format) || TARGET_FORMATS[1];
    for (const c of document.querySelectorAll("#icv-format .chip")) {
      c.classList.toggle("on", c.dataset.v === settings.format);
    }
    for (const c of document.querySelectorAll("#icv-scale .chip")) {
      c.classList.toggle("on", Number(c.dataset.v) === Number(settings.scale));
    }
    for (const c of document.querySelectorAll("#icv-ico-size .chip")) {
      c.classList.toggle("on", Number(c.dataset.v) === Number(settings.icoSize));
    }
    for (const c of document.querySelectorAll("#icv-bg .chip")) {
      c.classList.toggle("on", c.dataset.v === settings.bg);
    }

    $("#icv-quality-wrap").hidden = !fmtObj.lossy;
    $("#icv-quality").value = String(settings.quality);
    $("#icv-quality-val").textContent = `${settings.quality}%`;
    $("#icv-bg-wrap").hidden = !fmtObj.opaque;
    $("#icv-scale-wrap").hidden = fmtObj.id === "ico";
    $("#icv-ico-wrap").hidden = fmtObj.id !== "ico";

    $("#icv-start").disabled = busy || !items.length;
    const readyCount = items.filter((x) => x.outBlob).length;
    $("#icv-zip").disabled = busy || readyCount === 0;
    if ($("#icv-send")) $("#icv-send").disabled = busy || readyCount === 0;
  }

  function renderQueue() {
    const empty = $("#icv-empty");
    const list = $("#icv-list");
    if (!items.length) {
      empty.hidden = false;
      list.hidden = true;
      list.replaceChildren();
      return;
    }
    empty.hidden = true;
    list.hidden = false;

    const fmtLabel = (TARGET_FORMATS.find((f) => f.id === settings.format) || {}).label || "PNG";
    const rows = items.map((it) => {
      let badgeCls = "pill";
      let badgeText = `${it.srcExt} → ${fmtLabel}`;
      let sizeInfo = `${it.width} × ${it.height} px · ${formatSize(it.size)}`;

      if (it.status === "working") {
        badgeCls = "pill working";
        badgeText = "Converting";
      } else if (it.status === "done") {
        badgeCls = "pill done";
        badgeText = `${it.outFmt || fmtLabel} Ready`;
        sizeInfo = `${it.width}×${it.height} (${formatSize(it.size)}) → ${it.outW}×${it.outH} (${formatSize(it.outSize)})`;
      } else if (it.status === "failed") {
        badgeCls = "pill failed";
        badgeText = "Failed";
        sizeInfo = it.note || "Could not convert";
      }

      return el("div", { class: "qrow" + (it.status === "done" ? " done" : ""), onclick: () => { if (it.status === "done") previewCompareModal(it); } }, [
        el("img", { src: it.outUrl || it.srcUrl, alt: it.name }),
        el("div", { style: { minWidth: 0 } }, [
          el("div", { class: "name" }, it.outName || it.name),
          el("div", { class: "sizes" }, sizeInfo),
        ]),
        el("span", { class: badgeCls }, badgeText),
        el("div", { class: "row", onclick: (e) => e.stopPropagation() }, [
          it.outBlob
            ? el("button", {
                class: "btn primary small",
                type: "button",
                onclick: () => {
                  MF.download(it.outBlob, it.outName);
                  toast(`Downloaded ${it.outName}`, "ok");
                },
              }, "Download")
            : null,
          el("button", {
            class: "icon-btn",
            type: "button",
            title: "Remove image",
            disabled: busy,
            onclick: () => removeItem(it.id),
          }, "✕"),
        ]),
      ]);
    });
    list.replaceChildren(...rows);
  }

  const setStatus = (msg) => {
    const node = $("#icv-status");
    if (node) node.textContent = msg;
  };

  /* ---------------------------------------------------------------- mount */
  MF.registerReceiver("image-converter", "image", addFiles);
  MF.tool("image-converter", {
    mount() {
      const pick = async (dir) => addFiles(await MF.pickFiles({ accept: "image/*,.svg,.ico,.heic,.heif", multiple: true, directory: dir }));
      $("#icv-open").addEventListener("click", () => pick(false));
      $("#icv-open2").addEventListener("click", () => pick(false));
      $("#icv-folder").addEventListener("click", () => pick(true));
      $("#icv-clear").addEventListener("click", resetAll);
      $("#icv-start").addEventListener("click", startConversion);
      job = MF.createJob({ anchor: "#icv-start", onStatus: setStatus });
      $("#icv-zip").addEventListener("click", downloadAllZip);
      if ($("#icv-send")) $("#icv-send").addEventListener("click", () => {
        const ready = items.filter((x) => x.outBlob).map((x) => ({ blob: x.outBlob, name: x.outName }));
        MF.pickSendTarget("image", ready);
      });

      const fmtBox = $("#icv-format");
      for (const f of TARGET_FORMATS) {
        fmtBox.append(el("button", {
          class: "chip",
          type: "button",
          "data-v": f.id,
          onclick: () => {
            settings.format = f.id;
            saveSettings();
            paintStats();
            renderControls();
            renderQueue();
          },
        }, f.label));
      }

      const scaleBox = $("#icv-scale");
      for (const s of SCALES) {
        scaleBox.append(el("button", {
          class: "chip",
          type: "button",
          "data-v": String(s.id),
          onclick: () => { settings.scale = s.id; saveSettings(); renderControls(); },
        }, s.label));
      }

      const icoBox = $("#icv-ico-size");
      for (const sz of ICO_SIZES) {
        icoBox.append(el("button", {
          class: "chip",
          type: "button",
          "data-v": String(sz),
          onclick: () => { settings.icoSize = sz; saveSettings(); renderControls(); },
        }, `${sz}×${sz}`));
      }

      const bgBox = $("#icv-bg");
      for (const [val, label] of [["#ffffff", "White"], ["#000000", "Black"]]) {
        bgBox.append(el("button", {
          class: "chip",
          type: "button",
          "data-v": val,
          onclick: () => { settings.bg = val; saveSettings(); renderControls(); },
        }, label));
      }

      $("#icv-quality").addEventListener("input", (e) => {
        settings.quality = Number(e.target.value);
        saveSettings();
        renderControls();
      });

      MF.dropZone($("#icv-drop"), addFiles);
      const pSlot = el("div");
      const icPanel = $('.page[data-page="image-converter"] .tool-body > .panel.glass');
      if (icPanel) icPanel.prepend(pSlot);
      MF.renderPresetBar(pSlot, {
        scope: "image-converter",
        getData: () => ({ format: settings.format, quality: settings.quality, bg: settings.bg, scale: settings.scale, icoSize: settings.icoSize }),
        applyData: (d) => {
          Object.assign(settings, d);
          saveSettings();
          renderAll();
        },
      });
      renderAll();
      setStatus("Ready. Drop images in any format and pick the output format you want.");
    },
    onKey(e) {
      if (MF.typing()) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === "o") {
        e.preventDefault();
        $("#icv-open").click();
      }
    },
  });
})();
