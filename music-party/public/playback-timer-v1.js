// One-shot alarms only. Repeating tasks rearm after the page handles each tick.
const alarms = new Map();
self.onmessage = ({ data: { id, deadline } }) => {
  clearTimeout(alarms.get(id));
  alarms.delete(id);
  if (deadline == null) return;
  const now = performance.timeOrigin + performance.now();
  alarms.set(id, setTimeout(() => {
    alarms.delete(id);
    self.postMessage(id);
  }, Math.max(0, Math.ceil(deadline - now))));
};
