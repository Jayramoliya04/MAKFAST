/* Offline QR Code Studio:
   Generates scan-ready UPI Payment, Website Link / Text, WiFi Connect, and WhatsApp QRs
   with custom dot shapes, brand colors, center logo badges, UPI standee poster mode,
   HD PNG / Vector SVG downloads, Clipboard copy, and Send-to-Tool handoff. */
(function () {
  "use strict";
  const { $, el, toast, download, formatSize } = MF;

  const TYPES = [
    { id: "upi", label: "UPI Payment" },
    { id: "link", label: "Link / Text" },
    { id: "wifi", label: "WiFi Network" },
    { id: "wa", label: "WhatsApp" },
  ];
  const LOGO_MODES = [
    { id: "none", label: "No Logo" },
    { id: "makfast", label: "MAKFAST Logo" },
    { id: "custom", label: "Upload Logo" },
  ];
  const LOGO_SHAPES = [
    { id: "round", label: "Rounded Badge" },
    { id: "circle", label: "Circle" },
    { id: "raw", label: "No Pad" },
  ];
  const DOT_STYLES = [
    { id: "square", label: "Square" },
    { id: "rounded", label: "Rounded" },
    { id: "dots", label: "Dots" },
  ];
  const COLOR_THEMES = [
    { id: "dark", label: "Classic", fg: "#0B1220", bg: "#FFFFFF" },
    { id: "royal", label: "Royal Blue", fg: "#1D4ED8", bg: "#FFFFFF" },
    { id: "neon", label: "Neon Purple", fg: "#7C3AED", bg: "#FFFFFF" },
    { id: "emerald", label: "Emerald", fg: "#047857", bg: "#FFFFFF" },
    { id: "crimson", label: "Rose", fg: "#BE123C", bg: "#FFFFFF" },
  ];
  const SIZES = [
    { id: 512, label: "512 px" },
    { id: 1024, label: "1024 px (HD)" },
    { id: 2048, label: "2048 px (Print)" },
  ];
  const ECS = [
    { id: "M", label: "M (15%)" },
    { id: "Q", label: "Q (25%)" },
    { id: "H", label: "H (30% Best w/ Logo)" },
  ];

  const DEFAULT_SETTINGS = {
    type: "upi",
    // UPI
    upiId: "makfast@okaxis",
    upiName: "MAKFAST Store",
    upiAmount: "",
    upiNote: "",
    upiCard: true,
    // Link / Text
    linkText: "https://jayramoliya04.github.io/MAKFAST/",
    // WiFi
    wifiSsid: "MAKFAST_5G",
    wifiPass: "",
    wifiSec: "WPA",
    wifiHidden: false,
    // WhatsApp
    waPhone: "",
    waMsg: "Hi! I scanned your QR code.",
    // Styling & Logo
    logoMode: "makfast",
    logoShape: "round",
    logoSizePct: 21,
    dotStyle: "rounded",
    fg: "#0B1220",
    bg: "#FFFFFF",
    transparentBg: false,
    ec: "H",
    exportSize: 1024,
  };

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("qr_studio", {}));
  const saveSettings = () => {
    const clean = Object.assign({}, settings);
    MF.store.set("qr_studio", clean);
  };

  let builtinLogoImg = null;
  let customLogoImg = null;
  let customLogoName = "";
  let lastPayload = "";
  let lastMatrixCount = 0;

  if (typeof window.qrcode === "function" && window.qrcode.stringToBytesFuncs && window.qrcode.stringToBytesFuncs["UTF-8"]) {
    window.qrcode.stringToBytes = window.qrcode.stringToBytesFuncs["UTF-8"];
  }

  function loadImageSrc(src) {
    return new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = src;
    });
  }

  function buildPayload() {
    if (settings.type === "upi") {
      const pa = (settings.upiId || "").trim();
      const pn = (settings.upiName || "").trim();
      const am = (settings.upiAmount || "").trim();
      const tn = (settings.upiNote || "").trim();
      if (!pa) return { ok: false, payload: "", hint: "Enter a valid UPI ID (e.g. name@okaxis or 98xxxxxxxx@ybl)." };
      const pairs = [["pa", pa]];
      if (pn) pairs.push(["pn", pn]);
      if (am && !isNaN(Number(am)) && Number(am) > 0) pairs.push(["am", Number(am).toFixed(2).replace(/\.00$/, "")]);
      pairs.push(["cu", "INR"]);
      if (tn) pairs.push(["tn", tn]);
      return { ok: true, payload: "upi://pay?" + pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&") };
    }

    if (settings.type === "wifi") {
      const ssid = (settings.wifiSsid || "").trim();
      if (!ssid) return { ok: false, payload: "", hint: "Enter a WiFi Network Name (SSID)." };
      const esc = (s) => String(s || "").replace(/([\\;,:"])/g, "\\$1");
      const sec = settings.wifiSec || "WPA";
      const pass = sec === "nopass" ? "" : `P:${esc(settings.wifiPass)};`;
      return {
        ok: true,
        payload: `WIFI:T:${sec};S:${esc(ssid)};${pass}H:${settings.wifiHidden ? "true" : "false"};;`,
      };
    }

    if (settings.type === "wa") {
      const digits = String(settings.waPhone || "").replace(/[^\d]/g, "");
      if (digits.length < 7) return { ok: false, payload: "", hint: "Enter WhatsApp phone number with country code (e.g. 919876543210)." };
      const msg = (settings.waMsg || "").trim();
      return {
        ok: true,
        payload: `https://wa.me/${digits}` + (msg ? `?text=${encodeURIComponent(msg)}` : ""),
      };
    }

    const txt = (settings.linkText || "").trim();
    if (!txt) return { ok: false, payload: "", hint: "Enter a website URL or text." };
    return { ok: true, payload: txt };
  }

  function makeQrMatrix(text, ec) {
    const qr = window.qrcode(0, ec);
    qr.addData(text, "Byte");
    qr.make();
    return qr;
  }

  function getActiveLogoImg() {
    if (settings.logoMode === "makfast") return builtinLogoImg;
    if (settings.logoMode === "custom") return customLogoImg;
    return null;
  }

  function isFinderCell(r, c, n) {
    return (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function renderQrToCanvas(targetSize) {
    const built = buildPayload();
    if (!built.ok || typeof window.qrcode !== "function") return null;

    const ec = getActiveLogoImg() && settings.ec === "M" ? "Q" : settings.ec;
    const qr = makeQrMatrix(built.payload, ec);
    const count = qr.getModuleCount();
    lastPayload = built.payload;
    lastMatrixCount = count;

    const isCard = settings.type === "upi" && settings.upiCard && !settings.transparentBg;
    const padModules = 3;
    const qrBoxSize = isCard ? Math.round(targetSize * 0.72) : targetSize;
    const outW = targetSize;
    const outH = isCard ? Math.round(targetSize * 1.24) : targetSize;

    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");

    if (isCard) {
      // Sleek printable UPI merchant card
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, outW, outH);

      // Top accent header bar
      const hdrH = Math.round(outH * 0.13);
      const grad = ctx.createLinearGradient(0, 0, outW, hdrH);
      grad.addColorStop(0, settings.fg === "#0B1220" ? "#0EA5E9" : settings.fg);
      grad.addColorStop(1, "#7C3AED");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, outW, hdrH);

      ctx.fillStyle = "#FFFFFF";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const title = (settings.upiName || "MAKFAST Pay").slice(0, 28);
      ctx.font = `800 ${Math.round(outW * 0.052)}px "Segoe UI", system-ui, sans-serif`;
      ctx.fillText(title, outW / 2, hdrH * 0.44);
      ctx.font = `600 ${Math.round(outW * 0.028)}px "Segoe UI", system-ui, sans-serif`;
      ctx.fillStyle = "rgba(255,255,255,0.88)";
      ctx.fillText("SCAN & PAY WITH ANY UPI APP", outW / 2, hdrH * 0.78);
    } else if (!settings.transparentBg) {
      ctx.fillStyle = settings.bg;
      ctx.fillRect(0, 0, outW, outH);
    }

    const qrX0 = Math.round((outW - qrBoxSize) / 2);
    const qrY0 = isCard ? Math.round(outH * 0.165) : 0;

    if (!settings.transparentBg && isCard) {
      ctx.fillStyle = settings.bg;
      roundRectPath(ctx, qrX0 - 14, qrY0 - 14, qrBoxSize + 28, qrBoxSize + 28, Math.round(qrBoxSize * 0.05));
      ctx.fill();
      ctx.strokeStyle = "rgba(15, 23, 42, 0.10)";
      ctx.lineWidth = Math.max(2, Math.round(outW * 0.003));
      ctx.stroke();
    }

    const totalCells = count + padModules * 2;
    const cell = qrBoxSize / totalCells;
    const originX = qrX0 + padModules * cell;
    const originY = qrY0 + padModules * cell;

    const logoImg = getActiveLogoImg();
    const logoBoxSize = logoImg ? qrBoxSize * (settings.logoSizePct / 100) : 0;
    const logoCx = qrX0 + qrBoxSize / 2;
    const logoCy = qrY0 + qrBoxSize / 2;
    const padBadge = logoBoxSize * 0.14;
    const cutoutHalf = logoImg ? (logoBoxSize / 2 + padBadge) : 0;

    ctx.fillStyle = settings.fg;
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (!qr.isDark(r, c)) continue;
        const x = originX + c * cell;
        const y = originY + r * cell;
        const cx = x + cell / 2;
        const cy = y + cell / 2;
        if (logoImg && Math.abs(cx - logoCx) < cutoutHalf && Math.abs(cy - logoCy) < cutoutHalf) {
          continue; // clear central area cleanly under logo badge
        }

        if (settings.dotStyle === "dots" && !isFinderCell(r, c, count)) {
          ctx.beginPath();
          ctx.arc(cx, cy, cell * 0.42, 0, Math.PI * 2);
          ctx.fill();
        } else if (settings.dotStyle === "rounded") {
          roundRectPath(ctx, x + cell * 0.05, y + cell * 0.05, cell * 0.90, cell * 0.90, cell * 0.34);
          ctx.fill();
        } else {
          ctx.fillRect(Math.floor(x), Math.floor(y), Math.ceil(cell), Math.ceil(cell));
        }
      }
    }

    if (logoImg) {
      const lx = logoCx - logoBoxSize / 2;
      const ly = logoCy - logoBoxSize / 2;
      if (settings.logoShape !== "raw") {
        ctx.save();
        ctx.fillStyle = settings.transparentBg ? "#FFFFFF" : settings.bg;
        if (settings.logoShape === "circle") {
          ctx.beginPath();
          ctx.arc(logoCx, logoCy, logoBoxSize / 2 + padBadge * 0.8, 0, Math.PI * 2);
          ctx.fill();
        } else {
          roundRectPath(ctx, lx - padBadge * 0.8, ly - padBadge * 0.8, logoBoxSize + padBadge * 1.6, logoBoxSize + padBadge * 1.6, logoBoxSize * 0.22);
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.save();
      if (settings.logoShape === "circle") {
        ctx.beginPath();
        ctx.arc(logoCx, logoCy, logoBoxSize / 2, 0, Math.PI * 2);
        ctx.clip();
      } else {
        roundRectPath(ctx, lx, ly, logoBoxSize, logoBoxSize, logoBoxSize * 0.16);
        ctx.clip();
      }
      // Preserve logo aspect ratio centered inside square badge
      const ar = logoImg.width / Math.max(1, logoImg.height);
      let dw = logoBoxSize, dh = logoBoxSize;
      if (ar > 1) dh = logoBoxSize / ar;
      else dw = logoBoxSize * ar;
      ctx.drawImage(logoImg, logoCx - dw / 2, logoCy - dh / 2, dw, dh);
      ctx.restore();
    }

    if (isCard) {
      const footY = qrY0 + qrBoxSize + Math.round(outH * 0.055);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#0F172A";
      ctx.font = `700 ${Math.round(outW * 0.036)}px "Cascadia Mono", Consolas, monospace`;
      ctx.fillText(settings.upiId.trim(), outW / 2, footY);

      const amt = (settings.upiAmount || "").trim();
      const subText = amt && !isNaN(Number(amt)) && Number(amt) > 0
        ? `Amount: ₹${Number(amt).toFixed(2).replace(/\.00$/, "")}`
        : "GPay · PhonePe · Paytm · BHIM";
      ctx.fillStyle = "#475569";
      ctx.font = `600 ${Math.round(outW * 0.029)}px "Segoe UI", system-ui, sans-serif`;
      ctx.fillText(subText, outW / 2, footY + Math.round(outH * 0.042));
    }

    return canvas;
  }

  function buildSvgString(size = 1024) {
    const built = buildPayload();
    if (!built.ok || typeof window.qrcode !== "function") return null;

    const ec = getActiveLogoImg() && settings.ec === "M" ? "Q" : settings.ec;
    const qr = makeQrMatrix(built.payload, ec);
    const count = qr.getModuleCount();
    const pad = 3;
    const total = count + pad * 2;
    const cell = size / total;

    const logoImg = getActiveLogoImg();
    const logoBox = logoImg ? size * (settings.logoSizePct / 100) : 0;
    const cx0 = size / 2;
    const padBadge = logoBox * 0.14;
    const cutHalf = logoImg ? (logoBox / 2 + padBadge) : 0;

    const parts = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`,
    ];
    if (!settings.transparentBg) {
      parts.push(`<rect width="100%" height="100%" fill="${settings.bg}"/>`);
    }

    let pathD = "";
    const circles = [];
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (!qr.isDark(r, c)) continue;
        const x = (c + pad) * cell;
        const y = (r + pad) * cell;
        const mx = x + cell / 2;
        const my = y + cell / 2;
        if (logoImg && Math.abs(mx - cx0) < cutHalf && Math.abs(my - cx0) < cutHalf) continue;
        if (settings.dotStyle === "dots" && !isFinderCell(r, c, count)) {
          circles.push(`<circle cx="${mx.toFixed(2)}" cy="${my.toFixed(2)}" r="${(cell * 0.42).toFixed(2)}"/>`);
        } else {
          pathD += `M${x.toFixed(2)},${y.toFixed(2)}h${cell.toFixed(2)}v${cell.toFixed(2)}h-${cell.toFixed(2)}z`;
        }
      }
    }

    parts.push(`<g fill="${settings.fg}">`);
    if (pathD) parts.push(`<path d="${pathD}"/>`);
    if (circles.length) parts.push(circles.join(""));
    parts.push("</g>");

    if (logoImg) {
      const lc = document.createElement("canvas");
      const maxDim = 256;
      const ar = logoImg.width / Math.max(1, logoImg.height);
      lc.width = ar >= 1 ? maxDim : Math.max(1, Math.round(maxDim * ar));
      lc.height = ar >= 1 ? Math.max(1, Math.round(maxDim / ar)) : maxDim;
      lc.getContext("2d").drawImage(logoImg, 0, 0, lc.width, lc.height);
      const dataUrl = lc.toDataURL("image/png");
      const lx = cx0 - logoBox / 2;
      const ly = cx0 - logoBox / 2;
      if (settings.logoShape === "circle") {
        parts.push(`<circle cx="${cx0}" cy="${cx0}" r="${(logoBox / 2 + padBadge * 0.8).toFixed(2)}" fill="${settings.transparentBg ? "#FFFFFF" : settings.bg}"/>`);
      } else if (settings.logoShape === "round") {
        const bx = (lx - padBadge * 0.8).toFixed(2);
        const bw = (logoBox + padBadge * 1.6).toFixed(2);
        parts.push(`<rect x="${bx}" y="${bx}" width="${bw}" height="${bw}" rx="${(logoBox * 0.22).toFixed(2)}" fill="${settings.transparentBg ? "#FFFFFF" : settings.bg}"/>`);
      }
      parts.push(`<image href="${dataUrl}" x="${lx.toFixed(2)}" y="${ly.toFixed(2)}" width="${logoBox.toFixed(2)}" height="${logoBox.toFixed(2)}" preserveAspectRatio="xMidYMid meet"/>`);
    }
    parts.push("</svg>");
    return parts.join("");
  }

  function updatePreview() {
    const stage = $("#qr-preview-canvas");
    const empty = $("#qr-empty");
    const payloadEl = $("#qr-payload-preview");
    const metaEl = $("#qr-meta-line");
    const built = buildPayload();

    const dlPng = $("#qr-dl-png");
    const dlSvg = $("#qr-dl-svg");
    const copyBtn = $("#qr-copy");
    const sendBtn = $("#qr-send");

    if (!built.ok) {
      if (stage) stage.hidden = true;
      if (empty) {
        empty.hidden = false;
        $("#qr-empty-msg").textContent = built.hint || "Enter details on the left to generate your QR code.";
      }
      if (payloadEl) payloadEl.textContent = "Waiting for valid input…";
      if (metaEl) metaEl.textContent = "Ready";
      for (const b of [dlPng, dlSvg, copyBtn, sendBtn]) if (b) b.disabled = true;
      return;
    }

    const rendered = renderQrToCanvas(720);
    if (!rendered || !stage) return;

    stage.width = rendered.width;
    stage.height = rendered.height;
    stage.getContext("2d").drawImage(rendered, 0, 0);
    stage.hidden = false;
    if (empty) empty.hidden = true;
    stage.classList.toggle("is-transparent", !!settings.transparentBg);

    if (payloadEl) payloadEl.textContent = built.payload;
    if (metaEl) {
      const ecLabel = getActiveLogoImg() && settings.ec === "M" ? "Q" : settings.ec;
      metaEl.textContent = `${lastMatrixCount}×${lastMatrixCount} grid · EC ${ecLabel} · Export ${settings.exportSize}px` +
        (getActiveLogoImg() ? ` · Logo ${settings.logoSizePct}%` : "");
    }
    for (const b of [dlPng, dlSvg, copyBtn, sendBtn]) if (b) b.disabled = false;
  }

  function renderFormFields() {
    const host = $("#qr-fields");
    if (!host) return;
    const nodes = [];
    const bindInput = (id, placeholder, val, type, onChange) => {
      const inp = el("input", { class: "field", id, type: type || "text", value: val, placeholder });
      inp.addEventListener("input", () => { onChange(inp.value); saveSettings(); updatePreview(); });
      return inp;
    };

    if (settings.type === "upi") {
      nodes.push(el("span", { class: "label" }, "UPI ID (VPA) *"));
      nodes.push(bindInput("qr-upi-id", "e.g. shop@okaxis or 98xxxxxxxx@ybl", settings.upiId, "text", (v) => { settings.upiId = v; }));
      nodes.push(el("span", { class: "label", style: { marginTop: "8px" } }, "Shop / Payee Name"));
      nodes.push(bindInput("qr-upi-name", "e.g. MAKFAST Digital Store", settings.upiName, "text", (v) => { settings.upiName = v; }));
      const row = el("div", { class: "row", style: { gap: "8px", marginTop: "8px", alignItems: "end" } }, [
        el("div", { class: "grow" }, [
          el("span", { class: "label" }, "Amount ₹ (Optional)"),
          bindInput("qr-upi-amt", "Any amount", settings.upiAmount, "number", (v) => { settings.upiAmount = v; }),
        ]),
        el("div", { class: "grow" }, [
          el("span", { class: "label" }, "Note (Optional)"),
          bindInput("qr-upi-note", "Invoice #104", settings.upiNote, "text", (v) => { settings.upiNote = v; }),
        ]),
      ]);
      nodes.push(row);
      const cardChk = el("label", { class: "check", style: { marginTop: "10px" } }, [
        (() => {
          const c = el("input", { type: "checkbox" });
          c.checked = !!settings.upiCard;
          c.addEventListener("change", () => { settings.upiCard = c.checked; saveSettings(); updatePreview(); });
          return c;
        })(),
        "Add printable UPI Payment Standee Card frame",
      ]);
      nodes.push(cardChk);
    } else if (settings.type === "wifi") {
      nodes.push(el("span", { class: "label" }, "WiFi Network Name (SSID) *"));
      nodes.push(bindInput("qr-wifi-ssid", "e.g. Office_5G", settings.wifiSsid, "text", (v) => { settings.wifiSsid = v; }));
      nodes.push(el("span", { class: "label", style: { marginTop: "8px" } }, "WiFi Password"));
      const passInp = bindInput("qr-wifi-pass", "Leave blank if Open network", settings.wifiPass, "text", (v) => { settings.wifiPass = v; });
      nodes.push(passInp);
      nodes.push(el("span", { class: "label", style: { marginTop: "8px" } }, "Security"));
      const secRow = el("div", { class: "chips" });
      const paintSec = () => {
        secRow.replaceChildren(...["WPA", "WEP", "nopass"].map((s) => el("button", {
          class: "chip" + (settings.wifiSec === s ? " on" : ""),
          type: "button",
          onclick: () => { settings.wifiSec = s; saveSettings(); paintSec(); updatePreview(); },
        }, s === "nopass" ? "Open (No Password)" : s === "WPA" ? "WPA / WPA2" : "WEP")));
      };
      paintSec();
      nodes.push(secRow);
      const hidChk = el("label", { class: "check", style: { marginTop: "10px" } }, [
        (() => {
          const c = el("input", { type: "checkbox" });
          c.checked = !!settings.wifiHidden;
          c.addEventListener("change", () => { settings.wifiHidden = c.checked; saveSettings(); updatePreview(); });
          return c;
        })(),
        "Hidden SSID network",
      ]);
      nodes.push(hidChk);
    } else if (settings.type === "wa") {
      nodes.push(el("span", { class: "label" }, "WhatsApp Number (with country code) *"));
      nodes.push(bindInput("qr-wa-phone", "e.g. 919876543210", settings.waPhone, "tel", (v) => { settings.waPhone = v; }));
      nodes.push(el("span", { class: "label", style: { marginTop: "8px" } }, "Prefilled Greeting Message (Optional)"));
      nodes.push(bindInput("qr-wa-msg", "e.g. Hello, I want to place an order!", settings.waMsg, "text", (v) => { settings.waMsg = v; }));
    } else {
      nodes.push(el("span", { class: "label" }, "Website URL or Text *"));
      const ta = el("textarea", { class: "field", id: "qr-link-txt", rows: "3", placeholder: "https://example.com or any text…" }, settings.linkText);
      ta.value = settings.linkText;
      ta.addEventListener("input", () => { settings.linkText = ta.value; saveSettings(); updatePreview(); });
      nodes.push(ta);
    }

    host.replaceChildren(...nodes);
  }

  async function handleCustomLogo(file) {
    if (!file || !MF.isImage(file)) {
      toast("Please choose an image file (PNG, JPG, WEBP, SVG) for the center logo.", "err");
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImageSrc(url);
      customLogoImg = img;
      customLogoName = file.name;
      settings.logoMode = "custom";
      saveSettings();
      renderControls();
      updatePreview();
      toast(`Logo loaded: ${file.name}`, "ok");
    } catch (e) {
      toast("Could not load logo image.", "err");
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
  }

  function renderControls() {
    const paintTypes = () => {
      $("#qr-types").replaceChildren(...TYPES.map((t) => el("button", {
        class: "chip" + (settings.type === t.id ? " on" : ""),
        type: "button",
        onclick: () => { settings.type = t.id; saveSettings(); paintTypes(); renderFormFields(); updatePreview(); },
      }, t.label)));
    };

    const paintLogos = () => {
      $("#qr-logo-modes").replaceChildren(...LOGO_MODES.map((m) => el("button", {
        class: "chip" + (settings.logoMode === m.id ? " on" : ""),
        type: "button",
        onclick: async () => {
          if (m.id === "custom") {
            const files = await MF.pickFiles({ accept: "image/*", multiple: false });
            if (files.length) handleCustomLogo(files[0]);
            return;
          }
          settings.logoMode = m.id;
          saveSettings();
          paintLogos();
          $("#qr-logo-opts").hidden = settings.logoMode === "none";
          updatePreview();
        },
      }, m.id === "custom" && customLogoName ? `Logo: ${customLogoName.slice(0, 12)}` : m.label)));
      $("#qr-logo-opts").hidden = settings.logoMode === "none";
    };

    const paintLogoShapes = () => {
      $("#qr-logo-shapes").replaceChildren(...LOGO_SHAPES.map((s) => el("button", {
        class: "chip" + (settings.logoShape === s.id ? " on" : ""),
        type: "button",
        onclick: () => { settings.logoShape = s.id; saveSettings(); paintLogoShapes(); updatePreview(); },
      }, s.label)));
    };

    const paintDots = () => {
      $("#qr-dot-styles").replaceChildren(...DOT_STYLES.map((d) => el("button", {
        class: "chip" + (settings.dotStyle === d.id ? " on" : ""),
        type: "button",
        onclick: () => { settings.dotStyle = d.id; saveSettings(); paintDots(); updatePreview(); },
      }, d.label)));
    };

    const paintColors = () => {
      $("#qr-color-presets").replaceChildren(...COLOR_THEMES.map((c) => el("button", {
        class: "chip" + (settings.fg.toLowerCase() === c.fg.toLowerCase() ? " on" : ""),
        type: "button",
        onclick: () => {
          settings.fg = c.fg;
          settings.bg = c.bg;
          $("#qr-fg-pick").value = c.fg;
          $("#qr-bg-pick").value = c.bg;
          saveSettings();
          paintColors();
          updatePreview();
        },
      }, c.label)));
    };

    const paintSizes = () => {
      $("#qr-sizes").replaceChildren(...SIZES.map((s) => el("button", {
        class: "chip" + (settings.exportSize === s.id ? " on" : ""),
        type: "button",
        onclick: () => { settings.exportSize = s.id; saveSettings(); paintSizes(); updatePreview(); },
      }, s.label)));
    };

    const paintEc = () => {
      $("#qr-ecs").replaceChildren(...ECS.map((e) => el("button", {
        class: "chip" + (settings.ec === e.id ? " on" : ""),
        type: "button",
        onclick: () => { settings.ec = e.id; saveSettings(); paintEc(); updatePreview(); },
      }, e.label)));
    };

    paintTypes();
    paintLogos();
    paintLogoShapes();
    paintDots();
    paintColors();
    paintSizes();
    paintEc();

    $("#qr-logo-size").value = settings.logoSizePct;
    $("#qr-logo-size-val").textContent = `${settings.logoSizePct}%`;
    $("#qr-fg-pick").value = settings.fg;
    $("#qr-bg-pick").value = settings.bg;
    $("#qr-trans-bg").checked = !!settings.transparentBg;
  }

  async function exportCanvasBlob(mime = "image/png") {
    const canvas = renderQrToCanvas(settings.exportSize);
    if (!canvas) return null;
    return new Promise((res) => canvas.toBlob(res, mime));
  }

  function mount() {
    renderControls();
    renderFormFields();
    updatePreview();

    loadImageSrc("assets/icon-192.png").then((img) => {
      builtinLogoImg = img;
      if (settings.logoMode === "makfast") updatePreview();
    }).catch(() => {});

    $("#qr-logo-size").addEventListener("input", (e) => {
      settings.logoSizePct = Number(e.target.value);
      $("#qr-logo-size-val").textContent = `${settings.logoSizePct}%`;
      saveSettings();
      updatePreview();
    });
    $("#qr-fg-pick").addEventListener("input", (e) => {
      settings.fg = e.target.value;
      saveSettings();
      updatePreview();
    });
    $("#qr-bg-pick").addEventListener("input", (e) => {
      settings.bg = e.target.value;
      saveSettings();
      updatePreview();
    });
    $("#qr-trans-bg").addEventListener("change", (e) => {
      settings.transparentBg = e.target.checked;
      saveSettings();
      updatePreview();
    });

    $("#qr-dl-png").addEventListener("click", async () => {
      const blob = await exportCanvasBlob("image/png");
      if (!blob) return;
      const name = `makfast_qr_${settings.type}.png`;
      download(blob, name);
      MF.stats.record(1, 0);
      toast(`Downloaded ${name} (${formatSize(blob.size)})`, "ok");
    });

    $("#qr-dl-svg").addEventListener("click", () => {
      const svg = buildSvgString(settings.exportSize);
      if (!svg) return;
      const blob = new Blob([svg], { type: "image/svg+xml" });
      const name = `makfast_qr_${settings.type}.svg`;
      download(blob, name);
      MF.stats.record(1, 0);
      toast(`Downloaded vector ${name}`, "ok");
    });

    $("#qr-copy").addEventListener("click", async () => {
      const blob = await exportCanvasBlob("image/png");
      if (!blob) return;
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        toast("QR image copied to clipboard!", "ok");
      } catch (e) {
        toast("Clipboard copy blocked — use Download PNG instead.", "info");
      }
    });

    $("#qr-send").addEventListener("click", async () => {
      const blob = await exportCanvasBlob("image/png");
      if (!blob) return;
      MF.pickSendTarget("image", [{ blob, name: `makfast_qr_${settings.type}.png` }], "Sent");
    });

    $("#qr-clear").addEventListener("click", () => {
      Object.assign(settings, DEFAULT_SETTINGS);
      customLogoImg = null;
      customLogoName = "";
      saveSettings();
      renderControls();
      renderFormFields();
      updatePreview();
      toast("QR Studio reset to defaults.", "info");
    });

    MF.renderPresetBar($("#qr-presets"), {
      scope: "qr_studio",
      getData: () => Object.assign({}, settings),
      applyData: (data) => {
        Object.assign(settings, data);
        saveSettings();
        renderControls();
        renderFormFields();
        updatePreview();
      },
    });
  }

  MF.registerReceiver("qr-generator", "image", (files) => {
    const img = (files || []).find(MF.isImage);
    if (img) handleCustomLogo(img);
  });

  MF.tool("qr-generator", { mount });
})();
