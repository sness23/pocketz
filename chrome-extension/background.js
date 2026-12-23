// Copy config.example.js to config.js and set your key there.
importScripts('config.js');

chrome.commands.onCommand.addListener(async (command) => {
  if (command === "send-url") {
    console.log('Keyboard shortcut triggered:', command);
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) {
        console.log('Sending URL:', tab.url);
        const directoryName = await downloadPageWithAssets(tab.id, tab.url, tab.title);
        await sendUrlToServer(tab.url, directoryName);
      }
    } catch (error) {
      console.error('Error sending URL:', error);
    }
  }
});

async function sendUrlToServer(url, directoryName) {
  try {
    const response = await fetch('http://localhost:6767/save-url', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': POCKETZ_API_KEY
      },
      body: JSON.stringify({ url, directoryName })
    });
    
    if (response.ok) {
      console.log('URL and directory sent successfully:', url, directoryName);
    } else {
      console.error('Failed to send URL:', response.status);
    }
  } catch (error) {
    console.error('Network error:', error);
  }
}

async function waitForDownloadsToComplete(downloadIds) {
  const maxWaitTime = 60000; // 60 seconds maximum wait
  const checkInterval = 1000; // Check every second
  const startTime = Date.now();
  
  console.log(`Monitoring ${downloadIds.length} downloads...`);
  
  while (Date.now() - startTime < maxWaitTime) {
    try {
      const downloads = await chrome.downloads.search({ id: downloadIds });
      const incompleteDownloads = downloads.filter(d => 
        d.state === 'in_progress' || d.state === 'interrupted'
      );
      
      if (incompleteDownloads.length === 0) {
        console.log('All downloads completed successfully');
        return;
      }
      
      console.log(`Still waiting for ${incompleteDownloads.length} downloads...`);
      
      // Check for failed downloads
      const failedDownloads = downloads.filter(d => d.state === 'interrupted');
      if (failedDownloads.length > 0) {
        console.warn('Some downloads failed:', failedDownloads);
      }
      
      await new Promise(resolve => setTimeout(resolve, checkInterval));
    } catch (error) {
      console.error('Error checking download status:', error);
      await new Promise(resolve => setTimeout(resolve, checkInterval));
    }
  }
  
  console.warn('Download wait timeout reached, proceeding anyway');
}

async function waitForAllDownloadsInDirectory(subdirectory, explicitDownloadIds) {
  const maxWaitTime = 120000; // 2 minutes maximum wait for larger PDFs
  const checkInterval = 2000; // Check every 2 seconds
  const startTime = Date.now();
  
  console.log(`Monitoring downloads for directory: ${subdirectory}`);
  
  while (Date.now() - startTime < maxWaitTime) {
    try {
      // Get all recent downloads
      const allDownloads = await chrome.downloads.search({
        orderBy: ['-startTime'],
        limit: 50
      });
      
      // Filter for downloads that belong to our directory or were explicitly started by us
      const relevantDownloads = allDownloads.filter(download => {
        return explicitDownloadIds.includes(download.id) ||
               (download.filename && download.filename.includes(subdirectory));
      });
      
      const incompleteDownloads = relevantDownloads.filter(d => 
        d.state === 'in_progress' || d.state === 'interrupted'
      );
      
      if (incompleteDownloads.length === 0 && relevantDownloads.length > 0) {
        console.log(`All downloads completed for ${subdirectory} (${relevantDownloads.length} files)`);
        return;
      }
      
      if (incompleteDownloads.length > 0) {
        console.log(`Still waiting for ${incompleteDownloads.length} downloads in ${subdirectory}...`);
        
        // Log details about what we're waiting for
        incompleteDownloads.forEach(d => {
          console.log(`  - ${d.filename || d.url}: ${d.state} (${d.bytesReceived}/${d.totalBytes || '?'} bytes)`);
        });
      }
      
      // Check for failed downloads
      const failedDownloads = relevantDownloads.filter(d => d.state === 'interrupted');
      if (failedDownloads.length > 0) {
        console.warn('Some downloads failed:', failedDownloads.map(d => d.filename || d.url));
      }
      
      await new Promise(resolve => setTimeout(resolve, checkInterval));
    } catch (error) {
      console.error('Error checking download status:', error);
      await new Promise(resolve => setTimeout(resolve, checkInterval));
    }
  }
  
  console.warn('Download wait timeout reached, proceeding anyway');
}

