import type { MetadataRoute } from "next";

/** The web app manifest: the name, colours and icons for bookmarks and phone home screens. The icons are made from public/brand/biddr-logo.png (scripts/build-icons.py). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Biddr",
    short_name: "Biddr",
    start_url: "/",
    theme_color: "#0A0A0B",
    background_color: "#0A0A0B",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
