"use client";
import { useState } from "react";
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { videoEmbed } from "@/lib/video-embed";

/**
 * A YouTube or Vimeo video loads nothing from the provider until the visitor presses
 * "Play video" (Privacy Policy section 7): no frame, thumbnail or script, so the provider
 * does not get the visitor's IP address or set cookies before then. youtube-nocookie.com is
 * used for YouTube. A link that is not a YouTube or Vimeo video shows no player (lib/video-embed.ts).
 */
export function VideoPlayer({ url, title }: { url: string; title: string }) {
  const embed = videoEmbed(url);
  const [started, setStarted] = useState(false);
  if (!embed) return null;
  const provider = embed.provider;
  return (
    <section aria-labelledby="video-heading">
      <h2 id="video-heading" className="mb-3 text-lg font-bold">Cold start and walkaround</h2>
      <div className="aspect-video overflow-hidden rounded-lg border border-line bg-panel">
        {started ? (
          <iframe src={`${embed.src}?autoplay=1`} title={`${title}: cold start and walkaround`} className="h-full w-full"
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
        )}
      </div>
    </section>
  );
}
