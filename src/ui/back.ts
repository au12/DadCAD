// The phone's Back gesture (and the browser's Back button) steps back through what's open instead of leaving DadCAD:
// the keypad, then a menu or dialog, then the tool in hand, then the sketch (asking first if it has changes). One
// spare history entry sits on top of the page; Back uses it up, DadCAD closes the topmost thing and puts it back. With
// nothing left to close, Back leaves as it always did.

let installed = false;
const MARK = { dadcadBack: 1 };

/** `step` closes the topmost thing open and says whether there was one */
export function installBack(step: () => boolean) {
  if (installed || typeof history === "undefined" || typeof window === "undefined") return;
  installed = true;
  const arm = () => { try { history.pushState(MARK, "", location.href); } catch { /* sandboxed frame: no history */ } };
  if (!(history.state && history.state.dadcadBack)) arm();
  window.addEventListener("popstate", (e) => {
    // (our own spare entry coming back into view after a forward step: nothing to do)
    if (e.state && e.state.dadcadBack) return;
    let handled = false;
    try { handled = step(); } catch (err) { console.warn(err); handled = true; }
    if (handled) arm();
    else history.back();
  });
}
