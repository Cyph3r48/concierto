// Three.js restores its renderer first. Rebuild our GPU-only resources on the
// next visible frame, even if the canvas was hidden during restoration.
export function watchContext(canvas, view) {
  let lost = false, rebuild = false, sized = false;
  function onLoss(event) {
    event.preventDefault();
    lost = true;
  }
  function onRestore() {
    lost = false;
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
    ready() {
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
