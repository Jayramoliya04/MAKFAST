"""
BLUM catalogue builder
- Excel ke SKU_number (= PDF ka "Article ID") se PDF ki product image nikalta hai
- Image ko code ke naam se save karta hai (PDF_Images/<SKU>.png)
- Website images folder (Website_Images/<SKU>.jpg) alag rakhta hai - jo image wahan mile vo pehle use hoti hai
- Search-friendly keywords banata hai
- Nayi Excel banata hai jisme image path + keywords hote hain

Usage:
  python build_blum_catalog.py <excel> <pdf> <output_dir>
"""
import re
import sys
from pathlib import Path

import pandas as pd
import pymupdf

EXCEL, PDF, OUT = (Path(a) for a in sys.argv[1:4])
PDF_DIR = OUT / "BLUM_Images" / "PDF_Images"
WEB_DIR = OUT / "BLUM_Images" / "Website_Images"
PDF_DIR.mkdir(parents=True, exist_ok=True)
WEB_DIR.mkdir(parents=True, exist_ok=True)

# ---------------------------------------------------------------- PDF parsing
ART_CODE = re.compile(r"^(?=.*\d)(?=.*[A-Z])[0-9A-Z][0-9A-Z.+\-/]{4,}$")


def merge_heavy_overlaps(boxes):
    """Ek hi picture ke tukde (heavy overlap) ko jodna; sirf touching boxes ko nahi."""
    boxes = [pymupdf.Rect(b) for b in boxes]
    changed = True
    while changed:
        changed = False
        for i in range(len(boxes)):
            for j in range(i + 1, len(boxes)):
                a, b = boxes[i], boxes[j]
                inter = pymupdf.Rect(a) & b
                if inter.is_empty:
                    continue
                small = min(a.get_area(), b.get_area())
                if small and inter.get_area() / small > 0.30:
                    boxes[i] = a | b
                    del boxes[j]
                    changed = True
                    break
            if changed:
                break
    return boxes


def parse_pdf(path):
    doc = pymupdf.open(path)
    info = {}  # sku -> dict(page, rect, material, section)
    for page in doc:
        words = page.get_text("words")
        headers = sorted(w[1] for w in words if w[4] == "Article" and w[0] < 130)
        ids = [w for w in words if re.fullmatch(r"\d{7}", w[4]) and 90 < w[0] < 135]
        if not ids:
            continue
        # section titles (orange bars) = bold-ish centred lines just above "Article ID"
        lines = []
        for b in page.get_text("dict")["blocks"]:
            for l in b.get("lines", []):
                t = " ".join(s["text"] for s in l["spans"]).strip()
                bold = all(s["flags"] & 16 for s in l["spans"] if s["text"].strip())
                if t and bold:
                    lines.append((l["bbox"][1], l["bbox"][0], t))

        def section_of(y):
            prev = [h for h in headers if h <= y + 2]
            return prev[-1] if prev else -1

        def section_title(hy):
            cands = sorted((ly, t) for (ly, lx, t) in lines if hy - 70 < ly < hy - 2
                           and "Article" not in t and "Material" not in t and "Information" not in t
                           and not t.startswith("(") and not re.fullmatch(r"[\d₹,.\s]+|SET|PC|UoM|MOQ|MRP", t))
            return cands[-1][1] if cands else ""

        infos = [im for im in page.get_image_info(xrefs=True)
                 if im["bbox"][2] < 105 and (im["bbox"][2] - im["bbox"][0]) > 8
                 and (im["bbox"][3] - im["bbox"][1]) > 8 and im["xref"]]
        regions = merge_heavy_overlaps([im["bbox"] for im in infos])
        parts = {}
        for r in regions:
            parts[tuple(r)] = [(pymupdf.Rect(im["bbox"]), im["xref"]) for im in infos
                               if pymupdf.Rect(im["bbox"]).intersects(r)
                               and (pymupdf.Rect(im["bbox"]) & r).get_area() > 0.7 * pymupdf.Rect(im["bbox"]).get_area()]

        for w in ids:
            sku = w[4]
            yc = (w[1] + w[3]) / 2
            sec = section_of(yc)
            same = [r for r in regions if section_of((r.y0 + r.y1) / 2) == sec]
            best = None
            if same:
                containing = [r for r in same if r.y0 - 1 <= yc <= r.y1 + 1]
                pool = containing or same
                best = min(pool, key=lambda r: abs((r.y0 + r.y1) / 2 - yc))
            else:
                # lambi image jo kai sections cover kare (e.g. SPACE TOWER)
                containing = [r for r in regions if r.y0 - 1 <= yc <= r.y1 + 1]
                if containing:
                    best = containing[0]
            mat = [x[4] for x in words if abs(((x[1] + x[3]) / 2) - yc) < 3 and 128 < x[0] < 222 and not re.search(r"[a-z]", x[4])]
            material = " ".join(mat) if mat and ART_CODE.match(mat[0]) else ""
            if sku not in info or (info[sku]["rect"] is None and best is not None):
                info[sku] = dict(page=page.number, rect=best, material=material,
                                 parts=parts.get(tuple(best), []) if best is not None else [],
                                 section=section_title(sec) if sec >= 0 else "")
    return doc, info


