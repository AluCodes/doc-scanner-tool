# Doc scanner

Turns photos of documents into clean PDF, JPG or PNG scans. It runs fully in the browser: no server and no dependencies.

- **Just want to use it?** See [Use it on your computer](#use-it-on-your-computer).
- **Want it online?** See [Deploy to Cloudflare Pages](#deploy-to-cloudflare-pages).

## Files

| File | What it does |
| --- | --- |
| `public/scanner-core.js` | Edge detection, flattening, clean-up, PDF and ZIP writing. No DOM. |
| `public/doc-scanner.js` | The `<doc-scanner>` element (the whole interface). |
| `public/theme.css` | Colours for the hosted page. |
| `public/index.html` | The hosted page. |
| `public/_headers` | Security headers. Only Cloudflare visitor stats may load from outside. |
| `doc-scanner-try-it.html` | The whole tool in one file, for use without hosting. |
| `scripts/build-try-it.mjs` | Rebuilds that file from `public`. |

## Use it on your computer

No install needed.

1. On GitHub, open `doc-scanner-try-it.html` and click **Download raw file**. Or click **Code > Download ZIP** and unzip it.
2. Double-click `doc-scanner-try-it.html`. It opens in your browser.
3. Click **Choose photos** and pick one or more photos of your pages.
4. Check the yellow outline. Drag a corner or side if it doesn't match the page.
5. Choose a look, format, paper and quality, then click **Export**. The file goes to your downloads folder.

It works offline, and your photos stay on your computer. Don't double-click `public/index.html` instead: browsers block its scripts when it's opened as a file.

### For developers

```sh
npm run dev            # run the hosted version locally
npm run build:try-it   # rebuild doc-scanner-try-it.html after changing anything in public/
```

Cloudflare only serves `public`, so `doc-scanner-try-it.html` is not part of the live site.

## Deploy to Cloudflare Pages

Pick one way. All three serve the `public` folder as it is.

### Option 1: Connect this GitHub repo (recommended)

Every push to `main` then deploys by itself.

1. In the Cloudflare dashboard, open **Workers & Pages** and create a new **Pages** project. Choose Pages, not Worker.
2. Choose to import an existing Git repository, then select this repo.
3. Use these settings:

   | Setting | Value |
   | --- | --- |
   | Production branch | `main` |
   | Framework preset | None |
   | Build command | leave empty |
   | Build output directory | `public` |

4. Save and deploy. The site goes live at `https://<project-name>.pages.dev`.

### Option 2: Drag and drop

1. Download this repo and unzip it.
2. In **Workers & Pages**, create a Pages project and choose to upload files.
3. Drag in the **`public` folder** only, not the zip or the whole repo.
4. Deploy. To update later, create a new deployment in the same project and drag the folder in again.

### Option 3: Terminal

Needs [Node.js](https://nodejs.org).

```sh
npm run deploy
```

The first run opens a browser to log in to Cloudflare, then asks you to create the project. Run the same command to update.

### After it is live

- **Check it on a phone:** take a photo, move a corner and export a PDF.
- **Use your own domain:** open the project's **Custom domains** tab and add it.
- **Make it private:** anyone with the link can use the tool. To limit it, add a Cloudflare Access rule that covers both the `pages.dev` address and your own domain.

## Share from a phone

Phones and tablets show a **Share** button next to Export. It opens the phone's own share sheet, so you can send a scan to WhatsApp, Telegram, Google Drive and other apps. JPG and PNG pages are shared as separate images, not a ZIP.

- If a big scan takes too long to prepare, the button changes to **Ready. Tap to share**. Phones only open the share sheet soon after a tap.
- It needs HTTPS, so it doesn't show in `doc-scanner-try-it.html` opened as a file.
- To hide it, use `<doc-scanner no-share>`.
- In an iframe, add `allow="web-share"` to the iframe tag.

## Visitor stats and privacy

Photos are processed in the browser and never uploaded. The hosted page allows Cloudflare Web Analytics, which counts visits and page speed. To block it and all other connections, set `script-src 'self'` and `connect-src 'none'` in `public/_headers`.

## Change the colours

Edit `public/theme.css`. Yellow is the default, also when nothing is set. Then run `npm run build:try-it` if you also use the single-file version.

| Variable | Used for | Default |
| --- | --- | --- |
| `--scan-accent` | Export button and page edges | `#ffd02e` |
| `--scan-edge` | Page edges only | same as `--scan-accent` |
| `--scan-accent-text` | Button text | dark or white, picked to suit the accent |
| `--scan-mat` | Area behind the photo | `#1c524b` |
| `--scan-panel` | Panel background | `#ffffff` |
| `--scan-ink` | Panel text | `#12302d` |
| `--scan-font` | Font | system font |

## Use it in a Next.js app

Copy `doc-scanner.js` and `scanner-core.js` into `lib/doc-scanner/`, then add this wrapper:

```tsx
"use client";
import { useEffect, useRef } from "react";

type Scan = { blob: Blob; filename: string; format: "pdf" | "jpg" | "png"; pages: number };

export function DocScanner({ onExport }: { onExport: (scan: Scan) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const handler = useRef(onExport);
  useEffect(() => { handler.current = onExport; });

  useEffect(() => {
    let live = true;
    let el: HTMLElement | undefined;
    // @ts-expect-error plain JS module
    import("@/lib/doc-scanner/doc-scanner.js").then(() => {
      if (!live || !host.current) return;
      el = document.createElement("doc-scanner");
      el.addEventListener("scan-export", (e) => {
        e.preventDefault(); // no download; your app takes the file
        handler.current((e as CustomEvent<Scan>).detail);
      });
      host.current.append(el);
    });
    return () => { live = false; el?.remove(); };
  }, []);

  return <div ref={host} style={{ height: "80vh" }} />;
}
```

In `onExport`, upload `scan.blob` to your own API route so your normal access checks apply. Several JPG or PNG pages arrive as one ZIP.

To use your app's own colours, add this to its global CSS (names shown are the shadcn/ui ones):

```css
doc-scanner {
  --scan-accent: var(--primary);
  --scan-accent-text: var(--primary-foreground);
  --scan-panel: var(--background);
  --scan-ink: var(--foreground);
  --scan-font: inherit;
}
```

If the variables hold bare HSL numbers (older shadcn setups), write `hsl(var(--primary))`.

To embed the hosted page in an iframe instead, add that site's address to `frame-ancestors` in `public/_headers`.

## Limits

- Pages are treated as flat. Curled pages and open books are straightened at the edges only.
- All four corners must be in the photo. If one is cut off, the tool asks you to set the edges by hand.
- Chrome, Edge and Firefox can't open HEIC files. iPhones usually convert to JPG when uploading from Safari.
- Photos are read at up to 4096 px on the long side.
- There is no text recognition (OCR), so PDF text can't be searched or selected.
