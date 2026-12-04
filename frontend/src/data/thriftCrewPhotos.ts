// The order here is shared by the moving strip and the full-screen viewer.
function photo(original: string, preview: string, width: number, height: number) {
  return {
    url: new URL(`../../../thriftcrew/${original}`, import.meta.url).href,
    preview: new URL(`../assets/thriftcrew/${preview}`, import.meta.url).href,
    width,
    height,
  };
}

export const thriftCrewPhotos = [
  photo('community-store-browsing.jpg', 'community-store-browsing.jpg', 581, 1024),
  photo('community-rooftop-crew.jpg', 'community-rooftop-crew.jpg', 1024, 768),
  photo('WhatsApp Image 2026-12-02 at 10.56.36 AM.jpeg', 'crew-01.webp', 960, 1280),
  photo('WhatsApp Image 2026-12-02 at 10.56.38 AM.jpeg', 'crew-02.webp', 1280, 960),
  photo('WhatsApp Image 2026-12-02 at 10.56.40 AM.jpeg', 'crew-03.webp', 1280, 960),
  photo('WhatsApp Image 2026-12-02 at 10.56.41 AM.jpeg', 'crew-04.webp', 960, 1280),
  photo('WhatsApp Image 2026-12-02 at 10.56.42 AM (1).jpeg', 'crew-05.webp', 1280, 960),
  photo('WhatsApp Image 2026-12-02 at 10.56.42 AM.jpeg', 'crew-06.webp', 960, 1280),
  photo('WhatsApp Image 2026-12-02 at 10.56.43 AM (1).jpeg', 'crew-07.webp', 1280, 960),
  photo('WhatsApp Image 2026-12-02 at 10.56.43 AM (2).jpeg', 'crew-08.webp', 960, 1280),
  photo('WhatsApp Image 2026-12-02 at 10.56.43 AM.jpeg', 'crew-09.webp', 960, 1280),
].map((item, index) => ({ ...item, alt: `CircleUp community look ${index + 1}` }));
