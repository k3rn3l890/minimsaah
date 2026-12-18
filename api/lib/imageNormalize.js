/**
 * Server-side image validation and normalization for POST /api/media/finalize.
 *
 * - sharp decodes the real pixels (magic bytes alone cannot prove an image is
 *   safe to publish).
 * - EXIF/GPS and other metadata are dropped by re-encoding (sharp does not
 *   copy metadata unless withMetadata() is called); .rotate() applies EXIF
 *   orientation before the metadata disappears.
 * - Longest edge is capped at IMAGE_MAX_EDGE and decoded pixels at
 *   IMAGE_MAX_PIXELS.
 * - Animated GIFs keep their animation (animated: true).
 * - Output is always <= IMAGE_MAX_BYTES, or the upload is rejected.
 */
import sharp from 'sharp';
import { IMAGE_MAX_BYTES, IMAGE_MAX_EDGE, IMAGE_MAX_PIXELS } from './mediaPolicy.js';

const FORMATS = {
  jpeg: { mime: 'image/jpeg', ext: '.jpg' },
  png: { mime: 'image/png', ext: '.png' },
  gif: { mime: 'image/gif', ext: '.gif' },
  webp: { mime: 'image/webp', ext: '.webp' },
  avif: { mime: 'image/avif', ext: '.avif' },
};

function encode(pipeline, format, quality) {
  if (format === 'jpeg') return pipeline.jpeg({ quality: quality || 86, mozjpeg: true });
  if (format === 'png') return pipeline.png({ compressionLevel: 9, palette: false });
  if (format === 'webp') return pipeline.webp({ quality: quality || 86 });
  if (format === 'avif') return pipeline.avif({ quality: quality || 60 });
  if (format === 'gif') return pipeline.gif();
  return pipeline;
}

function outputDims(meta, maxEdge) {
  const srcW = Number(meta.width) || 0;
  const srcH = Number(meta.pageHeight) || Number(meta.height) || 0;
  if (!srcW || !srcH) return { width: 0, height: 0 };
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
  return {
    width: Math.max(1, Math.round(srcW * scale)),
    height: Math.max(1, Math.round(srcH * scale)),
  };
}

export async function normalizeImage(buffer, opts) {
  opts = opts || {};
  const maxEdge = opts.maxEdge || IMAGE_MAX_EDGE;
  const maxPixels = opts.maxPixels || IMAGE_MAX_PIXELS;
  const maxBytes = opts.maxBytes || IMAGE_MAX_BYTES;

  let meta;
  try {
    meta = await sharp(buffer, { animated: true, failOn: 'error', limitInputPixels: maxPixels }).metadata();
  } catch (e) {
    throw new Error('Image could not be read');
  }
  const format = String(meta.format || '').toLowerCase();
  if (!FORMATS[format]) {
    throw new Error('Only image files are allowed (JPG, PNG, GIF, WebP, AVIF)');
  }
  const width = Number(meta.width) || 0;
  const height = Number(meta.pageHeight) || Number(meta.height) || 0;
  const pages = Math.max(1, Number(meta.pages) || 1);
  if (!width || !height) throw new Error('Image dimensions are missing');
  if (width * height > maxPixels) throw new Error('Image dimensions are too large');
  if (pages > 1 && width * height * Math.min(pages, 50) > maxPixels * 10) {
    throw new Error('Image dimensions are too large');
  }
  if (pages > 400) throw new Error('Image dimensions are too large');

  const isGif = format === 'gif';
  const base = sharp(buffer, { animated: isGif, failOn: 'error', limitInputPixels: maxPixels }).rotate()
    .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true });

  let out;
  try {
    out = await encode(base, format).toBuffer({ resolveWithObject: true });
  } catch (e) {
    throw new Error('Image could not be read');
  }
  let outBuffer = out.data;
  if (outBuffer.length > maxBytes) {
    if (format === 'jpeg' || format === 'webp' || format === 'avif') {
      const retry = sharp(buffer, { failOn: 'error', limitInputPixels: maxPixels }).rotate()
        .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true });
      try {
        out = await encode(retry, format, format === 'avif' ? 45 : 72).toBuffer({ resolveWithObject: true });
      } catch (e) {
        throw new Error('Image could not be read');
      }
      outBuffer = out.data;
    }
    if (outBuffer.length > maxBytes) throw new Error('Image too large (max 8 MB)');
  }

  const dims = outputDims(meta, maxEdge);
  const info = out.info || {};
  // For static images sharp reports the final rotated/resized dimensions.
  // Animated GIF info can carry the full page stack, so prefer computed frame dims.
  const finalWidth = isGif ? dims.width : (Number(info.width) || dims.width);
  const finalHeight = isGif ? dims.height : (Number(info.height) || dims.height);
  if (!finalWidth || !finalHeight) throw new Error('Image dimensions are missing');

  const outFmt = FORMATS[format];
  return {
    buffer: outBuffer,
    mime: outFmt.mime,
    ext: outFmt.ext,
    format,
    width: finalWidth,
    height: finalHeight,
    size: outBuffer.length,
  };
}
