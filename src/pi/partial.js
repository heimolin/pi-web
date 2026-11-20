/**
 * pi streams an assistant message as message_start -> message_update(delta)* -> message_end.
 * The reconnect ring only keeps the last N events, so a browser that attaches mid-turn would
 * otherwise show nothing until the message is committed. Rebuild the in-flight message here so
 * reconnects (and other tabs) can render the partial content immediately.
 */

const CAP = 200_000; // 单条流式消息最多重建的字符数，防止长时间任务占内存

export function startPartial(message = {}) {
  const content = [];
  return {
    id: message?.id || null,
    chars: 0,
    capped: false,
    blocks: new Map(),
    message: {
      role: "assistant",
      content,
      ...(message.provider ? { provider: message.provider } : {}),
      ...(message.model ? { model: message.model } : {}),
      ...(message.thinkingLevel ? { thinkingLevel: message.thinkingLevel } : {}),
    },
  };
}

function blockAt(st, i, kind) {
  let b = st.blocks.get(i);
  if (b) return b;
  b =
    kind === "thinking"
      ? { type: "thinking", thinking: "" }
      : kind === "toolCall"
        ? { type: "toolCall", id: null, name: "", arguments: {} }
        : { type: "text", text: "" };
  st.blocks.set(i, b);
  st.message.content.push(b);
  return b;
}

function clip(st, s) {
  const v = String(s ?? "");
  if (v.length <= CAP) return v;
  st.capped = true;
  return `${v.slice(0, CAP)}\n…（流式预览已截断，完整内容在消息提交后显示）`;
}

function addDelta(st, b, delta) {
  if (st.capped) return;
  const key = b.type === "thinking" ? "thinking" : "text";
  const d = String(delta ?? "");
  b[key] += d;
  st.chars += d.length;
  if (st.chars > CAP) {
    st.capped = true;
    b[key] = `${b[key].slice(0, CAP)}\n…（流式预览已截断，完整内容在消息提交后显示）`;
  }
}

/** Apply one `assistantMessageEvent` (text/thinking/toolcall streaming) to the snapshot. */
export function applyAssistantEvent(st, ev) {
  if (!st || !ev || typeof ev !== "object") return;
  const i = Number(ev.contentIndex ?? 0);
  switch (ev.type) {
    case "text_start":
      blockAt(st, i, "text");
      break;
    case "text_delta":
      addDelta(st, blockAt(st, i, "text"), ev.delta);
      break;
    case "text_end":
      if (typeof ev.content === "string") {
        const b = blockAt(st, i, "text");
        b.text = clip(st, ev.content);
      }
      break;
    case "thinking_start":
      blockAt(st, i, "thinking");
      break;
    case "thinking_delta":
      addDelta(st, blockAt(st, i, "thinking"), ev.delta);
      break;
    case "thinking_end":
      if (typeof ev.content === "string") {
        const b = blockAt(st, i, "thinking");
        b.thinking = clip(st, ev.content);
      }
      break;
    case "toolcall_start": {
      const b = blockAt(st, i, "toolCall");
      if (ev.id) b.id = ev.id;
      if (ev.toolName) b.name = ev.toolName;
      break;
    }
    case "toolcall_delta":
      break;
    case "toolcall_end": {
      const tc = ev.toolCall;
      if (tc) {
        const b = blockAt(st, i, "toolCall");
        b.id = tc.id ?? b.id;
        b.name = tc.name ?? b.name;
        b.arguments = tc.arguments ?? b.arguments;
      }
      break;
    }
    default:
      break;
  }
}
