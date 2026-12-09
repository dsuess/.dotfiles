// Producer-owned display state only. Never use these events to admit execution.
export const PREPARATION_EVENT = "pi:preparation";
export function preparation(pi, owner, state) {
  pi.events?.emit(PREPARATION_EVENT, { owner, state });
}
export function preparationLabel(states) {
  return [...states].sort(([a], [b]) => (a === "prompt" ? -1 : b === "prompt" ? 1 : 0)).filter(([, state]) => state).map(([owner, state]) => `${owner}: ${state}`).join(" · ");
}

// Observe the public MCP transport contract, including empty tool sets. Opening a
// channel is not connection completion: initialize and tool enumeration must finish.
export function observeConnection(transport, changed) {
  const requests = new Map();
  const send = transport.send.bind(transport);
  transport.send = async (message, options) => {
    if (message.id !== undefined && ["initialize", "tools/list"].includes(message.method)) requests.set(message.id, message.method);
    return send(message, options);
  };
  transport.onMessage(message => {
    const method = requests.get(message.id);
    if (!method) return;
    requests.delete(message.id);
    if (message.error) changed("unavailable");
    else if ((method === "initialize" && !message.result?.capabilities?.tools) ||
      (method === "tools/list" && !message.result?.nextCursor)) changed("connected");
  });
  transport.onError(() => changed("unavailable"));
  transport.onClose(() => changed("unavailable"));
}
