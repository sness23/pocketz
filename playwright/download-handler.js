const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs').promises;

// Configuration
const SERVER_URL = process.env.POCKETZ_SERVER_URL || 'http://localhost:6767';
const CDP_URL = process.env.POCKETZ_CDP_URL || 'http://localhost:9222';
const DOWNLOADS_DIR = process.env.POCKETZ_DOWNLOADS_DIR || '/home/sness/down';
const POLL_INTERVAL = 1000; // 1 second
const HEARTBEAT_INTERVAL = 10000; // 10 seconds

let browser = null;
let context = null;
let isShuttingDown = false;

async function connectToBrowser() {
  console.log(`Connecting to Chrome via CDP at ${CDP_URL}...`);
  try {
    browser = await chromium.connectOverCDP(CDP_URL);
    const contexts = browser.contexts();
    context = contexts[0] || await browser.newContext();
    console.log('Connected to Chrome successfully');
    return true;
  } catch (error) {
    console.error('Failed to connect to Chrome:', error.message);
    console.log('Make sure Chrome is running with: chrome --remote-debugging-port=9222');
    return false;
  }
}

async function registerWithServer() {
  try {
    const response = await fetch(`${SERVER_URL}/playwright-connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    if (response.ok) {
      console.log('Registered with server');
      return true;
    }
  } catch (error) {
    console.error('Failed to register with server:', error.message);
  }
  return false;
}

async function unregisterFromServer() {
  try {
    await fetch(`${SERVER_URL}/playwright-disconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    console.log('Unregistered from server');
  } catch (error) {
    console.error('Failed to unregister from server:', error.message);
  }
}

async function sendHeartbeat() {
  try {
    const response = await fetch(`${SERVER_URL}/playwright-heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) {
      console.warn('Heartbeat failed, re-registering...');
      await registerWithServer();
    }
  } catch (error) {
    console.error('Heartbeat error:', error.message);
  }
}

async function fetchPendingDownloads() {
  try {
    const response = await fetch(`${SERVER_URL}/pending-downloads`);
    if (response.ok) {
      const data = await response.json();
      return data.downloads || [];
    }
  } catch (error) {
    // Silently fail - server might be temporarily unavailable
  }
  return [];
}

async function markDownloadComplete(downloadId) {
  try {
    await fetch(`${SERVER_URL}/pending-downloads/${downloadId}`, {
      method: 'DELETE'
    });
  } catch (error) {
    console.error(`Failed to mark download ${downloadId} complete:`, error.message);
  }
}

async function processDownload(download) {
  const { id, url, filename, directoryName } = download;
  console.log(`Processing download ${id}: ${url}`);

  try {
    // Ensure target directory exists
    const targetDir = path.join(DOWNLOADS_DIR, directoryName);
    await fs.mkdir(targetDir, { recursive: true });

    // Handle subdirectories in filename (e.g., "assets/image.png")
    const fullPath = path.join(targetDir, filename);
    const fileDir = path.dirname(fullPath);
    if (fileDir !== targetDir) {
      await fs.mkdir(fileDir, { recursive: true });
    }

    // Create a new page to trigger the download
    const page = await context.newPage();

    try {
      // Set up download handling
      const downloadPromise = page.waitForEvent('download', { timeout: 60000 });

      // Navigate to the URL to trigger download
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {
        // Some URLs might not be navigable pages - that's okay
      });

      // Wait for the download to start
      const downloadEvent = await downloadPromise.catch(() => null);

      if (downloadEvent) {
        // Save the download to the target path
        await downloadEvent.saveAs(fullPath);
        console.log(`Downloaded: ${fullPath}`);
      } else {
        // Fallback: use fetch to download directly
        console.log(`No download event, using fetch for: ${url}`);
        const response = await fetch(url);
        if (response.ok) {
          const buffer = await response.arrayBuffer();
          await fs.writeFile(fullPath, Buffer.from(buffer));
          console.log(`Fetched and saved: ${fullPath}`);
        } else {
          throw new Error(`Fetch failed with status ${response.status}`);
        }
      }

      await markDownloadComplete(id);
    } finally {
      await page.close();
    }
  } catch (error) {
    console.error(`Failed to process download ${id}:`, error.message);
    // Still mark as complete to avoid infinite retry loops
    await markDownloadComplete(id);
  }
}

async function pollLoop() {
  while (!isShuttingDown) {
    const downloads = await fetchPendingDownloads();

    for (const download of downloads) {
      if (isShuttingDown) break;
      await processDownload(download);
    }

    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL));
  }
}

async function shutdown() {
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.log('\nShutting down...');
  await unregisterFromServer();

  if (browser) {
    // Don't close the browser - we're just connected to it
    browser = null;
  }

  process.exit(0);
}

async function main() {
  console.log('Pocketz Playwright Download Handler');
  console.log('===================================');
  console.log(`Server URL: ${SERVER_URL}`);
  console.log(`CDP URL: ${CDP_URL}`);
  console.log(`Downloads Dir: ${DOWNLOADS_DIR}`);
  console.log('');

  // Connect to Chrome
  const connected = await connectToBrowser();
  if (!connected) {
    process.exit(1);
  }

  // Register with server
  const registered = await registerWithServer();
  if (!registered) {
    console.error('Could not register with server - is it running?');
    process.exit(1);
  }

  // Set up graceful shutdown
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Start heartbeat
  setInterval(sendHeartbeat, HEARTBEAT_INTERVAL);

  // Start polling for downloads
  console.log('Polling for downloads...');
  await pollLoop();
}

main().catch(error => {
  console.error('Fatal error:', error);
  process.exit(1);
});
