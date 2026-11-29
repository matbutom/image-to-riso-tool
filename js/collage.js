/*
  collage.js — free layout of several images, each with its own ink.

  Items live in state.collage.items (undoable), positioned relative to the
  printable area: x, y = centre (0–1), w = width as a fraction of the area
  width, rot in degrees. Each item prints either:
    · on one ink ("ink" = layer uid): darkness of the image → that ink, with
      intensity and an optional invert, or
    · "auto": separated with all the inks, like a poster.
  Overlaps overprint, as on the riso (coverages add up, never cover).

  The pipeline still gets an RGB composite as srcImg (for the eyedropper and
  the Reassign palette), but the ink maps come from collageInkMaps(), which
  rasterises the items at whatever resolution is asked (preview or 300 dpi).
*/

const COLLAGE_PREVIEW_LONG = 1600; // composite size (long side); exports re-rasterise the items
const COLLAGE_IMG_PX = 2400; // long side kept per loaded image
const HANDLE_PX = 10; // corner (scale) handles, in CSS px
const ROT_HANDLE_PX = 12; // rotation handle diameter, in CSS px
const ROT_HANDLE_GAP = 26; // distance from the top edge to the rotation handle, in CSS px
const ROT_SNAP = 15; // Shift: rotate in steps of this many degrees

const collageImages = new Map(); // id → { src: canvas, name, thumb, aspect }
let collageSeq = 0;
let collageSelected = null; // item id
let collageSheet = null; // { img, key } RGB composite
let collageDrag = null; // live drag: { id, mode: "move" | "scale", ... }

// ── IMAGES ──────────────────────────────────────

async function addCollageFiles(fileList) {
  if (busy) return;
  const files = Array.from(fileList || []);
  let added = 0;
  for (const file of files) {
    const isPDF = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    try {
      const blobs = isPDF ? (await pdfToBlobs(file, 8)).blobs : /^image\/(jpeg|png|webp)$/.test(file.type) ? [file] : [];
      for (let k = 0; k < blobs.length; k++) {
        setStatus(`cargando… ${file.name}`);
        const img = await loadP5Image(blobs[k]);
        addCollageItem(img, isPDF ? `${file.name} · p. ${k + 1}` : file.name);
        added++;
      }
    } catch (err) {
      console.error(err);
    }
  }
  if (!added) return setStatus("no se pudo leer: usa JPG, PNG, WebP o PDF");
  syncUI();
  schedule(STAGE.REBUILD);
}

function addCollageItem(p5img, name) {
  const s = Math.min(1, COLLAGE_IMG_PX / Math.max(p5img.width, p5img.height));
  const src = document.createElement("canvas");
  src.width = Math.max(1, Math.round(p5img.width * s));
  src.height = Math.max(1, Math.round(p5img.height * s));
  src.getContext("2d").drawImage(p5img.canvas, 0, 0, src.width, src.height);
  const id = "c" + ++collageSeq;
  collageImages.set(id, { src, name, thumb: makeThumb(p5img), aspect: src.width / src.height });

  // drop new images in a gentle cascade, half the page wide, each on an ink
  // that no other item uses yet (Auto once every ink is taken)
  const n = state.collage.items.length;
  const used = new Set(state.collage.items.map((it) => it.ink));
  const free = state.layers.find((L) => !used.has(L.uid));
  const item = {
    id: Math.max(0, ...state.collage.items.map((it) => it.id)) + 1,
    img: id,
    x: 0.5 + ((n % 5) - 2) * 0.06,
    y: 0.5 + ((n % 5) - 2) * 0.06,
    w: 0.5,
    rot: 0,
    ink: free ? free.uid : "auto",
    amount: 1,
    invert: false,
  };
  state.collage.items.push(item);
  collageSelected = item.id;
}

function collageItem(id) {
  return state.collage.items.find((it) => it.id === id);
}

// ── GEOMETRY (relative to the printable area) ───

