"""Health checker for the ingestion service.

Polls each upstream endpoint, retries failures, and marks an endpoint unhealthy when its
success ratio over the last window falls below the threshold.
"""

import time

from config import defaults
from config import overrides  # noqa: F401  (applies production overrides to defaults on import)

# Number of attempts per poll before an endpoint counts as failed.
MAX_RETRIES = 5

# Seconds to wait for a single HTTP response.
REQUEST_TIMEOUT_S = 15

# Seconds between polls of the same endpoint.
POLL_INTERVAL_S = 60

# Number of most recent polls used to compute the success ratio.
WINDOW_SIZE = 20


def backoff_seconds(attempt: int) -> float:
    """Delay before retry number `attempt` (1-based): exponential, 2 ** attempt seconds."""
    return 2.0 ** attempt


def is_healthy(successes: int, total: int) -> bool:
    """An endpoint is healthy when its success ratio is at least the configured threshold."""
    if total == 0:
        return True
    return successes / total >= defaults.HEALTH_THRESHOLD


def alert_channel() -> str:
    """Where unhealthy-endpoint alerts are sent."""
    return defaults.ALERT_CHANNEL


def poll(endpoint, fetch) -> bool:
    """Poll one endpoint, retrying up to MAX_RETRIES times. Returns True on success."""
    for attempt in range(1, MAX_RETRIES + 1):
        try:
            fetch(endpoint, timeout=REQUEST_TIMEOUT_S)
            return True
        except Exception:
            if attempt < MAX_RETRIES:
                time.sleep(backoff_seconds(attempt))
    return False
