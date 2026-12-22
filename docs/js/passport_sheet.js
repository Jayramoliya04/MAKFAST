/* Passport Photo Print Sheet Maker: arrange 6, 8, 12, 16, 24, or 30 passport photos
   on an A4 (210x297mm) or 4x6 inch 300-DPI sheet with cut lines and Print-ready PDF/PNG/JPG export. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const DPI = 300;
  const mmToPx = (mm) => Math.round((mm / 25.4) * DPI);
  const mmToPt = (mm) => (mm / 25.4) * 72;

  const PHOTO_SIZES = [
    { id: "in-35x45", label: "India 3.5×4.5cm", wMm: 35, hMm: 45 },
    { id: "us-2x2", label: "Visa 2×2\"", wMm: 50.8, hMm: 50.8 },
    { id: "stamp-25x35", label: "Stamp 2.5×3.5cm", wMm: 25, hMm: 35 },
  ];
  const PAPER_SIZES = [
    { id: "a4", label: "A4 (210×297mm)", wMm: 210, hMm: 297 },
    { id: "4x6", label: "4×6 Photo Paper", wMm: 101.6, hMm: 152.4 },
  ];
  const COPY_COUNTS = [6, 8, 12, 16, 24, 30];
  const GAPS = [2, 4, 6];
  const DEFAULT_SETTINGS = {
    photoSize: "in-35x45",
    paperSize: "a4",
    copies: 12,
    gapMm: 4,
    cutLines: true,
    border: true,
    bgColor: "#FFFFFF",
  };

  let srcFile = null;
  let srcImg = null;
  let srcUrl = null;
  let srcW = 0;
  let srcH = 0;

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("passport_sheet", {}));
  const saveSettings = () => MF.store.set("passport_sheet", settings);

  function computeLayout() {
    const photo = PHOTO_SIZES.find((p) => p.id === settings.photoSize) || PHOTO_SIZES[0];
    const paper = PAPER_SIZES.find((p) => p.id === settings.paperSize) || PAPER_SIZES[0];
    const gapMm = Number(settings.gapMm) || 4;
    const marginMm = 8;

    const sheetW = mmToPx(paper.wMm);
    const sheetH = mmToPx(paper.hMm);
    const cellW = mmToPx(photo.wMm);
    const cellH = mmToPx(photo.hMm);
    const gapPx = mmToPx(gapMm);
    const marginPx = mmToPx(marginMm);

    const maxCols = Math.max(1, Math.floor((sheetW - marginPx * 2 + gapPx) / (cellW + gapPx)));
    const maxRows = Math.max(1, Math.floor((sheetH - marginPx * 2 + gapPx) / (cellH + gapPx)));
    const maxCap = maxCols * maxRows;
    const targetCopies = Math.min(Number(settings.copies) || 8, maxCap);
    const cols = Math.min(maxCols, targetCopies);
    const rows = Math.ceil(targetCopies / cols);

    return { photo, paper, sheetW, sheetH, cellW, cellH, gapPx, cols, rows, count: targetCopies, maxCap };
  }

  function renderSheetToCanvas(targetCanvas, scale = 1) {
    const L = computeLayout();
    const w = Math.max(1, Math.round(L.sheetW * scale));
    const h = Math.max(1, Math.round(L.sheetH * scale));
    targetCanvas.width = w;
    targetCanvas.height = h;
    const ctx = targetCanvas.getContext("2d");
    ctx.fillStyle = settings.bgColor || "#FFFFFF";
    ctx.fillRect(0, 0, w, h);

    if (!srcImg) return L;

    const cellW = L.cellW * scale;
    const cellH = L.cellH * scale;
    const gap = L.gapPx * scale;
    const gridW = L.cols * cellW + Math.max(0, L.cols - 1) * gap;
    const gridH = L.rows * cellH + Math.max(0, L.rows - 1) * gap;
    const startX = (w - gridW) / 2;
    const startY = Math.max(mmToPx(8) * scale, (h - gridH) / 2);

    // Cover-crop source portrait cleanly
    const sRatio = Math.max(L.cellW / srcW, L.cellH / srcH);
    const sw = L.cellW / sRatio;
    const sh = L.cellH / sRatio;
    const sx = (srcW - sw) / 2;
    const sy = Math.max(0, (srcH - sh) * 0.32); // Slight upper weight keeps head centered

    for (let idx = 0; idx < L.count; idx++) {
      const r = Math.floor(idx / L.cols);
      const c = idx % L.cols;
      const x = startX + c * (cellW + gap);
      const y = startY + r * (cellH + gap);

      ctx.drawImage(srcImg, sx, sy, sw, sh, x, y, cellW, cellH);

      if (settings.border) {
        ctx.save();
        ctx.strokeStyle = "#334155";
        ctx.lineWidth = Math.max(1, 2 * scale);
        ctx.strokeRect(x, y, cellW, cellH);
        ctx.restore();
      }

      if (settings.cutLines) {
        ctx.save();
        ctx.strokeStyle = "#94a3b8";
        ctx.lineWidth = Math.max(1, 1.5 * scale);
        ctx.setLineDash([Math.max(4, 10 * scale), Math.max(4, 8 * scale)]);
        const pad = gap * 0.45;
        ctx.strokeRect(x - pad, y - pad, cellW + pad * 2, cellH + pad * 2);
        ctx.restore();
      }
    }
    return L;
  }

  function decodeFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ img, w: img.naturalWidth || img.width, h: img.naturalHeight || img.height, url });
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Could not open ${file.name}`)); };
      img.src = url;
    });
  }

  async function openPhoto(fileList) {
    if (!fileList || !fileList.length) return;
    const file = Array.from(fileList).find(MF.isImage);
    if (!file) { toast("Please choose a valid photo (JPG, PNG, WEBP).", "err"); return; }

    try {
      const d = await decodeFile(file);
      if (srcUrl) URL.revokeObjectURL(srcUrl);
      srcFile = file;
      srcImg = d.img;
      srcUrl = d.url;
      srcW = d.w;
      srcH = d.h;
      paintAll();
      setStatus(`Loaded ${file.name} (${srcW}×${srcH}px). Sheet ready to print!`);
      toast("Passport print sheet updated!", "ok");
    } catch (err) {
      toast(err.message, "err");
    }
  }

  async function exportImage(fmt) {
    if (!srcImg) return;
    setStatus(`Rendering full 300 DPI ${fmt.toUpperCase()} sheet…`);
    const canvas = document.createElement("canvas");
    const L = renderSheetToCanvas(canvas, 1);
    const mime = fmt === "png" ? "image/png" : "image/jpeg";
    const blob = await new Promise((res) => canvas.toBlob(res, mime, fmt === "jpg" ? 0.95 : undefined));
    canvas.width = 0; canvas.height = 0;
    const name = `${MF.stem(srcFile.name)}_${L.paper.id}_${L.count}x.${fmt}`;
    MF.download(blob, name);
    MF.stats.record(1, 0);
    setStatus(`Saved ${name} (${formatSize(blob.size)})`);
    toast(`Downloaded ${name}!`, "ok");
  }

  async function exportPdf() {
    if (!srcImg) return;
    setStatus("Building exact physical-size print PDF…");
    const canvas = document.createElement("canvas");
    const L = renderSheetToCanvas(canvas, 1);
    const jpgBlob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.95));
    canvas.width = 0; canvas.height = 0;

    const jpgBytes = new Uint8Array(await jpgBlob.arrayBuffer());
    const doc = await PDFLib.PDFDocument.create();
    const pageW = mmToPt(L.paper.wMm);
    const pageH = mmToPt(L.paper.hMm);
    const page = doc.addPage([pageW, pageH]);
    const embedded = await doc.embedJpg(jpgBytes);
    page.drawImage(embedded, { x: 0, y: 0, width: pageW, height: pageH });
    const pdfBytes = await doc.save();

    const name = `${MF.stem(srcFile.name)}_${L.paper.id}_${L.count}x_print.pdf`;
    MF.download(new Blob([pdfBytes], { type: "application/pdf" }), name);
    MF.stats.record(1, 0);
    setStatus(`Saved ${name} (${formatSize(pdfBytes.byteLength)}) — print at 100% / Actual Size.`);
    toast(`Print-ready ${L.paper.id.toUpperCase()} PDF saved!`, "ok");
  }

  function resetAll() {
    if (srcUrl) URL.revokeObjectURL(srcUrl);
    srcFile = null; srcImg = null; srcUrl = null; srcW = 0; srcH = 0;
    const c = $("#pp-canvas");
    if (c) { c.width = 0; c.height = 0; }
    setStatus("Ready. Upload one portrait photo to generate an A4 or 4×6 print sheet.");
    paintAll();
  }

  function paintAll() {
    const has = !!srcImg;
    $("#pp-empty").hidden = has;
    $("#pp-preview-wrap").hidden = !has;
    $("#pp-pdf").disabled = !has;
    $("#pp-png").disabled = !has;
    $("#pp-jpg").disabled = !has;
    $("#pp-clear").disabled = !has;

    const L = has
      ? renderSheetToCanvas($("#pp-canvas"), 0.28)
      : computeLayout();

    $("#pp-stat-copies").textContent = `${L.count} (${L.cols}×${L.rows})`;
    $("#pp-stat-photo").textContent = L.photo.label.split(" ")[1] || L.photo.label;
    $("#pp-stat-paper").textContent = L.paper.id.toUpperCase();
    $("#pp-stat-res").textContent = `${L.sheetW}×${L.sheetH}`;

    for (const c of document.querySelectorAll("#pp-photo-sizes .chip")) c.classList.toggle("on", c.dataset.v === settings.photoSize);
    for (const c of document.querySelectorAll("#pp-paper-sizes .chip")) c.classList.toggle("on", c.dataset.v === settings.paperSize);
    for (const c of document.querySelectorAll("#pp-copies .chip")) {
      c.classList.toggle("on", Number(c.dataset.v) === Number(settings.copies));
      c.disabled = Number(c.dataset.v) > L.maxCap;
    }
    for (const c of document.querySelectorAll("#pp-gaps .chip")) c.classList.toggle("on", Number(c.dataset.v) === Number(settings.gapMm));
    $("#pp-cut").checked = !!settings.cutLines;
    $("#pp-border").checked = !!settings.border;
    $("#pp-info").textContent = has
      ? `${srcFile.name} · ${L.count} photos on ${L.paper.label} (${L.cols} cols × ${L.rows} rows @ 300 DPI)`
      : `Max capacity for ${L.paper.id.toUpperCase()}: ${L.maxCap} photos`;
  }

  const setStatus = (m) => { const n = $("#pp-status"); if (n) n.textContent = m; };

  MF.tool("passport-sheet", {
    mount() {
      const browse = async () => openPhoto(await MF.pickFiles({ accept: "image/*", multiple: false }));
      $("#pp-open").addEventListener("click", browse);
      $("#pp-open2").addEventListener("click", browse);
      $("#pp-clear").addEventListener("click", resetAll);
      $("#pp-pdf").addEventListener("click", exportPdf);
      $("#pp-png").addEventListener("click", () => exportImage("png"));
      $("#pp-jpg").addEventListener("click", () => exportImage("jpg"));

      const phHost = $("#pp-photo-sizes");
      for (const p of PHOTO_SIZES) {
        phHost.append(el("button", {
          class: "chip", type: "button", "data-v": p.id,
          onclick: () => { settings.photoSize = p.id; saveSettings(); paintAll(); },
        }, p.label));
      }

      const paHost = $("#pp-paper-sizes");
      for (const p of PAPER_SIZES) {
        paHost.append(el("button", {
          class: "chip", type: "button", "data-v": p.id,
          onclick: () => {
            settings.paperSize = p.id;
            const maxCap = computeLayout().maxCap;
            if (settings.copies > maxCap) settings.copies = COPY_COUNTS.filter((n) => n <= maxCap).pop() || maxCap;
            saveSettings();
            paintAll();
          },
        }, p.label));
      }

      const cpHost = $("#pp-copies");
      for (const n of COPY_COUNTS) {
        cpHost.append(el("button", {
          class: "chip", type: "button", "data-v": String(n),
          onclick: () => { settings.copies = n; saveSettings(); paintAll(); },
        }, `${n} Photos`));
      }

      const gpHost = $("#pp-gaps");
      for (const g of GAPS) {
        gpHost.append(el("button", {
          class: "chip", type: "button", "data-v": String(g),
          onclick: () => { settings.gapMm = g; saveSettings(); paintAll(); },
        }, `${g} mm`));
      }

      $("#pp-cut").addEventListener("change", (e) => { settings.cutLines = e.target.checked; saveSettings(); paintAll(); });
      $("#pp-border").addEventListener("change", (e) => { settings.border = e.target.checked; saveSettings(); paintAll(); });

      const pSlot = el("div");
      const ppPanel = $('.page[data-page="passport-sheet"] .tool-body > .panel.glass');
      if (ppPanel) ppPanel.prepend(pSlot);
      MF.renderPresetBar(pSlot, {
        scope: "passport-sheet",
        getData: () => ({ photoSize: settings.photoSize, paperSize: settings.paperSize, copies: settings.copies, gapMm: settings.gapMm, cutLines: settings.cutLines, border: settings.border }),
        applyData: (d) => { Object.assign(settings, d); saveSettings(); paintAll(); },
      });

      MF.dropZone($("#pp-drop"), openPhoto);
      paintAll();
    },
    onKey(e) {
      if (MF.typing()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); $("#pp-open").click(); }
    },
  });
  MF.registerReceiver("passport-sheet", "image", (files) => files[0] && openPhoto([files[0]]));
})();
