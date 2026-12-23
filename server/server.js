const express = require('express');
const cors = require('cors');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { exec } = require('child_process');
const { promisify } = require('util');

const execAsync = promisify(exec);

const app = express();

// Configuration from environment variables with fallback defaults
const PORT = process.env.POCKETZ_PORT || 6767;
const API_KEY = process.env.POCKETZ_API_KEY;
if (!API_KEY) {
  console.error('Set POCKETZ_API_KEY before starting the server. See pocketz.env.example.');
  process.exit(1);
}
const DOWNLOADS_DIR = process.env.POCKETZ_DOWNLOADS_DIR || path.join(os.homedir(), 'Downloads');
const VAULT_DIR = process.env.POCKETZ_VAULT_DIR || path.join(os.homedir(), 'pocketz');
const PAPERS_DIR = process.env.POCKETZ_PAPERS_DIR || path.join(VAULT_DIR, 'papers');
const INDEX_FILE = process.env.POCKETZ_INDEX_FILE || path.join(VAULT_DIR, 'index.md');

// Log configuration on startup
console.log('Pocketz Server Configuration:');
console.log(`  Port: ${PORT}`);
console.log(`  Downloads Dir: ${DOWNLOADS_DIR}`);
console.log(`  Vault Dir: ${VAULT_DIR}`);
console.log(`  Papers Dir: ${PAPERS_DIR}`);
console.log(`  Index File: ${INDEX_FILE}`);

// Playwright integration state
let playwrightConnected = false;
let playwrightLastHeartbeat = null;
const pendingDownloads = new Map();
let downloadIdCounter = 0;
const HEARTBEAT_TIMEOUT = 30000; // 30 seconds

// Check heartbeat timeout periodically
setInterval(() => {
  if (playwrightConnected && playwrightLastHeartbeat) {
    const elapsed = Date.now() - playwrightLastHeartbeat;
    if (elapsed > HEARTBEAT_TIMEOUT) {
      console.log('Playwright heartbeat timeout - marking as disconnected');
      playwrightConnected = false;
      playwrightLastHeartbeat = null;
    }
  }
}, 5000);

app.use(cors());
app.use(express.json({ limit: '50mb' }));

app.post('/save-url', async (req, res) => {
  try {
    const { url, directoryName } = req.body;
    const apiKey = req.headers['x-api-key'];
    
    if (!apiKey || apiKey !== API_KEY) {
      return res.status(401).json({ error: 'Invalid or missing API key' });
    }
    
    if (!url) {
      return res.status(400).json({ error: 'URL is required' });
    }

    const timestamp = new Date().toISOString();
    const markdownEntry = directoryName 
      ? `- [${timestamp}] ${url} (saved to: ${directoryName})\n`
      : `- [${timestamp}] ${url}\n`;
    
    const filePath = path.join(__dirname, 'urls.md');
    
    try {
      await fs.access(filePath);
      await fs.appendFile(filePath, markdownEntry);
    } catch (error) {
      if (error.code === 'ENOENT') {
        const header = '# Saved URLs\n\n';
        await fs.writeFile(filePath, header + markdownEntry);
      } else {
        throw error;
      }
    }
    
    console.log(`URL saved: ${url}${directoryName ? ` (directory: ${directoryName})` : ''}`);
    
    // Move the downloaded directory if it exists
    if (directoryName) {
      try {
        const movedPDFs = await moveDownloadedFiles(directoryName);
        await updateObsidianIndex(url, directoryName, movedPDFs);
        console.log(`Files moved to vault: ${directoryName}`);
      } catch (moveError) {
        console.error('Error moving files:', moveError);
        // Don't fail the whole request if file move fails
      }
    }
    
    res.json({ success: true, message: 'URL saved successfully' });
  } catch (error) {
    console.error('Error saving URL:', error);
    res.status(500).json({ error: 'Failed to save URL' });
  }
});

app.post('/save-text', async (req, res) => {
  try {
    const { title, content, url, directoryName } = req.body;
    const apiKey = req.headers['x-api-key'];

    if (!apiKey || apiKey !== API_KEY) {
      return res.status(401).json({ error: 'Invalid or missing API key' });
    }

    if (!content || !directoryName) {
      return res.status(400).json({ error: 'Content and directory name are required' });
    }

    // Save markdown file to vault root (not in subdirectory)
    const mdFile = path.join(VAULT_DIR, `${directoryName}.md`);

    // Ensure vault directory exists
    await fs.mkdir(VAULT_DIR, { recursive: true });

    // Create markdown content
    const markdownContent = `# ${title || 'Saved Page'}\n\n**URL:** ${url}\n\n**Saved:** ${new Date().toISOString()}\n\n---\n\n${content}`;

    // Write the markdown file to vault root
    await fs.writeFile(mdFile, markdownContent);

    console.log(`Page text saved to: ${mdFile}`);
    res.json({ success: true, message: 'Page text saved successfully' });
  } catch (error) {
    console.error('Error saving page text:', error);
    res.status(500).json({ error: 'Failed to save page text' });
  }
});