// item → { cx, cy, w, h, rot } in pixels of a W x H area
function itemBox(it, W, H) {
  const e = collageImages.get(it.img);
  const w = it.w * W;
  const h = w / (e ? e.aspect : 1);
  return { cx: it.x * W, cy: it.y * H, w, h, rot: (it.rot * Math.PI) / 180 };
}

// point (px of a W x H area) → item-local coordinates (unrotated, centred)
function toLocal(b, px, py) {
  const dx = px - b.cx;
  const dy = py - b.cy;
  const c = Math.cos(-b.rot);
  const s = Math.sin(-b.rot);
  return [dx * c - dy * s, dx * s + dy * c];
}

function drawItem(ctx, it, W, H, ox = 0, oy = 0) {
  const e = collageImages.get(it.img);
  if (!e) return;
  const b = itemBox(it, W, H);
  ctx.save();
  ctx.translate(b.cx - ox, b.cy - oy);
  ctx.rotate(b.rot);
  ctx.drawImage(e.src, -b.w / 2, -b.h / 2, b.w, b.h);
  ctx.restore();
}

// axis-aligned bounds of a rotated item, clamped to the area
function itemBounds(it, W, H) {
  const b = itemBox(it, W, H);
  const c = Math.abs(Math.cos(b.rot));
  const s = Math.abs(Math.sin(b.rot));
  const hw = (b.w * c + b.h * s) / 2;
  const hh = (b.w * s + b.h * c) / 2;
  const x0 = Math.max(0, Math.floor(b.cx - hw));
  const y0 = Math.max(0, Math.floor(b.cy - hh));
  const x1 = Math.min(W, Math.ceil(b.cx + hw));
  const y1 = Math.min(H, Math.ceil(b.cy + hh));
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

// ── SOURCE (RGB composite for the pipeline) ─────

function ensureCollageSheet() {
  if (!state.collage.items.length) {
    collageSheet = null;
    return null;
  }
  const key = JSON.stringify([state.collage.items, state.format, pageOrientation()]);
  if (collageSheet && collageSheet.key === key) return collageSheet;
  const [aw, ah] = orient(PRINTABLE_MM[state.format]);
  const k = COLLAGE_PREVIEW_LONG / Math.max(aw, ah);
  const W = Math.round(aw * k);
  const H = Math.round(ah * k);
  const g = createGraphics(W, H);
  g.pixelDensity(1);
  const ctx = g.drawingContext;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);
  state.collage.items.forEach((it) => drawItem(ctx, it, W, H));
  const img = g.get();
  g.remove();
  collageSheet = { img, key };
  return collageSheet;
}

// ── INK MAPS ────────────────────────────────────

// Coverage per layer (255 = full ink) for a W x H raster of the printable
// area. separate(px, n, wanted) is the normal separation, used for "auto".
function collageInkMaps(W, H, wanted, separate) {
  const n = W * H;
  const maps = state.layers.map((L, i) => (wanted(i) ? new Uint8ClampedArray(n) : null));
  const union = (m, i, v) => {
    m[i] = m[i] + v - (m[i] * v) / 255; // overprint: 1 − (1 − a)(1 − b)
  };

  // items on one ink: darkness → coverage, rasterised only over their bounds
  state.collage.items.forEach((it) => {
    const j = state.layers.findIndex((L) => L.uid === it.ink);
    if (j < 0 || !maps[j]) return;
    const r = itemBounds(it, W, H);
    if (!r) return;
    const bw = r.x1 - r.x0;
    const bh = r.y1 - r.y0;
    const c = document.createElement("canvas");
    c.width = bw;
    c.height = bh;
    const ctx = c.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    drawItem(ctx, it, W, H, r.x0, r.y0);
    const px = ctx.getImageData(0, 0, bw, bh).data;
    const m = maps[j];
    for (let y = 0; y < bh; y++) {
      let p = y * bw * 4;
      let q = (r.y0 + y) * W + r.x0;
      for (let x = 0; x < bw; x++, p += 4, q++) {
        const a = px[p + 3];
        if (!a) continue;
        const lum = 0.299 * px[p] + 0.587 * px[p + 1] + 0.114 * px[p + 2];
        const dark = it.invert ? lum : 255 - lum;
        union(m, q, dark * (a / 255) * it.amount);
      }
    }
  });

  // "auto" items (or items whose layer is gone): separated with all the inks
  const autos = state.collage.items.filter((it) => !state.layers.some((L) => L.uid === it.ink));
  if (autos.length) {
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, W, H);
    autos.forEach((it) => {
      ctx.save();
      ctx.globalAlpha = it.amount;
      drawItem(ctx, it, W, H);
      ctx.restore();
    });
    const px = ctx.getImageData(0, 0, W, H).data;
    const sep = separate(px, n, wanted);
    sep.forEach((s, j) => {
      if (!s || !maps[j]) return;
      for (let i = 0; i < n; i++) if (s[i]) union(maps[j], i, s[i]);
    });
  }
  return maps;
}

