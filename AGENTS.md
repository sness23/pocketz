# Repository Guidelines

## Project Structure & Module Organization
- `server/` houses the Node.js Express service (`server.js`) plus deployment assets such as `pocketz.service`, `start-pocketz.sh`, and the sample config `pocketz.env.example`.
- `chrome-extension/` contains the manifest, background automation, and content scripts that capture pages and forward them to the server.
- `scripts/` provides operational helpers; `install-service.sh` installs the server as a systemd unit and provisions `/etc/pocketz/pocketz.env`.
- `docs/` holds design notes and service setup walkthroughs; consult `docs/SERVICE-SETUP.md` before modifying deployment behavior.

## Build, Test, and Development Commands
- `cd server && npm install` — install server dependencies (required before first run or after dependency updates).
- `npm run dev` — start the API with `nodemon` for hot reloads during local development.
- `npm start` — run the server once with Node; useful for manual verification before packaging.
- `sudo ./scripts/install-service.sh` — install/update the systemd service; follow with `sudo systemctl restart pocketz` to apply new code.

## Coding Style & Naming Conventions
- Use 2-space indentation, trailing semicolons, and prefer single quotes in JavaScript; mirror the existing `server.js` and extension scripts.
- Favor `async/await` over promise chains, keep helper functions small, and log actionable messages via `console`.
- Group configuration in environment variables; add new settings to `pocketz.env.example` and document defaults.

## Testing Guidelines
- No automated test suite exists yet; after changes, hit `POST /save-url` and `POST /save-text` with curl or the extension and watch the logs (`journalctl -u pocketz -f`).
- When adding automated coverage, use Jest for the Node service and isolate Chrome extension logic into testable modules where practical.
- Commit new fixtures under clearly named folders in `server/` or `chrome-extension/` to match the feature under test.

## Commit & Pull Request Guidelines
- Write imperative, descriptive commit titles (e.g. `Add PDF relocation logging`) and include context in the body when touching deployment or configuration.
- Reference issue IDs in the first line when applicable and call out follow-up work explicitly.
- PRs should summarize the change, list testing performed, attach screenshots for extension UI tweaks, and link to any related docs updates.

## Service Deployment Notes
- Keep `/etc/pocketz/pocketz.env` synchronized with repository defaults after each configuration change and document path-sensitive updates in `docs/SERVICE-SETUP.md`.
- Validate service health with `sudo systemctl status pocketz` and rotate logs via systemd rather than ad-hoc files inside the repo.
