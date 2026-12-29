const home = "https://lior-altarescu.github.io/sql-ddl-kit/";
const escape = (s) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
export function metadata(title, description, path = "") {
  const url = home + path;
  const image = home + "social.png";
  const alt =
    "SQL DDL Kit — linked authors and books tables with a new status column";
  const tags = {
    "og:type": path ? "article" : "website",
    "og:site_name": "SQL DDL Kit",
    "og:title": title,
    "og:description": description,
    "og:url": url,
    "og:image": image,
    "og:image:type": "image/png",
    "og:image:width": "1200",
    "og:image:height": "630",
    "og:image:alt": alt,
  };
  return [
    "<title>" + escape(title) + "</title>",
    '<link rel="canonical" href="' + url + '" />',
    ...Object.entries(tags).map(
      ([key, value]) =>
        '<meta property="' + key + '" content="' + escape(value) + '" />',
    ),
    ...Object.entries({
      description,
      "twitter:card": "summary_large_image",
      "twitter:title": title,
      "twitter:description": description,
      "twitter:image": image,
      "twitter:image:alt": alt,
    }).map(
      ([key, value]) =>
        '<meta name="' + key + '" content="' + escape(value) + '" />',
    ),
  ].join("\n    ");
}
