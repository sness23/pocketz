# pocketz

A Chrome extension and a small local server that save web pages and papers to a folder of notes.

## Setup

1. Pick a key, and start the server with it:

   ```bash
   cd server
   npm install
   POCKETZ_API_KEY=your-key node server.js
   ```

   See `server/pocketz.env.example` for the other settings.

2. In `chrome-extension/`, copy `config.example.js` to `config.js` and put the same key in it.
3. In Chrome, open `chrome://extensions`, turn on developer mode, and load the `chrome-extension` folder.
4. Press Shift+Alt+O on a page to save it.
