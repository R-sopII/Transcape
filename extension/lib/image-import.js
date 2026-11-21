import {
  MAX_SOURCE_BYTES, MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, MAX_SOURCE_PIXELS,
  SOURCE_TYPES, validateBackgroundImage,
} from "./background-image.js";

function encodeCanvas(canvas, quality) {
  return new Promise((resolve, reject) => canvas.toBlob(
    (blob) => blob ? resolve(blob) : reject(new Error("图片转换失败，请尝试其他图片。")),
    "image/webp", quality,
  ));
}

export async function importBackgroundImage(file) {
  if (!file || !SOURCE_TYPES.has(file.type)) throw new Error("请选择 PNG、JPG 或 WebP 图片，不支持 SVG 和 GIF。");
  if (file.size === 0 || file.size > MAX_SOURCE_BYTES) throw new Error("请选择不超过 10 MB 的图片。");
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const signature = String.fromCharCode(...header);
  const valid = file.type === "image/png" ? signature.startsWith("\x89PNG\r\n\x1a\n") :
    file.type === "image/jpeg" ? header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff :
    signature.startsWith("RIFF") && signature.slice(8, 12) === "WEBP";
  if (!valid) throw new Error("文件内容不是有效的 PNG、JPG 或 WebP 图片。");
  let bitmap;
  const canvas = document.createElement("canvas");
  try {
    try { bitmap = await createImageBitmap(file); }
    catch { throw new Error("无法解码这张图片，请尝试其他图片。"); }
    if (bitmap.width * bitmap.height > MAX_SOURCE_PIXELS) throw new Error("图片分辨率过大，请选择不超过 4000 万像素的图片。");
    let scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
    let blob;
    for (let attempt = 0; attempt < 5; attempt++) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await encodeCanvas(canvas, attempt === 0 ? .9 : .82);
      if (blob.size <= MAX_IMAGE_BYTES) break;
      scale *= .75;
    }
    if (blob.size > MAX_IMAGE_BYTES) throw new Error("图片压缩后仍超过 2 MB，请选择更小的图片。");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const chunks = [];
    for (let offset = 0; offset < bytes.length; offset += 8192) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
    return validateBackgroundImage({
      id: crypto.randomUUID(), dataUrl: `data:${blob.type};base64,${btoa(chunks.join(""))}`,
      name: file.name, width: canvas.width, height: canvas.height, bytes: blob.size,
    });
  } finally {
    bitmap?.close();
    canvas.width = canvas.height = 1;
  }
}
