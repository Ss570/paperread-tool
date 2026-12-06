// 把 PDF.js 的標準字型與 CMap 複製到 public/pdfjs，供離線本機使用。
import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "pdfjs-dist");
const dst = join(root, "public", "pdfjs");
mkdirSync(dst, { recursive: true });
for (const d of ["standard_fonts", "cmaps"]) cpSync(join(src, d), join(dst, d), { recursive: true });
console.log("copied pdfjs assets to", dst);