async function downloadPageWithAssets(tabId, url, title) {
  try {
    const subdirectory = generateDirectoryName(url, title);

    // Check if Playwright is connected
    const usePlaywright = await checkPlaywrightStatus();
    console.log(`Download mode: ${usePlaywright ? 'Playwright' : 'Chrome Downloads API'}`);

    console.log('Extracting page text first (before any navigation)...');
    
    // Extract page text content FIRST, before clicking any PDF links
    let pageText = null;
    try {
      const textResult = await chrome.scripting.executeScript({
        target: { tabId: tabId },
        function: extractPageText
      });
      pageText = textResult[0].result;
      console.log('Successfully extracted page text');
    } catch (error) {
      console.warn('Failed to extract page text:', error);
    }
    
    console.log('Now extracting assets from page...');
    
    // Extract assets from the page (this may click PDFs and change the page)
    let assets = [];
    let pdfClicked = false;
    
    try {
      const result = await chrome.scripting.executeScript({
        target: { tabId: tabId },
        function: extractPageAssets
      });
      
      assets = result[0].result || [];
      console.log('Found assets:', assets);
      
      // Wait a bit if PDFs were clicked to allow downloads to start
      pdfClicked = assets.some(asset => asset.clicked);
      if (pdfClicked) {
        console.log('PDF download links clicked, waiting 5 seconds for downloads to appear...');
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    } catch (error) {
      console.warn('Failed to extract assets (frame may have been removed):', error);
      // Continue without assets if frame was removed
    }
    
    // Send page text to server to save as index.md
    if (pageText) {
      await sendPageTextToServer(pageText, subdirectory);
    }
    
    // Prepare for downloads
    const sanitizedTitle = title ? title.replace(/[^a-z0-9]/gi, '_').substring(0, 30) : 'page';
    const downloadIds = [];

    // Track main HTML download
    const htmlFilename = `${sanitizedTitle}.html`;
    const htmlDownloadId = await downloadFile(url, htmlFilename, subdirectory, usePlaywright);
    if (htmlDownloadId) {
      downloadIds.push(htmlDownloadId);
      console.log('HTML download started with ID:', htmlDownloadId);

      // For Chrome Downloads API, verify the download actually started
      if (!usePlaywright) {
        await new Promise(resolve => setTimeout(resolve, 500));
        const [downloadState] = await chrome.downloads.search({ id: htmlDownloadId });
        if (downloadState && downloadState.state === 'interrupted') {
          console.warn('HTML download was interrupted:', downloadState.error);
        }
      }
    } else {
      console.error('Failed to start HTML download - no download ID returned');
    }

    for (const asset of assets) {
      if (asset.url && asset.url.startsWith('http')) {
        try {
          const assetName = asset.url.split('/').pop() || 'asset';
          const assetFilename = `assets/${assetName}`;

          const downloadId = await downloadFile(asset.url, assetFilename, subdirectory, usePlaywright);
          if (downloadId) {
            downloadIds.push(downloadId);
            console.log('Started download:', assetFilename);
          }
        } catch (error) {
          console.warn('Failed to start download:', asset.url, error);
        }
      }
    }

    // Wait for downloads to complete
    console.log('Waiting for all downloads to complete...');
    console.log(`Started ${downloadIds.length} explicit downloads`);

    if (downloadIds.length === 0) {
      console.warn('No downloads were started - directory may not exist');
    }

    if (usePlaywright) {
      // For Playwright mode, wait a fixed time for the handler to process downloads
      console.log('Playwright mode: waiting 10 seconds for downloads to be processed...');
      await new Promise(resolve => setTimeout(resolve, 10000));
      console.log('Playwright download wait complete');
    } else {
      // For Chrome Downloads API, poll for completion
      await waitForAllDownloadsInDirectory(subdirectory, downloadIds);

      // Verify at least some downloads completed successfully
      const completedDownloads = await chrome.downloads.search({
        orderBy: ['-startTime'],
        limit: 50
      });
      const successfulDownloads = completedDownloads.filter(d =>
        d.state === 'complete' &&
        d.filename &&
        d.filename.includes(subdirectory)
      );

      if (successfulDownloads.length === 0) {
        console.error(`WARNING: No downloads completed for ${subdirectory}. The directory may not exist.`);
      } else {
        console.log(`${successfulDownloads.length} downloads completed successfully for ${subdirectory}`);
      }
    }

    return subdirectory;
  } catch (error) {
    console.error('Error downloading page with assets:', error);
    return null;
  }
}

function extractPageAssets() {
  const assets = [];
  
  // Extract images
  document.querySelectorAll('img[src]').forEach(img => {
    if (img.src && img.src.startsWith('http')) {
      assets.push({ type: 'image', url: img.src });
    }
  });
  
  // Extract CSS files
  document.querySelectorAll('link[rel="stylesheet"][href]').forEach(link => {
    if (link.href && link.href.startsWith('http')) {
      assets.push({ type: 'css', url: link.href });
    }
  });
  
  // Extract JS files
  document.querySelectorAll('script[src]').forEach(script => {
    if (script.src && script.src.startsWith('http')) {
      assets.push({ type: 'js', url: script.src });
    }
  });
  
  // Look for PDF download links and click them
  const pdfLinks = document.querySelectorAll([
    'a[href*=".pdf"]',
    'a[data-test="download-pdf"]',
    'a[data-track-type*="pdf"]',
    '.c-pdf-download__link',
    'a[download][href*=".pdf"]'
  ].join(','));
  
  pdfLinks.forEach(link => {
    if (link.href && (link.href.includes('.pdf') || link.dataset.articlePdf)) {
      console.log('Found PDF download link, clicking:', link.href);
      // Click the link to trigger download
      link.click();
      
      // Also add to assets list for tracking
      const fullUrl = link.href.startsWith('http') ? link.href : new URL(link.href, window.location.origin).href;
      assets.push({ type: 'pdf', url: fullUrl, clicked: true });
    }
  });
  
  return assets;
}

function extractPageText() {
  // Get the page title
  const title = document.title;
  
  // Get the main content - try common content selectors
  const contentSelectors = [
    'main',
    'article', 
    '.content',
    '.article-content',
    '.post-content',
    '#content',
    'body'
  ];
  
  let content = '';
  for (const selector of contentSelectors) {
    const element = document.querySelector(selector);
    if (element) {
      content = element.innerText;
      break;
    }
  }
  
  // If no specific content found, get all text from body
  if (!content) {
    content = document.body.innerText;
  }
  
  // Clean up the text
  content = content
    .replace(/\n\s*\n\s*\n/g, '\n\n')  // Remove excessive line breaks
    .trim();
  
  // Truncate if too long (keep first 100KB of text)
  if (content.length > 100000) {
    content = content.substring(0, 100000) + '\n\n[Content truncated - original was too large]';
  }
  
  return {
    title: title,
    content: content,
    url: window.location.href
  };
}

async function sendPageTextToServer(pageData, directoryName) {
  try {
    const response = await fetch('http://localhost:6767/save-text', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': POCKETZ_API_KEY
      },
      body: JSON.stringify({ 
        title: pageData.title,
        content: pageData.content,
        url: pageData.url,
        directoryName: directoryName
      })
    });
    
    if (response.ok) {
      console.log('Page text sent successfully');
    } else {
      console.error('Failed to send page text:', response.status);
    }
  } catch (error) {
    console.error('Network error sending page text:', error);
  }
}

