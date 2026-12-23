# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Pocketz is a URL and web page archival system with two components:

1. **Chrome Extension** (`chrome-extension/`): Captures web pages with assets using Shift+Alt+O
2. **Node.js Server** (`server/`): Receives URLs and organizes downloaded content into an Obsidian vault

The system downloads entire web pages (HTML, images, CSS, JS), extracts text content, finds and downloads PDFs, then organizes everything into timestamped directories with intelligent naming based on the source domain and article ID.

## Architecture

### Chrome Extension (Manifest V3)
- **Keyboard Shortcut**: Shift+Alt+O triggers page capture
- **Content Extraction**: Extracts page text, title, and finds all assets (images, CSS, JS, PDFs)
- **PDF Handling**: Automatically clicks PDF download links (e.g., Nature journal articles)
- **Download Management**: Uses Chrome Downloads API to save all assets to organized directories
- **Directory Naming**: Generates meaningful names like `2025-08-19_143027_nature_s41467-025-62755-1`
- **API Communication**: Sends URL, directory name, and page text to server

### Node.js Server (Express)
- **File Organization**: Moves downloads from `~/down` to Obsidian vault at `~/data/vaults/pocketz`
- **PDF Extraction**: Finds all PDFs and moves them to `papers/` subdirectory
- **Text Storage**: Creates markdown file with extracted page content
- **Index Generation**: Maintains `index.md` with links to all saved content
- **Simple Logging**: Logs to `server/urls.md` and console

### Configuration

The server uses environment variables (with fallback defaults):

```javascript
POCKETZ_PORT              // Default: 6767
POCKETZ_API_KEY           // Default: 'change-me'
POCKETZ_DOWNLOADS_DIR     // Default: '/home/sness/down'
POCKETZ_VAULT_DIR         // Default: '/home/sness/data/vaults/pocketz'
POCKETZ_PAPERS_DIR        // Default: '/home/sness/data/vaults/pocketz/papers'
POCKETZ_INDEX_FILE        // Default: '/home/sness/data/vaults/pocketz/index.md'
```

Configuration is stored in `/etc/pocketz/pocketz.env` when running as a service.

## Running Pocketz

### As a systemd Service (Recommended for Ubuntu)

Install and configure the service:

```bash
# Install the service (one-time setup)
sudo ./scripts/install-service.sh

# Start the service
sudo systemctl start pocketz

# Enable auto-start on boot
sudo systemctl enable pocketz

# Check status
sudo systemctl status pocketz

# View live logs
sudo journalctl -u pocketz -f

# Stop the service
sudo systemctl stop pocketz

# Restart the service
sudo systemctl restart pocketz
```

Service files:
- Configuration: `/etc/pocketz/pocketz.env`
- Service file: `/etc/systemd/system/pocketz.service`
- Logs: `sudo journalctl -u pocketz`

### Manual Development Mode

```bash
cd server
npm install           # Install dependencies (express, cors)
npm start            # Start production server (port 6767)
npm run dev          # Start with nodemon for auto-reload
```

### Chrome Extension
```bash
# Development workflow:
# 1. Open chrome://extensions/
# 2. Enable "Developer mode"
# 3. Click "Load unpacked"
# 4. Select the chrome-extension/ directory
# 5. After making changes, click reload icon on extension
```

No build process - files used directly by Chrome.

## Key Files

### Chrome Extension
- **manifest.json**: Defines permissions (activeTab, scripting, downloads), keyboard command, and service worker
- **background.js**: Main logic for page capture, asset extraction, download orchestration
  - `downloadPageWithAssets()`: Orchestrates entire capture process
  - `extractPageText()`: Extracts readable content from page
  - `extractPageAssets()`: Finds images, CSS, JS, and clicks PDF links
  - `generateDirectoryName()`: Creates timestamped directory names
  - `extractDomainAndArticle()`: Domain-specific article ID extraction
- **content.js**: Currently minimal, most work done in background service worker

### Server
- **server.js**: Express server with endpoints:
  - `/save-url`: Main endpoint - receives URL, moves files, updates index
  - `/save-text`: Saves extracted page text as markdown
  - `moveDownloadedFiles()`: Moves directory from downloads to vault
  - `movePDFsToPapersFolder()`: Extracts and organizes PDFs
  - `updateObsidianIndex()`: Maintains master index.md
- **package.json**: Dependencies (express, cors) and scripts (start, dev)

## Directory Naming Strategy

Format: `YYYY-MM-DD_HHMMSS_<domain>_<article_id>`

### Supported Domain Extractors

The system has intelligent article ID extraction for:
- **Nature**: `/articles/<id>` → `nature_s41467-025-62755-1`
- **arXiv**: `/abs/<id>` → `arxiv_2408.12345v1`
- **GitHub**: `/owner/repo` → `github_microsoft_typescript`
- **YouTube**: `/watch?v=<id>` → `youtube_dQw4w9WgXcQ`
- **PubMed**: `/PMC<id>` → `pubmed_PMC123456`
- **MIT News**: Article slug → `mitnews_<slug>`
- **PNAS**, **bioRxiv**, **medRxiv**: Extract DOI/preprint ID
- **Springer Static Content**: Extract filename from URL
- **PLOS**: `/article?id=<doi>` → `plos_journal.ppat.1012560`

