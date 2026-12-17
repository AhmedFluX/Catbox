
'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { IncomingForm } = require('formidable');

const MAX_FILE_SIZE = 4 * 1024 * 1024;
const MAX_REQUEST_SIZE = 4.4 * 1024 * 1024;

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/tiff',
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-msvideo'
]);

const EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-msvideo': 'avi'
};

function detectMimeType(buffer) {
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) return 'image/jpeg';

  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    )
  ) return 'image/png';

  if (
    buffer.length >= 6 &&
    ['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6))
  ) return 'image/gif';

  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) return 'image/webp';

  if (
    buffer.length >= 2 &&
    buffer.toString('ascii', 0, 2) === 'BM'
  ) return 'image/bmp';

  if (
    buffer.length >= 4 &&
    ['49492a00', '4d4d002a'].includes(buffer.toString('hex', 0, 4))
  ) return 'image/tiff';

  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 4, 8) === 'ftyp'
  ) {
    const brand = buffer.toString('ascii', 8, 12);

    if (['avif', 'avis'].includes(brand)) return 'image/avif';
    if (brand === 'qt  ') return 'video/quicktime';

    return 'video/mp4';
  }

  if (
    buffer.length >= 4 &&
    buffer.subarray(0, 4).equals(
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3])
    )
  ) return 'video/webm';

  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'AVI '
  ) return 'video/x-msvideo';

  return null;
}

function sendJson(res, statusCode, payload) {
  return res.status(statusCode).json(payload);
}

function safeBaseName(filename) {
  const parsed = path.parse(
    path.basename(filename || 'upload')
  );

  const cleaned = parsed.name
    .normalize('NFKC')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70);

  return cleaned || 'upload';
}

async function parseUpload(req) {
  const form = new IncomingForm({
    uploadDir: os.tmpdir(),
    keepExtensions: false,
    maxFiles: 1,
    maxFileSize: MAX_FILE_SIZE,
    maxTotalFileSize: MAX_FILE_SIZE,
    maxFields: 5,
    maxFieldsSize: 16 * 1024,
    allowEmptyFiles: false,
    minFileSize: 1,
    filename: () => `${randomUUID()}.upload`
  });

  const [, files] = await form.parse(req);

  const uploaded = files.file;
  const file = Array.isArray(uploaded)
    ? uploaded[0]
    : uploaded;

  if (!file) {
    const error = new Error(
      'No file provided. Use the file field.'
    );
    error.statusCode = 400;
    throw error;
  }

  if (Array.isArray(uploaded) && uploaded.length !== 1) {
    const error = new Error('Upload exactly one file.');
    error.statusCode = 400;
    throw error;
  }

  return file;
}

module.exports = async function uploadHandler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');

    return sendJson(res, 405, {
      success: false,
      error: 'Method not allowed. Use POST.'
    });
  }

  const contentType = req.headers['content-type'] || '';

  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    return sendJson(res, 415, {
      success: false,
      error: 'Content-Type must be multipart/form-data.'
    });
  }

  const contentLength = Number(
    req.headers['content-length'] || 0
  );

  if (contentLength > MAX_REQUEST_SIZE) {
    return sendJson(res, 413, {
      success: false,
      error: 'Maximum file size is 4 MB.'
    });
  }

  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    console.error('BLOB_READ_WRITE_TOKEN is missing.');

    return sendJson(res, 500, {
      success: false,
      error: 'Upload storage is not configured.'
    });
  }

  let tempFilePath;

  try {
    const file = await parseUpload(req);

    tempFilePath = file.filepath;

    if (file.size > MAX_FILE_SIZE) {
      return sendJson(res, 413, {
        success: false,
        error: 'Maximum file size is 4 MB.'
      });
    }

    const buffer = await fs.readFile(tempFilePath);

    const detectedMimeType = detectMimeType(buffer);

    if (
      !detectedMimeType ||
      !ALLOWED_MIME_TYPES.has(detectedMimeType)
    ) {
      return sendJson(res, 415, {
        success: false,
        error: 'Unsupported or invalid image/video file.'
      });
    }

    const extension = EXTENSIONS[detectedMimeType];

    const pathname =
      `uploads/${randomUUID()}-${safeBaseName(file.originalFilename)}.${extension}`;

    const { put } = await import('@vercel/blob');

    const blob = await put(pathname, buffer, {
      access: 'public',
      addRandomSuffix: false,
      contentType: detectedMimeType,
      token: process.env.BLOB_READ_WRITE_TOKEN
    });

    return sendJson(res, 200, {
      success: true,
      url: blob.url,
      pathname: blob.pathname,
      contentType: detectedMimeType,
      size: buffer.length
    });

  } catch (error) {
    const statusCode =
      error.statusCode ||
      error.httpCode ||
      (error.code === 'LIMIT_FILE_SIZE' ? 413 : 500);

    if (statusCode === 413) {
      return sendJson(res, 413, {
        success: false,
        error: 'Maximum file size is 4 MB.'
      });
    }

    if (statusCode >= 400 && statusCode < 500) {
      return sendJson(res, statusCode, {
        success: false,
        error: error.message || 'Invalid upload request.'
      });
    }

    console.error('Catbox upload failed:', error);

    return sendJson(res, 500, {
      success: false,
      error: 'Upload failed. Please try again.'
    });

  } finally {
    if (tempFilePath) {
      await fs.unlink(tempFilePath).catch(() => {});
    }
  }
};

module.exports.config = {
  api: {
    bodyParser: false
  }
};
