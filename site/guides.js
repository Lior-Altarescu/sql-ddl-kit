const menu = document.querySelector(".reader nav details");
const narrow = matchMedia("(max-width: 820px)");
function resizeMenu() {
  menu.open = !narrow.matches;
}
resizeMenu();
narrow.addEventListener("change", resizeMenu);
for (const link of menu.querySelectorAll("a")) {
  if (link.pathname === location.pathname.replace(/\/$/, "/index.html"))
    link.setAttribute("aria-current", "page");
}
// Keep short examples out of the tab order, even when the viewport changes.
const overflow = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    if (target.scrollWidth > target.clientWidth) target.tabIndex = 0;
    else target.removeAttribute("tabindex");
  }
});
for (const block of document.querySelectorAll("#article pre, #article table")) {
  overflow.observe(block);
}
for (const pre of document.querySelectorAll("#article pre")) {
  const button = document.createElement("button");
  button.textContent = "Copy";
  button.className = "copy-code";
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent);
      button.textContent = "Copied";
    } catch {
      window.getSelection().selectAllChildren(pre);
      button.textContent = "Selected";
    }
    setTimeout(() => {
      button.textContent = "Copy";
    }, 2000);
  };
  pre.before(button);
}
const search = document.getElementById("search");
const query = document.getElementById("query");
const matches = document.getElementById("matches");
const hits = document.getElementById("hits");
search.hidden = false;
let index;
async function updateSearch() {
  hits.replaceChildren();
  const term = query.value.trim().toLowerCase();
  menu.hidden = !!term;
  matches.textContent = "";
  if (!term) return;
  matches.textContent = "Searching…";
  try {
    index ??= fetch("../search.json").then((response) => response.json());
    const items = await index;
    if (term !== query.value.trim().toLowerCase()) return;
    hits.replaceChildren();
    const words = [...new Set(term.split(/\s+/))];
    const results = items
      .filter(({ title, text, href }) => {
        const full = (
          title +
          " " +
          href.replaceAll("-", " ") +
          " " +
          text
        ).toLowerCase();
        return words.every((word) => full.includes(word));
      })
      .sort(
        (a, b) =>
          Number(b.title.toLowerCase().includes(term)) -
          Number(a.title.toLowerCase().includes(term)),
      );
    matches.textContent = results.length
      ? results.length + (results.length === 1 ? " guide" : " guides")
      : "No matches. Try a shorter search.";
    for (const { title, text, href } of results) {
      const link = document.createElement("a");
      link.href = href;
      link.textContent = title;
      const snippet = document.createElement("small");
      const start = Math.max(0, text.toLowerCase().indexOf(words[0]) - 28);
      snippet.textContent =
        (start ? "…" : "") +
        text.slice(start, start + 90) +
        (text.length > start + 90 ? "…" : "");
      link.append(snippet);
      hits.append(link);
    }
  } catch {
    index = undefined;
    menu.hidden = false;
    matches.textContent = "Search unavailable. Browse the guides below.";
  }
}
query.oninput = updateSearch;
if (query.value) updateSearch();
query.onkeydown = (e) => {
  if (e.key === "Escape") {
    query.value = "";
    updateSearch();
  }
  if (e.key === "Enter") hits.querySelector("a")?.click();
};