doc, pdfinfo = parse_pdf(PDF)

# ---------------------------------------------------------------- keywords
STOP = {"with", "for", "and", "&", "the", "of", "to", "at", "on", "in", "set", "incl", "approx",
        "starting", "a", "an", "or", "by", "from", "list", "below", "order", "additionally",
        "appropriate", "finish", "seperately", "separately", "pieces", "piece", "type", "information",
        "components", "mm", "kg", "add", "x"}

FAMILY_TERMS = [
    # (regex in name/section, extra true search terms)
    (r"AVENTOS", ["lift system", "lift up system", "kitchen lift up fitting", "flap fitting",
                  "overhead cabinet lift"]),
    (r"AVENTOS HF", ["bi-fold lift", "folding lift system"]),
    (r"AVENTOS HS", ["up and over lift"]),
    (r"AVENTOS HL", ["lift up parallel"]),
    (r"AVENTOS HK-XS|AVENTOS HK-S|AVENTOS HK top|AVENTOS HK", ["stay lift"]),
    (r"CLIP top|HINGE|Hinge", ["hinge", "concealed hinge", "cabinet hinge", "kitchen hinge",
                               "furniture hinge"]),
    (r"TANDEM(?!BOX)|MOVENTO|Runner|RUNNER", ["drawer runner", "drawer slide", "concealed runner",
                                             "undermount runner", "drawer channel"]),
    (r"Full Extension", ["full extension runner"]),
    (r"Single Extension", ["single extension runner"]),
    (r"LEGRABOX|TANDEMBOX|MERIVOBOX|Drawer|DRAWER", ["drawer system", "box system", "kitchen drawer"]),
    (r"High Fronted Pull-Out", ["high front drawer", "pull out drawer"]),
    (r"Inner Drawer", ["inner drawer", "internal drawer"]),
    (r"Sink", ["sink drawer", "sink unit drawer"]),
    (r"ORGA-LINE|AMBIA-LINE", ["drawer organiser", "inner dividing system", "drawer accessories"]),
    (r"Cutlery", ["cutlery insert", "cutlery tray"]),
    (r"Knife", ["knife holder"]),
    (r"Plate Holder", ["plate holder", "plate organiser"]),
    (r"Spice|Bottle", ["spice holder", "bottle holder"]),
    (r"Foil", ["foil dispenser"]),
    (r"BLUMOTION", ["soft close", "soft closing"]),
    (r"TIP-ON", ["push to open", "handleless opening"]),
    (r"SPACE TOWER", ["pantry unit", "tall unit"]),
    (r"SPACE TWIN", ["space twin"]),
    (r"SPACE STEP", ["kitchen step", "plinth step"]),
    (r"REVEGO", ["pocket door system", "pocket system"]),
    (r"Cover Cap", ["cover cap"]),
    (r"Mounting Plate", ["mounting plate", "hinge plate"]),
    (r"Power Supply", ["power supply", "adapter"]),
    (r"Cable", ["cable"]),
]