function generateDirectoryName(url, title) {
  // Generate timestamp in YYYY-MM-DD_HHMMSS format
  const now = new Date();
  const dateStr = now.toISOString().split('T')[0]; // YYYY-MM-DD
  const timeStr = now.toTimeString().split(' ')[0].replace(/:/g, ''); // HHMMSS
  const timestamp = `${dateStr}_${timeStr}`;
  
  // Extract domain and article ID
  const { domain, articleId } = extractDomainAndArticle(url, title);
  
  // Format: YYYY-MM-DD_HHMMSS_domain_articleid
  return `${timestamp}_${domain}_${articleId}`;
}

// Playwright status cache
let playwrightStatusCache = { connected: false, checkedAt: 0 };
const PLAYWRIGHT_STATUS_CACHE_TTL = 5000; // 5 seconds

async function checkPlaywrightStatus() {
  const now = Date.now();
  if (now - playwrightStatusCache.checkedAt < PLAYWRIGHT_STATUS_CACHE_TTL) {
    return playwrightStatusCache.connected;
  }

  try {
    const response = await fetch('http://localhost:6767/playwright-status', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' }
    });

    if (response.ok) {
      const data = await response.json();
      playwrightStatusCache = { connected: data.connected, checkedAt: now };
      return data.connected;
    }
  } catch (error) {
    console.log('Failed to check Playwright status:', error.message);
  }

  playwrightStatusCache = { connected: false, checkedAt: now };
  return false;
}

async function queueDownloadForPlaywright(url, filename, directoryName) {
  try {
    const response = await fetch('http://localhost:6767/queue-download', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': POCKETZ_API_KEY
      },
      body: JSON.stringify({ url, filename, directoryName })
    });

    if (response.ok) {
      const data = await response.json();
      console.log(`Queued download for Playwright: ${filename} (ID: ${data.downloadId})`);
      return data.downloadId;
    } else {
      console.error('Failed to queue download:', response.status);
      return null;
    }
  } catch (error) {
    console.error('Error queuing download for Playwright:', error);
    return null;
  }
}

