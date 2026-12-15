/**
 * <doc-scanner>: upload or photograph pages, fix the edges, export.
 * Everything runs in the browser; no photo leaves the device.
 *
 * Event:  "scan-export"  detail = { blob, filename, format, pages }
 *         Call event.preventDefault() to handle the file yourself (for example
 *         upload it) instead of downloading it.
 * Method: addFiles(files)
 * Attribute: no-share hides the Share button that phones and tablets show.
 * Theme:  CSS variables, all optional. See theme.css.
 *         --scan-accent (button and edges), --scan-edge (edges only),
 *         --scan-accent-text, --scan-ink, --scan-panel, --scan-mat, --scan-font
 */
import {
  applyLook, buildPdf, buildZip, detectDocument, frameCorners, isConvex, pageShape, warpDocument,
} from "./scanner-core.js";

const WORK_SIZE = 1600; // long side kept in memory for editing
const FULL_SIZE = 4096; // long side read at export; stays inside iOS canvas limits
const QUALITY = { high: { maxSide: 3508, jpeg: 0.88 }, small: { maxSide: 2000, jpeg: 0.68 } };
const LOOKS = { clean: "Clean", bw: "B&amp;W", grey: "Grey", original: "Original" };
const CORNER_NAMES = ["Top left", "Top right", "Bottom right", "Bottom left"];
const SIDE_NAMES = ["Top", "Right", "Bottom", "Left"];

