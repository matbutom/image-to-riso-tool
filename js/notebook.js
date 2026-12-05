/*
  notebook.js — libretas A6 / A5.

  Two parts, each with up to 4 designs:
    · covers: uploaded images, printed with bleed (they fill the trim box plus
      the bleed around it, so a slightly off cut never leaves a white edge)
    · inside pages: built-in patterns (dots, lines, grid) or uploaded designs
  As many notebooks as fit go on each sheet (A3 or A4), in a grid with a
  gutter of 2 × bleed between pieces. The sheet orientation and the rotation
  of the pieces are chosen to fit the most. If a part has fewer designs than
  slots, they repeat (1 2 1 2 …); if it has more, they continue on another
  sheet. Covers come first, then the inside pages.

  Cut marks and the inside patterns are drawn straight into one ink layer
  each after screening, like the flipbook's marks (overlayNotebook): solid
  ink, so thin lines and dots never break up in a screen. The marks sit
  outside the bleed so a guillotine can cut the whole stack.

  Layout lives in state.notebook (undoable); the images don't.
*/

const NB_TRIM_MM = { A6: [105, 148], A5: [148, 210] };
const NB_MAX = 4; // designs per part
const NB_IMG_PX = 2600; // long side kept per uploaded design (A5 + bleed ≈ 300 dpi)
const NB_MARK_SPACE_MM = FLIP_MARK_GAP_MM + FLIP_MARK_MM; // room for the marks outside the bleed
const NB_PATTERN_MARGIN_MM = 8; // blank margin inside the trim around a pattern
const NB_PATTERNS = { dots: "Puntos", lines: "Líneas", grid: "Cuadrícula" };

const notebookImages = new Map(); // id → { src: canvas, thumb, name }
let notebookSeq = 0;
let notebookSheetIndex = 0; // sheet shown in the preview
let notebookSheet = null; // { img, key }

// ── LAYOUT ──────────────────────────────────────

function nbLayoutFor(orientation, rotated) {
  const [pw, ph] = PRINTABLE_MM[state.format]; // portrait
  const [aw, ah] = orientation === "portrait" ? [pw, ph] : [ph, pw];
  const [w0, h0] = NB_TRIM_MM[state.notebook.size];
  const [tw, th] = rotated ? [h0, w0] : [w0, h0];
  const b = state.notebook.bleed;
  const pitchW = tw + 2 * b;
  const pitchH = th + 2 * b;
  const cols = Math.max(0, Math.floor((aw - 2 * NB_MARK_SPACE_MM) / pitchW));
  const rows = Math.max(0, Math.floor((ah - 2 * NB_MARK_SPACE_MM) / pitchH));
  return {
    orientation,
    rotated,
    cols,
    rows,
    perSheet: cols * rows,
    tw,
    th,
    b,
    pitchW,
    pitchH,
    aw,
    ah,
    ox: (aw - cols * pitchW) / 2,
    oy: (ah - rows * pitchH) / 2,
  };
}

// The orientation + rotation that fits the most notebooks (upright pieces
// and the current orientation win ties)
function notebookLayout() {
  let best = null;
  for (const rotated of [false, true]) {
    for (const o of [state.orientation, state.orientation === "portrait" ? "landscape" : "portrait"]) {
      const L = nbLayoutFor(o, rotated);
      if (!best || L.perSheet > best.perSheet) best = L;
    }
  }
  if (!best.perSheet) {
    // too big for the sheet: one piece, centred (it will be cropped)
    best = { ...nbLayoutFor(state.orientation, false), cols: 1, rows: 1, perSheet: 1 };
    best.ox = (best.aw - best.pitchW) / 2;
    best.oy = (best.ah - best.pitchH) / 2;
  }
  return best;
}

// Bleed box of slot k, in mm from the printable area's top-left corner
function nbSlot(k, L) {
  const col = k % L.cols;
  const row = Math.floor(k / L.cols);
  return { x: L.ox + col * L.pitchW, y: L.oy + row * L.pitchH };
}

