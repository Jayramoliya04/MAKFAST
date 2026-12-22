/* Images to PDF: combine JPG, PNG, WEBP, BMP, GIF, and AVIF images into a
   single PDF document locally using Canvas + pdf-lib. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const PAGE_SIZES = [
    { id: "auto", label: "Auto (Fit Image)" },
    { id: "a4", label: "A4" },
    { id: "letter", label: "Letter" },
  ];
  const ORIENTATIONS = [
    { id: "auto", label: "Auto" },
    { id: "portrait", label: "Portrait" },
    { id: "landscape", label: "Landscape" },
  ];
  const MARGINS = [
    { id: 0, label: "None" },
    { id: 20, label: "Small" },
    { id: 42, label: "Medium" },
  ];
  const DEFAULT_SETTINGS = { pageSize: "a4", orientation: "auto", margin: 20, quality: 90 };

  let items = []; // [{id, file, name, size, width, height, url}]
  let nextId = 1;
  let busy = false;
  let lastPdfBlob = null;
  let lastPdfName = "images.pdf";
  let job = null;

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("img2pdf", {}));
  const saveSettings = () => MF.store.set("img2pdf", settings);

  async function addImages(fileList) {
    if (busy || !fileList || !fileList.length) return;
    const imgs = Array.from(fileList).filter(MF.isImage);
    if (!imgs.length) {
      toast("Please choose valid image files (JPG, PNG, WEBP, BMP, GIF, AVIF).", "err");
      return;
    }

    let added = 0;
    for (const file of imgs) {
      try {
        const bitmap = await createImageBitmap(file);
        const width = bitmap.width;
        const height = bitmap.height;
        bitmap.close();
        items.push({
          id: nextId++,
          file,
          name: file.name,
          size: file.size,
          width,
          height,
          url: URL.createObjectURL(file),
        });
        added++;
      } catch (e) {
        toast(`Could not load "${file.name}".`, "err");
      }
    }

    if (added) {
      lastPdfBlob = null;
      if (items.length === 1 && $("#i2p-name").value === "images.pdf") {
        $("#i2p-name").value = MF.stem(items[0].name) + ".pdf";
      }
      renderAll();
      toast(`Added ${added} image${added === 1 ? "" : "s"}.`, "ok");
      setStatus(`${items.length} image${items.length === 1 ? "" : "s"} ready to merge into PDF.`);
    }
  }

  function removeItem(id) {
    if (busy) return;
    const idx = items.findIndex((x) => x.id === id);
    if (idx === -1) return;
    if (items[idx].url) URL.revokeObjectURL(items[idx].url);
    items.splice(idx, 1);
    lastPdfBlob = null;
    renderAll();
  }

  function moveItem(id, delta) {
    if (busy) return;
    const i = items.findIndex((x) => x.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= items.length) return;
    [items[i], items[j]] = [items[j], items[i]];
    lastPdfBlob = null;
    renderAll();
  }

  function resetAll() {
    if (busy) return;
    for (const it of items) {
      if (it.url) URL.revokeObjectURL(it.url);
    }
    items = [];
    lastPdfBlob = null;
    lastPdfName = "images.pdf";
    Object.assign(settings, DEFAULT_SETTINGS);
    saveSettings();
    $("#i2p-name").value = "images.pdf";
    $("#i2p-bar").style.width = "0%";
    renderAll();
    setStatus("Ready. Add or drop images to build a PDF.");
  }

  function resolvePageDimensions(imgW, imgH) {
    const margin = Number(settings.margin) || 0;
    if (settings.pageSize === "auto") {
      // Scale pixels at ~96 DPI -> points (72/96 = 0.75) with minimum comfortable size
      const wPt = Math.max(72, imgW * 0.75) + margin * 2;
      const hPt = Math.max(72, imgH * 0.75) + margin * 2;
      return [wPt, hPt];
    }
    const base = settings.pageSize === "letter" ? [612, 792] : [595.28, 841.89];
    let orient = settings.orientation;
    if (orient === "auto") {
      orient = imgW > imgH ? "landscape" : "portrait";
    }
    return orient === "landscape" ? [base[1], base[0]] : [base[0], base[1]];
  }

  function canvasToBytes(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        async (blob) => {
          if (!blob) { reject(new Error("Image encoding failed.")); return; }
          resolve(new Uint8Array(await blob.arrayBuffer()));
        },
        mime,
        quality
      );
    });
  }

  async function buildPdf() {
    if (busy || !items.length) return;
    busy = true;
    if (job) job.start();
    lastPdfBlob = null;
    renderControls();
    $("#i2p-bar").style.width = "0%";

    try {
      const pdfDoc = await PDFLib.PDFDocument.create();
      const q = Number(settings.quality) / 100;

      for (let i = 0; i < items.length; i++) {
        if (job && !(await job.checkpoint())) break;
        const it = items[i];
        setStatus(`Embedding image ${i + 1} of ${items.length}: ${it.name}…`);

        const bitmap = await createImageBitmap(it.file);
        const canvas = el("canvas", { width: bitmap.width, height: bitmap.height });
        const ctx = canvas.getContext("2d");
        const isPngSrc = /\.png$/i.test(it.name) || it.file.type === "image/png";
        const usePng = isPngSrc && settings.quality >= 100;

        if (!usePng) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();

        let embedded;
        if (usePng) {
          const pngBytes = await canvasToBytes(canvas, "image/png");
          embedded = await pdfDoc.embedPng(pngBytes);
        } else {
          const jpgBytes = await canvasToBytes(canvas, "image/jpeg", q);
          embedded = await pdfDoc.embedJpg(jpgBytes);
        }
        canvas.width = 0;
        canvas.height = 0;

        const [pageW, pageH] = resolvePageDimensions(embedded.width, embedded.height);
        const page = pdfDoc.addPage([pageW, pageH]);
        const margin = Number(settings.margin) || 0;
        const availW = Math.max(10, pageW - margin * 2);
        const availH = Math.max(10, pageH - margin * 2);
        const ratio = Math.min(availW / embedded.width, availH / embedded.height);
        const drawW = embedded.width * ratio;
        const drawH = embedded.height * ratio;
        const x = (pageW - drawW) / 2;
        const y = (pageH - drawH) / 2;

        page.drawImage(embedded, { x, y, width: drawW, height: drawH });
        $("#i2p-bar").style.width = `${Math.round(((i + 1) / items.length) * 100)}%`;
        await new Promise((r) => setTimeout(r, 0));
      }

      if (job && job.isStopped()) {
        $("#i2p-bar").style.width = "0%";
        setStatus("Stopped.");
        toast("Stopped.", "info");
        return;
      }
      const outBytes = await pdfDoc.save();
      let name = ($("#i2p-name").value || "images.pdf").trim().replace(/[\\/:*?"<>|]+/g, "-");
      if (!/\.pdf$/i.test(name)) name += ".pdf";

      lastPdfBlob = new Blob([outBytes], { type: "application/pdf" });
      lastPdfName = name;
      MF.download(lastPdfBlob, lastPdfName);
      MF.stats.record(1, 0);
      setStatus(`Created ${lastPdfName} (${items.length} page${items.length === 1 ? "" : "s"} · ${formatSize(lastPdfBlob.size)}).`);
      toast(`Created ${lastPdfName} (${formatSize(lastPdfBlob.size)})!`, "ok");
    } catch (err) {
      console.error(err);
      toast("Failed to build PDF: " + (err.message || err), "err");
      setStatus("PDF creation failed.");
    } finally {
      if (job) job.finish();
      busy = false;
      renderAll();
    }
  }

  /* ---------------------------------------------------------------- UI */
  function renderAll() {
    paintStats();
    renderControls();
    renderQueue();
  }

  function paintStats() {
    const totalInput = items.reduce((a, x) => a + x.size, 0);
    $("#i2p-stat-count").textContent = `${items.length}`;
    $("#i2p-stat-size").textContent = formatSize(totalInput);
    $("#i2p-stat-page").textContent = PAGE_SIZES.find((p) => p.id === settings.pageSize)?.id.toUpperCase() || "A4";
    $("#i2p-stat-out").textContent = lastPdfBlob ? formatSize(lastPdfBlob.size) : "—";
  }

  function renderControls() {
    for (const c of document.querySelectorAll("#i2p-pagesize .chip")) {
      c.classList.toggle("on", c.dataset.v === settings.pageSize);
    }
    for (const c of document.querySelectorAll("#i2p-orient .chip")) {
      c.classList.toggle("on", c.dataset.v === settings.orientation);
    }
    for (const c of document.querySelectorAll("#i2p-margin .chip")) {
      c.classList.toggle("on", Number(c.dataset.v) === Number(settings.margin));
    }
    $("#i2p-orient-wrap").classList.toggle("muted", settings.pageSize === "auto");
    $("#i2p-quality").value = String(settings.quality);
    $("#i2p-quality-val").textContent = `${settings.quality}%`;

    $("#i2p-build").disabled = busy || !items.length;
    $("#i2p-dl").hidden = !lastPdfBlob;
    if ($("#i2p-send")) $("#i2p-send").hidden = !lastPdfBlob;
  }

  function renderQueue() {
    const empty = $("#i2p-empty");
    const list = $("#i2p-list");
    if (!items.length) {
      empty.hidden = false;
      list.hidden = true;
      list.replaceChildren();
      return;
    }
    empty.hidden = true;
    list.hidden = false;

    const rows = items.map((it, idx) =>
      el("div", { class: "qrow i2p-row" }, [
        el("img", { src: it.url, alt: it.name }),
        el("div", { style: { minWidth: 0 } }, [
          el("div", { class: "name" }, `${idx + 1}. ${it.name}`),
          el("div", { class: "sizes" }, `${it.width} × ${it.height} px · ${formatSize(it.size)}`),
        ]),
        el("div", { class: "row" }, [
          el("button", {
            class: "icon-btn",
            type: "button",
            title: "Move up",
            disabled: idx === 0 || busy,
            onclick: () => moveItem(it.id, -1),
          }, "↑"),
          el("button", {
            class: "icon-btn",
            type: "button",
            title: "Move down",
            disabled: idx === items.length - 1 || busy,
            onclick: () => moveItem(it.id, 1),
          }, "↓"),
          el("button", {
            class: "icon-btn",
            type: "button",
            title: "Remove image",
            disabled: busy,
            onclick: () => removeItem(it.id),
          }, "✕"),
        ]),
      ])
    );
    list.replaceChildren(...rows);
  }

  const setStatus = (msg) => {
    const node = $("#i2p-status");
    if (node) node.textContent = msg;
  };

  /* ---------------------------------------------------------------- mount */
  MF.registerReceiver("img-to-pdf", "image", addImages);
  MF.tool("img-to-pdf", {
    mount() {
      const pick = async () => addImages(await MF.pickFiles({ accept: "image/*", multiple: true }));
      $("#i2p-open").addEventListener("click", pick);
      $("#i2p-open2").addEventListener("click", pick);
      $("#i2p-add").addEventListener("click", pick);
      $("#i2p-clear").addEventListener("click", resetAll);
      $("#i2p-build").addEventListener("click", buildPdf);
      job = MF.createJob({ anchor: "#i2p-build", hideTarget: $("#i2p-build").closest(".row"), onStatus: setStatus });
      $("#i2p-dl").addEventListener("click", () => {
        if (lastPdfBlob) MF.download(lastPdfBlob, lastPdfName);
      });
      if ($("#i2p-send")) $("#i2p-send").addEventListener("click", () => {
        if (lastPdfBlob) MF.pickSendTarget("pdf", [{ blob: lastPdfBlob, name: lastPdfName }]);
      });

      const psHost = $("#i2p-pagesize");
      for (const ps of PAGE_SIZES) {
        psHost.append(el("button", {
          class: "chip",
          type: "button",
          "data-v": ps.id,
          onclick: () => { settings.pageSize = ps.id; saveSettings(); paintStats(); renderControls(); },
        }, ps.label));
      }

      const orHost = $("#i2p-orient");
      for (const o of ORIENTATIONS) {
        orHost.append(el("button", {
          class: "chip",
          type: "button",
          "data-v": o.id,
          onclick: () => { settings.orientation = o.id; saveSettings(); renderControls(); },
        }, o.label));
      }

      const mgHost = $("#i2p-margin");
      for (const m of MARGINS) {
        mgHost.append(el("button", {
          class: "chip",
          type: "button",
          "data-v": String(m.id),
          onclick: () => { settings.margin = m.id; saveSettings(); renderControls(); },
        }, m.label));
      }

      $("#i2p-quality").addEventListener("input", (e) => {
        settings.quality = Number(e.target.value);
        saveSettings();
        renderControls();
      });

      MF.dropZone($("#i2p-drop"), addImages);
      renderAll();
      setStatus("Ready. Add or drop images to build a PDF.");
    },
    onKey(e) {
      if (MF.typing()) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === "o") {
        e.preventDefault();
        $("#i2p-open").click();
      }
    },
  });
})();
