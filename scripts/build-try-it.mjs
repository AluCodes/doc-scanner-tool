// Packs public/ into doc-scanner-try-it.html, one file that opens with a double-click.
import { readFileSync, writeFileSync } from "node:fs";

const read = (name) => readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8");
const unexport = (js) => js.replace(/^export /gm, "");

const core = unexport(read("scanner-core.js"));
const element = unexport(read("doc-scanner.js").replace(/^import \{[^}]*\} from "\.\/scanner-core\.js";\n/m, ""));

const swap = (html, tag, replacement) => {
  if (!html.includes(tag)) throw new Error(`index.html no longer contains: ${tag}`);
  return html.replace(tag, () => replacement);
};
let html = read("index.html");
html = swap(html, '<link rel="stylesheet" href="./theme.css">', `<style>\n${read("theme.css")}</style>`);
html = swap(html, '<script type="module" src="./doc-scanner.js"></script>', `<script type="module">\n${core}${element}</script>`);

writeFileSync(new URL("../doc-scanner-try-it.html", import.meta.url), html);
console.log("Wrote doc-scanner-try-it.html");