// ── SHEETS ──────────────────────────────────────

// [{ part: "covers" | "inside", designs: [...] }] — one entry per sheet
function notebookSheets() {
  const per = notebookLayout().perSheet;
  const sheets = [];
  for (const part of ["covers", "inside"]) {
    const list = state.notebook[part];
    for (let i = 0; i < list.length; i += per) sheets.push({ part, designs: list.slice(i, i + per) });
  }
  return sheets;
}

function notebookSheetCount() {
  return notebookSheets().length;
}

function notebookHasDesigns() {
  return state.notebook.covers.length + state.notebook.inside.length > 0;
}

function ensureNotebookSheet() {
  const sheets = notebookSheets();
  if (!sheets.length) {
    notebookSheet = null;
    return null;
  }
  notebookSheetIndex = Math.min(notebookSheetIndex, sheets.length - 1);
  const key = JSON.stringify([notebookSheetIndex, state.format, state.orientation, state.notebook]);
  if (!notebookSheet || notebookSheet.key !== key) notebookSheet = { img: composeNotebookSheet(notebookSheetIndex), key };
  return notebookSheet;
}

function notebookSheetName(i, total = notebookSheetCount()) {
  const s = notebookSheets()[i];
  return s ? `hoja ${i + 1} de ${total} · ${s.part === "covers" ? "portadas" : "interior"}` : "";
}

// One sheet at 300 dpi, the size of the printable area: uploaded designs only
// (patterns and cut marks go straight into an ink layer later, in solid ink)
function composeNotebookSheet(i) {
  const [PW, PH] = exportSize();
  const r = printableRect(PW, PH);
  const W = Math.round(r.w);
  const H = Math.round(r.h);
  const L = notebookLayout();
  const k = W / L.aw; // px per mm
  const g = createGraphics(W, H);
  g.pixelDensity(1);
  const ctx = g.drawingContext;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);
  const sheet = notebookSheets()[i];
  if (sheet) {
    for (let s = 0; s < L.perSheet; s++) {
      const design = sheet.designs[s % sheet.designs.length];
      const { x, y } = nbSlot(s, L);
      drawNbDesign(ctx, design, x * k, y * k, L.pitchW * k, L.pitchH * k, L.b * k, k, L.rotated, "images");
    }
  }
  const img = g.get();
  g.remove();
  return img;
}

// A design in its bleed box (x, y, w, h px). Images fill the whole bleed box
// (cropped to cover it); patterns stay inside the trim with a margin.
// rotated: the piece lies sideways on the sheet (design turned 90° clockwise).
// what: "images" | "patterns" | "all"
function drawNbDesign(ctx, design, x, y, w, h, bleed, pxmm, rotated, what = "all") {
  const dw = rotated ? h : w; // box size in the design's own orientation
  const dh = rotated ? w : h;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.translate(Math.round(x + w / 2), Math.round(y + h / 2)); // whole pixels: patterns stay on the pixel grid
  if (rotated) ctx.rotate(Math.PI / 2);
  const imgId = typeof design === "string" ? design : design.kind === "img" ? design.img : null;
  if (imgId && what !== "patterns") {
    const e = notebookImages.get(imgId);
    if (e) {
      const s = Math.max(dw / e.src.width, dh / e.src.height);
      const cw = dw / s;
      const ch = dh / s;
      ctx.drawImage(e.src, (e.src.width - cw) / 2, (e.src.height - ch) / 2, cw, ch, -dw / 2, -dh / 2, dw, dh);
    }
  } else if (!imgId && what !== "images") {
    drawNbPattern(ctx, design.kind, -dw / 2 + bleed, -dh / 2 + bleed, dw - 2 * bleed, dh - 2 * bleed, pxmm);
  }
  ctx.restore();
}

