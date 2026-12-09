// Eyedropper (Alt-click, or the toggle then a click) and PNG export.
import { $, SIZE, nearestColour } from "./config.js";
import { board, colourAt } from "./canvas.js";
import { selectColor } from "./ui.js";

const picker = $("eyedropper");
let picking = false;

function setPicking(on) {
  picking = on;
  picker.setAttribute("aria-pressed", String(on));
  document.body.classList.toggle("picking", on);
}

// Pick the colour of `cell` (nearest palette colour). True when it picked.
export function maybePick(cell, alt) {
  if (!picking && !alt) return false;
  const [r, g, b] = colourAt(cell.x, cell.y);
  selectColor(nearestColour(r, g, b));
  setPicking(false);
  return true;
}

// The canvas as a PNG, `scale` times larger, without smoothing.
export function canvasPng(scale) {
  const out = document.createElement("canvas");
  out.width = SIZE * scale;
  out.height = SIZE * scale;
  const c = out.getContext("2d");
  c.imageSmoothingEnabled = false;
  c.drawImage(board, 0, 0, out.width, out.height);
  return new Promise((resolve) => out.toBlob(resolve, "image/png"));
}

function fileName() {
  const d = new Date();
  const two = (n) => String(n).padStart(2, "0");
  return `pixelplace-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.png`;
}

export function initTools() {
  picker.addEventListener("click", () => setPicking(!picking));
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") setPicking(false); });
  $("download").addEventListener("click", async () => {
    const blob = await canvasPng(4);
    if (blob === null) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = fileName();
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  });
}