FAMILIES = ["AVENTOS HF top", "AVENTOS HS top", "AVENTOS HL top", "AVENTOS HK top", "AVENTOS HK-S",
            "AVENTOS HK-XS", "AVENTOS HF", "AVENTOS HS", "AVENTOS HL", "AVENTOS HK", "CLIP top BLUMOTION",
            "CLIP top", "TANDEMBOX antaro", "TANDEMBOX", "LEGRABOX pure", "LEGRABOX free", "LEGRABOX",
            "MERIVOBOX", "TANDEM plus BLUMOTION", "TANDEM BLUMOTION", "TANDEM TIP-ON", "TANDEM", "MOVENTO",
            "ORGA-LINE", "AMBIA-LINE", "TIP-ON BLUMOTION", "TIP-ON", "SERVO-DRIVE", "BLUMOTION",
            "SPACE TOWER", "SPACE TWIN", "SPACE STEP", "REVEGO", "EXPANDO", "MODUL"]

COLORS = ["Light Grey", "Silk White", "Dark Grey", "Dust Grey", "Orion Grey", "Carbon Black",
          "Onyx Black", "Stainless Steel", "Brushed Stainless Steel", "Nickel Plated", "Zinc",
          "Terra Black", "Cristall Grey", "Black", "White", "Grey", "Matt", "Oak", "Walnut"]


def clean(s):
    return re.sub(r"\s+", " ", str(s)).strip(" ,.;:-()")


def build_keywords(row, pinfo):
    name = clean(row["product_name"])
    sku = str(row["SKU_number"]).strip()
    section = pinfo.get("section", "") if pinfo else ""
    material = pinfo.get("material", "") if pinfo else ""
    old = str(row.get("vKeywords") or "")
    text = f"{name} {section}"
    kws = []

    def add(k):
        k = clean(str(k).replace(",", " "))
        if not k or k.lower() in STOP or len(k) < 2:
            return
        if k.lower() not in {x.lower() for x in kws}:
            kws.append(k)

    # codes - sabse upar, exact search ke liye
    add(sku)
    art = material.split()[0] if material else ""
    if not art:  # old keywords me se article code (e.g. 22F1502, 550H3500T)
        for tok in old.split(","):
            tok = tok.strip()
            if ART_CODE.match(tok) and not tok.isdigit() and tok.upper() == tok and len(tok) >= 6:
                art = tok
                break
    if art:
        add(art)
        add(f"Blum {art}")
    if material:
        add(material)
    add("Blum")
    add(f"Blum {sku}")

    # family
    for fam in FAMILIES:
        if re.search(re.escape(fam), text, re.I):
            add(fam)
            add(f"Blum {fam}")
            break
    # full name phrases (comma ke hisaab se)
    # comma-separated list hai, isliye kisi keyword ke andar comma nahi
    for part in re.split(r",|\(|\)", name):
        add(part)
    if section:
        add(re.sub(r"^\d+\s+", "", section).replace(",", ""))
    # colors
    for c in COLORS:
        if re.search(r"\b" + re.escape(c) + r"\b", text, re.I):
            add(c)
    # dimensions / capacity
    for m in re.finditer(r"(\d+(?:\.\d+)?)\s*(?:-\s*(\d+(?:\.\d+)?))?\s*(MM|Kg)\b", text, re.I):
        unit = m.group(3).lower()
        val = m.group(1) + (f"-{m.group(2)}" if m.group(2) else "")
        add(f"{val} {unit}")
        add(f"{val}{unit}")
    for m in re.finditer(r"Nominal Length\s*=?\s*(\d+)", text, re.I):
        add(f"{m.group(1)} mm runner" if re.search("runner|TANDEM|MOVENTO", text, re.I)
            else f"{m.group(1)} mm drawer")
        add(f"length {m.group(1)}")
    for m in re.finditer(r"Height\s+([A-Z])\b", text):
        add(f"height {m.group(1)}")
    for m in re.finditer(r"PF\s*:?\s*([\d-]+)", text):
        add(f"power factor {m.group(1)}")
    for m in re.finditer(r"(\d+)\s*°", text):
        add(f"{m.group(1)} degree")
    # true category / use terms
    for pat, terms in FAMILY_TERMS:
        if re.search(pat, text, re.I):
            for t in terms:
                add(t)
    # SERVO-DRIVE: "Suitable for SERVO-DRIVE" sirf compatible hai, khud electric nahi
    if re.search(r"SERVO-DRIVE", text, re.I):
        if re.search(r"Suitable\s+for\s+SERVO-DRIVE", name, re.I) and not name.upper().startswith("SERVO-DRIVE"):
            add("SERVO-DRIVE compatible")
        else:
            for t in ["SERVO-DRIVE", "electric opening", "motorised opening", "electrical opening support"]:
                add(t)
    add("kitchen fittings")
    add("furniture fittings")
    add("hardware")
    return ", ".join(kws)


