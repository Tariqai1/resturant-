export function menuImage(src: string, width = 480) {
  if (/^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/v\d+\//.test(src)) {
    return src.replace("/upload/", "/upload/f_auto,q_auto,c_limit,w_" + width + "/");
  }
  if (src.startsWith("https://images.unsplash.com/")) {
    const url = new URL(src);
    if (!url.searchParams.has("s")) {
      url.searchParams.set("auto","format");
      url.searchParams.set("w", String(Math.min(Number(url.searchParams.get("w")) || width,width)));
      return url.href;
    }
  }
  return src;
}