// ── CANVAS: select, move, scale ─────────────────

// client point → printable-area pixels of the preview canvas (work.rect)
function collagePoint(e) {
  if (!work) return null;
  const b = drawingContext.canvas.getBoundingClientRect();
  const u = ((e.clientX - b.left) / b.width) * width;
  const v = ((e.clientY - b.top) / b.height) * height;
  return { x: u - work.rect.x, y: v - work.rect.y, W: work.rect.w, H: work.rect.h, cssK: b.width / width };
}

function hitItem(p) {
  for (let k = state.collage.items.length - 1; k >= 0; k--) {
    const it = state.collage.items[k];
    const b = itemBox(it, p.W, p.H);
    const [lx, ly] = toLocal(b, p.x, p.y);
    if (Math.abs(lx) <= b.w / 2 && Math.abs(ly) <= b.h / 2) return it;
  }
  return null;
}

// Corner handles, in item-local signs: top-left, top-right, bottom-right, bottom-left
const CORNERS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
];

// item corner (local signs sx, sy) → point in the printable-area pixels
function cornerPoint(b, sx, sy) {
  const lx = (sx * b.w) / 2;
  const ly = (sy * b.h) / 2;
  const c = Math.cos(b.rot);
  const s = Math.sin(b.rot);
  return [b.cx + lx * c - ly * s, b.cy + lx * s + ly * c];
}

// index of the corner handle under the pointer, or -1
function hitHandle(p, it) {
  const b = itemBox(it, p.W, p.H);
  const [lx, ly] = toLocal(b, p.x, p.y);
  const r = (HANDLE_PX * 1.6) / p.cssK;
  return CORNERS.findIndex(([sx, sy]) => Math.abs(lx - (sx * b.w) / 2) <= r && Math.abs(ly - (sy * b.h) / 2) <= r);
}

// is the pointer on the rotation handle?
function hitRotate(p, it) {
  const b = itemBox(it, p.W, p.H);
  const [lx, ly] = toLocal(b, p.x, p.y);
  const u = 1 / p.cssK; // canvas px per CSS px
  const gy = -b.h / 2 - ROT_HANDLE_GAP * u;
  return Math.hypot(lx, ly - gy) <= ROT_HANDLE_PX * 1.2 * u;
}

const normDeg = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

// resize cursor that follows the item's rotation (↘ for TL/BR, ↙ for TR/BL)
function handleCursor(it, k) {
  const diag = ((k % 2 === 0 ? 45 : 135) + it.rot + 360) % 180;
  return diag < 22.5 || diag >= 157.5 ? "ew-resize" : diag < 67.5 ? "nwse-resize" : diag < 112.5 ? "ns-resize" : "nesw-resize";
}

// Preview overlay: the selected item's frame + scale handle; while dragging,
// the item itself so the move is visible before the screens are recomputed
// canvas pixels per CSS pixel on screen (zoom and fitting included), so the
// handles keep the same size on screen whatever the zoom
function screenUnit() {
  const b = drawingContext.canvas.getBoundingClientRect();
  return b.width ? width / b.width : previewQuality;
}

