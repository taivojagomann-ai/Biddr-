/**
 * The listing video: a YouTube or Vimeo link becomes an embed address that WE build from the extracted video id.
 * Only https and these exact host names are accepted; anything else (youtube.com.evil.com, evil.com/?youtube.com,
 * a plain file, http:) gives null and no player is shown.
 */
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtube-nocookie.com"]);
const VIMEO_HOSTS = new Set(["vimeo.com", "player.vimeo.com"]);
const YOUTUBE_ID = /^[A-Za-z0-9_-]{6,20}$/;
const VIMEO_ID = /^\d{5,12}$/;

export type VideoEmbed = { provider: "YouTube" | "Vimeo"; src: string };

export function videoEmbed(raw: string): VideoEmbed | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split("/").filter(Boolean);

  if (YOUTUBE_HOSTS.has(host)) {
    // watch?v=ID, or /embed/ID, /shorts/ID, /live/ID, /v/ID
    const id = parts.length === 1 && parts[0] === "watch" ? u.searchParams.get("v") : parts.length === 2 && ["embed", "shorts", "live", "v"].includes(parts[0]!) ? parts[1] : null;
    return id && YOUTUBE_ID.test(id) ? { provider: "YouTube", src: `https://www.youtube-nocookie.com/embed/${id}` } : null;
  }
  if (host === "youtu.be") {
    const id = parts.length === 1 ? parts[0] : null;
    return id && YOUTUBE_ID.test(id) ? { provider: "YouTube", src: `https://www.youtube-nocookie.com/embed/${id}` } : null;
  }
  if (VIMEO_HOSTS.has(host)) {
    // vimeo.com/ID, vimeo.com/ID/HASH, player.vimeo.com/video/ID
    const id = host === "player.vimeo.com" ? (parts[0] === "video" ? parts[1] : null) : parts[0];
    return id && VIMEO_ID.test(id) ? { provider: "Vimeo", src: `https://player.vimeo.com/video/${id}` } : null;
  }
  return null;
}
