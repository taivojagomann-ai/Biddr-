"use client";
import { useState } from "react";
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";

function embedUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.hostname.includes("youtube.com")) {
      const id = u.searchParams.get("v");
      return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    }
    if (u.hostname === "youtu.be") return `https://www.youtube-nocookie.com/embed${u.pathname}`;
    if (u.hostname.includes("vimeo.com")) {
      const id = u.pathname.split("/").filter(Boolean).pop();
      return id ? `https://player.vimeo.com/video/${id}` : null;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * A YouTube or Vimeo video loads nothing from the provider until the visitor presses
 * "Play video" (Privacy Policy section 7): no frame, thumbnail or script, so the provider
 * does not get the visitor's IP address or set cookies before then. youtube-nocookie.com is
 * used for YouTube. A file hosted elsewhere plays with the browser's own player.
 */
export function VideoPlayer({ url, title }: { url: string; title: string }) {
  const embed = embedUrl(url);
  const [started, setStarted] = useState(false);
  const provider = embed?.includes("youtube-nocookie.com") ? "YouTube" : "Vimeo";
  return (
    <section aria-labelledby="video-heading">
      <h2 id="video-heading" className="mb-3 text-lg font-bold">Cold start and walkaround</h2>
      <div className="aspect-video overflow-hidden rounded-lg border border-line bg-panel">
        {embed ? (
          started ? (
            <iframe src={`${embed}${embed.includes("?") ? "&" : "?"}autoplay=1`} title={`${title}: cold start and walkaround`} className="h-full w-full"
              allow="accelerometer; autoplay; encrypted-media; picture-in-picture; fullscreen" />
          ) : (
            <div data-video-placeholder className="flex h-full w-full flex-col items-center justify-center gap-3 p-4 text-center">
              <Button type="button" size="lg" onClick={() => setStarted(true)}>
                <Play aria-hidden /> Play video
              </Button>
              <p className="max-w-sm text-xs text-mute">
                The video is hosted by {provider}. It loads only when you press Play, and {provider} then receives your IP address and may set cookies.
              </p>
            </div>
          )
        ) : (
          <video src={url} controls preload="metadata" playsInline className="h-full w-full">
            Your browser can&apos;t play this video. <a href={url}>Download it</a> instead.
          </video>
        )}
      </div>
    </section>
  );
}
