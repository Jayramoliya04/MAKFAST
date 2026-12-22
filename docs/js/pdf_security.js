/* PDF Password Lock & Lossless Unlock:
   - Lock: pinned offline @pdfsmaller/pdf-encrypt@1.2.0 (vendor/pdf-encrypt.umd.js) AES-256
   - Unlock: pinned offline @neslinesli93/qpdf-wasm@0.3.1 (vendor/qpdf.js + vendor/qpdf.wasm)
     lossless decryption — preserves selectable/searchable vector text, fonts, and file size. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";

  const ACTIONS = [
    { id: "lock", label: "Lock PDF (Add Password)" },
    { id: "unlock", label: "Unlock PDF (Remove Password)" },
  ];
  const DEFAULT_SETTINGS = {
    action: "lock",
    allowPrinting: true,
    allowCopying: true,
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
  let qpdfPromise = null;
  let qpdfErrBuf = [];

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("pdf_security", {}));
  const saveSettings = () => MF.store.set("pdf_security", settings);

  function loadScriptOnce(src, checkReady) {
    if (checkReady()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-vendor-src="${src}"]`);
      if (existing) {
        existing.addEventListener("load", () => (checkReady() ? resolve() : reject(new Error(`Failed to initialize ${src}`))), { once: true });
        existing.addEventListener("error", () => reject(new Error(`Could not load ${src}`)), { once: true });
        return;
      }
      const s = document.createElement("script");
      s.src = src;
      s.dataset.vendorSrc = src;
      s.onload = () => (checkReady() ? resolve() : reject(new Error(`Module unavailable from ${src}`)));
      s.onerror = () => reject(new Error(`Could not load offline module: ${src}`));
      document.head.appendChild(s);
    });
  }

  async function loadEncryptor() {
    if (encryptMod && typeof encryptMod.encryptPDF === "function") return encryptMod;
    await loadScriptOnce("vendor/pdf-encrypt.umd.js", () => {
      const m = window.PDFEncrypt || window.PdfEncrypt;
      return m && typeof m.encryptPDF === "function";
    });
    encryptMod = window.PDFEncrypt || window.PdfEncrypt;
    return encryptMod;
  }

  async function loadQpdf() {
    if (qpdfPromise) return qpdfPromise;
    qpdfPromise = (async () => {
      await loadScriptOnce("vendor/qpdf.js", () => typeof window.Module === "function");
      return window.Module({
        locateFile: (file) => (file.endsWith(".wasm") ? "vendor/qpdf.wasm" : `vendor/${file}`),
        noInitialRun: true,
        print: () => {},
        printErr: (txt) => { if (txt) qpdfErrBuf.push(String(txt)); },
      });
    })().catch((err) => {
      qpdfPromise = null;
      throw err;
    });
    return qpdfPromise;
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
        ? `${pdfName} is password-protected. Enter current password to unlock losslessly.`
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
      setStatus("Loading offline AES-256 PDF encryptor…");

      try {
        try {
          await PDFLib.PDFDocument.load(pdfBytes);
        } catch (e) {
          throw new Error("This PDF is already encrypted. Unlock it first before setting a new password.");
        }

        const enc = await loadEncryptor();
        $("#psec-bar").style.width = "70%";
        setStatus("Encrypting PDF with AES-256 locally…");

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

    // LOSSLESS UNLOCK PDF via qpdf-wasm (preserves vector text, fonts, and original size!)
    const pwd = $("#psec-unlock-pass").value || "";
    busy = true;
    renderControls();
    $("#psec-bar").style.width = "20%";
    setStatus("Loading lossless QPDF WASM engine (offline)…");

    let qpdf = null;
    try {
      qpdf = await loadQpdf();
      $("#psec-bar").style.width = "60%";
      setStatus("Decrypting PDF losslessly (preserving selectable text)…");

      qpdfErrBuf = [];
      try { qpdf.FS.unlink("/in.pdf"); } catch (e) {}
      try { qpdf.FS.unlink("/out.pdf"); } catch (e) {}
      qpdf.FS.writeFile("/in.pdf", pdfBytes);

      const args = pwd ? [`--password=${pwd}`, "--decrypt", "/in.pdf", "/out.pdf"] : ["--decrypt", "/in.pdf", "/out.pdf"];
      let rc = 0;
      try {
        rc = qpdf.callMain(args);
      } catch (exitOrErr) {
        if (exitOrErr && typeof exitOrErr.status === "number") rc = exitOrErr.status;
        else if (exitOrErr && typeof exitOrErr === "number") rc = exitOrErr;
        else throw exitOrErr;
      }

      const errText = qpdfErrBuf.join(" ");
      let unlockedBytes = null;
      try { unlockedBytes = qpdf.FS.readFile("/out.pdf"); } catch (e) {}

      if (!unlockedBytes || (rc !== 0 && rc !== 3)) {
        if (rc === 2 || pdfEncrypted || /invalid password|password/i.test(errText)) {
          throw new Error(pwd ? "Incorrect password. Please try again." : "Enter the PDF password to unlock it.");
        }
        throw new Error(errText || `QPDF unlock failed (code ${rc}).`);
      }

      const blob = new Blob([unlockedBytes], { type: "application/pdf" });
      lastOutBlob = blob;
      lastOutName = `${MF.stem(pdfName)}_unlocked.pdf`;
      $("#psec-bar").style.width = "100%";
      MF.download(blob, lastOutName);
      MF.stats.record(1, 0);
      setStatus(`Unlocked losslessly: ${lastOutName} (${formatSize(blob.size)} — text & links intact)`);
      toast(`Unlocked PDF saved (${formatSize(blob.size)}): ${lastOutName}`, "ok");
    } catch (err) {
      if (!/password/i.test(err && err.message)) console.error(err);
      $("#psec-bar").style.width = "0%";
      setStatus(err.message || "Unlock failed.");
      toast(err.message || "Could not unlock PDF.", "err");
    } finally {
      if (qpdf) {
        try { qpdf.FS.unlink("/in.pdf"); } catch (e) {}
        try { qpdf.FS.unlink("/out.pdf"); } catch (e) {}
      }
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
    setStatus("Ready. Drop a PDF to add or remove password protection (100% offline).");
    renderAll();
  }

  function renderControls() {
    for (const c of document.querySelectorAll("#psec-action .chip")) c.classList.toggle("on", c.dataset.v === settings.action);
    $("#psec-lock-fields").hidden = settings.action !== "lock";
    $("#psec-unlock-fields").hidden = settings.action !== "unlock";
    $("#psec-print").checked = !!settings.allowPrinting;
    $("#psec-copy").checked = !!settings.allowCopying;

    const has = !!pdfBytes;
    const hasPass = !!($("#psec-pass").value || $("#psec-pass2").value || $("#psec-owner").value || $("#psec-unlock-pass").value);
    $("#psec-run").disabled = busy || !has;
    $("#psec-run").textContent = settings.action === "lock" ? "Lock & Save PDF" : "Unlock PDF (Lossless)";
    $("#psec-clear").disabled = busy || (!has && !hasPass);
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
        ? `Ready: ${lastOutName} (${formatSize(lastOutBlob.size)} · selectable text preserved)`
        : "Your file stays on your device — 100% offline encryption & lossless unlocking.";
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

      $("#psec-print").addEventListener("change", (e) => { settings.allowPrinting = e.target.checked; saveSettings(); });
      $("#psec-copy").addEventListener("change", (e) => { settings.allowCopying = e.target.checked; saveSettings(); });
      for (const id of ["#psec-pass", "#psec-pass2", "#psec-owner", "#psec-unlock-pass"]) {
        const inp = $(id);
        if (inp) inp.addEventListener("input", renderControls);
      }

      MF.dropZone($("#psec-drop"), inspectIncomingPdf);
      renderAll();
    },
    onKey(e) {
      if (MF.typing()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") { e.preventDefault(); $("#psec-open").click(); }
    },
  });
  MF.registerReceiver("pdf-security", "pdf", inspectIncomingPdf);
})();