async function moveDownloadedFiles(directoryName) {
  const sourcePath = path.join(DOWNLOADS_DIR, directoryName);
  const rawDir = path.join(VAULT_DIR, 'raw');
  const targetPath = path.join(rawDir, directoryName);

  try {
    // Check if source directory exists
    await fs.access(sourcePath);

    // Ensure vault, raw, and papers directories exist
    await fs.mkdir(VAULT_DIR, { recursive: true });
    await fs.mkdir(rawDir, { recursive: true });
    await fs.mkdir(PAPERS_DIR, { recursive: true });

    // First, find and move any PDF files to papers directory
    const movedPDFs = await movePDFsToPapersFolder(sourcePath, directoryName);

    // Move the raw downloads to raw/ subdirectory
    await execAsync(`mv "${sourcePath}" "${targetPath}"`);

    console.log(`Moved ${sourcePath} -> ${targetPath}`);
    return movedPDFs;
  } catch (error) {
    console.error(`Failed to move ${sourcePath}:`, error.message);
    throw error;
  }
}

async function movePDFsToPapersFolder(sourcePath, directoryName) {
  const movedPDFs = [];
  
  try {
    // Find all PDF files in the source directory and subdirectories
    const { stdout } = await execAsync(`find "${sourcePath}" -name "*.pdf" -type f`);
    
    if (stdout.trim()) {
      const pdfFiles = stdout.trim().split('\n');
      
      for (const pdfFile of pdfFiles) {
        const fileName = path.basename(pdfFile);
        const targetFileName = `${directoryName}_${fileName}`;
        const targetPdfPath = path.join(PAPERS_DIR, targetFileName);
        
        // Move PDF to papers folder with directory prefix to avoid conflicts
        await execAsync(`mv "${pdfFile}" "${targetPdfPath}"`);
        console.log(`Moved PDF: ${fileName} -> papers/${targetFileName}`);
        
        movedPDFs.push(targetFileName);
      }
    }
  } catch (error) {
    // If no PDFs found or other error, just log it but don't fail
    console.log('No PDFs found or error moving PDFs:', error.message);
  }
  
  return movedPDFs;
}

async function updateObsidianIndex(url, directoryName, movedPDFs) {
  try {
    const timestamp = new Date().toISOString();
    const date = timestamp.split('T')[0];

    // Extract title from URL for better readability
    const urlParts = url.split('/');
    const articleId = urlParts[urlParts.length - 1] || 'unknown';

    let indexEntry = `\n## ${date} - ${articleId}\n\n`;
    indexEntry += `**URL:** ${url}\n\n`;
    indexEntry += `**Content:** [[${directoryName}]]\n\n`;
    indexEntry += `---\n`;

    // Append to index file, create if it doesn't exist
    try {
      await fs.access(INDEX_FILE);
    } catch (error) {
      if (error.code === 'ENOENT') {
        const header = '# Pocketz Archive Index\n\nThis file contains links to all saved articles and papers.\n\n';
        await fs.writeFile(INDEX_FILE, header);
      }
    }

    await fs.appendFile(INDEX_FILE, indexEntry);
    console.log(`Updated Obsidian index with entry for ${articleId}`);
  } catch (error) {
    console.error('Error updating Obsidian index:', error);
  }
}

// Playwright integration endpoints
app.get('/playwright-status', (req, res) => {
  res.json({ connected: playwrightConnected });
});

app.post('/playwright-connect', (req, res) => {
  playwrightConnected = true;
  playwrightLastHeartbeat = Date.now();
  console.log('Playwright handler connected');
  res.json({ success: true, message: 'Connected' });
});

app.post('/playwright-disconnect', (req, res) => {
  playwrightConnected = false;
  playwrightLastHeartbeat = null;
  console.log('Playwright handler disconnected');
  res.json({ success: true, message: 'Disconnected' });
});

app.post('/playwright-heartbeat', (req, res) => {
  if (playwrightConnected) {
    playwrightLastHeartbeat = Date.now();
    res.json({ success: true });
  } else {
    res.status(400).json({ error: 'Not connected' });
  }
});

app.post('/queue-download', (req, res) => {
  try {
    const { url, filename, directoryName } = req.body;
    const apiKey = req.headers['x-api-key'];

    if (!apiKey || apiKey !== API_KEY) {
      return res.status(401).json({ error: 'Invalid or missing API key' });
    }

    if (!url || !directoryName) {
      return res.status(400).json({ error: 'URL and directoryName are required' });
    }

    const downloadId = ++downloadIdCounter;
    pendingDownloads.set(downloadId, {
      id: downloadId,
      url,
      filename: filename || url.split('/').pop() || 'download',
      directoryName,
      status: 'pending',
      createdAt: Date.now()
    });

    console.log(`Queued download ${downloadId}: ${url} -> ${directoryName}/${filename}`);
    res.json({ success: true, downloadId });
  } catch (error) {
    console.error('Error queuing download:', error);
    res.status(500).json({ error: 'Failed to queue download' });
  }
});

app.get('/pending-downloads', (req, res) => {
  const pending = Array.from(pendingDownloads.values())
    .filter(d => d.status === 'pending');
  res.json({ downloads: pending });
});

app.delete('/pending-downloads/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const download = pendingDownloads.get(id);

  if (!download) {
    return res.status(404).json({ error: 'Download not found' });
  }

  pendingDownloads.delete(id);
  console.log(`Download ${id} marked complete and removed`);
  res.json({ success: true });
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});