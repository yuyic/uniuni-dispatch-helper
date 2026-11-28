# UniUni Dispatch Helper

This is a Chrome Manifest V3 extension that:

- Loads only on `https://dispatch.uniuni.ca/*` pages.
- Proactively requests `https://dispatch-api.uniuni.ca/auth/users/profile` when the panel opens to verify the user's login status.
- Saves and displays `data` when the Profile request succeeds and the JSON response has a `status` of `SUCCESS`.
- Reads the current `auth_token` temporarily for each operation and never persists authentication tokens.
- Sends API requests from the MAIN world of the Dispatch page so that the Origin, Referer, and Cookie headers match those of page requests.
- Opens or closes the page overlay when the extension icon is clicked or `Ctrl + .` is pressed (`Control + .` on macOS).
- Queries Incidents page by page for the selected date range, filters for `status === 1 && incident_type === 2`, and matches `DELIVERED`, `TRANSSHIPMENT_COMPLETE`, and `GATEWAY_TRANSIT_OUT` / `GATEWAY_TRANSIT` records that are not in warehouse 16.
- Groups Incidents by `pathInfo`, calls the production batch-processing API for each group, closes successfully processed Incidents, and displays each ID, Tracking No., `pathInfo`, and processing result.
- Provides a lookup below the batch-processing section for finding a phone number, postal code, and recipient by tracking number. Related tracking numbers can then be searched by phone number or recipient, with postal code available as an optional filter.
- Allows the address and phone number from a related tracking-number result to be written back to the originally queried shipment after confirmation.
- Displays a Pin composed of latitude and longitude in shipment details and allows coordinates copied from Google Maps to be written back to the originally queried shipment.
- Supports pasting a weight image into shipment details, entering a weight with up to three decimal places, and selecting KGS or LBS. During an update, the results of the Dispatch, Google Drive, and Google Sheets steps are shown separately.
- Writes an `EDIT_ORDER_WEIGHT` operation log after a Dispatch weight update succeeds. The log's `operator` always comes from the verified Profile's `username`. If the update fails, no log is written and the Google steps are not run.
- Uploads the original weight image to a half-month date folder in Google Drive, named by tracking number. In the spreadsheet, column A records the current date, column B remains blank, and columns C through E record the tracking number, original weight, and new weight.
- Adds a "Misroute / Out-of-Range Registration" feature. When the current `shipping_staff_id` is not `150091`, the shipment is reassigned by tracking number to driver `150091`, and a reassignment log is written. If `segment` starts with `YWG` and `latest_status` is `202`, `231`, or `232`, the extension first generates a Delivery `Sig-token` dynamically from the RSA private key saved by the Dispatch page, the current time, and `user_city`. It then submits Secure FormData using Cookie authentication, writes a 211 log after success, and reassigns the shipment. If a business-status code indicates failure, a "Log in again" button is provided to clear the current `auth_token` and refresh the page. Before writing to the registration sheet, the extension checks E7: if it is `YWG`, it inserts one row and writes the entry; otherwise, it first inserts a blank row, then inserts another row and writes the entry. When `segment` does not start with `YWG`, it also writes to the misrouted-city sheet, updates the status to 219, and registers exception `11018`.

## Installation and Testing

1. Install Node.js and pnpm, then run `pnpm install` and `pnpm build` in the project directory.
2. Open `chrome://extensions/` in Chrome.
3. Enable **Developer mode** in the upper-right corner.
4. Click **Load unpacked**.
5. Select this project's `dispatch` directory.
6. Open or refresh `https://dispatch.uniuni.ca/` and log in normally.
7. Click the extension icon or press `Ctrl + .` (`Control + .` on macOS). The extension will call the Profile API and display the login status in the panel.
8. Select a start and end date, then click `Batch process Incident`. The extension first completes a read-only query and displays a confirmation dialog with the number of matches before sending production batch-update and close requests.

Use the following commands during development:

```text
pnpm typecheck  # Run strict TypeScript type checking
pnpm build      # Compile src/ into dist/
pnpm test       # Build, then run business-logic and architecture tests
pnpm verify     # Run type checking, build, and all tests
```

## Code Structure

The background code uses TypeScript, ES Modules, and an explicit composition entry point:

- `src/shared/` defines the messaging protocol and error types shared across execution environments.
- Business modules in `src/background/features/` expose only their respective public `index.ts` APIs.
- `src/background/ports.ts` defines the Dispatch, Google, authentication, storage, and time boundaries.
- `src/background/infrastructure/` implements the Chrome, Dispatch, and Google adapters.
- `src/background/application/` handles cross-module composition, use-case coordination, and message routing.
- `src/background/service-worker.ts` serves only as the Chrome background entry point.
- `src/content/panel-bootstrap.ts` provides a typed messaging client and initializes panel state; DOM rendering remains the responsibility of the existing content script.
- `dist/` contains the compiled output that Chrome actually loads and should not be edited directly.

The legacy background JavaScript files in the project root are retained only as a behavioral baseline during the migration. The Manifest no longer loads them; new and modified background functionality should be implemented in `src/background/`.

New modules should call other modules through their public APIs or the application layer rather than importing their internal files directly. Side effects such as Chrome APIs, `fetch`, and time are injected through ports, while pure validation and payload-construction functions remain ordinary functions.

On first use of weight archiving, Chrome requests Google OAuth authorization. Before deployment, enable the Google Drive API and Google Sheets API in the Google Cloud project that owns the OAuth Client, and configure the OAuth consent screen as an internal application for the organization. The extension ID is fixed at `pnkmncobllpcelnbakbadpfppinfnegn`.

If the keyboard shortcut is already used by the system or another extension, reassign it at `chrome://extensions/shortcuts`.

## Privacy

The extension does not persist `Authorization` or `auth_token`. For ordinary Dispatch API operations, it temporarily reads the current `auth_token` through the Chrome Cookies API and constructs the Bearer header in memory only. The Delivery API reuses the Dispatch page's Cookie and generates a one-time `Sig-token` within the page from the existing `rsa_privacy_key` and `user_city`; the private key is never sent back to the extension's background process. The Profile is stored only in `chrome.storage.session` and is cleared when the extension is reloaded or updated, or when the browser restarts.

A read-only Profile verification runs before batch processing begins, and the extension checks again before a PUT request to confirm that the token has not changed. If the Cookie is missing, close to expiration, lacks permission, or fails verification, processing stops safely without issuing a production PUT. Read-only requests are retried at most once if the token rotates; production PUT requests are never retried automatically.

The request body is fully serialized into the final JSON string in the extension's background process before being passed to the page for transmission. Fields that must be `null` in a batch-processing payload retain both their names and values rather than being omitted. Incidents with identical processing parameters are combined into the same `incident_ids` array; the close API receives only the IDs reported as successful by the progress response.

During the query phase, only POST search requests are sent and no Incidents are modified. Actual data changes occur only in PUT requests sent after the confirmation dialog.

Google OAuth access tokens are managed by `chrome.identity`; the extension does not persist them itself.
