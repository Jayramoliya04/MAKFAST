/* Manual Image Crop: crop a set of images one by one with fixed ratios.
   Crops are kept in memory and downloaded as a ZIP, or written straight into
   a folder the user picks (Chrome / Edge). Originals are never changed. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const RATIOS = [["free", "Free"], ["1:1", "1:1"], ["4:3", "4:3"], ["3:4", "3:4"],
    ["16:9", "16:9"], ["9:16", "9:16"], ["3:2", "3:2"], ["orig", "Original"]];
  const OUT_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

  let images = [];        // {file, url, data, result: Blob, outName}
  let index = -1;
  let cropper = null;
  let ratio = MF.store.get("crop-ratio", "free");
  let outDir = null;      // FileSystemDirectoryHandle (Chrome / Edge only)

  /* ---------------------------------------------------------------- files */
  function addFiles(files) {
    if (!files || !files.length) return;
    const imgs = files.filter(MF.isImage).sort((a, b) => (a.relPath || a.webkitRelativePath || a.name)
      .localeCompare(b.relPath || b.webkitRelativePath || b.name, undefined, { numeric: true }));
    if (!imgs.length) { toast("No images found.", "err"); return; }
    const first = images.length;
    for (const file of imgs) images.push({ file, url: URL.createObjectURL(file), data: null, result: null });
    renderList();
    show(first);
    toast(`${imgs.length} image${imgs.length > 1 ? "s" : ""} ready to crop.`, "info");
  }

  function clearAll() {
    destroy();
    for (const im of images) URL.revokeObjectURL(im.url);
    images = []; index = -1;
    $("#k-stage").innerHTML = "";
    $("#k-empty").hidden = false;
    renderList();
    info("Open images to begin.");
  }

  /* ---------------------------------------------------------------- list */
  function renderList() {
    const list = $("#k-list");
    list.innerHTML = "";
    images.forEach((im, i) => {
      list.append(el("div", { class: "imgitem" + (i === index ? " cur" : ""), title: im.file.name, onclick: () => show(i) }, [
        el("img", { src: im.url, alt: "", loading: "lazy" }),
        el("span", {}, im.file.name),
        im.result ? el("b", { class: "ok", title: "Cropped" }, "✓") : null,
      ]));
    });
    const has = images.length > 0;
    const done = images.filter((im) => im.result).length;
    $("#k-count").textContent = images.length ? `${done} / ${images.length} cropped` : "";
    for (const id of ["#k-prev", "#k-next", "#k-savenext", "#k-reset", "#k-zin", "#k-zout", "#k-fit", "#k-100"]) {
      const btn = $(id);
      if (btn) btn.disabled = !has;
    }
    $("#k-zip").disabled = !done;
    $("#k-zip").lastChild.textContent = done ? `Download ZIP (${done})` : "Download ZIP";
    if ($("#k-send")) $("#k-send").disabled = !done;
    list.querySelector(".cur")?.scrollIntoView({ block: "nearest" });
  }

  /* ---------------------------------------------------------------- cropper */
  function aspect(img) {
    if (ratio === "free") return NaN;
    if (ratio === "orig") return img.naturalWidth / img.naturalHeight;
    const [w, h] = ratio.split(":").map(Number);
    return w / h;
  }
  function destroy() {
    if (cropper) {
      if (images[index]) images[index].data = cropper.getData(true);
      cropper.destroy();
      cropper = null;
    }
  }
  function show(i) {
    if (i < 0 || i >= images.length) return;
    destroy();
    index = i;
    const im = images[i];
    const img = el("img", { class: "subject", src: im.url, alt: im.file.name });
    $("#k-stage").replaceChildren(img);
    $("#k-empty").hidden = true;
    img.addEventListener("load", () => {
      cropper = new Cropper(img, {
        viewMode: 1, dragMode: "crop", autoCropArea: 0.86, aspectRatio: aspect(img),
        background: false, responsive: true, restore: false, guides: true, center: true,
        toggleDragModeOnDblclick: true,
        ready() { if (im.data) cropper.setData(im.data); updateInfo(); },
        crop: updateInfo,
      });
    }, { once: true });
    img.addEventListener("error", () => { info(`Cannot open ${im.file.name}.`); }, { once: true });
    renderList();
  }
  let infoJob = 0;
  function updateInfo() {
    cancelAnimationFrame(infoJob);
    infoJob = requestAnimationFrame(() => {
      if (!cropper || !images[index]) return;
      const d = cropper.getData(true);
      const im = images[index];
      const nat = cropper.getImageData();
      info(`${index + 1} / ${images.length} · ${im.file.name} · ${Math.round(nat.naturalWidth)}×${Math.round(nat.naturalHeight)} → ${d.width}×${d.height}` +
        (im.result ? " · ✓ saved" : ""));
    });
  }
  const info = (msg) => { const n = $("#k-info"); n.textContent = msg; n.title = msg; };

  /* ---------------------------------------------------------------- save */
  async function saveCurrent() {
    if (!cropper || !images[index]) { toast("Open images first.", "info"); return false; }
    const im = images[index];
    const d = cropper.getData(true);
    if (d.width < 2 || d.height < 2) { toast("Draw a crop box first.", "info"); return false; }
    const type = OUT_TYPES[im.file.type] ? im.file.type : "image/png";
    const canvas = cropper.getCroppedCanvas({ imageSmoothingQuality: "high", maxWidth: 16384, maxHeight: 16384,
      fillColor: type === "image/jpeg" ? "#fff" : "transparent" });
    const blob = await new Promise((res) => canvas.toBlob(res, type, 0.95));
    if (!blob) { toast("Could not crop this image.", "err"); return false; }
    im.result = blob;
    MF.stats.record(1, 0);
    im.outName = MF.stem(im.file.name) + "." + OUT_TYPES[type];
    im.data = d;
    if (outDir) await writeToFolder(im);
    renderList();
    updateInfo();
    return true;
  }
  async function saveAndNext() {
    if (!(await saveCurrent())) return;
    if (index < images.length - 1) show(index + 1);
    else toast(`Last image done. ${images.filter((i) => i.result).length} cropped${outDir ? "" : ". Click “Download ZIP”."}`, "ok");
  }
  async function writeToFolder(im) {
    try {
      const fh = await outDir.getFileHandle(im.outName, { create: true });
      const w = await fh.createWritable();
      await w.write(im.result);
      await w.close();
    } catch (err) {
      toast(`Could not write ${im.outName} to the folder: ${err.message}`, "err");
    }
  }
  async function pickFolder() {
    try {
      outDir = await window.showDirectoryPicker({ mode: "readwrite" });
      $("#k-out").textContent = `Saving crops into the folder “${outDir.name}”. Your originals are never changed.`;
      const already = images.filter((i) => i.result);
      for (const im of already) await writeToFolder(im);
      toast(`Output folder: ${outDir.name}${already.length ? ` (${already.length} saved crops written)` : ""}.`, "ok");
    } catch (err) {
      if (err.name !== "AbortError") toast("Could not open that folder.", "err");
    }
  }
  async function downloadZip() {
    const done = images.filter((i) => i.result);
    if (!done.length) return;
    const btn = $("#k-zip");
    if (btn) btn.disabled = true;
    try {
      const res = await MF.exportZip({
        items: done.map((im) => ({ name: im.outName, blob: im.result })),
        zipName: "cropped-images.zip",
        onStatus: info,
      });
      if (res.mode === "single" || res.mode === "stream") {
        toast(`Downloaded ZIP (${res.count} crop${res.count === 1 ? "" : "s"} · ${formatSize(res.size)}).`, "ok");
      } else if (res.mode === "parts") {
        toast(`Downloaded ${res.parts} ZIP parts (${res.count} crops).`, "ok");
      }
    } catch (err) {
      console.error(err);
      toast("ZIP failed: " + (err.message || err), "err");
    } finally {
      renderList();
    }
  }

  /* ---------------------------------------------------------------- zoom */
  function zoomFit() {
    if (!cropper) return;
    const c = cropper.getContainerData(), im = cropper.getImageData();
    cropper.zoomTo(Math.min(c.width / im.naturalWidth, c.height / im.naturalHeight));
    const nc = cropper.getCanvasData();
    cropper.setCanvasData({ left: (c.width - nc.width) / 2, top: (c.height - nc.height) / 2 });
  }

  /* ---------------------------------------------------------------- mount */
  MF.registerReceiver("crop", "image", addFiles);
  MF.tool("crop", {
    mount() {
      const box = $("#k-ratios");
      for (const [id, label] of RATIOS) {
        box.append(el("button", { class: "chip", type: "button", "data-r": id, onclick: () => setRatio(id) }, label));
      }
      paintRatios();
      $("#k-open").addEventListener("click", async () => addFiles(await MF.pickFiles({ accept: "image/*" })));
      if (window.showDirectoryPicker) { $("#k-outdir").hidden = false; $("#k-outdir").addEventListener("click", pickFolder); }
      $("#k-clear").addEventListener("click", clearAll);
      $("#k-prev").addEventListener("click", () => show(index - 1));
      $("#k-next").addEventListener("click", () => show(index + 1));
      $("#k-savenext").addEventListener("click", saveAndNext);
      $("#k-reset").addEventListener("click", () => cropper && cropper.reset());
      $("#k-zip").addEventListener("click", downloadZip);
      if ($("#k-send")) $("#k-send").addEventListener("click", () => {
        const done = images.filter((i) => i.result).map((i) => ({ blob: i.result, name: i.outName }));
        MF.pickSendTarget("image", done);
      });
      $("#k-zin").addEventListener("click", () => cropper && cropper.zoom(0.15));
      $("#k-zout").addEventListener("click", () => cropper && cropper.zoom(-0.15));
      $("#k-fit").addEventListener("click", zoomFit);
      $("#k-100").addEventListener("click", () => cropper && cropper.zoomTo(1));
      MF.dropZone($("#k-drop"), addFiles);
      renderList();
    },
    onKey(e) {
      if (MF.typing()) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === "s") { e.preventDefault(); saveCurrent().then((ok) => ok && toast("Crop saved.", "ok")); }
      else if (ctrl && e.key.toLowerCase() === "o") { e.preventDefault(); $("#k-open").click(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); show(index - 1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); show(index + 1); }
      else if (e.key === "Enter" && !(document.activeElement && document.activeElement.tagName === "BUTTON")) { e.preventDefault(); saveAndNext(); }
      else if (e.key === "Escape" && cropper) cropper.reset();
    },
  });

  function setRatio(id) {
    ratio = id;
    MF.store.set("crop-ratio", id);
    paintRatios();
    if (cropper) {
      const img = $("#k-stage img.subject");
      cropper.setAspectRatio(aspect(img));
    }
  }
  function paintRatios() {
    for (const c of document.querySelectorAll("#k-ratios .chip")) c.classList.toggle("on", c.dataset.r === ratio);
  }
})();
