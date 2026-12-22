/* Extract PDF Images: pulls every embedded photo and graphic out of one or more
   PDF files in your browser using pdf.js + HTML5 Canvas + JSZip. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const FORMAT_MODES = [
    { id: "auto", label: "Auto (PNG / JPG)" },
    { id: "png", label: "PNG (Lossless)" },
    { id: "jpg", label: "JPG (95%)" },
  ];
  const DEFAULT_SETTINGS = { format: "auto", dedupe: true, skipTiny: true };

  let sources = [];       // [{id, name, size, bytes, doc, pageCount, encrypted}]
  let nextSourceId = 1;
  let extracted = [];     // [{id, filename, sourceName, pageNum, width, height, format, size, blob, url, selected, hasAlpha}]
  let nextImgId = 1;
  let busy = false;
  let resetToken = 0;
  let job = null;

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("extract_images", {}));
  const saveSettings = () => MF.store.set("extract_images", settings);

  function safeStem(filename) {
    const stem = MF.stem(filename || "document").trim() || "document";
    return stem.replace(/[^\w\-]+/g, "_").replace(/^[._]+|[._]+$/g, "").slice(0, 60) || "document";
  }

  function promptPassword(filename, message) {
    return new Promise((resolve) => {
      const input = el("input", {
        class: "field",
        type: "password",
        placeholder: "Enter PDF password",
        autocomplete: "off",
      });
      const errEl = el("p", { class: "hint", style: { color: "var(--danger)", marginTop: "8px" } }, message || "");
      let closeModal = null;
      const submit = () => { const v = input.value; if (closeModal) closeModal(); resolve(v); };
      const cancel = () => { if (closeModal) closeModal(); resolve(null); };
      const body = el("div", {}, [
        el("p", { style: { margin: "0 0 10px", color: "var(--text-2)" } },
          `"${filename}" is password-protected. Enter the password to unlock and extract embedded images.`),
        input,
        errEl,
        el("div", { class: "row", style: { marginTop: "14px", justifyContent: "flex-end" } }, [
          el("button", { class: "btn small", type: "button", onclick: cancel }, "Cancel"),
          el("button", { class: "btn primary small", type: "button", onclick: submit }, "Unlock PDF"),
        ]),
      ]);
      closeModal = MF.modal("Password-Protected PDF", body);
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
      setTimeout(() => input.focus(), 40);
    });
  }

  /* ---------------------------------------------------------------- add PDFs */
  async function addFiles(fileList, replace) {
    if (busy || !fileList || !fileList.length) return;
    const pdfs = Array.from(fileList).filter(MF.isPdf);
    if (!pdfs.length) {
      toast("Please choose one or more PDF files.", "err");
      return;
    }
    if (replace) clearSources();

    let added = 0;
    for (const file of pdfs) {
      if (file.size === 0) {
        toast(`"${file.name}" is empty and was skipped.`, "err");
        continue;
      }
      setStatus(`Inspecting ${file.name}…`);
      let bytes;
      try {
        bytes = new Uint8Array(await file.arrayBuffer());
      } catch (e) {
        toast(`Could not read "${file.name}".`, "err");
        continue;
      }
      const head = new TextDecoder("latin1").decode(bytes.slice(0, 1024));
      if (!head.includes("%PDF")) {
        toast(`"${file.name}" is not a valid PDF file.`, "err");
        continue;
      }

      let password = "";
      let encrypted = false;
      let doc = null;
      while (true) {
        try {
          doc = await pdfjsLib.getDocument({
            data: bytes.slice(),
            password: password || undefined,
            isEvalSupported: false,
          }).promise;
          break;
        } catch (err) {
          if (err && err.name === "PasswordException") {
            encrypted = true;
            const msg = err.code === 2 ? "Incorrect password. Please try again." : "";
            const pw = await promptPassword(file.name, msg);
            if (pw === null) { doc = null; break; }
            password = pw;
          } else {
            toast(`Could not open "${file.name}". It may be corrupted.`, "err");
            doc = null;
            break;
          }
        }
      }

      if (!doc || doc.numPages < 1) {
        if (doc) doc.destroy();
        continue;
      }

      sources.push({
        id: nextSourceId++,
        name: file.name,
        size: file.size,
        bytes,
        doc,
        pageCount: doc.numPages,
        encrypted,
      });
      added++;
    }

    if (added) {
      revokeExtracted();
      renderAll();
      toast(`Added ${added} PDF file${added === 1 ? "" : "s"}.`, "ok");
      setStatus(`Ready to extract embedded images from ${sources.length} PDF${sources.length === 1 ? "" : "s"}.`);
    } else if (!sources.length) {
      setStatus("Ready. Drop one or more PDFs to extract embedded images.");
    }
  }

  function removeSource(id) {
    if (busy) return;
    const idx = sources.findIndex((s) => s.id === id);
    if (idx === -1) return;
    try { sources[idx].doc.destroy(); } catch (e) {}
    sources.splice(idx, 1);
    revokeExtracted();
    renderAll();
    setStatus(sources.length ? `${sources.length} PDF file(s) ready.` : "Ready. Drop one or more PDFs to extract embedded images.");
  }

  function clearSources() {
    for (const s of sources) {
      try { s.doc.destroy(); } catch (e) {}
    }
    sources = [];
  }

  function revokeExtracted() {
    for (const item of extracted) {
      if (item.url) URL.revokeObjectURL(item.url);
    }
    extracted = [];
    if ($("#ex-gallery")) $("#ex-gallery").replaceChildren();
  }

  function resetAll() {
    resetToken++;
    if (job) job.stop();
    busy = false;
    clearSources();
    revokeExtracted();
    Object.assign(settings, DEFAULT_SETTINGS);
    saveSettings();
    $("#ex-bar").style.width = "0%";
    renderAll();
    setStatus("Ready. Upload or drop PDFs to extract every embedded photo and graphic.");
  }

  /* ---------------------------------------------------------------- extract */
  function getPdfObject(store, objId) {
    return new Promise((resolve) => {
      try {
        if (typeof store.has === "function" && store.has(objId)) {
          resolve(store.get(objId));
          return;
        }
      } catch (e) {}
      let settled = false;
      const timer = setTimeout(() => { if (!settled) { settled = true; resolve(null); } }, 2500);
      try {
        store.get(objId, (val) => {
          if (!settled) { settled = true; clearTimeout(timer); resolve(val); }
        });
      } catch (e) {
        if (!settled) { settled = true; clearTimeout(timer); resolve(null); }
      }
    });
  }

  function imageObjToCanvas(imgObj) {
    if (!imgObj) return null;
    const w = imgObj.width || (imgObj.bitmap && imgObj.bitmap.width) || 0;
    const h = imgObj.height || (imgObj.bitmap && imgObj.bitmap.height) || 0;
    if (w < 1 || h < 1) return null;

    const canvas = el("canvas", { width: w, height: h });
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    if (imgObj.bitmap) {
      ctx.drawImage(imgObj.bitmap, 0, 0, w, h);
    } else if (imgObj.data) {
      const src = imgObj.data;
      const rgba = new Uint8ClampedArray(w * h * 4);
      const kind = imgObj.kind;
      const ImageKind = pdfjsLib.ImageKind || { GRAYSCALE_1BPP: 1, RGB_24BPP: 2, RGBA_32BPP: 3 };

      if (kind === ImageKind.RGBA_32BPP || src.length === w * h * 4) {
        rgba.set(src.subarray(0, w * h * 4));
      } else if (kind === ImageKind.RGB_24BPP || src.length === w * h * 3) {
        for (let i = 0, j = 0; i < w * h * 3; i += 3, j += 4) {
          rgba[j] = src[i];
          rgba[j + 1] = src[i + 1];
          rgba[j + 2] = src[i + 2];
          rgba[j + 3] = 255;
        }
      } else if (kind === ImageKind.GRAYSCALE_1BPP) {
        // 1 bit per pixel packed MSB-first per row
        const rowBytes = Math.ceil(w / 8);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const byteVal = src[y * rowBytes + (x >> 3)];
            const bit = (byteVal >> (7 - (x & 7))) & 1;
            const c = bit ? 255 : 0;
            const p = (y * w + x) * 4;
            rgba[p] = c; rgba[p + 1] = c; rgba[p + 2] = c; rgba[p + 3] = 255;
          }
        }
      } else if (src.length === w * h) {
        // 8-bit grayscale
        for (let i = 0, j = 0; i < w * h; i++, j += 4) {
          const g = src[i];
          rgba[j] = g; rgba[j + 1] = g; rgba[j + 2] = g; rgba[j + 3] = 255;
        }
      } else {
        return null;
      }
      ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
    } else {
      return null;
    }

    // Detect if any pixel uses transparency
    let hasAlpha = false;
    try {
      const pixels = ctx.getImageData(0, 0, w, h).data;
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] < 252) { hasAlpha = true; break; }
      }
    } catch (e) {}

    return { canvas, width: w, height: h, hasAlpha };
  }

  function canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("Could not encode extracted image."))),
        mime,
        quality
      );
    });
  }

  async function hashBuffer(arrayBuffer) {
    try {
      if (crypto && crypto.subtle) {
        const digest = await crypto.subtle.digest("SHA-256", arrayBuffer);
        return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
      }
    } catch (e) {}
    const arr = new Uint8Array(arrayBuffer);
    let h = arr.length;
    for (let i = 0; i < arr.length; i += Math.max(1, Math.floor(arr.length / 64))) {
      h = (h * 31 + arr[i]) >>> 0;
    }
    return `${arr.length}_${h}`;
  }

  async function startExtraction() {
    if (busy || !sources.length) return;
    const runToken = resetToken;
    busy = true;
    if (job) job.start();
    revokeExtracted();
    renderAll();
    $("#ex-bar").style.width = "0%";

    const OPS = pdfjsLib.OPS;
    const totalPages = sources.reduce((acc, s) => acc + s.pageCount, 0);
    let scannedPages = 0;
    const seenHashes = new Set();
    const seenObjIds = new Set();
    const results = [];

    try {
      for (const src of sources) {
        const stem = safeStem(src.name);
        let imgCounterForDoc = 0;

        for (let pageNum = 1; pageNum <= src.pageCount; pageNum++) {
          if (runToken !== resetToken || (job && !(await job.checkpoint()))) break;
          scannedPages++;
          setStatus(`Scanning ${src.name} · Page ${pageNum} of ${src.pageCount}…`);
          $("#ex-bar").style.width = `${Math.round((scannedPages / Math.max(1, totalPages)) * 100)}%`;

          const page = await src.doc.getPage(pageNum);
          const opList = await page.getOperatorList();

          // Collect image references on this page
          const pageImages = [];
          for (let i = 0; i < opList.fnArray.length; i++) {
            const fn = opList.fnArray[i];
            const args = opList.argsArray[i];
            if (
              fn === OPS.paintImageXObject ||
              fn === OPS.paintImageXObjectRepeat ||
              fn === OPS.paintJpegXObject
            ) {
              const objId = args && args[0];
              if (typeof objId === "string") {
                pageImages.push({ kind: "ref", objId });
              }
            } else if (fn === OPS.paintInlineImageXObject) {
              const inlineObj = args && args[0];
              if (inlineObj) {
                pageImages.push({ kind: "inline", imgObj: inlineObj });
              }
            }
          }

          if (pageImages.some((x) => x.kind === "ref")) {
            // Render once at small viewport so pdf.js guarantees all XObject images are decoded into objs/commonObjs
            const vp = page.getViewport({ scale: 0.25 });
            const scratch = el("canvas", {
              width: Math.max(1, Math.ceil(vp.width)),
              height: Math.max(1, Math.ceil(vp.height)),
            });
            try {
              await page.render({ canvasContext: scratch.getContext("2d"), viewport: vp }).promise;
            } catch (e) {}
            scratch.width = 0;
            scratch.height = 0;
          }

          for (const entry of pageImages) {
            let imgObj = null;
            if (entry.kind === "inline") {
              imgObj = entry.imgObj;
            } else {
              const globalKey = `${src.id}:${entry.objId}`;
              if (settings.dedupe && seenObjIds.has(globalKey)) continue;
              seenObjIds.add(globalKey);
              const store = entry.objId.startsWith("g_") ? page.commonObjs : page.objs;
              imgObj = await getPdfObject(store, entry.objId);
            }

            const convertedCanvas = imageObjToCanvas(imgObj);
            if (!convertedCanvas) continue;
            const { canvas, width, height, hasAlpha } = convertedCanvas;

            if (settings.skipTiny && (width < 16 || height < 16)) {
              canvas.width = 0; canvas.height = 0;
              continue;
            }

            let outFmt = "PNG";
            let mime = "image/png";
            let ext = "png";
            let quality = undefined;

            if (settings.format === "jpg") {
              outFmt = "JPG"; mime = "image/jpeg"; ext = "jpg"; quality = 0.95;
            } else if (settings.format === "auto") {
              if (hasAlpha) {
                outFmt = "PNG"; mime = "image/png"; ext = "png";
              } else {
                // Keep lossless PNG for small/sharp icons and JPG for larger opaque photos
                const isPhoto = (width * height) >= 40000;
                if (isPhoto) {
                  outFmt = "JPG"; mime = "image/jpeg"; ext = "jpg"; quality = 0.95;
                } else {
                  outFmt = "PNG"; mime = "image/png"; ext = "png";
                }
              }
            }

            // If exporting as JPG, composite over white so no black transparency artifacts appear
            let finalCanvas = canvas;
            if (outFmt === "JPG" && hasAlpha) {
              const bgCanvas = el("canvas", { width, height });
              const bgCtx = bgCanvas.getContext("2d");
              bgCtx.fillStyle = "#ffffff";
              bgCtx.fillRect(0, 0, width, height);
              bgCtx.drawImage(canvas, 0, 0);
              canvas.width = 0; canvas.height = 0;
              finalCanvas = bgCanvas;
            }

            const blob = await canvasToBlob(finalCanvas, mime, quality);
            finalCanvas.width = 0;
            finalCanvas.height = 0;

            if (settings.dedupe) {
              const h = await hashBuffer(await blob.arrayBuffer());
              if (seenHashes.has(h)) continue;
              seenHashes.add(h);
            }

            imgCounterForDoc++;
            const filename = `${stem}_p${pageNum}_img_${String(imgCounterForDoc).padStart(3, "0")}.${ext}`;
            results.push({
              id: nextImgId++,
              filename,
              sourceName: src.name,
              pageNum,
              width,
              height,
              format: outFmt,
              size: blob.size,
              blob,
              url: URL.createObjectURL(blob),
              selected: true,
              hasAlpha,
            });
          }

          await new Promise((r) => setTimeout(r, 0));
        }
        if (runToken !== resetToken || (job && job.isStopped())) break;
      }

      if (runToken !== resetToken) return;
      if (job && job.isStopped()) {
        extracted = results;
        setStatus(`Stopped. ${results.length} image${results.length === 1 ? "" : "s"} extracted so far.`);
        toast("Extraction stopped.", "info");
        return;
      }
      extracted = results;
      if (results.length) {
        MF.stats.record(results.length, 0);
        const totalBytes = results.reduce((acc, r) => acc + r.size, 0);
        setStatus(`Extracted ${results.length} embedded image${results.length === 1 ? "" : "s"} (${formatSize(totalBytes)}).`);
        toast(`Extracted ${results.length} embedded image${results.length === 1 ? "" : "s"}!`, "ok");
      } else {
        setStatus("No embedded raster images found in the selected PDF(s). Try 'PDF to Image' to render full pages.");
        toast("No embedded photos or graphics found (text/vector-only PDF).", "info");
      }
    } catch (err) {
      console.error(err);
      toast("Extraction failed: " + (err.message || err), "err");
      setStatus("Extraction error.");
    } finally {
      if (job) job.finish();
      if (runToken === resetToken) {
        busy = false;
        renderAll();
      }
    }
  }

  /* ---------------------------------------------------------------- UI */
  function renderAll() {
    paintStats();
    paintControls();
    paintSourceList();
    paintGallery();
  }

  function paintStats() {
    const totalPages = sources.reduce((a, s) => a + s.pageCount, 0);
    const totalOutSize = extracted.reduce((a, r) => a + r.size, 0);
    $("#ex-stat-files").textContent = `${sources.length}`;
    $("#ex-stat-pages").textContent = `${totalPages}`;
    $("#ex-stat-count").textContent = `${extracted.length}`;
    $("#ex-stat-size").textContent = formatSize(totalOutSize);
  }

  function paintControls() {
    for (const c of document.querySelectorAll("#ex-format .chip")) {
      c.classList.toggle("on", c.dataset.v === settings.format);
    }
    $("#ex-dedupe").checked = !!settings.dedupe;
    $("#ex-skiptiny").checked = !!settings.skipTiny;
    $("#ex-extract").disabled = busy || !sources.length;
    const selCount = extracted.filter((x) => x.selected).length;
    $("#ex-zip").disabled = busy || selCount === 0;
    if ($("#ex-send")) $("#ex-send").disabled = busy || extracted.length === 0;
    $("#ex-zip-label").textContent = selCount ? `Download ZIP (${selCount})` : "Download ZIP";
    $("#ex-gallery-ctrls").hidden = !extracted.length;
  }

  function paintSourceList() {
    const host = $("#ex-files");
    if (!sources.length) {
      host.replaceChildren(el("div", { class: "hint", style: { margin: 0 } }, "No PDF files queued yet."));
      return;
    }
    const rows = sources.map((s) =>
      el("div", { class: "ex-file-row" }, [
        el("div", { class: "grow", style: { minWidth: 0 } }, [
          el("div", { class: "p2i-fname", title: s.name }, s.name),
          el("div", { class: "hint", style: { margin: "2px 0 0" } },
            `${formatSize(s.size)} · ${s.pageCount} page${s.pageCount === 1 ? "" : "s"}${s.encrypted ? " · Unlocked" : ""}`),
        ]),
        el("button", {
          class: "icon-btn",
          type: "button",
          title: `Remove ${s.name}`,
          onclick: () => removeSource(s.id),
        }, "✕"),
      ])
    );
    host.replaceChildren(...rows);
  }

  function paintGallery() {
    const empty = $("#ex-empty");
    const grid = $("#ex-gallery");

    if (!extracted.length) {
      empty.hidden = false;
      grid.hidden = true;
      if (sources.length) {
        $("#ex-empty-title").textContent = `${sources.length} PDF${sources.length === 1 ? "" : "s"} ready to extract`;
        $("#ex-empty-sub").textContent = "Click 'Extract Images' to pull every embedded photo and graphic at original resolution.";
        $("#ex-open2").hidden = true;
        $("#ex-run2").hidden = false;
      } else {
        $("#ex-empty-title").textContent = "Drop PDF files to extract embedded images";
        $("#ex-empty-sub").textContent = "Pulls out every embedded photo and graphic separately—unlike page rendering, text and backgrounds are excluded.";
        $("#ex-open2").hidden = false;
        $("#ex-run2").hidden = true;
      }
      return;
    }

    empty.hidden = true;
    grid.hidden = false;
    const cards = extracted.map((item) => {
      const card = el("div", { class: "p2i-card glass" + (item.selected ? " ex-sel" : "") }, [
        el("div", { class: "p2i-card-img ex-checker", onclick: () => previewModal(item) },
          el("img", { src: item.url, alt: item.filename })
        ),
        el("div", { class: "p2i-card-meta" }, [
          el("label", { class: "check", style: { fontWeight: 700, color: "var(--text)" } }, [
            el("input", {
              type: "checkbox",
              checked: item.selected ? true : null,
              onchange: (e) => {
                item.selected = e.target.checked;
                paintControls();
                card.classList.toggle("ex-sel", item.selected);
              },
            }),
            `Page ${item.pageNum}`,
          ]),
          el("span", { class: "pill done" }, item.format),
        ]),
        el("div", { class: "p2i-card-sub" }, `${item.width} × ${item.height} px · ${formatSize(item.size)}`),
        el("div", { class: "p2i-card-name", title: `${item.sourceName} · ${item.filename}` }, item.filename),
        el("div", { class: "row", style: { marginTop: "8px" } }, [
          el("button", { class: "btn small grow", type: "button", onclick: () => previewModal(item) }, "Preview"),
          el("button", {
            class: "btn primary small grow",
            type: "button",
            onclick: () => {
              MF.download(item.blob, item.filename);
              toast(`Downloaded ${item.filename}`, "ok");
            },
          }, "Download"),
        ]),
      ]);
      return card;
    });
    grid.replaceChildren(...cards);
  }

  function previewModal(item) {
    const content = el("div", { style: { textAlign: "center" } }, [
      el("div", { class: "ex-checker", style: { display: "inline-block", padding: "12px", borderRadius: "12px" } },
        el("img", {
          src: item.url,
          alt: item.filename,
          style: { maxWidth: "100%", maxHeight: "72vh", borderRadius: "8px", display: "block" },
        })
      ),
      el("p", { class: "hint", style: { marginTop: "10px" } },
        `${item.sourceName} · Page ${item.pageNum} · ${item.format} · ${item.width} × ${item.height} px · ${formatSize(item.size)}`),
      el("div", { style: { marginTop: "12px" } },
        el("button", {
          class: "btn primary small",
          type: "button",
          onclick: () => {
            MF.download(item.blob, item.filename);
            toast(`Downloaded ${item.filename}`, "ok");
          },
        }, "Download Image")
      ),
    ]);
    MF.modal(item.filename, content);
  }

  async function downloadZip() {
    const chosen = extracted.filter((x) => x.selected);
    if (!chosen.length) {
      toast("Select at least one image to download.", "info");
      return;
    }
    const btn = $("#ex-zip");
    if (btn) btn.disabled = true;
    try {
      const base = sources.length === 1 ? safeStem(sources[0].name) : "makfast_extracted";
      const zipName = `${base}_extracted_images.zip`;
      const res = await MF.exportZip({
        items: chosen.map((item) => ({ name: item.filename, blob: item.blob })),
        zipName,
        onStatus: setStatus,
      });
      if (res.mode === "single" || res.mode === "stream") {
        setStatus(`ZIP downloaded: ${zipName} (${formatSize(res.size)}).`);
        toast(`Downloaded ${zipName} (${res.count} image${res.count === 1 ? "" : "s"}).`, "ok");
      } else if (res.mode === "parts") {
        setStatus(`Downloaded ${res.parts} ZIP parts (${res.count} images).`);
        toast(`Downloaded ${res.parts} ZIP parts (${res.count} images).`, "ok");
      }
    } catch (err) {
      toast("ZIP failed: " + (err.message || err), "err");
    } finally {
      paintControls();
    }
  }

  const setStatus = (msg) => {
    const node = $("#ex-status");
    if (node) node.textContent = msg;
  };

  /* ---------------------------------------------------------------- mount */
  MF.registerReceiver("extract-images", "pdf", (files) => addFiles(files, false));
  MF.tool("extract-images", {
    mount() {
      const pick = async (replace) => addFiles(await MF.pickFiles({ accept: "application/pdf,.pdf", multiple: true }), replace);
      $("#ex-open").addEventListener("click", () => pick(false));
      $("#ex-open2").addEventListener("click", () => pick(false));
      $("#ex-add").addEventListener("click", () => pick(false));
      $("#ex-clear").addEventListener("click", resetAll);
      job = MF.createJob({ anchor: "#ex-extract", onStatus: setStatus });
      $("#ex-extract").addEventListener("click", startExtraction);
      $("#ex-run2").addEventListener("click", startExtraction);
      $("#ex-zip").addEventListener("click", downloadZip);
      if ($("#ex-send")) $("#ex-send").addEventListener("click", () => {
        const sel = extracted.filter((x) => x.selected);
        const list = (sel.length ? sel : extracted).map((x) => ({ blob: x.blob, name: x.filename }));
        MF.pickSendTarget("image", list);
      });

      const fmtHost = $("#ex-format");
      for (const f of FORMAT_MODES) {
        fmtHost.append(el("button", {
          class: "chip",
          type: "button",
          "data-v": f.id,
          onclick: () => {
            settings.format = f.id;
            saveSettings();
            paintControls();
          },
        }, f.label));
      }

      $("#ex-dedupe").addEventListener("change", (e) => {
        settings.dedupe = e.target.checked;
        saveSettings();
      });
      $("#ex-skiptiny").addEventListener("change", (e) => {
        settings.skipTiny = e.target.checked;
        saveSettings();
      });

      $("#ex-sel-all").addEventListener("click", () => {
        for (const item of extracted) item.selected = true;
        renderAll();
      });
      $("#ex-sel-none").addEventListener("click", () => {
        for (const item of extracted) item.selected = false;
        renderAll();
      });

      MF.dropZone($("#ex-drop"), (files) => addFiles(files, false));
      MF.dropZone($("#ex-upload-zone"), (files) => addFiles(files, false));

      renderAll();
      setStatus("Ready. Upload or drop PDFs to extract every embedded photo and graphic.");
    },
    onKey(e) {
      if (MF.typing()) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === "o") {
        e.preventDefault();
        $("#ex-open").click();
      }
    },
  });
})();
