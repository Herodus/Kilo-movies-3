# Kilo Movies

A shared movie library for hosts to stream and download movies, with VJ credits and persistent comments.

## Run locally

1. Install Node.js 20 or newer.
2. Run `npm install`.
3. Set an admin password and start the site:

   ```powershell
   $env:ADMIN_PASSWORD = 'choose-a-long-private-password'
   npm start
   ```

4. Open the local address you configured (port `3000` by default), or the URL provided by your hosting platform. Sign in with the configured password to upload a movie.

## Storage and hosting

New movie videos and optional JPG/JFIF/PNG/WebP posters are streamed to Cloudflare R2 using multipart uploads; the app's maximum video upload is 5 GB and poster photos are limited to 10 MB. Movie and comment metadata is cached in `data/movies.json` and synchronized to JSONBin when `JSONBIN_BIN_ID` and `JSONBIN_KEY` are set. Set `KILO_DATA_DIR` to persistent storage if you also want the local metadata cache to survive restarts. Admin sign-in uses `ADMIN_PASSWORD`.

To configure R2, create a bucket and an API token with Object Read & Write permissions for that bucket. Enable public access for the bucket using a custom domain (recommended) or its `r2.dev` public URL. Set these environment variables in Render (and locally when testing):

- `CLOUDFLARE_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET_NAME`
- `R2_PUBLIC_BASE_URL` — the public bucket URL, without a trailing slash
- `JSONBIN_BIN_ID` and `JSONBIN_KEY` — needed to persist library metadata beyond the app's local disk
- `ADMIN_PASSWORD`

Existing movie records with Cloudinary URLs remain playable after the switch. New uploads use R2; Cloudinary is no longer required for them. The Node server allows up to six hours to receive an upload, and any reverse proxy in front of it must also allow large request bodies and long upload times.

The host library and comments are public to anyone who can reach the site. Upload only movies you have permission to share, and use HTTPS when making the site available outside a trusted local network.

## Verify

Run `npm test` to exercise admin sign-in, movie upload, playback/download routes, and persistent comments.