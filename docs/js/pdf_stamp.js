/* PDF Page Numbers & Watermark: stamp vector page numbers (1/10, Page 1)
   and diagonal/corner text watermarks onto every PDF page locally. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";

  const NUM_POSITIONS = [
    { id: "bc", label: "Bottom Center" },
    { id: "br", label: "Bottom Right" },
    { id: "bl", label: "Bottom Left" },
    { id: "tr", label: "Top Right" },
    { id: "tc", label: "Top Center" },
    { id: "off", label: "Off" },
  ];
  const NUM_STYLES = [
    { id: "num", label: "1" },
    { id: "page", label: "Page 1" },
    { id: "of", label: "Page 1 of N" },
    { id: "slash", label: "1 / N" },
  ];
  const WM_COLORS = ["#DC2626", "#4F46E5", "#0F172A", "#059669", "#64748B"];

  let pdfDoc = null;
  let pdfBytes = null;
  let pdfName = "";
  let pageCount = 0;
  let currentPage = 1;
  let lastOutBlob = null;
  let lastOutName = "";
  let busy = false;
  let job = null;
  let renderTask = null;
  let renderSeq = 0;

  const DEFAULT_SETTINGS = {
    numPos: "bc",
    numStyle: "of",
    numStart: 1,
    numSize: 11,
    wmText: "CONFIDENTIAL",
    wmColor: "#DC2626",
    wmOpacity: 22,
    wmSize: 48,
  };
  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("pdf_stamp", {}));
  const saveSettings = () => MF.store.set("pdf_stamp", settings);

  function formatPageLabel(idxZeroBased) {
    const n = (Number(settings.numStart) || 1) + idxZeroBased;
    const total = (Number(settings.numStart) || 1) + pageCount - 1;
    if (settings.numStyle === "num") return `${n}`;
    if (settings.numStyle === "page") return `Page ${n}`;
    if (settings.numStyle === "slash") return `${n} / ${total}`;
    return `Page ${n} of ${total}`;
  }

  function hexToRgb01(hex) {
    const h = String(hex || "#DC2626").replace("#", "");
    const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
    if (Number.isNaN(n)) return [0.86, 0.15, 0.15];
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  async function openPdfFiles(fileList) {
    if (busy || !fileList || !fileList.length) return;
    const file = Array.from(fileList).find(MF.isPdf);
    if (!file) { toast("Please choose a valid PDF file.", "err"); return; }

    let bytes;
    try { bytes = new Uint8Array(await file.arrayBuffer()); }
    catch (e) { toast("Could not read PDF file.", "err"); return; }

    if (!new TextDecoder("latin1").decode(bytes.slice(0, 1024)).includes("%PDF")) {
      toast("Invalid PDF document.", "err"); return;
    }

    let doc;
    try {
      doc = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
    } catch (err) {
      toast(err && err.name === "PasswordException"
        ? "Encrypted PDFs cannot be stamped in the browser. Unlock the PDF first."
        : "Could not open PDF. It may be corrupted.", "err");
      return;
    }

    try {
      await PDFLib.PDFDocument.load(bytes);
    } catch (err) {
      try { doc.destroy(); } catch (e) {}
      toast("Encrypted PDFs cannot be modified safely. Unlock the PDF first.", "err");
      return;
    }

    clearPdf();
    pdfDoc = doc;
    pdfBytes = bytes;
    pdfName = file.name;
    pageCount = doc.numPages;
    currentPage = 1;
    lastOutName = MF.stem(file.name) + "_stamped.pdf";
    renderAll();
    await renderPreview();
    toast(`Loaded ${pdfName} (${pageCount} pages).`, "ok");
  }

  function clearPdf() {
    if (pdfDoc) { try { pdfDoc.destroy(); } catch (e) {} pdfDoc = null; }
    pdfBytes = null; pdfName = ""; pageCount = 0; currentPage = 1;
    lastOutBlob = null; lastOutName = "";
  }

  function resetAll() {
    if (busy) return;
    clearPdf();
    Object.assign(settings, DEFAULT_SETTINGS);
    saveSettings();
    if ($("#ps-num-start")) $("#ps-num-start").value = String(settings.numStart);
    if ($("#ps-wm-text")) $("#ps-wm-text").value = settings.wmText;
    $("#ps-bar").style.width = "0%";
    renderAll();
    renderPreview();
    setStatus("Ready. Open a PDF to preview page numbers and watermarks.");
  }

  async function renderPreview() {
    const seq = ++renderSeq;
    if (renderTask) {
      try { renderTask.cancel(); } catch (e) {}
      try { await renderTask.promise; } catch (e) {}
      renderTask = null;
    }
    if (seq !== renderSeq) return;
    const canvas = $("#ps-canvas");
    if (!pdfDoc) { canvas.width = 0; canvas.height = 0; return; }
    const page = await pdfDoc.getPage(currentPage);
    if (seq !== renderSeq || !pdfDoc) return;
    const base = page.getViewport({ scale: 1 });
    const wrapW = Math.max(320, ($("#ps-drop").clientWidth || 680) - 36);
    const scale = Math.min(wrapW / base.width, 1.45);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const vp = page.getViewport({ scale: scale * dpr });

    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    canvas.style.width = Math.round(vp.width / dpr) + "px";
    canvas.style.height = Math.round(vp.height / dpr) + "px";

    const ctx = canvas.getContext("2d");
    const task = page.render({ canvasContext: ctx, viewport: vp });
    renderTask = task;
    try { await task.promise; }
    catch (err) { if (!(err && err.name === "RenderingCancelledException")) throw err; return; }
    finally { if (renderTask === task) renderTask = null; }
    if (seq !== renderSeq) return;

    // Draw simulated watermark preview in CSS-pixel scaled PDF coordinates
    const s = scale * dpr;
    const w = canvas.width, h = canvas.height;
    const wm = (settings.wmText || "").trim();
    if (wm) {
      ctx.save();
      ctx.globalAlpha = Math.max(0.05, Math.min(0.95, Number(settings.wmOpacity) / 100));
      ctx.fillStyle = settings.wmColor;
      ctx.font = `700 ${Math.round(settings.wmSize * s)}px Helvetica, Arial, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.translate(w / 2, h / 2);
      ctx.rotate(-Math.PI / 4);
      ctx.fillText(wm, 0, 0);
      ctx.restore();
    }

    if (settings.numPos !== "off") {
      const label = formatPageLabel(currentPage - 1);
      const pad = 22 * s;
      const fs = Math.round(settings.numSize * s);
      ctx.save();
      ctx.fillStyle = "#1E293B";
      ctx.font = `700 ${fs}px Helvetica, Arial, sans-serif`;
      let x = w / 2, y = h - pad;
      ctx.textAlign = "center"; ctx.textBaseline = "bottom";
      if (settings.numPos === "br") { x = w - pad; ctx.textAlign = "right"; }
      else if (settings.numPos === "bl") { x = pad; ctx.textAlign = "left"; }
      else if (settings.numPos === "tr") { x = w - pad; y = pad; ctx.textAlign = "right"; ctx.textBaseline = "top"; }
      else if (settings.numPos === "tc") { x = w / 2; y = pad; ctx.textAlign = "center"; ctx.textBaseline = "top"; }
      ctx.fillText(label, x, y);
      ctx.restore();
    }
  }

  // Transform visual (vx from left, vyBottom from visual bottom) + text angle into unrotated pdf-lib coords
  function mapVisualText(box, rot, vx, vyBottom, visualDeg) {
    const vyTop = ((rot === 90 || rot === 270) ? box.width : box.height) - vyBottom;
    let x, y;
    if (rot === 90) { x = box.x + vyTop; y = box.y + vx; }
    else if (rot === 180) { x = box.x + box.width - vx; y = box.y + vyTop; }
    else if (rot === 270) { x = box.x + box.width - vyTop; y = box.y + box.height - vx; }
    else { x = box.x + vx; y = box.y + vyBottom; }
    return { x, y, rotate: PDFLib.degrees((rot + visualDeg + 360) % 360) };
  }

  async function saveStampedPdf() {
    if (busy || !pdfBytes) return;
    const wm = (settings.wmText || "").trim();
    if (settings.numPos === "off" && !wm) {
      toast("Turn on Page Numbers or enter a Watermark text first.", "info");
      return;
    }
    busy = true;
    if (job) job.start();
    renderControls();
    $("#ps-bar").style.width = "15%";
    setStatus("Stamping PDF pages…");

    try {
      const outDoc = await PDFLib.PDFDocument.load(pdfBytes);
      const font = await outDoc.embedFont(PDFLib.StandardFonts.HelveticaBold);
      const pages = outDoc.getPages();
      const [r, g, b] = hexToRgb01(settings.wmColor);
      const wmRgb = PDFLib.rgb(r, g, b);
      const numRgb = PDFLib.rgb(0.12, 0.16, 0.23);
      const wmOpacity = Math.max(0.05, Math.min(0.95, Number(settings.wmOpacity) / 100));

      for (let i = 0; i < pages.length; i++) {
        if (job && !(await job.checkpoint())) break;
        const page = pages[i];
        const box = (typeof page.getCropBox === "function" ? page.getCropBox() : null) || page.getMediaBox();
        const rot = (((page.getRotation && page.getRotation().angle) || 0) % 360 + 360) % 360;
        const visW = (rot === 90 || rot === 270) ? box.height : box.width;
        const visH = (rot === 90 || rot === 270) ? box.width : box.height;

        if (wm) {
          const fs = Number(settings.wmSize) || 48;
          const tw = font.widthOfTextAtSize(wm, fs);
          const diagDeg = 45;
          const rad = (diagDeg * Math.PI) / 180;
          const vCx = visW / 2 - (tw / 2) * Math.cos(rad);
          const vCy = visH / 2 - (tw / 2) * Math.sin(rad);
          const pos = mapVisualText(box, rot, vCx, vCy, diagDeg);
          page.drawText(wm, {
            x: pos.x,
            y: pos.y,
            size: fs,
            font,
            color: wmRgb,
            opacity: wmOpacity,
            rotate: pos.rotate,
          });
        }

        if (settings.numPos !== "off") {
          const label = formatPageLabel(i);
          const fs = Number(settings.numSize) || 11;
          const tw = font.widthOfTextAtSize(label, fs);
          const pad = 22;
          let vx = (visW - tw) / 2, vy = pad;
          if (settings.numPos === "br") vx = Math.max(pad, visW - pad - tw);
          else if (settings.numPos === "bl") vx = pad;
          else if (settings.numPos === "tr") { vx = Math.max(pad, visW - pad - tw); vy = Math.max(pad, visH - pad - fs); }
          else if (settings.numPos === "tc") { vx = (visW - tw) / 2; vy = Math.max(pad, visH - pad - fs); }
          const pos = mapVisualText(box, rot, vx, vy, 0);
          page.drawText(label, { x: pos.x, y: pos.y, size: fs, font, color: numRgb, rotate: pos.rotate });
        }

        $("#ps-bar").style.width = `${Math.round(20 + ((i + 1) / pages.length) * 80)}%`;
        await new Promise((r) => setTimeout(r, 0));
      }

      if (job && job.isStopped()) {
        $("#ps-bar").style.width = "0%";
        setStatus("Stopped.");
        toast("Stopped.", "info");
        return;
      }
      const outBytes = await outDoc.save();
      lastOutBlob = new Blob([outBytes], { type: "application/pdf" });
      MF.download(lastOutBlob, lastOutName);
      MF.stats.record(1, 0);
      setStatus(`Saved ${lastOutName} (${pages.length} page${pages.length === 1 ? "" : "s"} · ${formatSize(lastOutBlob.size)}).`);
      toast(`Downloaded ${lastOutName}!`, "ok");
    } catch (err) {
      console.error(err);
      toast("Failed to stamp PDF: " + (err.message || err), "err");
      setStatus("Failed.");
    } finally {
      if (job) job.finish();
      busy = false;
      renderAll();
    }
  }

  function renderAll() {
    $("#ps-stat-pages").textContent = `${pageCount}`;
    $("#ps-stat-size").textContent = pdfBytes ? formatSize(pdfBytes.byteLength) : "0 B";
    $("#ps-stat-num").textContent = NUM_POSITIONS.find((p) => p.id === settings.numPos)?.label || "Off";
    $("#ps-stat-wm").textContent = (settings.wmText || "").trim() ? "Active" : "Off";
    renderControls();
  }

  function renderControls() {
    for (const c of document.querySelectorAll("#ps-num-pos .chip")) c.classList.toggle("on", c.dataset.v === settings.numPos);
    for (const c of document.querySelectorAll("#ps-num-style .chip")) c.classList.toggle("on", c.dataset.v === settings.numStyle);
    for (const c of document.querySelectorAll("#ps-wm-color .sp-swatch")) c.classList.toggle("on", c.dataset.v === settings.wmColor);
    $("#ps-wm-opacity").value = String(settings.wmOpacity);
    $("#ps-wm-opacity-val").textContent = `${settings.wmOpacity}%`;
    $("#ps-wm-size").value = String(settings.wmSize);
    $("#ps-wm-size-val").textContent = `${settings.wmSize} pt`;

    const has = !!pdfDoc;
    $("#ps-empty").hidden = has;
    $("#ps-preview-wrap").hidden = !has;
    $("#ps-prev").disabled = !has || currentPage <= 1;
    $("#ps-next").disabled = !has || currentPage >= pageCount;
    $("#ps-page-ind").textContent = has ? `Page ${currentPage} of ${pageCount}` : "No PDF";
    $("#ps-save").disabled = busy || !has;
    $("#ps-send").disabled = busy || !lastOutBlob;
  }

  const setStatus = (m) => { const n = $("#ps-status"); if (n) n.textContent = m; };

  MF.registerReceiver("pdf-watermark", "pdf", (files) => files[0] && openPdfFiles([files[0]]));

  MF.tool("pdf-watermark", {
    mount() {
      const pick = async () => openPdfFiles(await MF.pickFiles({ accept: ".pdf,application/pdf", multiple: false }));
      $("#ps-open").addEventListener("click", pick);
      $("#ps-open2").addEventListener("click", pick);
      $("#ps-clear").addEventListener("click", resetAll);
      $("#ps-save").addEventListener("click", saveStampedPdf);
      job = MF.createJob({ anchor: "#ps-save", onStatus: setStatus });
      $("#ps-send").addEventListener("click", () => {
        if (lastOutBlob) MF.pickSendTarget("pdf", [{ blob: lastOutBlob, name: lastOutName }]);
      });
      $("#ps-prev").addEventListener("click", async () => { if (currentPage > 1) { currentPage--; renderControls(); await renderPreview(); } });
      $("#ps-next").addEventListener("click", async () => { if (currentPage < pageCount) { currentPage++; renderControls(); await renderPreview(); } });

      const np = $("#ps-num-pos");
      for (const p of NUM_POSITIONS) {
        np.append(el("button", { class: "chip", type: "button", "data-v": p.id, onclick: () => { settings.numPos = p.id; saveSettings(); renderAll(); renderPreview(); } }, p.label));
      }
      const ns = $("#ps-num-style");
      for (const s of NUM_STYLES) {
        ns.append(el("button", { class: "chip", type: "button", "data-v": s.id, onclick: () => { settings.numStyle = s.id; saveSettings(); renderAll(); renderPreview(); } }, s.label));
      }
      const wc = $("#ps-wm-color");
      for (const col of WM_COLORS) {
        wc.append(el("button", { class: "sp-swatch", type: "button", "data-v": col, style: { background: col }, onclick: () => { settings.wmColor = col; saveSettings(); renderAll(); renderPreview(); } }));
      }

      $("#ps-num-start").value = String(settings.numStart);
      $("#ps-num-start").addEventListener("input", () => {
        settings.numStart = Math.max(1, Math.round(Number($("#ps-num-start").value) || 1));
        saveSettings(); renderPreview();
      });
      $("#ps-wm-text").value = settings.wmText;
      $("#ps-wm-text").addEventListener("input", (e) => {
        settings.wmText = e.target.value;
        saveSettings(); renderAll(); renderPreview();
      });
      $("#ps-wm-opacity").addEventListener("input", (e) => {
        settings.wmOpacity = Number(e.target.value);
        saveSettings(); renderControls(); renderPreview();
      });
      $("#ps-wm-size").addEventListener("input", (e) => {
        settings.wmSize = Number(e.target.value);
        saveSettings(); renderControls(); renderPreview();
      });

      MF.dropZone($("#ps-drop"), openPdfFiles);
      const pSlot = el("div");
      const sPanel = $('.page[data-page="pdf-watermark"] .tool-body > .panel.glass');
      if (sPanel) sPanel.prepend(pSlot);
      MF.renderPresetBar(pSlot, {
        scope: "pdf-watermark",
        getData: () => ({
          numPos: settings.numPos, numStyle: settings.numStyle, numStart: settings.numStart,
          wmText: settings.wmText, wmColor: settings.wmColor, wmOpacity: settings.wmOpacity, wmSize: settings.wmSize,
        }),
        applyData: (d) => {
          Object.assign(settings, d);
          saveSettings();
          $("#ps-num-start").value = String(settings.numStart);
          $("#ps-wm-text").value = settings.wmText || "";
          renderAll();
          renderPreview();
        },
      });
      renderAll();
      setStatus("Ready. Open a PDF to add page numbers and watermarks.");
    },
    onKey(e) {
      if (MF.typing()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); $("#ps-open").click(); }
    },
  });
})();
