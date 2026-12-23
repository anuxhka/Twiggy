// Apply the saved theme before first paint so a dark page never flashes white (logic mirrors src/theme.ts).
(function () {
  try {
    var p = localStorage.getItem("twiggy-theme");
    var dark = p === "dark" || (p !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    if (dark) document.documentElement.classList.add("dark");
    if (p === "light" || p === "dark") {
      var c = p === "dark" ? "#150f0c" : "#fafaf9";
      document.querySelectorAll('meta[name="theme-color"]').forEach(function (m) { m.content = c; });
    }
  } catch (e) {}
})();
