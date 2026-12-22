/* Compress PDF: shrinks PDF file size locally in the browser by optimizing
   page resolution (DPI) and JPEG image compression via pdf.js + pdf-lib. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const PRESETS = [
    { id: "high", label: "High Quality", dpi: 180, quality: 82, note: "Crisp text & photos" },
    { id: "balanced", label: "Recommended", dpi: 130, quality: 68, note: "Best size vs clarity" },
    { id: "strong", label: "Extreme", dpi: 96, quality: 52, note: "Smallest file size" },
    { id: "custom", label: "Custom", dpi: 140, quality: 72, note: "Pick your own DPI & %" },
  ];
  const DEFAULT_SETTINGS = { preset: "balanced", dpi: 130, quality: 68 };

  let items = []; // [{id, name, size, bytes, doc, pageCount, encrypted, status, outBlob, outName, outSize}]
  let nextId = 1;
  let busy = false;
  let job = null;

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("pdf_compress", {}));
  const saveSettings = () => MF.store.set("pdf_compress", settings);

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
          `"${filename}" is password-protected. Enter the password to compress it locally.`),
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

  async function addFiles(fileList) {
    if (busy || !fileList || !fileList.length) return;
    const pdfs = Array.from(fileList).filter(MF.isPdf);
    if (!pdfs.length) {
      toast("Please choose one or more PDF files.", "err");
      return;
    }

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

      items.push({
        id: nextId++,
        name: file.name,
        size: file.size,
        bytes,
        doc,
        pageCount: doc.numPages,
        encrypted,
        status: "pending",
        outBlob: null,
        outName: MF.stem(file.name) + "_compressed.pdf",
        outSize: 0,
      });
      added++;
    }

    if (added) {
      renderAll();
      toast(`Added ${added} PDF file${added === 1 ? "" : "s"}.`, "ok");
      setStatus(`Ready to compress ${items.length} PDF${items.length === 1 ? "" : "s"}.`);
    }
  }

  function removeItem(id) {
    if (busy) return;
    const idx = items.findIndex((x) => x.id === id);
    if (idx === -1) return;
    try { items[idx].doc.destroy(); } catch (e) {}
    items.splice(idx, 1);
    renderAll();
  }

  function resetAll() {
    if (busy) return;
    for (const it of items) {
      try { it.doc.destroy(); } catch (e) {}
    }
    items = [];
    Object.assign(settings, DEFAULT_SETTINGS);
    saveSettings();
    $("#cp-bar").style.width = "0%";
    renderAll();
    setStatus("Ready. Add or drop PDFs to reduce file size locally.");
  }

  function canvasToJpgBytes(canvas, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        async (blob) => {
          if (!blob) { reject(new Error("JPEG compression failed.")); return; }
          resolve(new Uint8Array(await blob.arrayBuffer()));
        },
        "image/jpeg",
        quality
      );
    });
  }

  async function compressOne(it, dpi, qualityPct, onPageProgress) {
    const MAX_CANVAS_PIXELS = 16_000_000;
    const outDoc = await PDFLib.PDFDocument.create();
    const baseScale = dpi / 72;
    const q = qualityPct / 100;

    for (let p = 1; p <= it.pageCount; p++) {
      if (job && !(await job.checkpoint())) return null;
      onPageProgress(p, it.pageCount);
      const page = await it.doc.getPage(p);
      const baseVp = page.getViewport({ scale: 1 });
      let scale = baseScale;
      let renderVp = page.getViewport({ scale });
      const area = renderVp.width * renderVp.height;
      if (area > MAX_CANVAS_PIXELS) {
        scale *= Math.sqrt(MAX_CANVAS_PIXELS / area);
        renderVp = page.getViewport({ scale });
      }

      const canvas = el("canvas", {
        width: Math.max(1, Math.ceil(renderVp.width)),
        height: Math.max(1, Math.ceil(renderVp.height)),
      });
      const ctx = canvas.getContext("2d", { alpha: false });
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport: renderVp }).promise;
      const jpgBytes = await canvasToJpgBytes(canvas, q);
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup && page.cleanup();

      const embedded = await outDoc.embedJpg(jpgBytes);
      const pdfPage = outDoc.addPage([baseVp.width, baseVp.height]);
      pdfPage.drawImage(embedded, {
        x: 0,
        y: 0,
        width: baseVp.width,
        height: baseVp.height,
      });

      await new Promise((r) => setTimeout(r, 0));
    }

    const outBytes = await outDoc.save({ useObjectStreams: true });
    return new Blob([outBytes], { type: "application/pdf" });
  }

  async function startCompression() {
    if (busy || !items.length) return;
    busy = true;
    if (job) job.start();
    renderAll();
    $("#cp-bar").style.width = "0%";

    const dpi = Number(settings.dpi);
    const qualityPct = Number(settings.quality);
    const totalPages = items.reduce((a, x) => a + x.pageCount, 0);
    let donePagesOffset = 0;
    let compressedCount = 0;

    try {
      for (const it of items) {
        if (it.status === "done" || it.status === "optimal") {
          donePagesOffset += it.pageCount;
          compressedCount++;
          continue;
        }
        if (job && !(await job.checkpoint())) break;
        it.status = "working";
        renderQueue();

        const blob = await compressOne(it, dpi, qualityPct, (p, total) => {
          const overall = donePagesOffset + p;
          $("#cp-bar").style.width = `${Math.round((overall / Math.max(1, totalPages)) * 100)}%`;
          setStatus(`Compressing ${it.name} · Page ${p} of ${total}…`);
        });
        if (!blob || (job && job.isStopped())) {
          it.status = "pending";
          break;
        }
        donePagesOffset += it.pageCount;

        // If already smaller than compressed output (e.g., tiny text-only PDF), keep original bytes cleanly
        if (blob.size >= it.size) {
          it.outBlob = new Blob([it.bytes], { type: "application/pdf" });
          it.outSize = it.size;
          it.status = "optimal";
        } else {
          it.outBlob = blob;
          it.outSize = blob.size;
          it.status = "done";
        }
        compressedCount++;
        renderAll();
      }

      if (job && job.isStopped()) {
        setStatus(`Stopped. ${compressedCount} PDF${compressedCount === 1 ? "" : "s"} done.`);
        toast("Compression stopped.", "info");
        return;
      }
      const origTotal = items.reduce((a, x) => a + x.size, 0);
      const outTotal = items.reduce((a, x) => a + (x.outSize || x.size), 0);
      const saved = Math.max(0, origTotal - outTotal);
      MF.stats.record(compressedCount, saved);
      setStatus(`Finished ${compressedCount} PDF${compressedCount === 1 ? "" : "s"} · Saved ${formatSize(saved)} total.`);
      toast(`Compression complete! Saved ${formatSize(saved)}.`, "ok");
    } catch (err) {
      console.error(err);
      toast("Compression failed: " + (err.message || err), "err");
      setStatus("Compression error.");
    } finally {
      if (job) job.finish();
      busy = false;
      renderAll();
    }
  }

  async function downloadAllZip() {
    const ready = items.filter((x) => x.outBlob);
    if (!ready.length) return;
    const btn = $("#cp-zip");
    if (btn) btn.disabled = true;
    try {
      const res = await MF.exportZip({
        items: ready.map((it) => ({ name: it.outName, blob: it.outBlob })),
        zipName: "makfast_compressed_pdfs.zip",
        onStatus: setStatus,
      });
      if (res.mode === "single" || res.mode === "stream") {
        toast(`Downloaded ZIP (${res.count} PDF${res.count === 1 ? "" : "s"}).`, "ok");
        setStatus(`ZIP ready (${formatSize(res.size)}).`);
      } else if (res.mode === "parts") {
        toast(`Downloaded ${res.parts} ZIP parts (${res.count} PDFs).`, "ok");
        setStatus(`Downloaded ${res.parts} ZIP parts.`);
      }
    } catch (err) {
      toast("ZIP failed: " + (err.message || err), "err");
    } finally {
      renderControls();
    }
  }

  /* ---------------------------------------------------------------- UI */
  function renderAll() {
    paintStats();
    renderControls();
    renderQueue();
  }

  function paintStats() {
    const orig = items.reduce((a, x) => a + x.size, 0);
    const done = items.filter((x) => x.outBlob);
    const out = done.reduce((a, x) => a + x.outSize, 0);
    const origDone = done.reduce((a, x) => a + x.size, 0);
    const saved = Math.max(0, origDone - out);

    $("#cp-stat-files").textContent = `${items.length}`;
    $("#cp-stat-orig").textContent = formatSize(orig);
    $("#cp-stat-out").textContent = done.length ? formatSize(out) : "—";
    $("#cp-stat-saved").textContent = done.length ? formatSize(saved) : "0 B";
  }

  function renderControls() {
    for (const c of document.querySelectorAll("#cp-presets .chip")) {
      c.classList.toggle("on", c.dataset.v === settings.preset);
    }
    const presetObj = PRESETS.find((p) => p.id === settings.preset) || PRESETS[1];
    $("#cp-preset-note").textContent = `${presetObj.note} (${settings.dpi} DPI · ${settings.quality}% quality)`;

    const customWrap = $("#cp-custom-wrap");
    customWrap.hidden = settings.preset !== "custom";
    $("#cp-dpi").value = String(settings.dpi);
    $("#cp-dpi-val").textContent = `${settings.dpi} DPI`;
    $("#cp-quality").value = String(settings.quality);
    $("#cp-quality-val").textContent = `${settings.quality}%`;

    $("#cp-start").disabled = busy || !items.length;
    const readyCount = items.filter((x) => x.outBlob).length;
    $("#cp-zip").disabled = busy || readyCount === 0;
    if ($("#cp-send")) $("#cp-send").disabled = busy || readyCount === 0;
  }

  function renderQueue() {
    const empty = $("#cp-empty");
    const list = $("#cp-list");
    if (!items.length) {
      empty.hidden = false;
      list.hidden = true;
      list.replaceChildren();
      return;
    }
    empty.hidden = true;
    list.hidden = false;

    const rows = items.map((it) => {
      let badgeCls = "pill";
      let badgeText = "Queued";
      let sizeInfo = `${formatSize(it.size)} · ${it.pageCount} page${it.pageCount === 1 ? "" : "s"}`;

      if (it.status === "working") {
        badgeCls = "pill working";
        badgeText = "Compressing";
      } else if (it.status === "done") {
        const pct = Math.max(1, Math.round((1 - it.outSize / it.size) * 100));
        badgeCls = "pill done";
        badgeText = `-${pct}%`;
        sizeInfo = `${formatSize(it.size)} → ${formatSize(it.outSize)} · ${it.pageCount}p`;
      } else if (it.status === "optimal") {
        badgeCls = "pill done";
        badgeText = "Optimal";
        sizeInfo = `${formatSize(it.size)} (already compact) · ${it.pageCount}p`;
      }

      return el("div", { class: "qrow" }, [
        el("div", {
          style: {
            width: "40px", height: "40px", borderRadius: "9px",
            display: "grid", placeItems: "center",
            background: "color-mix(in srgb, var(--c-pdfcompress) 18%, transparent)",
            color: "var(--c-pdfcompress)", fontWeight: 800, fontSize: "11px",
          },
        }, "PDF"),
        el("div", { style: { minWidth: 0 } }, [
          el("div", { class: "name" }, it.name),
          el("div", { class: "sizes" }, sizeInfo),
        ]),
        el("span", { class: badgeCls }, badgeText),
        el("div", { class: "row" }, [
          it.outBlob
            ? el("button", {
                class: "btn primary small",
                type: "button",
                onclick: () => MF.download(it.outBlob, it.outName),
              }, "Download")
            : null,
          el("button", {
            class: "icon-btn",
            type: "button",
            title: "Remove PDF",
            disabled: busy,
            onclick: () => removeItem(it.id),
          }, "✕"),
        ]),
      ]);
    });
    list.replaceChildren(...rows);
  }

  const setStatus = (msg) => {
    const node = $("#cp-status");
    if (node) node.textContent = msg;
  };

  /* ---------------------------------------------------------------- mount */
  MF.registerReceiver("compress-pdf", "pdf", addFiles);
  MF.tool("compress-pdf", {
    mount() {
      const pick = async () => addFiles(await MF.pickFiles({ accept: "application/pdf,.pdf", multiple: true }));
      $("#cp-open").addEventListener("click", pick);
      $("#cp-open2").addEventListener("click", pick);
      $("#cp-clear").addEventListener("click", resetAll);
      $("#cp-start").addEventListener("click", startCompression);
      job = MF.createJob({ anchor: "#cp-start", onStatus: setStatus });
      $("#cp-zip").addEventListener("click", downloadAllZip);
      if ($("#cp-send")) $("#cp-send").addEventListener("click", () => {
        const ready = items.filter((x) => x.outBlob).map((x) => ({ blob: x.outBlob, name: x.outName }));
        MF.pickSendTarget("pdf", ready);
      });

      const presetBox = $("#cp-presets");
      for (const p of PRESETS) {
        presetBox.append(el("button", {
          class: "chip",
          type: "button",
          "data-v": p.id,
          onclick: () => {
            settings.preset = p.id;
            if (p.id !== "custom") {
              settings.dpi = p.dpi;
              settings.quality = p.quality;
            }
            saveSettings();
            renderControls();
          },
        }, p.label));
      }

      $("#cp-dpi").addEventListener("input", (e) => {
        settings.dpi = Number(e.target.value);
        saveSettings();
        renderControls();
      });
      $("#cp-quality").addEventListener("input", (e) => {
        settings.quality = Number(e.target.value);
        saveSettings();
        renderControls();
      });

      MF.dropZone($("#cp-drop"), addFiles);
      renderAll();
      setStatus("Ready. Add or drop PDFs to reduce file size locally.");
    },
    onKey(e) {
      if (MF.typing()) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === "o") {
        e.preventDefault();
        $("#cp-open").click();
      }
    },
  });
})();
