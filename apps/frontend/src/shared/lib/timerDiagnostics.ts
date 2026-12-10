import { diagnosticUser, diagnosticViewport, recordDiagnostic } from "./diagnostics";
import type { ControlPosition, DiagnosticEvent, TimerView } from "./diagnostics";

export type TimerAction = {
  id: number;
  owner: number | null;
  source: NonNullable<DiagnosticEvent["source"]>;
  target?: string;
  point?: { x: number; y: number };
};

let nextId = 0;

export function newTimerAction(source: TimerAction["source"], target?: string): TimerAction {
  return { id: ++nextId, owner: diagnosticUser(), source, target };
}

export function traceTimer(action: TimerAction, event: Omit<DiagnosticEvent, "at">) {
  if (action.owner !== diagnosticUser()) return;
  recordDiagnostic({ action_id: action.id, source: action.source, target: action.target, ...event }, action.owner);
}

function control(element: EventTarget | null) {
  return element instanceof Element ? element.closest<HTMLElement>("[data-timer-control]") : null;
}

function controlName(element: EventTarget | null) {
  return control(element)?.dataset.timerControl ?? "other";
}

function hit(x: number, y: number) {
  return controlName(document.elementFromPoint(x, y));
}

type Gesture = {
  id: number;
  action: TimerAction;
  input: DiagnosticEvent["input_type"];
};

export function captureTimerInput(dialogAction: () => TimerAction | undefined) {
  const pending = new Map<number, Gesture>();
  const releases = new Map<number, Gesture & { at: number; target: string }>();
  const clicks = new WeakMap<Event, TimerAction>();
  let keyTarget: EventTarget | null = null;

  function pointer(event: PointerEvent) {
    let gesture = pending.get(event.pointerId);
    if (event.type === "pointerdown") {
      keyTarget = null;
      releases.delete(event.pointerId);
      if (!(event.target instanceof Element && event.target.closest("[data-timer-surface]"))) return;
      const action = dialogAction() ?? newTimerAction("button", controlName(event.target));
      const type = event.pointerType;
      gesture = { id: ++nextId, action, input: type === "touch" || type === "pen" || type === "mouse" ? type : "unknown" };
      pending.set(event.pointerId, gesture);
    }
    if (!gesture) return;
    const phase = event.type === "pointerdown" ? "down" : event.type === "pointerup" ? "up" : "cancel";
    const target = control(event.target);
    traceTimer(gesture.action, {
      kind: "timer_pointer", phase, gesture_id: gesture.id, input_type: gesture.input,
      x: Math.round(event.clientX), y: Math.round(event.clientY), scroll_y: Math.round(window.scrollY),
      target: controlName(event.target), hit: hit(event.clientX, event.clientY),
      blocked: target instanceof HTMLButtonElement ? target.disabled : undefined,
      viewport: phase === "down" ? diagnosticViewport() : undefined,
    });
    if (phase !== "down") pending.delete(event.pointerId);
    if (phase === "up") {
      for (const [id, release] of releases) {
        if (event.timeStamp - release.at > 1000) releases.delete(id);
      }
      releases.set(event.pointerId, { ...gesture, at: event.timeStamp, target: controlName(event.target) });
    }
  }

  function keydown(event: KeyboardEvent) {
    keyTarget = control(event.target) && (event.key === "Enter" || event.key === " ") ? event.target : null;
  }

  function click(event: MouseEvent) {
    const button = control(event.target);
    if (!button) return;
    const target = controlName(button);
    let release;
    if (event.detail > 0) {
      // Older browsers deliver MouseEvent for click without pointerId
      const pointerId = "pointerId" in event ? Number(event.pointerId) : undefined;
      release = pointerId === undefined
        ? [...releases.values()].reverse().find(item => item.target === target)
        : releases.get(pointerId);
      if (release && (event.timeStamp - release.at > 1000 || release.action.owner !== diagnosticUser())) release = undefined;
    }
    releases.clear();
    const dialog = dialogAction();
    const action = dialog ?? release?.action ?? newTimerAction("button", target);
    if (!dialog) {
      action.target = target;
      if (event.detail > 0) action.point = { x: Math.round(event.clientX), y: Math.round(event.clientY) };
    }
    clicks.set(event, action);
    traceTimer(action, {
      kind: "timer_pointer", phase: "click", gesture_id: release?.id,
      target, input_type: release?.input ?? (event.target === keyTarget ? "keyboard" : "unknown"),
      x: event.detail ? Math.round(event.clientX) : undefined,
      y: event.detail ? Math.round(event.clientY) : undefined,
      hit: event.detail ? hit(event.clientX, event.clientY) : undefined,
      scroll_y: Math.round(window.scrollY),
    });
    keyTarget = null;
  }

  function attach() {
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("pointerup", pointer, true);
    document.addEventListener("pointercancel", pointer, true);
    document.addEventListener("click", click, true);
    document.addEventListener("keydown", keydown, true);
  }

  function detach() {
    document.removeEventListener("pointerdown", pointer, true);
    document.removeEventListener("pointerup", pointer, true);
    document.removeEventListener("pointercancel", pointer, true);
    document.removeEventListener("click", click, true);
    document.removeEventListener("keydown", keydown, true);
    pending.clear();
    releases.clear();
    keyTarget = null;
  }
  return { attach, detach, actionFor: (event?: MouseEvent) => event && clicks.get(event) };
}

