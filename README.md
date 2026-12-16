# GDG Snap

GDG Snap is a mobile-first photo booth for the GDG On Campus Inauguration on 19 December 2026. Participants enter a name, take or choose a photo, and download a personalized PNG. The framed PNG is sent to the organizers’ private Google Drive folder only if the participant consents and clicks Download.

## Run locally

Requires Node.js 24 and npm. On Windows with PowerShell script execution disabled, use npm.cmd and npx.cmd.

~~~sh
npm install
npm run dev
npm test
npm run build
npm run preview
~~~

Open the localhost URL printed by Vite. The camera can run on localhost and on deployed HTTPS URLs. For a physical phone, use an HTTPS preview deployment. A plain HTTP URL on your local network generally cannot request camera permission. Camera access is requested when a participant starts the booth. The file-picker fallback is available from the camera screen. [MediaDevices.getUserMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)

Vite serves the browser workflow. To test both serverless endpoints:

1. Run npx vercel login, then npx vercel link from this directory.
2. Add the server-only values to the project’s Development environment and run npx vercel env pull .env.local. Alternatively, start with .env.example and set your local values privately.
3. Run npx vercel dev and open its localhost URL. GET /api/health should return {"ok":true}. Try downloading with consent before adding any credentials and confirm the device download starts while the event collection reports that organizer setup is required. [Vercel CLI development](https://vercel.com/docs/cli/dev)

## Configure the event

Update shared/event.js for event labels, date, official logo path, privacy contact and retention text. Supply the approved GDG logo as-is in public/logos/ and point event.logo to it. The starter camera icon is the GDG Snap app icon. The welcome sample photo is illustrative. Set privacy.contactEmail, privacy.contactInstructions and privacy.retention using the organizer-approved details.

Place the approved high-resolution PNG in public/frames/ and update src/config.js. Set frame.placeholder to false once the artwork is approved. The supplied temporary frame is 1600 × 1600 and is labeled in the welcome screen, final screen and PNG itself.

- Use underlay for an opaque PNG with a designated blank photo area. The photo and optional letterbox background are drawn over that rectangle.
- Use overlay for a PNG with a transparent photo window. The contained photograph is drawn before the frame. Ensure the approved window keeps static decoration outside the photo area.
- Set the photo and name rectangles in output pixels. Photo alignment accepts start, center and end on each axis. Canvas dimensions default to the PNG’s native size. Custom dimensions preserve the PNG’s aspect ratio. If you change the output size, scale the rectangles to match.
- Use a local WOFF2 asset and set name.asset, name.family and name.weight if an authorized event font is available. The name engine measures glyphs, reduces the font size and wraps long names within the configured rectangle.
- Keep frame output within 4,096 pixels per side and 12 million pixels total. The composer preserves the full source image with proportional contain placement. The mirroring effect is limited to the selfie preview.

Supported source files depend on the browser’s image decoders. JPEG, PNG and WebP are the most portable options. The file picker limits inputs to 25 MiB. The download preserves the full composed PNG at the frame’s configured resolution.

## Google Drive setup

Use an organizer-controlled Google account and one OAuth client for the event. Individual participants never sign into Google.

1. Create a Google Cloud project and enable the **Google Drive API**. In **Google Auth Platform**, configure Branding, Audience and Data Access. Use an Internal audience if eligible and the organizer account belongs to that organization. For External, add the organizer account as a test user while developing, publish to Production before the event and generate a fresh refresh token afterward. Refresh tokens issued to an External client in Testing mode with a Drive scope expire after seven days. Follow any verification requirements shown by Google. [Google OAuth publishing and token lifetime](https://developers.google.com/identity/protocols/oauth2/)
2. Create a Web application OAuth client. For the Google OAuth Playground setup, register https://developers.google.com/oauthplayground as an authorized redirect URI. In the Playground settings select the server-side flow, enable **Use your own OAuth credentials**, enter your client ID and secret, use offline access and prompt for consent. Request https://www.googleapis.com/auth/drive.file, authorize as the organizer and exchange the authorization code for tokens. Store the refresh token privately. [OAuth 2.0 Playground](https://developers.google.com/oauthplayground/) · [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
3. With that same token, create the private event folder so the app has access through drive.file. In the Playground’s request editor, send POST to https://www.googleapis.com/drive/v3/files?fields=id%2Cname with Content-Type application/json and body {"name":"GDG Inauguration 2026 Memories","mimeType":"application/vnd.google-apps.folder"}. Copy the returned folder ID. If you use an existing folder, grant the same OAuth app access through an organizer-only Google Picker workflow and verify the account can add children. A folder ID copied from Drive alone does not grant drive.file access. To use a Shared Drive, the authorized account must have the appropriate role and any parent-folder access. [Google Drive file and folder creation](https://developers.google.com/workspace/drive/api/guides/create-file)
4. In Drive, keep **General access** set to **Restricted** and review any inherited permissions. Share access only with the authorized organizers. Keep the folder private and verify a test photo lands there before using participant photos.
5. Add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN and GOOGLE_DRIVE_FOLDER_ID to Vercel for the environments that need Drive. Keep credentials out of VITE_ variables, source files, Git and shared logs. GET /api/health reports application availability while POST /api/upload reports upload availability.

## Deploy to Vercel

1. Push the source to your GitHub repository and import it in Vercel. Select **Vite**, Node.js **24.x**, install command npm install, build command npm run build and output directory dist. The settings are provided in package.json and vercel.json. [Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite)
2. In the project’s Vercel Firewall, publish a custom **Rate Limit** rule for requests where the path matches /api/upload and method is POST. Start with 40 requests per IP per 60 seconds and a 429 response, then tune using the venue’s expected Wi-Fi usage. Vercel enforces this across function instances. A shared campus IP may group many legitimate users, so test the threshold on event Wi-Fi. Add managed bot controls if available and needed. Once the rule is published and verified, set UPLOAD_RATE_LIMIT_READY=1 and redeploy each upload-enabled environment. The backend uses this flag as the deployment operator’s attestation. [Vercel WAF rate limiting](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting)
3. Check both a preview and the production HTTPS URL. Recheck camera permissions, public page access, optional consent, the actual Drive file and independent error reporting. Confirm credentials and folder paths are absent from the browser bundle and network responses.
4. Once the HTTPS production URL has been verified, create a QR code for that URL using a local QR-code generator or your browser’s QR sharing feature. Print it with the short URL beside it, scan a printed copy using iOS and Android, and confirm that it opens the public booth directly.

Vercel Hobby is for eligible personal, non-commercial use and has Git organization import restrictions. Check club ownership, traffic and firewall limits when selecting a hosting plan. The deployment uses no paid rate-limit service directly. [Vercel Hobby](https://vercel.com/docs/plans/hobby) · [Vercel platform limits](https://vercel.com/docs/limits)

### Upload limits and recovery

The server endpoint accepts the final PNG as a binary body with consent, encoded participant name and capture ID headers. The application limits requests to 4 MiB, below Vercel’s standard 4.5 MB function payload maximum. If the PNG exceeds the application limit, the participant can save the original PNG locally and sees that cloud storage is unavailable for that file. There is no quality reduction. [Vercel Function payload limits](https://vercel.com/docs/functions/limitations)

The client reuses the capture ID and bounds retries. The server coalesces in-flight requests within one process and looks up the capture ID and fingerprint in Drive’s private file metadata before creating a file. A concurrent request handled by another function instance can still create a duplicate before the first upload becomes visible. An interrupted tab may leave an upload with an unknown outcome. The completion screen warns participants before restarting a pending upload and reports a Drive success only after receiving a confirmed file ID.

Check the target account’s remaining storage and applicable quotas in Google Cloud. The current Drive API quota is 1,000,000 units per project per minute and 325,000 units per user per project per minute. A folder check uses 5 units, a metadata search uses 100 and a create uses 50. Check the active limits for your Cloud project before launch. Google Workspace accounts are subject to a 750 GB per-user daily upload and copy limit and the organization’s storage allocation. [Google Drive API quotas](https://developers.google.com/workspace/drive/api/guides/quotas)

## Verification

npm test covers name validation, content-preserving sizing, name fitting, PNG validation, upload contract, malformed or oversized requests, missing credentials, simultaneous duplicate requests and temporary Drive failures. API tests inject an isolated storage adapter.

For the browser suite, install the development dependencies and a Playwright Chromium browser, then build and run the suite. To use a locally installed Chrome or Edge instead, set GDG_CHROME_PATH to its executable path.

~~~sh
npx playwright-core install chromium
npm run build
npm run test:browser
~~~

The browser suite serves the production build and serverless handlers on localhost, uses isolated camera and upload fixtures and checks the browser’s emitted downloads. For a launch sign-off, complete the following on the deployed HTTPS URL:

| Check | Expected result |
| --- | --- |
| Empty, long and Unicode names | Invalid names show an accessible error, and valid names fit the name area. |
| Permission granted, denied and no camera | Preview and capture work with permission. A blocked or unavailable camera offers the file picker and retry. |
| Front and rear cameras, timer and retake | Switch selects the other camera where available. Capture ignores selfie preview mirroring. Retake resets the photo and consent. |
| Portrait and landscape photos on Android Chrome, iOS Safari, desktop Chrome and Edge | Output keeps the full photo without distortion. Stage controls fit when rotating. The frame exports at its configured resolution. |
| Download, native share and unsupported share | The correct PNG is requested, native sharing is offered where supported and an Open PNG option permits manual saving. |
| Decline or grant consent and click Download repeatedly | Declining sends no upload. Granting initiates one tracked upload. |
| Slow network, temporary failure, permanent failure and session reset | Local download remains usable, the upload has an independent status, retry behavior is bounded and leaving a pending upload requires a choice. |
| Oversized output and missing credentials | Device PNG remains available and the event collection explains the failure. |
| Real Drive upload | An organizer verifies the test PNG in the restricted folder and removes the test file. |
| Deployment and QR code | The HTTPS deployment loads without unexpected console errors, the WAF returns 429 at its configured limit and the printed QR code resolves to production. |

Live Drive storage, deployed Firewall behavior and real-device iOS and Android behavior require the event environment. Use a synthetic test image for the launch verification until the organizer has approved the privacy contact and retention policy.

### Development environment results

- The production build succeeded with the locally available Vite 5.4.21. The npm registry was unreachable from this workspace, so dependency installation and the build with the declared Vite 7 version remain to be checked.
- Thirteen Node tests passed. Eight browser cases passed in each of Chrome and Edge using controlled camera streams. Separate tests with the browser-provided synthetic camera reproduced intermittent camera startup or reopening failures. Verify physical cameras at the event venue.
- Live Drive receipts, deployed Vercel Firewall enforcement and physical-phone browser behavior require event credentials and a deployed HTTPS URL.
