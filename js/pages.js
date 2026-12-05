/*
  pages.js — page viewer on the right.

  One thumbnail per printed page, like the exported PDF: the composition plus
  one page per ink layer, either as b/n masters (black = 100 % ink) or in the
  colour of each ink. Clicking a layer shows it alone on the canvas (solo);
  clicking it again, or the composition, shows every layer again.
  View state only: not part of undo.
*/

const PAGE_THUMB_W = 148; // CSS px
let pagesMode = "bn"; // bn | color
let pagesSolo = -1; // layer index shown alone on the canvas, -1 = all

function pagesOpen() {
  return !document.querySelector(".app").classList.contains("pages-closed");
}

function setPagesOpen(open) {
  document.querySelector(".app").classList.toggle("pages-closed", !open);
  $("btn-pages").classList.toggle("on", open);
  $("btn-pages").setAttribute("aria-pressed", String(open));
  try {
    localStorage.setItem("pagesOpen", open ? "1" : "0");
  } catch (e) {}
  if (open) renderPageViewer();
  if (typeof redraw === "function") redraw(); // the canvas area changed size
}

// A page-shaped canvas, white, ready to draw the image area into
function pageCanvas() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const c = document.createElement("canvas");
  c.width = Math.round(PAGE_THUMB_W * dpr);
  c.height = Math.round((PAGE_THUMB_W * height) / width) * dpr;
  c.style.width = PAGE_THUMB_W + "px";
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  return { c, ctx, k: c.width / width }; // k: thumb px per canvas px
}

// Ink layer i as printed: b/n master, or tinted with its ink and density
function drawLayerThumb(ctx, k, i, color) {
  const img = screenedImgs[i];
  if (!img || !work) return;
  const r = work.rect;
  const src = img.canvas || img.elt;
  const x = r.x * k;
  const y = r.y * k;
  const w = r.w * k;
  const h = r.h * k;
  if (!color) {
    ctx.drawImage(src, x, y, w, h);
    return;
  }
  // tint: screen(ink, gray) turns black into the ink and keeps white white
  const t = document.createElement("canvas");
  t.width = Math.max(1, Math.round(w));
  t.height = Math.max(1, Math.round(h));
  const tc = t.getContext("2d");
  tc.fillStyle = inkBySlug(state.layers[i].ink).hex;
  tc.fillRect(0, 0, t.width, t.height);
  tc.globalCompositeOperation = "screen";
  tc.drawImage(src, 0, 0, t.width, t.height);
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.globalAlpha = state.layers[i].density;
  ctx.drawImage(t, x, y, w, h);
  ctx.restore();
}

function renderPageViewer() {
  const list = $("pages-list");
  setActive("toggle-pages-mode", pagesMode);
  if (!pagesOpen()) return;
  if (!srcImg || !work || !screenedImgs.length) {
    list.innerHTML = `<p class="pages-empty">las páginas aparecen cuando cargas una imagen</p>`;
    return;
  }
  if (pagesSolo >= state.layers.length) pagesSolo = -1;
  const color = pagesMode === "color";
  const sheet =
    state.project === "flip" && flipSheetCount() > 1
      ? ` · hoja ${flipSheetIndex + 1}`
      : state.project === "notebook" && notebookSheetCount() > 1
        ? ` · ${notebookSheetName(notebookSheetIndex).replace(/ de \d+/, "")}`
        : "";
  list.innerHTML = "";

  const add = (label, sub, active, dim, paint, onClick) => {
    const { c, ctx, k } = pageCanvas();
    paint(ctx, k);
    const item = document.createElement("button");
    item.type = "button";
    item.className = `page-item${active ? " active" : ""}${dim ? " dim" : ""}`;
    item.appendChild(c);
    const cap = document.createElement("span");
    cap.className = "page-cap";
    cap.innerHTML = `<b>${label}</b>${sub ? `<span>${sub}</span>` : ""}`;
    item.appendChild(cap);
    item.addEventListener("click", onClick);
    list.appendChild(item);
  };

  // composition: every visible layer overprinted (always in colour)
  add("Composición", sheet.slice(3), pagesSolo < 0, false, (ctx, k) => {
    state.layers.forEach((L, i) => {
      if (L.visible) drawLayerThumb(ctx, k, i, true);
    });
  }, () => setSolo(-1));

  state.layers.forEach((L, i) => {
    const ink = inkBySlug(L.ink);
    add(
      `${i + 1} · ${ink.name}`,
      L.visible ? (color ? "" : "máster b/n") : "oculta",
      pagesSolo === i,
      !L.visible,
      (ctx, k) => drawLayerThumb(ctx, k, i, color),
      () => setSolo(pagesSolo === i ? -1 : i),
    );
  });
}

function setSolo(i) {
  pagesSolo = i;
  renderPageViewer();
  redraw();
}

// Canvas: a single layer, as the viewer shows it (b/n master or its ink)
function drawSoloLayer() {
  const i = pagesSolo;
  if (i < 0 || !screenedImgs[i] || !work) return false;
  if (pagesMode === "color") {
    const ch = Riso.channels[i];
    if (ch) image(ch, 0, 0);
  } else {
    const r = work.rect;
    image(screenedImgs[i], r.x, r.y, r.w, r.h);
  }
  return true;
}

function bindPagesUI() {
  onPick("toggle-pages-mode", (v) => {
    pagesMode = v;
    renderPageViewer();
    redraw();
  });
  $("btn-pages").addEventListener("click", (e) => {
    e.stopPropagation();
    setPagesOpen(!pagesOpen());
  });
  let open = window.innerWidth >= 1200;
  try {
    const saved = localStorage.getItem("pagesOpen");
    if (saved !== null) open = saved === "1";
  } catch (e) {}
  setPagesOpen(open);
}
