from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

TimerControl = Annotated[
    str,
    Field(pattern=(
        r"^(worker:(preparation|break|idle|operation:[0-9]+:[0-9]+)"
        r"|group:[0-9]+|confirm|continue|dialog|other)$"
    ), max_length=80),
]


class ControlPosition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target: TimerControl
    x: int
    y: int
    width: int = Field(ge=0)
    height: int = Field(ge=0)
    visible: bool


class TimerView(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scroll_y: int
    requested_y: int | None = None
    filter: Literal["in_work", "hidden", "completed"]
    first_visible: ControlPosition | None = None
    selected: ControlPosition | None = None
    preparation: ControlPosition | None = None
    active: ControlPosition | None = None
    highlighted: TimerControl | None = None
    at_click_point: TimerControl | None = None
    expanded_orders: list[int] = Field(default_factory=list, max_length=100)
    expanded_count: int = Field(ge=0)


class Viewport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    width: int = Field(ge=0)
    height: int = Field(ge=0)
    scale: float = Field(gt=0, allow_inf_nan=False)
    offset_x: int
    offset_y: int
    orientation: Literal["portrait", "landscape"]
    visible: bool
    online: bool


class DiagnosticEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    at: int = Field(ge=0)
    kind: Literal[
        "request",
        "timer_click",
        "timer_state",
        "js_error",
        "unhandled_rejection",
        "console_error",
        "online",
        "offline",
        "page_open",
        "page_context",
        "timer_pointer",
        "timer_decision",
        "timer_view",
        "timer_command",
    ]
    page_id: UUID | None = None
    seq: int | None = Field(default=None, ge=1)
    elapsed_ms: int | None = Field(default=None, ge=0)
    action_id: int | None = Field(default=None, ge=1)
    gesture_id: int | None = Field(default=None, ge=1)
    phase: Literal[
        "down", "up", "cancel", "click", "opened", "confirmed", "continued",
        "dismissed", "invalidated", "before_refresh", "loading", "refreshed",
        "restored", "rendered", "sent", "applied", "discarded", "visibility",
        "resize", "orientation", "pageshow", "pagehide",
    ] | None = None
    source: Literal[
        "button", "confirmation", "refresh", "start_day", "end_day", "assignment",
    ] | None = None
    reason: Literal[
        "no_shift", "busy", "active", "unavailable", "dialog_open",
    ] | None = None
    input_type: Literal[
        "touch", "mouse", "pen", "keyboard", "unknown",
    ] | None = None
    x: int | None = None
    y: int | None = None
    scroll_y: int | None = None
    hit: TimerControl | None = None
    target: TimerControl | None = None
    previous: TimerControl | None = None
    view: TimerView | None = None
    viewport: Viewport | None = None
    browser: str | None = Field(
        default=None, pattern=r"^[A-Za-z]+(/[0-9]{1,6})?$", max_length=40
    )
    build: str | None = Field(
        default=None, max_length=80, pattern=r"^[a-zA-Z0-9._-]+$"
    )
    path: str | None = Field(
        default=None, max_length=200, pattern=r"^/api/[a-zA-Z0-9/_-]+$"
    )
    method: Literal["GET", "POST", "PUT", "PATCH", "DELETE"] | None = None
    status: int | None = Field(default=None, ge=0, le=599)
    duration_ms: int | None = Field(default=None, ge=0)
    request_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    order_id: int | None = Field(default=None, ge=1)
    operation_id: int | None = Field(default=None, ge=1)
    timer_type: Literal["preparation", "operation", "break", "idle"] | None = None
    timer_started_at: int | None = Field(default=None, ge=0)
    blocked: bool | None = None
    line: int | None = Field(default=None, ge=0)
    column: int | None = Field(default=None, ge=0)


class DiagnosticUpload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner_user_id: int = Field(ge=1)
    report_key: UUID
    captured_at: int = Field(ge=0)
    window_start: int = Field(ge=0)
    build: str = Field(max_length=80, pattern=r"^[a-zA-Z0-9._-]+$")
    viewport_width: int = Field(ge=0, le=100000)
    viewport_height: int = Field(ge=0, le=100000)
    events: list[DiagnosticEvent] = Field(max_length=100000)

    @model_validator(mode="after")
    def validate_window(self) -> "DiagnosticUpload":
        if self.captured_at - self.window_start != 86400000:
            raise ValueError("Diagnostic window must be 24 hours")
        if any(
            not self.window_start <= event.at <= self.captured_at
            for event in self.events
        ):
            raise ValueError("Event is outside the report window")
        return self
