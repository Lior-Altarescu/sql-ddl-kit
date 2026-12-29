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
