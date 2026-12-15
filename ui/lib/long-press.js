// Android raises 'contextmenu' on a long press; iPhones and iPads do not, so
// raise it for them.

const APPLE_TOUCH = /iP(hone|ad|od)/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export function enableLongPress() {
  if (!APPLE_TOUCH) return;
  let timer = 0;
  let start = null;
  const cancel = () => clearTimeout(timer);

  addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'touch') return;
    start = { x: event.clientX, y: event.clientY };
    timer = setTimeout(() => {
      // The finger lifting afterwards must not also open or play the item.
      addEventListener('click', (click) => {
        click.preventDefault();
        click.stopPropagation();
      }, { capture: true, once: true });
      event.target.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: start.x, clientY: start.y,
      }));
    }, 500);
  }, true);
  addEventListener('pointermove', (event) => {
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) cancel();
  }, true);
  addEventListener('pointerup', cancel, true);
  addEventListener('pointercancel', cancel, true);
}
