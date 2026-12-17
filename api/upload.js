const { put } = require('@vercel/blob');

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Only POST allowed' });
  }

  try {
    // Vercel auto-parses multipart/form-data
    const formData = await new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        const buffer = Buffer.concat(chunks);
        // Simple parse for form-data (for small files; use formidable for prod if needed)
        // For now, assume single file—adjust if multi
        const boundary = req.headers['content-type'].split('boundary=')[1];
        // Basic extraction (improve with lib if issues)
        const fileMatch = buffer.toString().match(/Content-Disposition:.*name="file"; filename="([^"]+)".*?\r\n\r\n([\s\S]*?)\r\n--/);
        if (!fileMatch) throw new Error('No file in form');
        
        const filename = fileMatch[1];
        const fileBuffer = Buffer.from(fileMatch[2], 'binary');
        const file = {
          name: filename,
          buffer: fileBuffer,
          size: fileBuffer.length,
          type: req.headers['content-type']?.split(';')[0] || 'application/octet-stream'
        };
        resolve({ get: (key) => key === 'file' ? file : null });
      });
      req.on('error', reject);
    });

    const file = formData.get('file');

    if (!file) {
      return res.status(400).json({ error: 'No file provided' });
    }

    // Validation: Images/videos only, <10MB
    if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
      return res.status(400).json({ error: 'Only images/videos allowed' });
    }
    if (file.size > 10 * 1024 * 1024) {
      return res.status(400).json({ error: 'File too large (max 10MB)' });
    }

    // Upload to Vercel Blob
    const { blob } = await put(file.name, file.buffer, {
      access: 'public',
      token: process.env.BLOB_READ_WRITE_TOKEN,  // Matches your .env
      pathname: file.name  // Ensures filename in URL
    });

    // Return direct URL
    res.json({ url: blob.url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Upload failed' });
  }
};
