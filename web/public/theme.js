// Applies the chosen theme before the page is painted, and again when another tab changes it.
function applyLook() {
  for (const kind of ["theme", "mode"]) {
    document.documentElement.dataset[kind] = localStorage.getItem(`argon-${kind}`) ?? "";
  }
}
applyLook();
addEventListener("storage", applyLook);
