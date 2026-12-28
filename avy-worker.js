// Runs the slide-path tracing off the main thread so the map stays smooth.
importScripts('avy-core.js');
onmessage = ({ data: d }) => {
  const r = AVY.overhead(d.e, d.trees, d.N, d.res, d.crop, d.zone, d.paths);
  postMessage({ id: d.id, r }, [r.buffer]);
};