const icon = (d) => `<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICONS = {
  auto: icon("M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4M7 7h6v6H7z"),
  full: icon("M3 3h14v14H3z"),
  rotate: icon("M16 10a6 6 0 1 1-2-4.5M16 2.5V6h-3.5"),
  earlier: icon("M12 4l-6 6 6 6"),
  later: icon("M8 4l6 6-6 6"),
  share: icon("M10 12.5V2.5M6.5 5.5 10 2.5l3.5 3M6 8.5H4.5v8.5h11V8.5H14"),
  remove: icon("M4 5.5h12M8 5.5V3.5h4v2M5.5 5.5l.8 11h7.4l.8-11"),
};

const STYLE = `
:host { --accent: var(--scan-accent, #ffd02e); --edge: var(--scan-edge, var(--accent));
  --on-accent: var(--scan-accent-text, #12302d); --on-edge: #12302d; --ink: var(--scan-ink, #12302d); --panel: var(--scan-panel, #fff);
  --mat: var(--scan-mat, #1c524b); --line: color-mix(in srgb, var(--ink) 18%, var(--panel));
  --soft: color-mix(in srgb, var(--ink) 7%, var(--panel)); --muted: color-mix(in srgb, var(--ink) 72%, var(--panel));
  display: block; height: 100%; min-height: 480px; container-type: inline-size; color: var(--ink);
  font: 15px/1.4 var(--scan-font, system-ui, sans-serif); }
/* Dark or white text, whichever reads better on the chosen colour. */
@supports (color: oklch(from red l c h)) {
  :host { --on-accent: var(--scan-accent-text, oklch(from var(--accent) clamp(.28, (.68 - l) * 1000, 1) 0 0));
    --on-edge: oklch(from var(--edge) clamp(.28, (.68 - l) * 1000, 1) 0 0); }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
button, input, select { font: inherit; color: inherit; }
button { cursor: pointer; touch-action: manipulation; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; box-shadow: 0 0 0 2px var(--ink); }

.app { height: 100%; display: grid; grid-template: "tabs" auto "stage" minmax(0, 1fr) "strip" auto "panel" auto / minmax(0, 1fr); background: var(--panel); }
.mat { background-color: var(--mat); background-image:
  linear-gradient(rgb(255 255 255 / .13) 1px, transparent 1px), linear-gradient(90deg, rgb(255 255 255 / .13) 1px, transparent 1px),
  linear-gradient(rgb(255 255 255 / .05) 1px, transparent 1px), linear-gradient(90deg, rgb(255 255 255 / .05) 1px, transparent 1px);
  background-size: 100px 100px, 100px 100px, 20px 20px, 20px 20px; }

.empty { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 24px; overflow: auto; }
.sheet { width: 100%; max-width: 420px; min-height: 420px; flex: none; display: flex; flex-direction: column; justify-content: center; gap: 12px;
  padding: 32px; position: relative; color: #fff; }
.sheet::before { content: ""; position: absolute; inset: 0; pointer-events: none; --c: var(--edge);
  background: linear-gradient(var(--c) 0 0) 0 0/44px 3px, linear-gradient(var(--c) 0 0) 0 0/3px 44px,
    linear-gradient(var(--c) 0 0) 100% 0/44px 3px, linear-gradient(var(--c) 0 0) 100% 0/3px 44px,
    linear-gradient(var(--c) 0 0) 0 100%/44px 3px, linear-gradient(var(--c) 0 0) 0 100%/3px 44px,
    linear-gradient(var(--c) 0 0) 100% 100%/44px 3px, linear-gradient(var(--c) 0 0) 100% 100%/3px 44px; background-repeat: no-repeat; transition: inset .15s; }
.dragging .sheet::before { inset: -12px; }
.sheet h2 { margin: 0; font-size: 28px; line-height: 1.15; font-weight: 650; letter-spacing: -.01em; text-wrap: balance; }
.sheet p { margin: 0 0 8px; max-width: 34ch; }
.primary { border: 0; border-radius: 8px; background: var(--accent); color: var(--on-accent); font-weight: 650; padding: 13px 18px; min-height: 48px; }
.primary:disabled { opacity: .6; cursor: progress; }
.ghost { border: 1px solid rgb(255 255 255 / .55); border-radius: 8px; background: none; color: #fff; padding: 12px 18px; min-height: 48px; }
.camera { display: none; }
@media (pointer: coarse) { .camera { display: block; } }

.tabs { grid-area: tabs; display: flex; }
.tabs button { flex: 1; min-height: 46px; border: 0; background: none; border-bottom: 3px solid transparent; color: var(--muted); }
.tabs button[aria-pressed=true] { color: var(--ink); font-weight: 650; border-color: var(--ink); }

.stage { grid-area: stage; position: relative; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
.photo { position: relative; flex: 1; min-height: 0; }
.photo > canvas.view, .photo > svg { position: absolute; }
.photo > svg { overflow: visible; touch-action: none; }
.shade { fill: rgb(5 25 22 / .5); fill-rule: evenodd; pointer-events: none; }
.outline { fill: none; stroke: var(--edge); stroke-width: 2.5; stroke-linejoin: round; pointer-events: none; }
.handle { cursor: grab; touch-action: none; outline: none; }
.handle .hit { fill: transparent; }
.handle .dot { fill: var(--edge); stroke: var(--on-edge); stroke-width: 2; }
.handle:focus-visible .dot { stroke: #fff; stroke-width: 4; }
.handle:active { cursor: grabbing; }
.loupe { position: absolute; top: 12px; width: 132px; height: 132px; border-radius: 50%; border: 3px solid var(--edge); background: #12302d; pointer-events: none; }
.tools { display: flex; justify-content: center; flex-wrap: wrap; gap: 2px; padding: 6px 8px; background: rgb(5 25 22 / .55); color: #fff; }
.tools button { display: flex; align-items: center; gap: 7px; min-height: 44px; padding: 0 12px; border: 0; border-radius: 6px; background: none; font-size: 14px; }
.tools button:hover { background: rgb(255 255 255 / .14); }
.tools button:disabled { opacity: .35; cursor: default; background: none; }
.note { margin: 0; padding: 10px 16px; background: var(--accent); color: var(--on-accent); text-align: center; }

.result { grid-area: stage; min-height: 0; padding: 20px; display: grid; place-items: center; background: var(--soft); position: relative; }
.result canvas { position: absolute; inset: 20px; margin: auto; max-width: calc(100% - 40px); max-height: calc(100% - 40px); box-shadow: 0 1px 2px rgb(0 0 0 / .25), 0 10px 28px rgb(0 0 0 / .14); background: #fff; }

.strip { grid-area: strip; min-height: 85px; display: flex; gap: 8px; padding: 10px 14px; overflow-x: auto; border-top: 1px solid var(--line); }
.strip button { flex: none; width: 52px; height: 64px; padding: 3px; border: 2px solid var(--line); border-radius: 5px; background: var(--soft); position: relative; display: grid; place-items: center; }
.strip button[aria-current=true] { border-color: var(--ink); }
.strip canvas { max-width: 42px; max-height: 54px; display: block; }
.strip span { position: absolute; right: 2px; bottom: 2px; font-size: 11px; line-height: 16px; min-width: 16px; padding: 0 3px; border-radius: 3px; background: var(--ink); color: var(--panel); text-align: center; }
.strip .add { border-style: dashed; font-size: 12px; line-height: 1.2; width: 64px; }

.panel { grid-area: panel; padding: 14px; display: grid; gap: 12px; border-top: 1px solid var(--line); }
.looks { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; border: 0; margin: 0; padding: 0; }
.looks legend, .field { font-size: 13px; color: var(--muted); }
.looks legend { padding: 0 0 6px; }
.looks button { border: 2px solid var(--line); border-radius: 6px; background: var(--panel); padding: 0 0 6px; font-size: 13px; overflow: hidden; }
.looks button[aria-pressed=true] { border-color: var(--ink); font-weight: 650; }
.looks canvas { display: block; width: 100%; height: 58px; object-fit: cover; object-position: 50% 20%; margin-bottom: 6px; }
.fields { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.field { display: grid; gap: 4px; }
.field input, .field select { width: 100%; min-width: 0; height: 44px; padding: 0 10px; font-size: 16px; color: var(--ink); border: 1px solid var(--line); border-radius: 6px; background: var(--panel); }
.field.name { grid-column: 1 / -1; }
.action { background: var(--panel); display: flex; gap: 10px; }
.action .primary { flex: 1; min-width: 0; }
.share { flex: none; display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 48px; padding: 0 18px;
  border: 2px solid var(--ink); border-radius: 8px; background: var(--panel); color: var(--ink); font-weight: 650; }
.share:disabled { opacity: .6; cursor: progress; }
.share.ready { flex: 1; background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.share.ready svg { flex: none; }
.action:has(.ready) .export { display: none; }
:host([no-share]) .share { display: none; }
.error { margin: 0; color: color-mix(in srgb, #e0301a 70%, var(--ink)); }

@container (max-width: 819px) {
  .app[data-tab=edges] .result, .app[data-tab=result] .stage { visibility: hidden; }
  .app[data-tab=edges] .looks, .app[data-tab=edges] .fields { display: none; }
  /* Give the preview real height, scroll the options, keep Export in view. */
  .app[data-tab=result] { grid-template-rows: auto minmax(300px, 1fr) auto auto; overflow: hidden auto; }
  .app[data-tab=result] .action { position: sticky; bottom: 0; margin: 0 -14px -14px; padding: 10px 14px 14px; }
  .app[data-tab=result] .tabs { position: sticky; top: 0; z-index: 1; background: var(--panel); }
  .tools { flex-wrap: nowrap; gap: 0; padding: 4px; }
  .tools button { flex: 1 1 auto; min-width: 0; flex-direction: column; justify-content: center; gap: 3px; min-height: 52px; padding: 0 3px; font-size: 11px; white-space: nowrap; }
}
@container (min-width: 820px) {
  .app { grid-template: "stage result" minmax(0, 1fr) "stage panel" auto "strip panel" auto / minmax(0, 1fr) minmax(340px, 420px); }
  .tabs, .tools .short { display: none; }
  .result { grid-area: result; }
  .panel { padding: 18px 20px 20px; }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
`;

const HTML = `
<style>${STYLE}</style>
<input type="file" accept="image/*" multiple hidden class="pick">
<input type="file" accept="image/*" capture="environment" hidden class="shoot">
<div class="empty mat">
  <div class="sheet">
    <h2>Scan a document</h2>
    <p>Add photos of your pages. You can fix the edges before you export.</p>
    <button class="primary choose">Choose photos</button>
    <button class="ghost camera">Take a photo</button>
    <p class="empty-status" role="status">Photos stay on this device.</p>
  </div>
</div>
<div class="app" data-tab="edges" hidden>
  <div class="tabs">
    <button data-tab="edges" aria-pressed="true">Edges</button>
    <button data-tab="result" aria-pressed="false">Result</button>
  </div>
  <section class="stage mat" aria-label="Page edges">
    <p class="note" role="status" hidden></p>
    <div class="photo">
      <canvas class="view"></canvas>
      <svg><path class="shade"/><path class="outline"/></svg>
      <canvas class="loupe" width="264" height="264" hidden></canvas>
    </div>
    <div class="tools">
      <button data-do="auto" title="Find edges">${ICONS.auto}<span>Find edges</span></button>
      <button data-do="full" title="Whole photo">${ICONS.full}<span>Whole photo</span></button>
      <button data-do="rotate" title="Rotate">${ICONS.rotate}<span>Rotate</span></button>
      <button data-do="earlier" title="Move page earlier" aria-label="Move page earlier">${ICONS.earlier}<span class="short">Earlier</span></button>
      <button data-do="later" title="Move page later" aria-label="Move page later">${ICONS.later}<span class="short">Later</span></button>
      <button data-do="remove" title="Remove page" aria-label="Remove page">${ICONS.remove}<span class="short">Remove</span></button>
    </div>
  </section>
  <section class="result" aria-label="Result"><canvas></canvas></section>
  <nav class="strip" aria-label="Pages"></nav>
  <section class="panel" aria-label="Export">
    <fieldset class="looks"><legend>Look</legend>${Object.entries(LOOKS).map(([k, v]) => `<button data-look="${k}"><canvas></canvas>${v}</button>`).join("")}</fieldset>
    <div class="fields">
      <label class="field name">File name<input class="filename" maxlength="120" autocomplete="off"></label>
      <label class="field">Format<select class="format"><option value="pdf">PDF</option><option value="jpg">JPG</option><option value="png">PNG</option></select></label>
      <label class="field">Paper<select class="paper"><option value="auto">Auto</option><option value="a4">A4</option><option value="letter">Letter</option></select></label>
      <label class="field">Quality<select class="quality"><option value="high">High</option><option value="small">Small file</option></select></label>
    </div>
    <p class="error" role="alert" hidden></p>
    <div class="action">
      <button class="primary export"></button>
      <button class="share" hidden>${ICONS.share}<span></span></button>
    </div>
  </section>
</div>`;

const Base = globalThis.HTMLElement ?? class {}; // lets server rendering import this file

export class DocScanner extends Base {
  #pages = [];
  #current = 0;
  #look = "clean";
  #busy = false;
  #ready = null; // files waiting for a second tap on Share
  #frame = 0;
  #view = { scale: 1 };

  connectedCallback() {
    if (this.shadowRoot) { this.#resize.observe(this.$(".photo")); return; }
    this.attachShadow({ mode: "open" }).innerHTML = HTML;
    this.$(".filename").value = `Scan ${new Date().toLocaleDateString("sv")}`;
    this.$(".share").hidden = !canShareFiles();
    this.#buildHandles();
    this.#bind();
    this.#resize.observe(this.$(".photo"));
  }

  disconnectedCallback() { this.#resize.disconnect(); }

  $(s) { return this.shadowRoot.querySelector(s); }
  $$(s) { return [...this.shadowRoot.querySelectorAll(s)]; }
  get #page() { return this.#pages[this.#current]; }
  #resize = globalThis.ResizeObserver ? new ResizeObserver(() => this.#page && this.#layout()) : null;

  /* ---------- adding pages ---------- */

  async addFiles(files) {
    const list = [...files].filter((f) => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name));
    if (!list.length) { this.#fail("Choose a photo, such as a JPG or PNG."); return; }
    this.#fail("");
    const failed = [];
    for (const [i, file] of list.entries()) {
      this.#status(list.length > 1 ? `Opening ${i + 1} of ${list.length}…` : "Opening…");
      await pause();
      try {
        const canvas = await decode(file, WORK_SIZE);
        const page = { file, canvas, image: pixels(canvas), turn: 0 };
        this.#detect(page);
        this.#pages.push(page);
        this.#current = this.#pages.length - 1;
        this.#render();
      } catch (e) {
        console.warn("doc-scanner:", file.name, e);
        failed.push(file);
      }
    }
    this.#status("Photos stay on this device.");
    if (failed.length) {
      const heic = failed.some((f) => /hei[cf]/i.test(f.type + f.name));
      this.#fail(heic
        ? "This browser can't open HEIC photos. Save them as JPG, then add them again."
        : `Couldn't open ${failed.map((f) => f.name).join(", ")}. Save it as JPG or PNG, then add it again.`);
    }
  }

  #detect(page) {
    const { corners, found } = detectDocument(page.image);
    page.corners = corners;
    page.missed = !found;
  }

  /* ---------- drawing ---------- */

  #render() {
    const any = this.#pages.length > 0;
    this.$(".empty").hidden = any;
    this.$(".app").hidden = !any;
    if (!any) return;
    this.#layout();
    this.#preview();
    this.#strip();
  }

  #layout() {
    const page = this.#page;
    const box = this.$(".photo");
    const pad = 26;
    const availW = box.clientWidth - pad * 2, availH = box.clientHeight - pad * 2;
    if (availW <= 0 || availH <= 0) return;
    const scale = Math.min(availW / page.canvas.width, availH / page.canvas.height);
    const w = page.canvas.width * scale, h = page.canvas.height * scale;
    const left = (box.clientWidth - w) / 2, top = (box.clientHeight - h) / 2;
    this.#view = { scale, left, top, w, h };
    const view = this.$(".view");
    const dpr = Math.min(2, devicePixelRatio || 1);
    view.width = Math.round(w * dpr); view.height = Math.round(h * dpr);
    const ctx = view.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(page.canvas, 0, 0, view.width, view.height);
    for (const el of [view, this.$(".photo > svg")]) {
      Object.assign(el.style, { left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${h}px` });
    }
    this.#drawEdges();
    const note = this.$(".note");
    note.hidden = !page.missed;
    note.textContent = page.missed ? "No clear page edges found. Drag the corners to fit your page." : "";
  }

  #drawEdges() {
    const { scale, w, h } = this.#view;
    const p = this.#page.corners.map((c) => ({ x: (c.x + 0.5) * scale, y: (c.y + 0.5) * scale }));
    const path = `M${p.map((c) => `${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join("L")}Z`;
    this.$(".outline").setAttribute("d", path);
    this.$(".shade").setAttribute("d", `M0 0H${w}V${h}H0Z${path}`);
    this.handles.forEach((el, i) => {
      const a = p[i % 4], b = p[(i + 1) % 4];
      const at = i < 4 ? a : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const angle = i < 4 ? 0 : (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      el.setAttribute("transform", `translate(${at.x.toFixed(1)} ${at.y.toFixed(1)}) rotate(${angle.toFixed(1)})`);
    });
  }

  /** Flatten a page. image may be larger than the working copy. */
  #flatten(page, image, maxSide) {
    const k = image.width / page.canvas.width;
    const full = page.corners.map((c) => ({ x: (c.x + 0.5) * k - 0.5, y: (c.y + 0.5) * k - 0.5 }));
    // Rotating just changes which corner counts as the top left.
    const corners = full.map((_, i) => full[(i + 4 - page.turn) % 4]);
    const shape = pageShape(corners, image.width, image.height, this.$(".paper").value);
    return { out: warpDocument(image, corners, { ratio: shape.ratio, maxSide }), points: shape.points };
  }

  #preview(fast = false) {
    cancelAnimationFrame(this.#frame);
    this.#frame = requestAnimationFrame(() => {
      const page = this.#page;
      if (!page) return;
      const { out } = this.#flatten(page, page.image, fast ? 520 : 1300);
      if (!fast) {
        const thumb = this.#flatten(page, page.image, 260).out;
        for (const b of this.$$("[data-look]")) {
          const copy = { ...thumb, data: new Uint8ClampedArray(thumb.data) };
          paint(b.querySelector("canvas"), applyLook(copy, b.dataset.look));
          b.setAttribute("aria-pressed", b.dataset.look === this.#look);
        }
        page.thumb = { ...thumb, data: new Uint8ClampedArray(thumb.data) };
        this.#strip();
      }
      paint(this.$(".result canvas"), applyLook(out, this.#look));
    });
  }

  #strip() {
    const strip = this.$(".strip");
    const focused = this.shadowRoot.activeElement?.parentElement === strip;
    strip.replaceChildren(...this.#pages.map((page, i) => {
      const b = document.createElement("button");
      b.dataset.page = i;
      b.setAttribute("aria-label", `Page ${i + 1}`);
      if (i === this.#current) b.setAttribute("aria-current", "true");
      const c = document.createElement("canvas");
      if (page.thumb) paint(c, applyLook({ ...page.thumb, data: new Uint8ClampedArray(page.thumb.data) }, this.#look));
      const n = document.createElement("span");
      n.textContent = i + 1;
      b.append(c, n);
      return b;
    }));
    const add = document.createElement("button");
    add.className = "add";
    add.textContent = "Add pages";
    strip.append(add);
    if (focused) strip.children[this.#current].focus();
    const n = this.#pages.length;
    this.$("[data-do=earlier]").hidden = this.$("[data-do=later]").hidden = n < 2;
    this.$("[data-do=earlier]").disabled = this.#current === 0;
    this.$("[data-do=later]").disabled = this.#current === n - 1;
    this.#label();
  }

  #label() {
    const n = this.#pages.length;
    this.#ready = null;
    this.$(".share").classList.remove("ready");
    this.$(".share span").textContent = "Share";
    if (!this.#busy) this.$(".export").textContent = `Export ${this.$(".format").value.toUpperCase()}${n > 1 ? ` (${n} pages)` : ""}`;
  }

  /* ---------- editing ---------- */

  #buildHandles() {
    const NS = "http://www.w3.org/2000/svg";
    const make = (tag, attrs) => {
      const el = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      return el;
    };
    const handles = [...CORNER_NAMES.map((n) => `${n} corner`), ...SIDE_NAMES.map((n) => `${n} side`)].map((label, i) => {
      const g = make("g", { class: "handle", tabindex: 0, role: "button", "aria-label": `${label}. Use arrow keys to move.` });
      g.append(
        make("circle", { class: "hit", r: i < 4 ? 26 : 20 }),
        i < 4 ? make("circle", { class: "dot", r: 10 }) : make("rect", { class: "dot", x: -13, y: -5, width: 26, height: 10, rx: 5 }),
      );
      g.index = i;
      return g;
    });
    this.handles = handles;
    this.$(".photo > svg").append(...handles.slice(4), ...handles.slice(0, 4)); // corners on top
  }

  /** Move corner 0-3 or side 4-7 by dx, dy photo pixels from a starting shape. */
  #move(index, start, dx, dy) {
    const { width, height } = this.#page.canvas;
    const inside = (p) => ({ x: Math.min(width - 1, Math.max(0, p.x)), y: Math.min(height - 1, Math.max(0, p.y)) });
    const next = start.map((p) => ({ ...p }));
    if (index < 4) {
      next[index] = inside({ x: start[index].x + dx, y: start[index].y + dy });
    } else {
      // Slide the side along its neighbours so the other three stay put.
      const i = index - 4, a = start[i], b = start[(i + 1) % 4];
      const before = start[(i + 3) % 4], after = start[(i + 2) % 4];
      const a2 = { x: a.x + dx, y: a.y + dy }, b2 = { x: b.x + dx, y: b.y + dy };
      next[i] = inside(meet(a2, b2, before, a) || a2);
      next[(i + 1) % 4] = inside(meet(a2, b2, after, b) || b2);
    }
    if (!isConvex(next)) return;
    this.#page.corners = next;
    this.#page.missed = false;
    this.#drawEdges();
    this.#preview(true);
  }

  #loupe(index, show) {
    const el = this.$(".loupe");
    el.hidden = !show;
    if (!show) return;
    const { corners, canvas } = this.#page;
    const { scale, left, top } = this.#view;
    const a = corners[index % 4], b = corners[(index + 1) % 4];
    const c = index < 4 ? a : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const box = this.$(".photo");
    const onLeft = left + c.x * scale < box.clientWidth / 2 && top + c.y * scale < 220;
    el.style.left = onLeft ? "auto" : "12px";
    el.style.right = onLeft ? "12px" : "auto";
    const ctx = el.getContext("2d");
    const size = el.width, zoom = Math.max(2.5 * scale * (size / 132), size / 400);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.setTransform(zoom, 0, 0, zoom, size / 2 - c.x * zoom, size / 2 - c.y * zoom);
    ctx.drawImage(canvas, 0, 0);
    ctx.beginPath();
    corners.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.closePath();
    ctx.lineWidth = 3 / zoom;
    ctx.strokeStyle = getComputedStyle(this.$(".outline")).stroke;
    ctx.stroke();
  }

  #bind() {
    const on = (sel, type, fn) => this.$(sel).addEventListener(type, fn);
    for (const sel of [".pick", ".shoot"]) {
      on(sel, "change", (e) => { const files = [...e.target.files]; e.target.value = ""; if (files.length) this.addFiles(files); });
    }
    on(".choose", "click", () => this.$(".pick").click());
    on(".camera", "click", () => this.$(".shoot").click());

    let depth = 0;
    const drag = (n) => { depth = n; this.$(".empty").classList.toggle("dragging", n > 0); };
    this.addEventListener("dragenter", () => drag(depth + 1));
    this.addEventListener("dragleave", () => drag(Math.max(0, depth - 1)));
    this.addEventListener("dragover", (e) => e.preventDefault());
    this.addEventListener("drop", (e) => { e.preventDefault(); drag(0); if (!this.#busy && e.dataTransfer.files.length) this.addFiles(e.dataTransfer.files); });

    for (const handle of this.handles) {
      let start = null;
      const end = () => {
        if (!start) return;
        start = null;
        this.#loupe(handle.index, false);
        this.#layout();
        this.#preview();
      };
      handle.addEventListener("pointerdown", (e) => {
        if (e.button || this.#busy) return;
        e.preventDefault();
        handle.focus({ focusVisible: false });
        handle.setPointerCapture(e.pointerId);
        start = { x: e.clientX, y: e.clientY, corners: this.#page.corners };
        this.#loupe(handle.index, true);
      });
      handle.addEventListener("pointermove", (e) => {
        if (!start) return;
        const { scale } = this.#view;
        this.#move(handle.index, start.corners, (e.clientX - start.x) / scale, (e.clientY - start.y) / scale);
        this.#loupe(handle.index, true);
      });
      handle.addEventListener("pointerup", end);
      handle.addEventListener("pointercancel", end);
      handle.addEventListener("keydown", (e) => {
        const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!dir || this.#busy) return;
        e.preventDefault();
        const step = (e.shiftKey ? 10 : 1) / this.#view.scale;
        this.#move(handle.index, this.#page.corners, dir[0] * step, dir[1] * step);
        this.#loupe(handle.index, true);
      });
      handle.addEventListener("keyup", (e) => { if (e.key.startsWith("Arrow")) this.#preview(); });
      handle.addEventListener("blur", () => this.#loupe(handle.index, false));
    }

    on(".tools", "click", (e) => {
      const action = e.target.closest("button")?.dataset.do;
      if (!action || this.#busy) return;
      const page = this.#page, i = this.#current;
      if (action === "auto") this.#detect(page);
      if (action === "full") { page.corners = frameCorners(page.canvas.width, page.canvas.height); page.missed = false; }
      if (action === "rotate") page.turn = (page.turn + 1) % 4;
      if (action === "earlier" || action === "later") {
        this.#current += action === "later" ? 1 : -1;
        this.#pages.splice(i, 1);
        this.#pages.splice(this.#current, 0, page);
      }
      if (action === "remove") {
        this.#pages.splice(i, 1);
        this.#current = Math.max(0, Math.min(i, this.#pages.length - 1));
      }
      this.#render();
    });

    on(".strip", "click", (e) => {
      const b = e.target.closest("button");
      if (!b || this.#busy) return;
      if (b.classList.contains("add")) { this.$(".pick").click(); return; }
      this.#current = +b.dataset.page;
      this.#render();
    });
    on(".tabs", "click", (e) => {
      const tab = e.target.closest("button")?.dataset.tab;
      if (!tab) return;
      this.$(".app").dataset.tab = tab;
      for (const b of this.$$(".tabs button")) b.setAttribute("aria-pressed", b.dataset.tab === tab);
    });
    on(".looks", "click", (e) => {
      const look = e.target.closest("button")?.dataset.look;
      if (look) { this.#look = look; this.#preview(); }
    });
    on(".paper", "change", () => this.#preview());
    on(".quality", "change", () => this.#label());
    on(".filename", "input", () => this.#label());
    on(".format", "change", () => this.#label());
    on(".export", "click", () => this.#export());
    on(".share", "click", () => this.#share());
  }

  /* ---------- export ---------- */

  /** Run a job with both buttons locked and progress shown on one of them. */
  async #work(label, verb, job) {
    if (this.#busy) return;
    this.#busy = true;
    this.#fail("");
    const buttons = [this.$(".export"), this.$(".share")];
    for (const b of buttons) b.disabled = true;
    try {
      await job((i, n) => { label.textContent = n > 1 ? `${verb} ${i} of ${n}…` : `${verb}…`; });
    } catch (e) {
      console.error("doc-scanner:", e);
      this.#fail(`${verb} stopped, probably because memory ran out. Choose Small file or use fewer pages.`);
    } finally {
      this.#busy = false;
      for (const b of buttons) b.disabled = false;
      if (!this.#ready) this.#label();
    }
  }

  /** Render every page at full size. */
  async #make(progress) {
    const format = this.$(".format").value;
    const { maxSide, jpeg } = QUALITY[this.$(".quality").value];
    const name = this.$(".filename").value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").trim() || "Scan";
    const pages = [];
    for (const [i, page] of this.#pages.entries()) {
      progress(i + 1, this.#pages.length);
      await pause();
      const canvas = await decode(page.file, FULL_SIZE);
      const { out, points } = this.#flatten(page, pixels(canvas), maxSide);
      release(canvas);
      applyLook(out, this.#look);
      const sheet = paint(document.createElement("canvas"), out);
      const blob = await new Promise((ok, no) => sheet.toBlob((b) => (b ? ok(b) : no(new Error("encode failed"))), format === "png" ? "image/png" : "image/jpeg", jpeg));
      release(sheet);
      pages.push({ bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type, width: out.width, height: out.height, points });
    }
    if (format === "pdf") {
      const blob = buildPdf(pages.map((p) => ({ ...p, jpeg: p.bytes })), name);
      return { format, name, pages, files: [{ name: `${name}.pdf`, blob }] };
    }
    const digits = String(pages.length).length;
    const files = pages.map((p, i) => ({
      name: pages.length > 1 ? `${name} ${String(i + 1).padStart(digits, "0")}.${format}` : `${name}.${format}`,
      blob: new Blob([p.bytes], { type: p.type }),
    }));
    return { format, name, pages, files };
  }

  #export() {
    const button = this.$(".export");
    return this.#work(button, "Exporting", async (progress) => {
      const { format, name, pages, files } = await this.#make(progress);
      let { blob, name: filename } = files[0];
      if (files.length > 1) {
        blob = buildZip(files.map((f, i) => ({ name: f.name, bytes: pages[i].bytes })));
        filename = `${name}.zip`;
      }
      const event = new CustomEvent("scan-export", {
        bubbles: true, composed: true, cancelable: true, detail: { blob, filename, format, pages: pages.length },
      });
      if (this.dispatchEvent(event)) download(blob, filename);
    });
  }

  /** Open the phone's share sheet. Images go as separate photos, not a ZIP. */
  async #share() {
    if (this.#ready) { await this.#openSheet(this.#ready); return; }
    await this.#work(this.$(".share span"), "Preparing", async (progress) => {
      const { files } = await this.#make(progress);
      await this.#openSheet(files.map((f) => new File([f.blob], f.name, { type: f.blob.type })));
    });
  }

  async #openSheet(files) {
    if (!navigator.canShare({ files })) {
      this.#label();
      this.#fail("This phone can't share these files. Use Export instead.");
      return;
    }
    try {
      await navigator.share({ files });
      this.#label();
    } catch (e) {
      if (e.name === "NotAllowedError" && !this.#ready) {
        // Big scans outlast the browser's time limit after a tap, so ask for one more.
        this.#ready = files;
        this.$(".share").classList.add("ready");
        this.$(".share span").textContent = "Ready. Tap to share";
        return;
      }
      this.#label();
      if (e.name !== "AbortError") { // AbortError = the person closed the share sheet
        console.warn("doc-scanner:", e);
        this.#fail("Couldn't open sharing. Use Export instead.");
      }
    }
  }

  #status(text) { this.$(".empty-status").textContent = text; }
  #fail(text) {
    const el = this.$(".error");
    el.textContent = text;
    el.hidden = !text;
    if (text && !this.#pages.length) this.#status(text);
  }
}

/** Phones and tablets only: a touch screen whose browser can share files. */
function canShareFiles() {
  try {
    return matchMedia("(pointer: coarse)").matches &&
      !!navigator.canShare?.({ files: [new File(["x"], "scan.pdf", { type: "application/pdf" })] });
  } catch { return false; }
}

/* ---------- canvas helpers ---------- */

/** Open an image file upright, no larger than maxSide or 16 megapixels. */
async function decode(file, maxSide) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    const k = Math.min(1, maxSide / Math.max(w, h), Math.sqrt(16e6 / (w * h)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * k));
    canvas.height = Math.max(1, Math.round(h * k));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const pixels = (canvas) => canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
const release = (canvas) => { canvas.width = canvas.height = 0; }; // frees memory early on iOS
const pause = () => new Promise((r) => setTimeout(r, 20));

function paint(canvas, { data, width, height }) {
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").putImageData(new ImageData(data, width, height), 0, 0);
  return canvas;
}

/** Where line a-b crosses line c-d. */
function meet(a, b, c, d) {
  const ux = b.x - a.x, uy = b.y - a.y, vx = d.x - c.x, vy = d.y - c.y;
  const det = ux * vy - uy * vx;
  if (Math.abs(det) < 1e-6) return null;
  const t = ((c.x - a.x) * vy - (c.y - a.y) * vx) / det;
  return { x: a.x + ux * t, y: a.y + uy * t };
}

function download(blob, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

if (globalThis.customElements && !customElements.get("doc-scanner")) customElements.define("doc-scanner", DocScanner);
