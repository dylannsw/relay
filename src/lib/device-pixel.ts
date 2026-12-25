/**
 * Keeps --device-px on <html> at the size of one screen pixel, so styles can round a size to whole ones
 * (`h-control` in styles.css). At 165% scaling a 30px control is 49.5 screen pixels, and is drawn 49 or 50
 * tall depending on where it lands, so two of them side by side don't match.
 */
export function initDevicePixel() {
  const set = () => {
    document.documentElement.style.setProperty("--device-px", `${1 / window.devicePixelRatio}px`);
    // The scaling changes with the display the window is on, and with Windows' own setting.
    matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener("change", set, { once: true });
  };
  set();
}
