import type { MetadataRoute } from "next";
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "NorStream",
    short_name: "NorStream",
    description: "Dine kanaler, film og serier.",
    start_url: "/",
    display: "standalone",
    background_color: "#071221",
    theme_color: "#071221",
    lang: "da",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
    ],
  };
}