### Fallback Chain
1. Domain-specific article ID pattern
2. Last URL path segment
3. Sanitized page title (first 30 chars)
4. Default: 'page'

Implementation: `extractDomainAndArticle()` in chrome-extension/background.js

## API

### POST /save-url
Moves downloaded directory to vault and updates index.

**Request:**
```json
{
  "url": "https://example.com/article",
  "directoryName": "2025-08-19_143027_nature_s41467-025-62755-1"
}
```
**Headers:** `X-API-Key: change-me`

**Process:**
1. Validates API key
2. Logs URL to server/urls.md
3. Moves directory from DOWNLOADS_DIR to VAULT_DIR/raw/
4. Finds all PDFs and moves to papers/ with prefixed names
5. Updates index.md with entry and wikilinks

### POST /save-text
Saves extracted page text as markdown file in vault root.

**Request:**
```json
{
  "title": "Page Title",
  "content": "Full page text...",
  "url": "https://example.com",
  "directoryName": "2025-08-19_143027_nature_s41467-025-62755-1"
}
```

**Process:**
1. Writes `<directoryName>.md` to vault root with title, URL, timestamp, and content
2. File is visible at top level in Obsidian for easy browsing

## How a Capture Works

1. **User presses Shift+Alt+O** on a web page
2. **Extension extracts page text** before any navigation (important for PDF links)
3. **Extension finds assets** - images, CSS, JS, and PDF download links
4. **Extension clicks PDF links** to trigger downloads
5. **Extension downloads main HTML** and all assets to `~/down/<directory_name>/`
6. **Extension waits** for all downloads to complete (up to 2 minutes)
7. **Extension sends URL + directory name** to server `/save-url`
8. **Extension sends page text** to server `/save-text`
9. **Server moves directory** from `~/down/` to `raw/` folder in vault
10. **Server extracts PDFs** and moves to `papers/` folder with prefixed names
11. **Server creates markdown file** in vault root with page text and metadata
12. **Server updates index.md** with wikilinks to the new content

## File Organization

After capture, files are organized as:

```
~/data/vaults/pocketz/
├── index.md                                           # Master index with all captures
├── 2025-08-19_143027_nature_s41467-025-62755-1.md    # Page text (in vault root)
├── papers/
│   └── 2025-08-19_143027_nature_s41467_article.pdf   # PDFs extracted here
└── raw/
    └── 2025-08-19_143027_nature_s41467-025-62755-1/  # Raw downloads
        ├── Viral_proteins_suppress.html              # Main HTML
        └── assets/
            ├── image1.jpg
            ├── styles.css
            └── script.js
```

This structure keeps markdown files at the vault root for easy browsing in Obsidian, while raw HTML/assets are tucked away in the `raw/` folder.

## Common Development Tasks

### Adding a New Domain Extractor

Edit `extractDomainAndArticle()` in chrome-extension/background.js:

1. Add domain to `domainMap` object
2. Add extraction function to `extractors` object
3. Test with URLs from that domain

### Changing Configuration Paths

When running as a service:
```bash
sudo nano /etc/pocketz/pocketz.env
sudo systemctl restart pocketz
```

When running manually, set environment variables:
```bash
export POCKETZ_DOWNLOADS_DIR=/custom/path
export POCKETZ_VAULT_DIR=/custom/vault
npm start
```

### Debugging Extension

1. Open chrome://extensions/
2. Click "Inspect views: background page" on Pocketz extension
3. View console logs from background.js
4. Check chrome://downloads/ for download status

### Testing PDF Downloads

Nature articles are a good test case - they have PDFs that get auto-clicked and downloaded.

## Known Limitations

- **Single user**: No multi-user support
- **API key**: Same key used by all clients (hardcoded in extension)
- **No error recovery**: Failed downloads aren't retried
- **Local only**: Server must run on localhost:6767
- **No database**: Everything is flat files
- **Download timing**: 2-minute timeout may not be enough for large PDFs
- **Frame removal**: PDF clicks can remove frames, causing extraction warnings

## Service Management

### Viewing Logs

```bash
# View recent logs
sudo journalctl -u pocketz -n 50

# Follow live logs
sudo journalctl -u pocketz -f

# View logs since last boot
sudo journalctl -u pocketz -b

# View logs from last hour
sudo journalctl -u pocketz --since "1 hour ago"
```

### Troubleshooting

If the service won't start:
```bash
# Check service status
sudo systemctl status pocketz

# View detailed logs
sudo journalctl -u pocketz -n 100

# Check configuration
sudo cat /etc/pocketz/pocketz.env

# Test manually
cd /home/sness/github/sness23/pocketz/server
node server.js
```

### Updating Configuration

```bash
# Edit configuration
sudo nano /etc/pocketz/pocketz.env

# Restart to apply changes
sudo systemctl restart pocketz

# Verify changes took effect
sudo journalctl -u pocketz -n 20
```

## Future Plans

See `docs/PLAN-future-pocketz.md` for:
- Docker deployment
- Multi-user support
- Database integration
- Cloud deployment options
- Advanced monitoring
