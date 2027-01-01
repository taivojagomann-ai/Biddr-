"use client";
import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FileText, Maximize2, Play } from "lucide-react";
import { PhotoViewer, type ViewerPhoto } from "@/components/auction/photo-viewer";
import { VideoPlayer } from "@/components/auction/video-player";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { videoEmbed } from "@/lib/video-embed";
import type { Auction } from "@/lib/types";

type Section = { key: string; label: string; photos: string[] };

export function Gallery({ auction }: { auction: Auction }) {
  const sections: Section[] = [
    { key: "exterior", label: "Exterior", photos: auction.gallery_urls.exterior },
    { key: "interior", label: "Interior", photos: auction.gallery_urls.interior },
    { key: "mechanical", label: "Engine and underside", photos: auction.gallery_urls.mechanical },
    { key: "before", label: "Before repair", photos: auction.before_photos_urls },
  ].filter((s) => s.photos.length > 0);

  // The listing's videos share one "Video" tab: the cold start and walkaround, then the repair video. A link that is not a
  // YouTube or Vimeo video gives no tab (lib/video-embed.ts).
  const videos = [
    { key: "cold-start", label: "Cold start and walkaround", url: auction.video_url },
    { key: "repair", label: "Repair", url: auction.repair_video_url },
  ].filter((v): v is { key: string; label: string; url: string } => Boolean(v.url) && videoEmbed(v.url!) !== null);
  const coldStart = videos.find((v) => v.key === "cold-start");

  // A public, redacted copy of an accepted dealer report.
  const hasDocs = Boolean(auction.inspection_report_url) && auction.inspection_type === "authorised_dealer";
  const first = sections[0]?.key ?? (hasDocs ? "docs" : videos.length ? "video" : "exterior");
  const [tab, setTab] = useState(first);
  const videoPanel = useRef<HTMLDivElement>(null);
  /** "Watch cold start" (or "Watch repair video" when that is the only one): opens the Video tab and moves focus into it. */
  const watchVideo = useCallback(() => {
    setTab("video");
    requestAnimationFrame(() => videoPanel.current?.focus());
  }, []);
  const watchLabel = coldStart ? "Watch cold start" : "Watch repair video";
  const watchButton = videos.length ? (
    <button
      type="button"
      data-watch-video=""
      onClick={watchVideo}
      className="inline-flex min-h-11 w-fit items-center gap-2 rounded-full border border-line bg-panel px-4 text-sm font-semibold hover:border-mute focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal"
    >
      <Play className="size-4" aria-hidden /> {watchLabel}
      <span className="sr-only">, opens the Video tab</span>
    </button>
  ) : null;

  // The full-screen viewer goes through every section in order: Exterior, Interior, ...
  const viewerPhotos = useMemo<ViewerPhoto[]>(
    () =>
      sections.flatMap((s) =>
        s.photos.map((src, i) => ({ src, section: s.label, n: i + 1, total: s.photos.length, alt: photoAlt(auction.title, s.label, i, s.photos.length) })),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sections is derived from these
    [auction.title, auction.gallery_urls, auction.before_photos_urls],
  );
  const offsets: Record<string, number> = {};
  sections.reduce((n, s) => ((offsets[s.key] = n), n + s.photos.length), 0);

  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const pushedHash = useRef(false);

  const openViewer = useCallback((flatIndex: number, from: HTMLElement | null) => {
    opener.current = from;
    // A history entry, so the browser's or phone's back button closes the viewer.
    window.history.pushState(window.history.state, "", `#photo-${flatIndex + 1}`);
    pushedHash.current = true;
    setViewerIndex(flatIndex);
  }, []);

  const closeViewer = useCallback(() => {
    if (pushedHash.current) {
      window.history.back(); // the popstate listener below closes it
    } else {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      setViewerIndex(null);
    }
  }, []);

  const changeViewerIndex = useCallback((i: number) => {
    window.history.replaceState(window.history.state, "", `#photo-${i + 1}`);
    setViewerIndex(i);
  }, []);

  useEffect(() => {
    const onPop = () => {
      if (/^#photo-\d+$/.test(window.location.hash)) return;
      pushedHash.current = false;
      setViewerIndex(null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Opened from a link ending in #photo-<n>: show that photo.
  useEffect(() => {
    const m = /^#photo-(\d+)$/.exec(window.location.hash);
    const n = m ? Number(m[1]) : 0;
    if (n >= 1 && n <= viewerPhotos.length) setViewerIndex(n - 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on the first render
  }, []);

  return (
    <Tabs value={tab} onValueChange={setTab} className="w-full">
      <TabsList aria-label="Photo categories">
        {sections.map((s) => (
          <TabsTrigger key={s.key} value={s.key}>
            {s.label} <span className="ml-1 text-mute tabular">{s.photos.length}</span>
          </TabsTrigger>
        ))}
        {videos.length > 0 && <TabsTrigger value="video">Video</TabsTrigger>}
        {hasDocs && <TabsTrigger value="docs">Inspection documents</TabsTrigger>}
      </TabsList>

      {sections.map((s) => (
        <TabsContent key={s.key} value={s.key}>
          {s.key === "before" && (
            <p className="mb-3 rounded-md border border-line bg-panel px-3 py-2 text-sm text-mute">
              Photos of the damage before repair, supplied by the seller.
            </p>
          )}
          <PhotoStrip
            photos={s.photos}
            carTitle={auction.title}
            label={s.label}
            onOpen={(i, from) => openViewer(offsets[s.key]! + i, from)}
            action={watchButton}
          />
        </TabsContent>
      ))}

      {videos.length > 0 && (
        <TabsContent value="video" ref={videoPanel} className="space-y-6">
          {videos.map((v) => (
            <VideoPlayer key={v.key} url={v.url} title={auction.title} label={v.label} headingId={`video-heading-${v.key}`} />
          ))}
        </TabsContent>
      )}

      {hasDocs && (
        <TabsContent value="docs">
          <a
            href={auction.inspection_report_url!}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-3 rounded-lg border border-line bg-panel p-4 hover:border-mute"
          >
            <FileText className="size-8 text-verified" aria-hidden />
            <span>
              <span className="block font-semibold">Dealer inspection report (PDF)</span>
              <span className="text-sm text-mute">
                {auction.inspection_partner_name ?? "Authorised dealer"}
                {auction.inspection_date && `, ${new Date(auction.inspection_date).toLocaleDateString("en-GB")}`}
              </span>
            </span>
          </a>
        </TabsContent>
      )}

      {viewerIndex !== null && viewerPhotos[viewerIndex] ? (
        <PhotoViewer
          photos={viewerPhotos}
          index={viewerIndex}
          carTitle={auction.title}
          onIndexChange={changeViewerIndex}
          onClose={closeViewer}
          onCloseAutoFocus={() => opener.current?.focus({ preventScroll: true })}
        />
      ) : null}
    </Tabs>
  );
}

/** "<car>, <section>, photo <n> of <total>". */
function photoAlt(car: string, section: string, i: number, total: number) {
  return `${car}, ${section}, photo ${i + 1} of ${total}`;
}

/**
 * One section's photos as a native scroll-snap track: one photo per snap point, so a swipe
 * follows the finger and settles on a photo with the browser's own momentum (iOS Safari,
 * Android Chrome). Vertical swipes still scroll the page (the track only claims the
 * horizontal axis). The counter, thumbnails and arrows follow the scroll position; the
 * arrows and thumbnails scroll the track. A tap or click opens the large viewer; a swipe
 * never does, because browsers send no click after a scroll gesture.
 */
function PhotoStrip({
  photos,
  carTitle,
  label,
  onOpen,
  action,
}: {
  photos: string[];
  carTitle: string;
  label: string;
  onOpen: (index: number, from: HTMLElement | null) => void;
  /** Shown right under the photo (the "Watch cold start" button). */
  action?: React.ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const indexRef = useRef(0);
  const photoRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbsRef = useRef<HTMLDivElement>(null);

  /** Scrolls the track to a photo: smoothly, or at once when the visitor prefers reduced motion. */
  const scrollToPhoto = useCallback((i: number) => {
    const track = trackRef.current;
    if (!track) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    track.scrollTo({ left: i * track.clientWidth, behavior: reduced ? "auto" : "smooth" });
  }, []);

  const go = useCallback(
    (d: number) => scrollToPhoto((indexRef.current + d + photos.length) % photos.length),
    [photos.length, scrollToPhoto],
  );

  // The photo in view, from the scroll position: after a swipe, an arrow or a thumbnail.
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const i = Math.min(photos.length - 1, Math.max(0, Math.round(track.scrollLeft / Math.max(1, track.clientWidth))));
      if (i !== indexRef.current) {
        indexRef.current = i;
        setIndex(i);
      }
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    track.addEventListener("scroll", onScroll, { passive: true });
    read(); // a swipe before the page was interactive already moved the track
    // Rotating the phone or resizing the window changes the photo width: stay on the same photo.
    const ro = new ResizeObserver(() => track.scrollTo({ left: indexRef.current * track.clientWidth, behavior: "auto" }));
    ro.observe(track);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      track.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, [photos.length]);

  // Keep the active thumbnail in view.
  useEffect(() => {
    const strip = thumbsRef.current;
    const thumb = strip?.querySelector<HTMLElement>(`[data-thumb="${index}"]`);
    if (strip && thumb) strip.scrollLeft = thumb.offsetLeft - (strip.clientWidth - thumb.offsetWidth) / 2;
  }, [index]);

  return (
    <div className="flex flex-col gap-2">
      <div ref={photoRef} tabIndex={-1} data-gallery-photo="" className="relative overflow-hidden rounded-lg bg-panel outline-none">
        {/* The track scrolls sideways only; the page still scrolls up and down under a finger on it. It is focusable
            (a scrollable region must be reachable without a mouse); ← and → move between photos. */}
        <div
          ref={trackRef}
          tabIndex={0}
          role="group"
          aria-roledescription="carousel"
          aria-label={`${label} photos`}
          data-gallery-track=""
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              e.preventDefault(); // instead of the browser's own sideways scroll
              go(e.key === "ArrowRight" ? 1 : -1);
            }
          }}
          className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain outline-none [scrollbar-width:none] focus-visible:ring-2 focus-visible:ring-signal [&::-webkit-scrollbar]:hidden"
        >
          {/* The buttons and the counter sit in a layer INSIDE the track: sticky, as wide as the track, and
              zero-width in the flow (negative margin). A finger that starts a swipe on a button is still
              on a child of the scrolling track, so it scrolls it; buttons outside the track would swallow
              the swipe. The layer itself lets touches through to the photos (a tap opens the viewer). */}
          <div className="pointer-events-none sticky left-0 z-10 -mr-[100%] w-full shrink-0">
            <button
              type="button"
              onClick={() => onOpen(index, photoRef.current)}
              className="pointer-events-auto absolute left-2 top-2 inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full bg-asphalt/80 px-3 text-xs font-semibold hover:bg-asphalt [@media(pointer:coarse)]:bg-asphalt/60 [@media(pointer:coarse)]:px-0"
            >
              <Maximize2 className="size-4" aria-hidden />
              <span className="[@media(pointer:coarse)]:hidden">Click to enlarge</span>
              <span className="sr-only hidden [@media(pointer:coarse)]:block">Enlarge</span>
              <span className="sr-only">
                {" "}photo {index + 1} of {photos.length}
              </span>
            </button>
            {photos.length > 1 && (
              <>
                <button type="button" onClick={() => go(-1)} aria-label="Previous photo"
                  className="pointer-events-auto absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-asphalt/80 p-2.5 hover:bg-asphalt">
                  <ChevronLeft className="size-5" aria-hidden />
                </button>
                <button type="button" onClick={() => go(1)} aria-label="Next photo"
                  className="pointer-events-auto absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-asphalt/80 p-2.5 hover:bg-asphalt">
                  <ChevronRight className="size-5" aria-hidden />
                </button>
                <span aria-hidden className="absolute bottom-2 right-2 rounded-sm bg-asphalt/80 px-2 py-0.5 text-xs tabular">
                  {index + 1} / {photos.length}
                </span>
              </>
            )}
          </div>
          {photos.map((src, i) => (
            // Clicking or tapping a photo opens the full-screen viewer (the "Click to enlarge"
            // button does the same for keyboards and screen readers).
            <div
              key={src + i}
              data-gallery-slide={i}
              data-active={i === index ? "" : undefined}
              aria-hidden={i === index ? undefined : true}
              className="relative aspect-[3/2] w-full shrink-0 cursor-zoom-in snap-center snap-always"
              onClick={() => onOpen(i, photoRef.current)}
            >
              <Image
                src={src}
                alt={photoAlt(carTitle, label, i, photos.length)}
                fill
                priority={i === 0}
                loading={i === 0 ? undefined : Math.abs(i - index) <= 1 ? "eager" : "lazy"}
                sizes="(min-width: 1024px) 65vw, 100vw"
                draggable={false}
                className="object-cover"
              />
            </div>
          ))}
        </div>
      </div>
      {action}
      {photos.length > 1 && (
        <div ref={thumbsRef} className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:thin]">
          {photos.map((src, i) => (
            <button key={i} type="button" data-thumb={i} onClick={() => scrollToPhoto(i)} aria-label={`Show photo ${i + 1}`}
              aria-current={i === index ? "true" : undefined}
              className={cn("relative aspect-[3/2] w-24 shrink-0 overflow-hidden rounded-md border-2",
                i === index ? "border-signal" : "border-transparent opacity-70 hover:opacity-100")}>
              <Image src={src} alt="" fill sizes="96px" className="object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
