export type ControlPosition = {
  target: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
};

export type TimerView = {
  scroll_y: number;
  requested_y?: number;
  filter: "in_work" | "hidden" | "completed";
  first_visible?: ControlPosition;
  selected?: ControlPosition;
  preparation?: ControlPosition;
  highlighted?: string;
  active?: ControlPosition;
  at_click_point?: string;
  expanded_orders: number[];
  expanded_count: number;
};

export type DiagnosticEvent = {
  at: number;
  page_id?: string;
  seq?: number;
  elapsed_ms?: number;
  kind: "request" | "timer_click" | "timer_state" | "js_error" | "unhandled_rejection" | "console_error" | "online" | "offline" | "page_open"
    | "page_context" | "timer_pointer" | "timer_decision" | "timer_view" | "timer_command";
  action_id?: number;
  gesture_id?: number;
  phase?: "down" | "up" | "cancel" | "click" | "opened" | "confirmed" | "continued"
    | "dismissed" | "invalidated" | "before_refresh" | "loading" | "refreshed"
    | "restored" | "rendered" | "sent" | "applied" | "discarded" | "visibility"
    | "resize" | "orientation" | "pageshow" | "pagehide";
  source?: "button" | "confirmation" | "refresh" | "start_day" | "end_day" | "assignment";
  reason?: "no_shift" | "busy" | "active" | "unavailable" | "dialog_open";
  input_type?: "touch" | "mouse" | "pen" | "keyboard" | "unknown";
  x?: number;
  y?: number;
  scroll_y?: number;
  target?: string;
  hit?: string;
  previous?: string;
  view?: TimerView;
  viewport?: ReturnType<typeof diagnosticViewport>;
  browser?: string;
  build?: string;
  path?: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  status?: number;
  duration_ms?: number;
  request_id?: string;
  order_id?: number;
  operation_id?: number;
  timer_type?: "preparation" | "operation" | "break" | "idle";
  timer_started_at?: number;
  blocked?: boolean;
  line?: number;
  column?: number;
};

type Report = {
  owner_user_id: number;
  report_key: string;
  captured_at: number;
  window_start: number;
  build: string;
  viewport_width: number;
  viewport_height: number;
  events: DiagnosticEvent[];
};
type StoredEvent = DiagnosticEvent & { userId: number; id?: number };
const DAY = 86400000;
let userId: number | null = null;
let database: Promise<IDBDatabase> | null = null;
let queue: Promise<void> = Promise.resolve();
let storageFailed = false;
let initialized = false;

function diagnosticId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

const pageId = diagnosticId();
let sequence = 0;

export function diagnosticViewport() {
  const visual = window.visualViewport;
  return {
    width: Math.round(visual?.width ?? window.innerWidth),
    height: Math.round(visual?.height ?? window.innerHeight),
    scale: visual?.scale || 1,
    offset_x: Math.round(visual?.offsetLeft ?? 0),
    offset_y: Math.round(visual?.offsetTop ?? 0),
    orientation: window.innerWidth > window.innerHeight ? "landscape" : "portrait",
    visible: globalThis.document?.visibilityState !== "hidden",
    online: globalThis.navigator?.onLine ?? true,
  };
}

function browserVersion() {
  const agent = navigator.userAgent;
  const match = /(EdgiOS|EdgA?|Firefox|FxiOS|CriOS|Chrome|Version)\/(\d{1,6})/.exec(
    agent.match(/(?:EdgiOS|EdgA?|Firefox|FxiOS|CriOS)\/\d+/)?.[0] ?? agent,
  );
  if (!match) return "unknown";
  return (match[1] === "Version" ? "Safari" : match[1]) + "/" + match[2];
}