function drawCollageOverlay() {
  if (state.project !== "collage" || !work) return;
  const ctx = drawingContext;
  const r = work.rect;
  const q = screenUnit();
  const it = collageItem(collageSelected);
  if (!it) return;
  const b = itemBox(it, r.w, r.h);
  ctx.save();
  ctx.translate(r.x + b.cx, r.y + b.cy);
  ctx.rotate(b.rot);
  if (collageDrag) {
    const e = collageImages.get(it.img);
    ctx.globalAlpha = 0.55;
    ctx.globalCompositeOperation = "multiply";
    if (e) ctx.drawImage(e.src, -b.w / 2, -b.h / 2, b.w, b.h);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }
  ctx.lineWidth = 1.5 * q;
  ctx.strokeStyle = "#FF48B0";
  ctx.setLineDash([5 * q, 4 * q]);
  ctx.strokeRect(-b.w / 2, -b.h / 2, b.w, b.h);
  ctx.setLineDash([]);
  // rotation handle: a stem up from the top edge and a round grip
  const top = -b.h / 2;
  const gy = top - ROT_HANDLE_GAP * q;
  ctx.strokeStyle = "#3255A4";
  ctx.lineWidth = 1.5 * q;
  ctx.beginPath();
  ctx.moveTo(0, top);
  ctx.lineTo(0, gy);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, gy, (ROT_HANDLE_PX / 2) * q, 0, Math.PI * 2);
  ctx.fillStyle = collageDrag && collageDrag.mode === "rotate" ? "#FFE800" : "#FBFAF6";
  ctx.fill();
  ctx.stroke();

  const hs = HANDLE_PX * q;
  ctx.fillStyle = "#FBFAF6";
  ctx.strokeStyle = "#3255A4";
  ctx.lineWidth = 1.5 * q;
  CORNERS.forEach(([sx, sy]) => {
    const hx = (sx * b.w) / 2 - hs / 2;
    const hy = (sy * b.h) / 2 - hs / 2;
    ctx.fillRect(hx, hy, hs, hs);
    ctx.strokeRect(hx, hy, hs, hs);
  });
  ctx.restore();
}