// Dots / lines / grid inside a trim box (px), centred within the margin, in
// black: they print as solid ink (thin lines would break up if screened)
function drawNbPattern(ctx, kind, x, y, w, h, pxmm, color = "#000") {
  const m = NB_PATTERN_MARGIN_MM * pxmm;
  const s = state.notebook.spacing * pxmm;
  const weight = state.notebook.weight * pxmm; // line width; dots are 3x wider
  const nx = Math.max(1, Math.floor((w - 2 * m) / s));
  const ny = Math.max(1, Math.floor((h - 2 * m) / s));
  const x0 = x + (w - nx * s) / 2;
  const y0 = y + (h - ny * s) / 2;
  const x1 = x0 + nx * s;
  const y1 = y0 + ny * s;
  ctx.save();
  if (kind === "dots") {
    ctx.fillStyle = color;
    const rad = Math.max(0.6, 1.5 * weight);
    ctx.beginPath();
    for (let j = 0; j <= ny; j++) {
      for (let i = 0; i <= nx; i++) {
        const cx = x0 + i * s;
        const cy = y0 + j * s;
        ctx.moveTo(cx + rad, cy);
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  } else {
    // whole-pixel widths on pixel centres: every line equally crisp
    const lw = Math.max(1, Math.round(weight));
    const snap = (v) => Math.round(v) + (lw % 2 ? 0.5 : 0);
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.beginPath();
    for (let j = kind === "lines" ? 1 : 0; j <= ny; j++) {
      ctx.moveTo(x0, snap(y0 + j * s));
      ctx.lineTo(x1, snap(y0 + j * s));
    }
    if (kind === "grid") {
      for (let i = 0; i <= nx; i++) {
        ctx.moveTo(snap(x0 + i * s), y0);
        ctx.lineTo(snap(x0 + i * s), y1);
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}

// Every uploaded design, small, in one buffer: colour sampling for Auto ·
// Reassign, so all the sheets are separated with the same palette
function notebookSampleKey() {
  return JSON.stringify(["nb", state.notebook.covers, state.notebook.inside]);
}

function notebookSample() {
  const designs = [...state.notebook.covers, ...state.notebook.inside.filter((d) => d.kind === "img")];
  const cw = 64;
  const ch = 90;
  const c = document.createElement("canvas");
  c.width = Math.max(1, cw * designs.length);
  c.height = ch;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  designs.forEach((d, i) => drawNbDesign(ctx, d, i * cw, 0, cw, ch, 0, cw / 105, false, "images"));
  return { px: ctx.getImageData(0, 0, c.width, c.height).data, n: c.width * c.height };
}

// ── CUT MARKS (printed in one ink layer) ────────

function notebookMarksLayer() {
  return flipMarksLayer(undefined, state.notebook.marks);
}

// Layer that prints the dots / lines / grid
function notebookPatternLayer() {
  return flipMarksLayer(undefined, state.notebook.ink);
}

// Marks at every trim edge, outside the block of pieces (in the margin band)
function drawNotebookMarks(ctx, pxmm) {
  const L = notebookLayout();
  const lw = Math.max(1, FLIP_LINE_MM * pxmm);
  const snap = (v) => Math.round(v * pxmm) + (Math.round(lw) % 2 ? 0.5 : 0);
  const bx0 = L.ox;
  const by0 = L.oy;
  const bx1 = L.ox + L.cols * L.pitchW;
  const by1 = L.oy + L.rows * L.pitchH;
  const gap = FLIP_MARK_GAP_MM;
  const len = FLIP_MARK_MM;

  ctx.save();
  ctx.strokeStyle = "#000";
  ctx.lineWidth = Math.round(lw);
  ctx.beginPath();
  for (let c = 0; c < L.cols; c++) {
    for (const t of [L.b, L.b + L.tw]) {
      const x = snap(L.ox + c * L.pitchW + t);
      ctx.moveTo(x, (by0 - gap - len) * pxmm);
      ctx.lineTo(x, (by0 - gap) * pxmm);
      ctx.moveTo(x, (by1 + gap) * pxmm);
      ctx.lineTo(x, (by1 + gap + len) * pxmm);
    }
  }
  for (let r = 0; r < L.rows; r++) {
    for (const t of [L.b, L.b + L.th]) {
      const y = snap(L.oy + r * L.pitchH + t);
      ctx.moveTo((bx0 - gap - len) * pxmm, y);
      ctx.lineTo((bx0 - gap) * pxmm, y);
      ctx.moveTo((bx1 + gap) * pxmm, y);
      ctx.lineTo((bx1 + gap + len) * pxmm, y);
    }
  }
  ctx.stroke();
  ctx.restore();
}

// Patterns of one sheet, in black on a transparent canvas of the printable area
function drawNotebookPatterns(ctx, pxmm, sheetIndex) {
  const sheet = notebookSheets()[sheetIndex];
  if (!sheet || sheet.part !== "inside") return false;
  const L = notebookLayout();
  let any = false;
  for (let s = 0; s < L.perSheet; s++) {
    const design = sheet.designs[s % sheet.designs.length];
    if (design.kind === "img") continue;
    const { x, y } = nbSlot(s, L);
    drawNbDesign(ctx, design, x * pxmm, y * pxmm, L.pitchW * pxmm, L.pitchH * pxmm, L.b * pxmm, pxmm, L.rotated, "patterns");
    any = true;
  }
  return any;
}

// Burn cut marks and/or patterns into screened layer i (0 = ink), solid and unscreened
function overlayNotebook(gray, w, h, sheetIndex, i) {
  const marks = i === notebookMarksLayer();
  const patterns = i === notebookPatternLayer();
  if (!marks && !patterns) return gray;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  const pxmm = w / notebookLayout().aw;
  let any = false;
  if (patterns) any = drawNotebookPatterns(ctx, pxmm, sheetIndex);
  if (marks) {
    drawNotebookMarks(ctx, pxmm);
    any = true;
  }
  if (!any) return gray;
  const a = ctx.getImageData(0, 0, w, h).data;
  for (let k = 0, p = 3; k < gray.length; k++, p += 4) if (a[p] > 96) gray[k] = 0;
  return gray;
}

// ── DESIGNS ─────────────────────────────────────

async function addNotebookFiles(fileList, part = "covers") {
  if (busy) return;
  const files = Array.from(fileList || []);
  const list = state.notebook[part];
  let added = 0;
  let skipped = 0;
  for (const file of files) {
    const isPDF = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    try {
      const room = NB_MAX - list.length;
      const blobs = isPDF ? (await pdfToBlobs(file, Math.max(1, room))).blobs : /^image\/(jpeg|png|webp)$/.test(file.type) ? [file] : [];
      for (let k = 0; k < blobs.length; k++) {
        if (list.length >= NB_MAX) {
          skipped++;
          continue;
        }
        setStatus(`cargando… ${file.name}`);
        const id = addNotebookImage(await loadP5Image(blobs[k]), isPDF ? `${file.name} · p. ${k + 1}` : file.name);
        list.push(part === "covers" ? id : { kind: "img", img: id });
        added++;
      }
    } catch (err) {
      console.error(err);
    }
  }
  if (!added) {
    return setStatus(skipped ? `máximo ${NB_MAX} diseños por parte` : "no se pudo leer: usa JPG, PNG, WebP o PDF");
  }
  notebookSheetIndex = notebookSheets().findIndex((s) => s.part === part);
  syncUI();
  schedule(STAGE.REBUILD);
  if (skipped) setStatus(`máximo ${NB_MAX} diseños por parte: ${skipped} no se agregaron`);
}

// Notebooks are always portrait: a landscape design is turned 90° clockwise
// so it fills the page instead of being cropped to its middle
function addNotebookImage(p5img, name) {
  const s = Math.min(1, NB_IMG_PX / Math.max(p5img.width, p5img.height));
  const w = Math.max(1, Math.round(p5img.width * s));
  const h = Math.max(1, Math.round(p5img.height * s));
  const turn = w > h;
  const src = document.createElement("canvas");
  src.width = turn ? h : w;
  src.height = turn ? w : h;
  const ctx = src.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  if (turn) {
    ctx.translate(h, 0);
    ctx.rotate(Math.PI / 2);
  }
  ctx.drawImage(p5img.canvas, 0, 0, w, h);
  const id = "n" + ++notebookSeq;
  notebookImages.set(id, {
    src,
    name: turn ? `${name} (girada)` : name,
    thumb: makeThumb({ width: src.width, height: src.height, canvas: src }),
  });
  return id;
}

function addNotebookPattern(kind) {
  const list = state.notebook.inside;
  if (list.length >= NB_MAX) return setStatus(`máximo ${NB_MAX} diseños de interior`);
  list.push({ kind });
  notebookSheetIndex = notebookSheets().findIndex((s) => s.part === "inside");
  syncUI();
  schedule(STAGE.REBUILD);
}

// Small A6-shaped preview of a pattern for the sidebar tile
function patternThumb(kind) {
  const c = document.createElement("canvas");
  c.width = 105;
  c.height = 148;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  const L = state.layers[notebookPatternLayer()];
  drawNbPattern(ctx, kind, 0, 0, c.width, c.height, 1, L ? inkBySlug(L.ink).hex : "#000");
  return c.toDataURL("image/png");
}

// ── SIDEBAR ─────────────────────────────────────

function renderNotebookList(part) {
  const list = state.notebook[part];
  const tiles = list.map((d, i) => {
    const imgId = typeof d === "string" ? d : d.kind === "img" ? d.img : null;
    const e = imgId && notebookImages.get(imgId);
    const src = imgId ? (e ? e.thumb : "") : patternThumb(d.kind);
    const label = imgId ? (e ? escapeHTML(e.name) : "imagen") : NB_PATTERNS[d.kind];
    return `<div class="nb-tile" data-i="${i}" title="${label}">
        <img src="${src}" alt="" />
        <span class="slot-label">${imgId ? i + 1 : NB_PATTERNS[d.kind]}</span>
        <button class="slot-x" type="button" data-act="remove" title="quitar"><span class="ms" aria-hidden="true">close</span></button>
      </div>`;
  });
  for (let i = list.length; i < NB_MAX; i++) {
    tiles.push(
      `<button class="nb-tile empty" type="button" data-act="add" title="${part === "covers" ? "subir portada" : "subir diseño de interior"}"><span class="ms" aria-hidden="true">add</span></button>`,
    );
  }
  $(part === "covers" ? "nb-covers" : "nb-inside").innerHTML = tiles.join("");
}

function notebookLayoutMeta() {
  const L = notebookLayout();
  const sheets = notebookSheets();
  const nCov = sheets.filter((s) => s.part === "covers").length;
  const nIn = sheets.length - nCov;
  const parts = [];
  if (nCov) parts.push(`${nCov} de portadas`);
  if (nIn) parts.push(`${nIn} de interior`);
  const size = state.notebook.size;
  return (
    `${L.perSheet} libreta${L.perSheet === 1 ? "" : "s"} ${size} por hoja ${state.format}` +
    (parts.length ? ` · hojas: ${parts.join(" + ")}` : "") +
    ` · corte a ${NB_TRIM_MM[size].join(" × ")} mm`
  );
}

// Layer picker: Auto | ● 1 | ● 2 ...
function renderInkToggle(id, value) {
  $(id).innerHTML =
    `<button class="seg-btn" type="button" data-value="auto" title="la tinta más oscura">Auto</button>` +
    state.layers
      .map((L, i) => {
        const ink = inkBySlug(L.ink);
        return `<button class="seg-btn" type="button" data-value="${L.uid}" title="capa ${i + 1} · ${ink.name}"><span class="seg-dot" style="background:${ink.hex}"></span>${i + 1}</button>`;
      })
      .join("");
  setActive(id, String(value));
}

function syncNotebookUI() {
  const nb = state.notebook;
  setActive("toggle-nb-size", nb.size);
  renderNotebookList("covers");
  renderNotebookList("inside");
  $("meta-nb-covers").textContent = `${nb.covers.length}/${NB_MAX}`;
  $("meta-nb-inside").textContent = `${nb.inside.length}/${NB_MAX}`;
  $("slider-nb-bleed").value = nb.bleed;
  $("val-nb-bleed").textContent = `${nb.bleed} mm`;
  $("slider-nb-spacing").value = nb.spacing;
  $("val-nb-spacing").textContent = `${nb.spacing} mm`;
  $("slider-nb-weight").value = nb.weight;
  $("val-nb-weight").textContent = `${nb.weight} mm`;
  $("nb-pattern-opts").hidden = !nb.inside.some((d) => d.kind !== "img");
  $("meta-nb-layout").textContent = notebookLayoutMeta();
  renderInkToggle("toggle-nb-marks", nb.marks);
  renderInkToggle("toggle-nb-ink", nb.ink);

  const total = notebookSheetCount();
  const nav = $("sheet-nav");
  nav.hidden = total < 2;
  $("sheet-label").textContent = `hoja ${Math.min(notebookSheetIndex + 1, total)} / ${total} · ${
    (notebookSheets()[notebookSheetIndex] || {}).part === "inside" ? "interior" : "portadas"
  }`;
  $("sheet-prev").disabled = notebookSheetIndex <= 0;
  $("sheet-next").disabled = notebookSheetIndex >= total - 1;
}

function bindNotebookUI() {
  $("btn-nb-covers").addEventListener("click", () => $("nb-cover-input").click());
  $("nb-cover-input").addEventListener("change", (e) => {
    addNotebookFiles(e.target.files, "covers");
    e.target.value = "";
  });
  $("btn-nb-inside").addEventListener("click", () => $("nb-inside-input").click());
  $("nb-inside-input").addEventListener("change", (e) => {
    addNotebookFiles(e.target.files, "inside");
    e.target.value = "";
  });
  $("nb-patterns").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pattern]");
    if (b) addNotebookPattern(b.dataset.pattern);
  });

  for (const part of ["covers", "inside"]) {
    $(part === "covers" ? "nb-covers" : "nb-inside").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      if (btn.dataset.act === "add") {
        $(part === "covers" ? "nb-cover-input" : "nb-inside-input").click();
        return;
      }
      const tile = btn.closest("[data-i]");
      if (!tile) return;
      state.notebook[part].splice(Number(tile.dataset.i), 1);
      syncUI();
      schedule(STAGE.REBUILD);
    });
  }

  onPick("toggle-nb-size", (v) => {
    if (v === state.notebook.size) return;
    state.notebook.size = v;
    syncUI();
    schedule(STAGE.REBUILD);
  });
  const slider = (id, key, parse, stage) =>
    $(id).addEventListener("input", (e) => {
      state.notebook[key] = parse(e.target.value);
      syncNotebookUI();
      schedule(stage, DEBOUNCE_MS);
    });
  slider("slider-nb-bleed", "bleed", parseFloat, STAGE.REBUILD);
  slider("slider-nb-spacing", "spacing", parseFloat, STAGE.SCREEN);
  slider("slider-nb-weight", "weight", parseFloat, STAGE.SCREEN);
  for (const [id, key] of [
    ["toggle-nb-marks", "marks"],
    ["toggle-nb-ink", "ink"],
  ]) {
    onPick(id, (v) => {
      state.notebook[key] = v === "auto" ? "auto" : parseInt(v, 10);
      syncNotebookUI();
      schedule(STAGE.SCREEN);
    });
  }

  const go = (d) => {
    if (state.project !== "notebook") return;
    const total = notebookSheetCount();
    const next = Math.max(0, Math.min(total - 1, notebookSheetIndex + d));
    if (next === notebookSheetIndex) return;
    notebookSheetIndex = next;
    syncUI();
    schedule(STAGE.REBUILD);
  };
  $("sheet-prev").addEventListener("click", () => go(-1));
  $("sheet-next").addEventListener("click", () => go(1));
  window.addEventListener("keydown", (e) => {
    if (state.project !== "notebook" || e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.key === "ArrowLeft") go(-1);
    if (e.key === "ArrowRight") go(1);
  });
}
