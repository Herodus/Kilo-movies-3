# Kilo Movies

A shared movie library for hosts to stream and download movies, with VJ credits and persistent comments.

## Run locally

1. Install Node.js 18 or newer.
2. Run `npm install`.
3. Set an admin password and start the site:

   ```powershell
   $env:ADMIN_PASSWORD = 'choose-a-long-private-password'
   npm start
   ```

4. Open the local address you configured (port `3000` by default), or the URL provided by your hosting platform. Sign in with the configured password to upload a movie.

## Storage and hosting

Movie files, optional JPG/JFIF/PNG/WebP poster photos, and the movie/comment library are saved in the `data` folder. Set `KILO_DATA_DIR` to a persistent disk location when hosting the site; keep that disk mounted between restarts and back it up to retain the collection. Admin sign-in uses `ADMIN_PASSWORD`. The default maximum video upload is 5 GB and poster photo size is limited to 10 MB. The Node server allows up to six hours to receive an upload; any reverse proxy in front of it must also allow large request bodies and long upload times.

The host library and comments are public to anyone who can reach the site. Upload only movies you have permission to share, and use HTTPS when making the site available outside a trusted local network.

## Verify

Run `npm test` to exercise admin sign-in, movie upload, playback/download routes, and persistent comments.