// Area 53: code scanning fixes (DECISIONS.md point 56): the listing video link, the markup stripper and the
// pre-launch gate's password check and cookie. Pure functions, no browser.
import { test, expect } from "@playwright/test";
import { videoEmbed } from "../../lib/video-embed";
import { stripHtmlComments, stripHtmlTags } from "../../lib/strip-html";
import { constantTimeEqual, hasPreviewAccess, previewCookieValue } from "../../lib/prelaunch";

test.describe("video embed", () => {
  test("YouTube and Vimeo links become embeds we build from the id", () => {
    const yt = (src: string) => ({ provider: "YouTube", src });
    const id = "dQw4w9WgXcQ";
    const embed = `https://www.youtube-nocookie.com/embed/${id}`;
    for (const url of [
      `https://youtube.com/watch?v=${id}`, `https://www.youtube.com/watch?v=${id}&t=10`, `https://m.youtube.com/watch?v=${id}`,
      `https://youtu.be/${id}?si=abc`, `https://youtube-nocookie.com/embed/${id}`, `https://www.youtube.com/shorts/${id}`,
    ]) expect(videoEmbed(url), url).toEqual(yt(embed));
    for (const url of ["https://vimeo.com/123456789", "https://player.vimeo.com/video/123456789", "https://vimeo.com/123456789/abcdef12"]) {
      expect(videoEmbed(url), url).toEqual({ provider: "Vimeo", src: "https://player.vimeo.com/video/123456789" });
    }
  });

  test("everything else is refused", () => {
    const id = "dQw4w9WgXcQ";
    for (const url of [
      `https://youtube.com.evil.com/watch?v=${id}`, `https://evil.com/?youtube.com`, `https://evil.com/watch?v=${id}#youtube.com`,
      `https://notyoutube.com/watch?v=${id}`, `https://evil.com/youtu.be/${id}`, `https://youtu.be.evil.com/${id}`,
      `https://vimeo.com.evil.com/123456789`, `https://evilvimeo.com/123456789`, `https://evil.com/?vimeo.com/123456789`,
      `http://www.youtube.com/watch?v=${id}`, `javascript:alert(1)`, `data:text/html,<script>`, `//youtube.com/watch?v=${id}`,
      `https://user:pw@www.youtube.com/watch?v=${id}`, `https://www.youtube.com:8443/watch?v=${id}`,
      `https://www.youtube.com/watch?v=${id}%22onload%3D`, `https://www.youtube.com/watch?v=a"b`, `https://www.youtube.com/watch`,
      `https://vimeo.com/abc`, `https://example.com/video.mp4`, "", "not a url",
    ]) expect(videoEmbed(url), url).toBeNull();
  });
});

test.describe("markup stripper", () => {
  test("leaves no tag behind, however they are nested", () => {
    for (const input of ["<scr<b>ipt>alert(1)</scr</b>ipt>", "<<b>script>x", "<<b><b>script>", "a <!-- x --> b", "<!-<!-- x -->- y -->", "<a href='x'>t</a>", "<p"]) {
      const out = stripHtmlTags(input);
      expect(out, input).not.toMatch(/<[A-Za-z/!]/);
      expect(stripHtmlComments(input), input).not.toContain("<!--");
    }
    expect(stripHtmlTags("<p>1 < 2 and <b>bold</b></p>")).toBe("1 < 2 and bold");
    expect(stripHtmlComments("a<!-- x -->b<!-- y")).toBe("ab");
  });

  test("nesting deeper than the repeat limit still leaves no comment opener", () => {
    const deep = "<!".repeat(80) + "--" + "-->".repeat(80);
    expect(stripHtmlComments(deep)).not.toContain("<!--");
    expect(stripHtmlTags(deep)).not.toMatch(/<[A-Za-z/!]/);
  });
});

test.describe("pre-launch cookie", () => {
  const saved = { ...process.env };
  test.afterEach(() => { process.env = { ...saved }; });

  test("is signed with the server's secret, not the password alone", async () => {
    process.env.CRON_SECRET = "secret-one";
    const cookie = await previewCookieValue("pw-correct");
    expect(await hasPreviewAccess(cookie, "pw-correct")).toBe(true);
    expect(await hasPreviewAccess(cookie, "pw-other")).toBe(false);
    // Another server secret: the same password gives another signature, so the cookie can't be rebuilt from the password.
    process.env.CRON_SECRET = "secret-two";
    expect(await hasPreviewAccess(cookie, "pw-correct")).toBe(false);
    expect(await previewCookieValue("pw-correct", 0)).not.toBe(cookie);
  });

  test("with no server secret nothing is accepted", async () => {
    delete process.env.CRON_SECRET; delete process.env.SUPABASE_SERVICE_ROLE_KEY; delete process.env.PRELAUNCH_COOKIE_SECRET;
    expect(await hasPreviewAccess(await previewCookieValue("pw-correct"), "pw-correct")).toBe(false);
  });

  test("an expired or tampered cookie is refused", async () => {
    process.env.CRON_SECRET = "secret-one";
    const old = await previewCookieValue("pw", Date.now() - 40 * 24 * 3600 * 1000);
    expect(await hasPreviewAccess(old, "pw")).toBe(false);
    const fresh = await previewCookieValue("pw");
    const [exp, sig] = fresh.split(".");
    expect(await hasPreviewAccess(`${Number(exp) + 1000}.${sig}`, "pw")).toBe(false);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abc")).toBe(true);
  });
});