function bindCollageCanvas() {
  const area = $("canvas-area");
  // capture phase: runs before the zoom pan, which only gets empty space
  area.addEventListener(
    "pointerdown",
    (e) => {
      if (state.project !== "collage" || busy || e.button !== 0 || !srcImg) return;
      if (e.target.closest(".zoom-controls, .history-controls, .sheet-nav, .help-btn, .pages-toggle")) return;
      const p = collagePoint(e);
      if (!p) return;
      const sel = collageItem(collageSelected);
      const rotating = !!sel && hitRotate(p, sel);
      const corner = sel && !rotating ? hitHandle(p, sel) : -1;
      let it = rotating || corner >= 0 ? sel : null;
      const mode = rotating ? "rotate" : it ? "scale" : "move";
      if (!it) it = hitItem(p);
      if (!it) {
        if (collageSelected !== null) {
          collageSelected = null;
          renderCollageList();
          redraw();
        }
        return; // empty space: let zoom pan
      }
      e.stopImmediatePropagation();
      e.preventDefault();
      collageSelected = it.id;
      const b = itemBox(it, p.W, p.H);
      // scaling from a corner: the opposite corner stays put (or the centre, with Alt)
      const [sx, sy] = corner >= 0 ? CORNERS[corner] : [1, 1];
      collageDrag = {
        id: it.id,
        mode,
        x0: p.x,
        y0: p.y,
        itx: it.x,
        ity: it.y,
        w0: it.w,
        grab: cornerPoint(b, sx, sy),
        anchor: cornerPoint(b, -sx, -sy),
        centre: [b.cx, b.cy],
        a0: Math.atan2(p.y - b.cy, p.x - b.cx),
        rot0: it.rot,
        moved: false,
      };
      area.setPointerCapture(e.pointerId);
      renderCollageList();
      redraw();
    },
    true,
  );
  area.addEventListener(
    "pointermove",
    (e) => {
      if (!collageDrag) {
        // cursor hint
        if (state.project === "collage" && srcImg && !busy) {
          const p = collagePoint(e);
          const sel = collageItem(collageSelected);
          const rot = p && sel && hitRotate(p, sel);
          const k = p && sel && !rot ? hitHandle(p, sel) : -1;
          area.style.cursor = rot ? "grab" : k >= 0 ? handleCursor(sel, k) : p && hitItem(p) ? "move" : "";
        }
        return;
      }
      e.stopImmediatePropagation();
      const p = collagePoint(e);
      const it = collageItem(collageDrag.id);
      if (!p || !it) return;
      if (collageDrag.mode === "move") {
        it.x = collageDrag.itx + (p.x - collageDrag.x0) / p.W;
        it.y = collageDrag.ity + (p.y - collageDrag.y0) / p.H;
      } else if (collageDrag.mode === "rotate") {
        // turn around the centre by the angle swept by the pointer
        const D = collageDrag;
        const a = Math.atan2(p.y - D.centre[1], p.x - D.centre[0]);
        let rot = D.rot0 + ((a - D.a0) * 180) / Math.PI;
        if (e.shiftKey) rot = Math.round(rot / ROT_SNAP) * ROT_SNAP;
        it.rot = Math.round(normDeg(rot) * 10) / 10;
      } else {
        // project the pointer on the anchor → grabbed-corner diagonal: uniform
        // scale that keeps the image's proportion, even when rotated
        const D = collageDrag;
        const from = e.altKey ? D.centre : D.anchor;
        const vx = D.grab[0] - from[0];
        const vy = D.grab[1] - from[1];
        const len2 = vx * vx + vy * vy || 1;
        let k = ((p.x - from[0]) * vx + (p.y - from[1]) * vy) / len2;
        k = Math.min(3 / D.w0, Math.max(0.03 / D.w0, k));
        it.w = D.w0 * k;
        // new centre: halfway along the scaled diagonal from the anchor
        const cx = e.altKey ? D.centre[0] : from[0] + (vx * k) / 2;
        const cy = e.altKey ? D.centre[1] : from[1] + (vy * k) / 2;
        it.x = cx / p.W;
        it.y = cy / p.H;
      }
      collageDrag.moved = true;
      redraw();
    },
    true,
  );
  const end = (e) => {
    if (!collageDrag) return;
    e.stopImmediatePropagation();
    const moved = collageDrag.moved;
    collageDrag = null;
    renderCollageList();
    if (moved) schedule(STAGE.REBUILD);
    else redraw();
  };
  area.addEventListener("pointerup", end, true);
  area.addEventListener("pointercancel", end, true);
}

// ── SIDEBAR ─────────────────────────────────────