function openDatabase(): Promise<IDBDatabase> {
  if (!database) {
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open("flowcraft-diagnostics", 1);
      request.onupgradeneeded = () => {
        const events = request.result.createObjectStore("events", { keyPath: "id", autoIncrement: true });
        events.createIndex("at", "at");
        events.createIndex("userAt", ["userId", "at"]);
        request.result.createObjectStore("pending", { keyPath: "owner_user_id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("Хранилище диагностики занято другой вкладкой."));
    });
  }
  return database;
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function readResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function diagnosticUser(): number | null { return userId; }

export function setDiagnosticUser(value: number | null): void {
  userId = value;
  if (value !== null) recordDiagnostic({
    kind: "page_open", build: __APP_BUILD__, browser: browserVersion(), viewport: diagnosticViewport(),
  });
  if (initialized) return;
  initialized = true;
  window.addEventListener("error", (event) => recordDiagnostic({ kind: "js_error", line: event.lineno || 0, column: event.colno || 0 }));
  window.addEventListener("unhandledrejection", () => recordDiagnostic({ kind: "unhandled_rejection" }));
  window.addEventListener("online", () => recordDiagnostic({ kind: "online" }));
  window.addEventListener("offline", () => recordDiagnostic({ kind: "offline" }));
  function context(phase: DiagnosticEvent["phase"]) {
    if (userId !== null) recordDiagnostic({ kind: "page_context", phase, viewport: diagnosticViewport() });
  }
  globalThis.document?.addEventListener("visibilitychange", () => context("visibility"));
  window.addEventListener("pageshow", () => context("pageshow"));
  window.addEventListener("pagehide", () => context("pagehide"));
  window.addEventListener("orientationchange", () => context("orientation"));
  let resizeTimeout: number | undefined;
  function resized() {
    window.clearTimeout(resizeTimeout);
    resizeTimeout = window.setTimeout(() => context("resize"), 150);
  }
  window.addEventListener("resize", resized);
  window.visualViewport?.addEventListener("resize", resized);
  const original = console.error;
  console.error = (...args: unknown[]) => {
    recordDiagnostic({ kind: "console_error" });
    original.apply(console, args);
  };
}

export function recordDiagnostic(event: Omit<DiagnosticEvent, "at">, owner = userId): void {
  if (owner === null) return;
  const entry = {
    ...event, at: Date.now(), userId: owner, page_id: pageId,
    seq: ++sequence, elapsed_ms: Math.round(performance.now()),
  };
  queue = queue.then(async () => {
    const db = await openDatabase();
    const transaction = db.transaction("events", "readwrite");
    const done = transactionDone(transaction);
    const store = transaction.objectStore("events");
    store.add(entry);
    const cursor = store.index("at").openCursor(IDBKeyRange.upperBound(Date.now() - DAY, true));
    cursor.onsuccess = () => {
      if (cursor.result) { cursor.result.delete(); cursor.result.continue(); }
    };
    await done;
  }).catch(() => { storageFailed = true; });
}

export function diagnosticRequestPath(path: string): string | null {
  const value = path.split("?")[0];
  if (value.startsWith("/api/auth") || value.startsWith("/api/diagnostics")) return null;
  return /^\/api\/[a-zA-Z0-9/_-]+$/.test(value) && value.length <= 200 ? value : null;
}

export async function prepareDiagnosticReport(owner: number): Promise<Report> {
  await queue;
  if (storageFailed) throw new Error("Хранилище диагностики недоступно. История могла сохраниться не полностью.");
  const db = await openDatabase();
  const previous = await readResult<Report | undefined>(db.transaction("pending").objectStore("pending").get(owner));
  if (previous) return previous;
  const captured = Date.now();
  const rows = await readResult<StoredEvent[]>(db.transaction("events").objectStore("events").index("userAt").getAll(IDBKeyRange.bound([owner, captured - DAY], [owner, captured])));
  const report: Report = {
    owner_user_id: owner,
    report_key: diagnosticId(),
    captured_at: captured,
    window_start: captured - DAY,
    build: __APP_BUILD__,
    viewport_width: window.innerWidth,
    viewport_height: window.innerHeight,
    events: rows.map(({ userId: _owner, id: _id, ...event }) => event),
  };
  const transaction = db.transaction("pending", "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore("pending");
  let result = report;
  const request = store.get(owner);
  request.onsuccess = () => {
    if (request.result) result = request.result;
    else store.put(report);
  };
  await done;
  return result;
}

export async function acknowledgeDiagnosticReport(owner: number, reportKey: string): Promise<void> {
  const db = await openDatabase();
  const transaction = db.transaction("pending", "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore("pending");
  const request = store.get(owner);
  request.onsuccess = () => {
    if (request.result?.report_key === reportKey) store.delete(owner);
  };
  await done;
}

declare const __APP_BUILD__: string;