function position(element: HTMLElement | null, viewport: ReturnType<typeof diagnosticViewport>): ControlPosition | undefined {
  if (!element) return undefined;
  const rect = element.getBoundingClientRect();
  const visible = rect.height > 0 && rect.width > 0 && rect.bottom > viewport.offset_y
    && rect.top < viewport.offset_y + viewport.height && rect.right > viewport.offset_x
    && rect.left < viewport.offset_x + viewport.width;
  return { target: controlName(element), x: Math.round(rect.left), y: Math.round(rect.top),
    width: Math.round(rect.width), height: Math.round(rect.height), visible };
}

export function traceTimerView(
  action: TimerAction, phase: DiagnosticEvent["phase"], filter: TimerView["filter"],
  expanded: Record<string, boolean>, active: string | null, requestedY?: number,
) {
  if (action.owner === null || action.owner !== diagnosticUser()) return;
  const panel = document.querySelector<HTMLElement>(".worker-panel");
  if (!panel) return;
  const viewport = diagnosticViewport();
  const buttons = panel.querySelectorAll<HTMLElement>("[data-timer-control]");
  let firstVisible: ControlPosition | undefined;
  let selected: ControlPosition | undefined;
  let preparation: ControlPosition | undefined;
  let highlighted: string | undefined;
  let activePosition: ControlPosition | undefined;
  for (const button of buttons) {
    const name = button.dataset.timerControl;
    if (button.classList.contains("worker-timer-button--active")) highlighted = name;
    if (name === active) activePosition = position(button, viewport);
    if (name === action.target) selected = position(button, viewport);
    if (name === "worker:preparation") preparation = position(button, viewport);
    if (!firstVisible && (name?.startsWith("group:") || name?.startsWith("worker:operation:"))) {
      const row = position(button, viewport);
      if (row?.visible) firstVisible = row;
    }
  }
  const expandedOrders = Object.keys(expanded).filter(key => expanded[key]).map(Number);
  traceTimer(action, {
    kind: "timer_view", phase, viewport, previous: active ?? undefined,
    view: {
      scroll_y: Math.round(window.scrollY), requested_y: requestedY, filter, first_visible: firstVisible,
      selected, preparation, highlighted, active: activePosition, at_click_point: action.point && hit(action.point.x, action.point.y),
      expanded_orders: expandedOrders.slice(0, 100), expanded_count: expandedOrders.length,
    },
  });
}