async function downloadFile(url, filename, directoryName, usePlaywright) {
  if (usePlaywright) {
    return await queueDownloadForPlaywright(url, filename, directoryName);
  } else {
    // Use Chrome Downloads API
    try {
      const downloadId = await chrome.downloads.download({
        url: url,
        filename: `${directoryName}/${filename}`,
        saveAs: false
      });
      console.log(`Chrome download started: ${filename} (ID: ${downloadId})`);
      return downloadId;
    } catch (error) {
      console.error(`Failed to start Chrome download for ${filename}:`, error);
      return null;
    }
  }
}

function extractDomainAndArticle(url, title) {
  try {
    const urlObj = new URL(url);
    const hostname = urlObj.hostname.toLowerCase();
    
    // Domain mapping for common sites
    const domainMap = {
      'nature.com': 'nature',
      'www.nature.com': 'nature',
      'arxiv.org': 'arxiv',
      'www.arxiv.org': 'arxiv',
      'pubmed.ncbi.nlm.nih.gov': 'pubmed',
      'github.com': 'github',
      'www.github.com': 'github',
      'youtube.com': 'youtube',
      'www.youtube.com': 'youtube',
      'youtu.be': 'youtube',
      'news.mit.edu': 'mitnews',
      'www.pnas.org': 'pnas',
      'pnas.org': 'pnas',
      'biorxiv.org': 'biorxiv',
      'www.biorxiv.org': 'biorxiv',
      'medrxiv.org': 'medrxiv',
      'www.medrxiv.org': 'medrxiv',
      'static-content.springer.com': 'staticcontentspringercom',
      'journals.plos.org': 'plos',
      'www.plos.org': 'plos',
      'plos.org': 'plos'
    };
    
    const domain = domainMap[hostname] || hostname.replace(/^www\./, '').replace(/[^a-z0-9]/g, '');
    
    // Article ID extraction patterns
    const extractors = {
      nature: () => {
        const match = url.match(/articles\/([^/?#]+)/);
        return match ? match[1] : null;
      },
      arxiv: () => {
        const match = url.match(/abs\/(\d+\.\d+v?\d*)/);
        return match ? match[1] : null;
      },
      pubmed: () => {
        const match = url.match(/articles\/PMC(\d+)/) || url.match(/\/(\d+)\/?$/);
        return match ? match[1] : null;
      },
      github: () => {
        const match = url.match(/github\.com\/([^/]+)\/([^/?#]+)/);
        return match ? `${match[1]}_${match[2]}` : null;
      },
      youtube: () => {
        const match = url.match(/watch\?v=([^&]+)/) || url.match(/youtu\.be\/([^/?]+)/);
        return match ? match[1] : null;
      },
      mitnews: () => {
        const match = url.match(/\/([^/?#]+)$/);
        return match ? match[1] : null;
      },
      pnas: () => {
        const match = url.match(/doi\/[^/]+\/pnas\.([^/?#]+)/);
        return match ? match[1] : null;
      },
      biorxiv: () => {
        const match = url.match(/content\/[^/]+\/([^/?#]+)/);
        return match ? match[1] : null;
      },
      medrxiv: () => {
        const match = url.match(/content\/[^/]+\/([^/?#]+)/);
        return match ? match[1] : null;
      },
      staticcontentspringercom: () => {
        // Extract filename from path for Springer static content
        const pathParts = urlObj.pathname.split('/');
        const filename = pathParts[pathParts.length - 1];
        return filename || null;
      },
      plos: () => {
        // PLOS URLs like: journals.plos.org/plospathogens/article?id=10.1371/journal.ppat.1012560
        const articleId = urlObj.searchParams.get('id');
        if (articleId) {
          // Extract just the last part of the DOI: journal.ppat.1012560
          const doiParts = articleId.split('/');
          return doiParts[doiParts.length - 1];
        }
        return null;
      }
    };
    
    // Try domain-specific extractor
    let articleId = null;
    const extractor = extractors[domain];
    if (extractor) {
      articleId = extractor();
    }
    
    // Fallback strategies
    if (!articleId) {
      // Try to get last path segment
      const pathParts = urlObj.pathname.split('/').filter(Boolean);
      if (pathParts.length > 0) {
        articleId = pathParts[pathParts.length - 1];
      }
    }
    
    if (!articleId && title) {
      // Use sanitized title as fallback
      articleId = title.toLowerCase()
        .replace(/[^a-z0-9\s]/g, '')
        .replace(/\s+/g, '_')
        .substring(0, 30);
    }
    
    if (!articleId) {
      // Final fallback: use 'page'
      articleId = 'page';
    }
    
    // Clean article ID
    articleId = articleId.replace(/[^a-zA-Z0-9._-]/g, '_');
    
    return { domain, articleId };
  } catch (error) {
    console.error('Error extracting domain and article:', error);
    // Fallback to timestamp-based naming
    const timestamp = Date.now();
    return { domain: 'unknown', articleId: `page_${timestamp}` };
  }
}