def xref_pixmap(xref):
    pix = pymupdf.Pixmap(doc, xref)
    smask = doc.xref_get_key(xref, "SMask")
    if smask[0] == "xref":
        try:
            pix = pymupdf.Pixmap(pix, pymupdf.Pixmap(doc, int(smask[1].split()[0])))
        except Exception:
            pass
    if pix.colorspace and pix.colorspace.n not in (1, 3):
        pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
    return pix


def save_region_image(rect, parts, out):
    """Sirf embedded images (table lines / orange bar ke bina) ko white background par jodna."""
    rect = pymupdf.Rect(rect)
    tmp = pymupdf.open()
    pg = tmp.new_page(width=rect.width, height=rect.height)
    native = 1.0
    for bbox, xref in parts:
        pix = xref_pixmap(xref)
        native = max(native, pix.width / max(bbox.width, 1))
        pg.insert_image(pymupdf.Rect(bbox) - (rect.x0, rect.y0, rect.x0, rect.y0), pixmap=pix,
                        keep_proportion=False)
    zoom = min(max(native * 2, 4), 10)  # native resolution x2 (kam se kam 4x)
    pg.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False).save(out)


# ---------------------------------------------------------------- main
df = pd.read_excel(EXCEL)
df["SKU_number"] = df["SKU_number"].astype(str).str.strip()

rows = []
saved = {}
for _, r in df.iterrows():
    sku = r["SKU_number"]
    p = pdfinfo.get(sku)
    pdf_path = ""
    if p and p["rect"] is not None:
        key = (p["page"], tuple(round(v, 1) for v in p["rect"]))
        out = PDF_DIR / f"{sku}.png"
        save_region_image(p["rect"], p["parts"], out)
        saved[key] = out
        pdf_path = str(out)
    web = next((WEB_DIR / f"{sku}{ext}" for ext in (".jpg", ".png", ".webp")
                if (WEB_DIR / f"{sku}{ext}").exists()), None)
    web_path = str(web) if web else ""
    rows.append(dict(
        Blum_Article_Code=(p["material"].split()[0] if p and p["material"] else ""),
        PDF_Material_Description=(p["material"] if p else ""),
        PDF_Section=(p["section"] if p else ""),
        PDF_Page=(p["page"] + 1 if p else ""),
        Website_Image_Path=web_path,
        PDF_Image_Path=pdf_path,
        Image_Source=("Website" if web_path else "PDF" if pdf_path else "NOT FOUND"),
        vKeywords_new=build_keywords(r, p),
    ))

extra = pd.DataFrame(rows)
new = df.copy()
new["product_image"] = [w or pth for w, pth in zip(extra["Website_Image_Path"], extra["PDF_Image_Path"])]
new["vKeywords"] = extra["vKeywords_new"]
for c in ["Blum_Article_Code", "PDF_Material_Description", "PDF_Section", "PDF_Page",
          "Website_Image_Path", "PDF_Image_Path", "Image_Source"]:
    new[c] = extra[c]

xlsx = OUT / "BLUM_products_with_images_keywords.xlsx"
with pd.ExcelWriter(xlsx, engine="openpyxl") as xw:
    new.to_excel(xw, index=False, sheet_name="Products")
    ws = xw.sheets["Products"]
    for col in ws.columns:
        h = col[0].value
        ws.column_dimensions[col[0].column_letter].width = {
            "product_name": 60, "vKeywords": 80, "product_image": 55, "PDF_Image_Path": 55,
            "Website_Image_Path": 55, "PDF_Section": 45}.get(h, 14)
    ws.freeze_panes = "A2"
    missing = new[new["Image_Source"] == "NOT FOUND"][["SKU_number", "product_name"]]
    missing.to_excel(xw, index=False, sheet_name="Missing_Images")

print("rows", len(new))
print(new["Image_Source"].value_counts().to_string())
print("not in PDF at all:", sum(1 for s in df["SKU_number"] if s not in pdfinfo))
print("saved ->", xlsx)
