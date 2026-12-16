/* PDF Password Lock & Unlock: add AES-256 open/owner password protection to PDFs
   or unlock password-protected PDFs locally in browser. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";

  const ACTIONS = [
    { id: "lock", label: "Lock PDF (Add Password)" },
    { id: "unlock", label: "Unlock PDF (Remove Password)" },
  ];
  const UNLOCK_DPI = [
    { id: 150, label: "150 DPI (Fast)" },
    { id: 200, label: "200 DPI (Sharp)" },
  ];
  const DEFAULT_SETTINGS = {
    action: "lock",
    allowPrinting: true,
    allowCopying: true,
    unlockDpi: 200,
  };

  let pdfFile = null;
  let pdfBytes = null;
  let pdfName = "";
  let pdfEncrypted = false;
  let pageCount = 0;
  let lastOutBlob = null;
  let lastOutName = "";
  let busy = false;
  let encryptMod = null;

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("pdf_security", {}));
  const saveSettings = () => MF.store.set("pdf_security", settings);

  async function loadEncryptor() {
    if (encryptMod && typeof encryptMod.encryptPDF === "function") return encryptMod;
    try {
      const m = await import("https://cdn.jsdelivr.net/npm/@pdfsmaller/pdf-encrypt@latest/+esm");
      if (m && typeof m.encryptPDF === "function") {
        encryptMod = m;
        return encryptMod;
      }
    } catch (e) {}
    // UMD fallback
    await new Promise((resolve, reject) => {
      if (window.PdfEncrypt && typeof window.PdfEncrypt.encryptPDF === "function") return resolve();
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/@pdfsmaller/pdf-encrypt@latest/dist/pdf-encrypt.umd.js";
      s.onload = () => (window.PdfEncrypt ? resolve() : reject(new Error("PDF encrypt module unavailable.")));
      s.onerror = () => reject(new Error("Could not load PDF encryption module (check internet)."));
      document.head.appendChild(s);
    });
    encryptMod = window.PdfEncrypt;
    return encryptMod;
  }

  async function inspectIncomingPdf(fileList) {
    if (busy || !fileList || !fileList.length) return;
    const file = Array.from(fileList).find(MF.isPdf);
    if (!file) { toast("Please choose a valid PDF file.", "err"); return; }

    let bytes;
    try { bytes = new Uint8Array(await file.arrayBuffer()); }
    catch (e) { toast("Could not read PDF file.", "err"); return; }

    if (!new TextDecoder("latin1").decode(bytes.slice(0, 1024)).includes("%PDF")) {
      toast("This does not look like a valid PDF file.", "err");
      return;
    }

    pdfFile = file;
    pdfBytes = bytes;
    pdfName = file.name;
    lastOutBlob = null;
    lastOutName = "";
    pdfEncrypted = false;
    pageCount = 0;

    // Probe encryption state
    try {
      const doc = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
      pageCount = doc.numPages;
      doc.destroy();
      try {
        await PDFLib.PDFDocument.load(bytes);
        pdfEncrypted = false;
      } catch (e) {
        pdfEncrypted = true; // owner-locked or restricted
      }
    } catch (err) {
      if (err && err.name === "PasswordException") {
        pdfEncrypted = true;
        settings.action = "unlock";
        saveSettings();
      } else {
        toast("Could not read PDF. It may be corrupted.", "err");
        pdfFile = null; pdfBytes = null;
        renderAll();
        return;
      }
    }

    setStatus(
      pdfEncrypted
        ? `${pdfName} is password-protected. Enter current password to unlock it.`
        : `${pdfName} loaded (${pageCount} page${pageCount === 1 ? "" : "s"}). Ready to protect or unlock.`
    );
    renderAll();
  }

  async function runSecurityAction() {
    if (busy || !pdfBytes) return;

    if (settings.action === "lock") {
      const pass = ($("#psec-pass").value || "").trim();
      const pass2 = ($("#psec-pass2").value || "").trim();
      if (!pass) { toast("Enter a password to lock this PDF.", "err"); $("#psec-pass").focus(); return; }
      if (pass2 && pass !== pass2) { toast("Passwords do not match.", "err"); $("#psec-pass2").focus(); return; }

      busy = true;
      renderControls();
      $("#psec-bar").style.width = "35%";
      setStatus("Loading AES-256 PDF encryptor…");

      try {
        // Ensure PDF isn't already encrypted before encrypting
        try {
          await PDFLib.PDFDocument.load(pdfBytes);
        } catch (e) {
          throw new Error("This PDF is already encrypted. Unlock it first before setting a new password.");
        }

        const enc = await loadEncryptor();
        $("#psec-bar").style.width = "70%";
        setStatus("Encrypting PDF with AES-256 in browser…");

        const ownerPassword = ($("#psec-owner").value || "").trim() || pass;
        const encryptedBytes = await enc.encryptPDF(pdfBytes, pass, {
          ownerPassword,
          algorithm: "AES-256",
          allowPrinting: !!settings.allowPrinting,
          allowCopying: !!settings.allowCopying,
          allowModifying: false,
          allowFillingForms: true,
        });

        const blob = new Blob([encryptedBytes], { type: "application/pdf" });
        lastOutBlob = blob;
        lastOutName = `${MF.stem(pdfName)}_protected.pdf`;
        $("#psec-bar").style.width = "100%";
        MF.download(blob, lastOutName);
        MF.stats.record(1, 0);
        setStatus(`Locked & saved ${lastOutName} (${formatSize(blob.size)})`);
        toast(`Saved password-protected PDF: ${lastOutName}`, "ok");
      } catch (err) {
        console.error(err);
        $("#psec-bar").style.width = "0%";
        setStatus(err.message || "Encryption failed.");
        toast(err.message || "Could not lock PDF.", "err");
      } finally {
        busy = false;
        renderAll();
      }
      return;
    }

    // UNLOCK PDF
    const pwd = $("#psec-unlock-pass").value || "";
    busy = true;
    renderControls();
    $("#psec-bar").style.width = "10%";
    setStatus("Unlocking PDF…");

    let doc = null;
    try {
      try {
        doc = await pdfjsLib.getDocument({ data: pdfBytes.slice(), password: pwd || undefined, isEvalSupported: false }).promise;
      } catch (err) {
        if (err && err.name === "PasswordException") {
          throw new Error(pwd ? "Incorrect password. Please try again." : "Enter the PDF password to unlock it.");
        }
        throw err;
      }

      const outDoc = await PDFLib.PDFDocument.create();
      const scale = (Number(settings.unlockDpi) || 200) / 72;
      const total = doc.numPages;

      for (let p = 1; p <= total; p++) {
        $("#psec-bar").style.width = `${Math.round((p / total) * 90)}%`;
        setStatus(`Rebuilding unlocked page ${p} / ${total}…`);
        const page = await doc.getPage(p);
        const origVp = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.ceil(vp.width));
        canvas.height = Math.max(1, Math.ceil(vp.height));
        const ctx = canvas.getContext("2d", { alpha: false });
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;

        const jpgBlob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.92));
        canvas.width = 0; canvas.height = 0;
        page.cleanup && page.cleanup();

        const embedded = await outDoc.embedJpg(new Uint8Array(await jpgBlob.arrayBuffer()));
        const outPage = outDoc.addPage([origVp.width, origVp.height]);
        outPage.drawImage(embedded, { x: 0, y: 0, width: origVp.width, height: origVp.height });
      }

      const saved = await outDoc.save();
      const blob = new Blob([saved], { type: "application/pdf" });
      lastOutBlob = blob;
      lastOutName = `${MF.stem(pdfName)}_unlocked.pdf`;
      $("#psec-bar").style.width = "100%";
      MF.download(blob, lastOutName);
      MF.stats.record(1, 0);
      setStatus(`Unlocked & saved ${lastOutName} (${formatSize(blob.size)})`);
      toast(`Unlocked PDF saved: ${lastOutName}`, "ok");
    } catch (err) {
      console.error(err);
      $("#psec-bar").style.width = "0%";
      setStatus(err.message || "Unlock failed.");
      toast(err.message || "Could not unlock PDF.", "err");
    } finally {
      if (doc) { try { doc.destroy(); } catch (e) {} }
      busy = false;
      renderAll();
    }
  }

  function resetAll() {
    if (busy) return;
    pdfFile = null; pdfBytes = null; pdfName = ""; pdfEncrypted = false;
    pageCount = 0; lastOutBlob = null; lastOutName = "";
    $("#psec-pass").value = "";
    $("#psec-pass2").value = "";
    $("#psec-owner").value = "";
    $("#psec-unlock-pass").value = "";
    $("#psec-bar").style.width = "0%";
    setStatus("Ready. Drop a PDF to add or remove password protection.");
    renderAll();
  }

  function renderControls() {
    for (const c of document.querySelectorAll("#psec-action .chip")) c.classList.toggle("on", c.dataset.v === settings.action);
    for (const c of document.querySelectorAll("#psec-dpi .chip")) c.classList.toggle("on", Number(c.dataset.v) === Number(settings.unlockDpi));
    $("#psec-lock-fields").hidden = settings.action !== "lock";
    $("#psec-unlock-fields").hidden = settings.action !== "unlock";
    $("#psec-print").checked = !!settings.allowPrinting;
    $("#psec-copy").checked = !!settings.allowCopying;

    const has = !!pdfBytes;
    $("#psec-run").disabled = busy || !has;
    $("#psec-run").textContent = settings.action === "lock" ? "Lock & Save PDF" : "Unlock & Save PDF";
    $("#psec-clear").disabled = busy || !has;
    $("#psec-send").disabled = busy || !lastOutBlob;
  }

  function renderAll() {
    $("#psec-stat-file").textContent = pdfName || "No PDF";
    $("#psec-stat-pages").textContent = pageCount ? String(pageCount) : (pdfEncrypted ? "Locked" : "0");
    $("#psec-stat-size").textContent = pdfBytes ? formatSize(pdfBytes.byteLength) : "0 B";
    $("#psec-stat-state").textContent = !pdfBytes ? "Waiting" : (pdfEncrypted ? "Encrypted" : "Open PDF");

    $("#psec-empty").hidden = !!pdfBytes;
    $("#psec-ready").hidden = !pdfBytes;
    if (pdfBytes) {
      $("#psec-fname").textContent = pdfName;
      $("#psec-fmeta").textContent = `${formatSize(pdfBytes.byteLength)} · ${pdfEncrypted ? "Password / Restrictions Active" : `${pageCount} pages · Unencrypted`}`;
      $("#psec-out-note").textContent = lastOutBlob
        ? `Ready: ${lastOutName} (${formatSize(lastOutBlob.size)})`
        : "Your file stays on your device — 100% browser encryption & unlocking.";
    }
    renderControls();
  }

  const setStatus = (m) => { const n = $("#psec-status"); if (n) n.textContent = m; };

  MF.tool("pdf-security", {
    mount() {
      const browse = async () => inspectIncomingPdf(await MF.pickFiles({ accept: ".pdf,application/pdf", multiple: false }));
      $("#psec-open").addEventListener("click", browse);
      $("#psec-open2").addEventListener("click", browse);
      $("#psec-clear").addEventListener("click", resetAll);
      $("#psec-run").addEventListener("click", runSecurityAction);
      $("#psec-send").addEventListener("click", () => {
        if (lastOutBlob) MF.pickSendTarget("pdf", [{ name: lastOutName, blob: lastOutBlob }]);
      });

      const aHost = $("#psec-action");
      for (const a of ACTIONS) {
        aHost.append(el("button", {
          class: "chip", type: "button", "data-v": a.id,
          onclick: () => { settings.action = a.id; saveSettings(); renderControls(); },
        }, a.label));
      }

      const dHost = $("#psec-dpi");
      for (const d of UNLOCK_DPI) {
        dHost.append(el("button", {
          class: "chip", type: "button", "data-v": String(d.id),
          onclick: () => { settings.unlockDpi = d.id; saveSettings(); renderControls(); },
        }, d.label));
      }

      $("#psec-print").addEventListener("change", (e) => { settings.allowPrinting = e.target.checked; saveSettings(); });
      $("#psec-copy").addEventListener("change", (e) => { settings.allowCopying = e.target.checked; saveSettings(); });

      MF.dropZone($("#psec-drop"), inspectIncomingPdf);
      MF.registerReceiver("pdf-security", "pdf", inspectIncomingPdf);
      renderAll();
    },
    onKey(e) {
      if (MF.typing()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); $("#psec-open").click(); }
    },
  });
})();