function renderCollageList() {
  const list = $("collage-list");
  const items = state.collage.items;
  $("meta-collage").textContent = items.length
    ? "en el lienzo: arrastra para mover · esquinas para escalar (⌥ desde el centro) · círculo de arriba para girar (⇧ de a 15°)"
    : "agrega imágenes y ubícalas en la hoja; cada una puede ir en su propia tinta";
  list.innerHTML = items
    .map((it, k) => {
      const e = collageImages.get(it.img);
      const inkOptions =
        `<option value="auto"${it.ink === "auto" ? " selected" : ""}>Auto · todas las tintas</option>` +
        state.layers
          .map((L, i) => `<option value="${L.uid}"${L.uid === it.ink ? " selected" : ""}>${i + 1} · ${inkBySlug(L.ink).name}</option>`)
          .join("");
      const L = state.layers.find((x) => x.uid === it.ink);
      const dot = L ? inkBySlug(L.ink).hex : "conic-gradient(#0078bf 0 33%, #ff48b0 0 66%, #ffe800 0)";
      return `
        <div class="collage-item${it.id === collageSelected ? " selected" : ""}" data-item="${it.id}">
          <div class="layer-head">
            <img class="collage-thumb" src="${e ? e.thumb : ""}" alt="" />
            <span class="swatch" style="background:${dot}"></span>
            <select class="ink-select" data-act="ink" aria-label="tinta de la imagen ${k + 1}">${inkOptions}</select>
            <button class="icon-btn" type="button" data-act="up" title="traer adelante"${k === items.length - 1 ? " disabled" : ""}><span class="ms" aria-hidden="true">arrow_upward</span></button>
            <button class="icon-btn" type="button" data-act="down" title="enviar atrás"${k === 0 ? " disabled" : ""}><span class="ms" aria-hidden="true">arrow_downward</span></button>
            <button class="icon-btn" type="button" data-act="remove" title="quitar imagen"><span class="ms" aria-hidden="true">close</span></button>
          </div>
          <p class="item-values">
            <span>tamaño ${Math.round(it.w * 100)} % · rotación ${Math.round(it.rot)}°</span>
            ${it.rot ? `<button class="link-btn" type="button" data-act="straighten" title="dejar en 0°">enderezar</button>` : ""}
          </p>
          ${sliderRow("Intensidad", "amount", Math.round(it.amount * 100), 0, 100, "%")}
          ${
            L
              ? `<label class="check-row"><input type="checkbox" data-act="invert"${it.invert ? " checked" : ""} /> invertir (lo claro lleva tinta)</label>`
              : ""
          }
        </div>`;
    })
    .join("");
}

function sliderRow(label, key, value, min, max, unit) {
  return `<div class="slider-row">
      <div class="slider-head"><span class="row-label">${label}</span><span class="slider-value">${value}${unit}</span></div>
      <input type="range" min="${min}" max="${max}" step="1" value="${value}" data-act="set" data-key="${key}" data-unit="${unit}" aria-label="${label}" />
    </div>`;
}

function bindCollageUI() {
  $("btn-collage-add").addEventListener("click", () => $("collage-input").click());
  $("collage-input").addEventListener("change", (e) => {
    addCollageFiles(e.target.files);
    e.target.value = "";
  });
  const list = $("collage-list");
  const itemOf = (e) => {
    const el = e.target.closest("[data-item]");
    return el ? collageItem(Number(el.dataset.item)) : null;
  };
  list.addEventListener("click", (e) => {
    const it = itemOf(e);
    if (!it) return;
    const act = e.target.closest("[data-act]")?.dataset.act;
    const items = state.collage.items;
    const k = items.indexOf(it);
    if (act === "straighten") {
      it.rot = 0;
    } else if (act === "remove") {
      items.splice(k, 1);
      if (collageSelected === it.id) collageSelected = null;
    } else if (act === "up" && k < items.length - 1) {
      [items[k], items[k + 1]] = [items[k + 1], items[k]];
    } else if (act === "down" && k > 0) {
      [items[k], items[k - 1]] = [items[k - 1], items[k]];
    } else {
      if (collageSelected !== it.id) {
        collageSelected = it.id;
        renderCollageList();
        redraw();
      }
      return;
    }
    syncUI();
    schedule(STAGE.REBUILD);
  });
  list.addEventListener("change", (e) => {
    const it = itemOf(e);
    if (!it) return;
    if (e.target.dataset.act === "ink") it.ink = e.target.value === "auto" ? "auto" : parseInt(e.target.value, 10);
    else if (e.target.dataset.act === "invert") it.invert = e.target.checked;
    else return;
    renderCollageList();
    schedule(STAGE.REBUILD);
  });
  list.addEventListener("input", (e) => {
    if (e.target.dataset.act !== "set") return;
    const it = itemOf(e);
    if (!it) return;
    const v = parseFloat(e.target.value);
    const key = e.target.dataset.key;
    it[key] = key === "rot" ? v : v / 100;
    collageSelected = it.id;
    e.target.closest(".slider-row").querySelector(".slider-value").textContent = v + e.target.dataset.unit;
    redraw();
    schedule(STAGE.REBUILD, DEBOUNCE_MS);
  });
  bindCollageCanvas();
}
