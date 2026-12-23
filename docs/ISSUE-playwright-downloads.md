# Playwright CDP Downloads Issue

## Problem

When Chrome is launched with remote debugging enabled and Playwright connects via CDP (Chrome DevTools Protocol), **all downloads are intercepted by Playwright** and saved to a temporary artifacts directory instead of the configured Chrome download location.

### Chrome Launch Command
```bash
google-chrome --remote-debugging-port=9222 --user-data-dir=/home/sness/chrome/9222 --remote-allow-origins='*'
```

### Expected Behavior
Downloads should go to the configured Chrome download directory:
- Profile setting: `/home/sness/down`

### Actual Behavior
Downloads go to Playwright's temporary artifacts directory:
- Location: `/tmp/playwright-artifacts-<random>/`
- Filenames: UUID format (e.g., `6b65c56e-d51d-4fd9-b07e-065d7f1109d6`)
- Original filenames are lost

### Example
A Nature PDF download that should save as:
```
~/down/2025-01-19_184500_nature_s41467-025-12345/article.pdf
```

Instead saves as:
```
/tmp/playwright-artifacts-DCO7qz/6b65c56e-d51d-4fd9-b07e-065d7f1109d6
```

## Root Cause

Playwright's CDP connection intercepts the browser's download events. When connected:
1. Playwright registers handlers for `Browser.downloadWillBegin` and `Browser.downloadProgress` CDP events
2. Downloads are captured to Playwright's managed artifacts directory
3. Chrome's native download settings are bypassed

## Impact on Pocketz

The current Pocketz architecture expects:
1. Chrome extension triggers downloads to `~/down/<directory_name>/`
2. Server monitors `~/down/` and moves files to vault

With Playwright connected:
1. Downloads go to `/tmp/playwright-artifacts-*/` with UUID names
2. Server never sees the files in `~/down/`
3. Files lose their original names and directory structure

## Proposed Solutions

### Option 1: Monitor Playwright Artifacts Directory

Modify the server to also watch `/tmp/playwright-artifacts-*/` directories:

```javascript
// Watch for new files in playwright artifacts
const playwrightDir = '/tmp';
fs.watch(playwrightDir, (eventType, filename) => {
  if (filename && filename.startsWith('playwright-artifacts-')) {
    // Process files from this directory
  }
});
```

**Challenges:**
- Need to map UUID filenames back to original names
- Need to associate files with the correct download session
- Files don't have directory structure

### Option 2: Use Playwright's Download API

When Playwright is connected, use its download handling:

```javascript
// In Playwright script
const downloadPromise = page.waitForEvent('download');
await page.click('a.pdf-link');
const download = await downloadPromise;

// Save with original filename to correct location
await download.saveAs(`/home/sness/down/${directoryName}/${download.suggestedFilename()}`);
```

**Benefits:**
- Preserves original filenames
- Control over save location
- Can integrate with existing directory naming

### Option 3: Disconnect Playwright During Downloads (Not Recommended)

Temporarily disconnect Playwright when the extension triggers downloads, then reconnect.

**Issues:**
- Complex coordination required
- May lose browser state
- Race conditions

### Option 4: Hybrid Approach (Recommended)

1. **Extension detects Playwright connection** via CDP
2. **If Playwright connected**: Send download URLs to Playwright script instead of using Chrome Downloads API
3. **Playwright script**: Downloads files using its API, saves to correct location with proper names
4. **Server**: Works as before, monitoring `~/down/`

## Implementation Plan

### Phase 1: Detection
- Add CDP check in extension to detect if Playwright is connected
- Log download mode (native vs Playwright-managed)

### Phase 2: Playwright Download Handler
- Create Playwright script/endpoint that accepts download requests
- Implement `saveAs()` with proper directory structure and naming

### Phase 3: Extension Integration
- Modify extension to route downloads through Playwright when detected
- Fall back to Chrome Downloads API when Playwright not connected

### Phase 4: File Mapping (if using Option 1)
- Create mapping file that tracks UUID → original filename
- Extension writes mapping before triggering download
- Server reads mapping when processing artifacts directory

## Temporary Workaround

To manually recover files from the Playwright artifacts directory:

```bash
# List all downloaded files
ls -la /tmp/playwright-artifacts-*/

# Check file types
file /tmp/playwright-artifacts-*/*

# Copy all to downloads (loses original names)
cp /tmp/playwright-artifacts-*/* ~/down/recovered/
```

## References

- [Playwright Downloads Documentation](https://playwright.dev/docs/downloads)
- [Chrome DevTools Protocol - Browser Domain](https://chromedevtools.github.io/devtools-protocol/tot/Browser/)
- Pocketz architecture: `CLAUDE.md`

## Status

- [x] Issue identified (2025-01-19)
- [ ] Solution selected
- [ ] Implementation started
- [ ] Testing complete
- [ ] Deployed
