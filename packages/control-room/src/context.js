// Three.js restores its renderer first. Rebuild our GPU-only resources on the
// next visible frame, even if the canvas was hidden during restoration.
// After a crash the browser may never restore this canvas: `onGone` is called once when it has been lost for `patience` ms.
export function watchContext(canvas, view, { patience = Infinity, onGone } = {}) {
  let lostAt = null, lost = false, rebuild = false, sized = false;
  function onLoss(event) {
    event.preventDefault();
    lost = true;
  }
  function onRestore() {
    lost = false;
    lostAt = null;
    rebuild = true;
  }
  canvas.addEventListener('webglcontextlost', onLoss);
  canvas.addEventListener('webglcontextrestored', onRestore);
  const visible = () => canvas.clientWidth > 0 && canvas.clientHeight > 0;
  return {
    resize() {
      sized = !lost && !rebuild && visible();
      if (sized) view.resize();
    },
    ready(now = 0) {
      if (lost && lostAt !== Infinity) {
        lostAt ??= now;
        if (now - lostAt >= patience) {
          lostAt = Infinity;
          onGone?.();
        }
      }
      if (lost || !visible()) return false;
      if (rebuild) {
        view.restore();
        rebuild = false;
      } else if (!sized) {
        view.resize();
      }
      sized = true;
      return true;
    },
    dispose() {
      canvas.removeEventListener('webglcontextlost', onLoss);
      canvas.removeEventListener('webglcontextrestored', onRestore);
    },
  };
}
