# GDG Snap

GDG Snap is a mobile-first photo booth for the GDG On Campus Inauguration on 19 December 2026. Participants enter a name, take or choose a photo, and download a personalized PNG. The personalized PNG is sent to the organizers’ private Google Drive folder only if the participant consents and clicks Download.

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

## Calibrate the physical frame

The booth uses the 702 × 1600 physical-frame photo supplied as `frame2.jpeg`, served from `public/references/frame.jpg`. Its calibration is in `public/references/frame-calibration.json`. The primary area is the strip immediately above GDG INAUGURATION. The secondary area is the smoother upper part of the white panel below “Dream, Code, Grow”. Its upper seam gives the detector a visible dark-to-light boundary to check before using that area.

1. Use a clear, nearly head-on photo of the physical print, with the complete white strip and enough printed artwork visible on both sides and above and below it.
2. Start npm run dev and open /tools/calibrate.html. Open the photograph and mark the primary and secondary regions and the dark-to-light boundary band above the secondary region. Mark each area’s corners clockwise from the top left. Drag markers to refine the calibration. The utility is served during local development and excluded from the production build.
3. Outline stable printed artwork using one or more printed feature polygons. Include the banner and date, border, left and right illustrations, branding and building where visible. Add exclusion polygons for the opening, surroundings, folds, obstructions and unreliable blank areas. Finish each polygon before switching regions.
4. Copy the same photograph to `public/references/frame.jpg` and save the exported JSON as `public/references/frame-calibration.json`. The JSON stores decoded dimensions and normalized polygons. The confidence settings are in `src/reference-config.js`. Run `npm run build` and confirm `dist/references` contains both files.
5. On the Vercel HTTPS preview, request `/references/frame.jpg` and check for HTTP 200, Content-Type `image/jpeg` and a nonempty response. Open the image and compare it to the original. Check that `/references/frame-calibration.json` returns the matching JSON, then take a venue photo and verify that it personalizes before using the production booth.

The camera and gallery use the same automatic pipeline after capture or file selection. The worker initializes the bundled WebAssembly once per tab and caches masked ORB descriptors at two scales. Hamming KNN matches feed a RANSAC homography. Inlier count, ratio, reprojection error, feature spread, projected geometry and strip appearance gate placement. The primary strip takes precedence. A visible and plausibly blank secondary area can be used when the primary strip fails validation. If both checks fail, participants can retake or open the original. Reference HTTP, MIME, decode, dimension, calibration, OpenCV and descriptor errors have their own messages.

Google Sans is self-hosted in public/fonts with its SIL Open Font License. The WOFF2 is derived from the official Google Fonts Google Sans variable font. The renderer verifies the font is loaded and checks its actual glyph coverage. Names with characters outside that coverage require an alternate spelling. [Google Sans upstream](https://github.com/googlefonts/googlesans)

The picker accepts supported JPEG, PNG, WebP, AVIF and HEIC files up to 25 MiB, depending on the browser decoder. PNG export retains the decoded photo dimensions and adds only the transparent, projectively transformed text layer. Export supports up to 16 megapixels and an 8,192-pixel edge, subject to device canvas limits. If full-resolution export fails, the original can still be opened from the review screen.

Update shared/event.js with the organizer-approved privacy contact and retention text for the optional Drive collection.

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

Run npm test for the Node suite. For production browser checks, install Chromium with npx playwright-core install chromium or point GDG_CHROME_PATH to your installed Chrome or Edge. Then run npm run build and npm run test:browser.

The browser suite uses emulated viewports, controlled camera streams, local API handlers, the real frame JPEG, and synthetic captures with the production OpenCV worker. It checks automatic primary and secondary placement, rejected captures, reference errors, retained original resolution and pixel changes confined to the calibrated area. Independent venue captures and physical phones are needed to validate field performance.

- On deployed HTTPS, exercise Android Chrome, Samsung Internet and iOS Safari in portrait and landscape. Test permissions, rear/front preview, timer, gallery, PNG downloads, Open PNG, file sharing and repeated participant sessions.
- Compare the rendered text to the actual strip on straight, oblique, tilted, close, distant and off-centre venue photos in mixed lighting with different participants. Retake blurry, obstructed and heavily bent frames. Automatic placement uses a planar transform, so a bent strip or a light, textureless object over it can be ambiguous.
- Check live consented Drive uploads, Vercel rate limiting and the failure status on a slow connection. Verify that a full-resolution download remains available for failed and oversized backups.
