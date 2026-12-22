"""Production overrides for the health checker.

Importing this module replaces the matching values in config/defaults.py; checker.py imports it
right after defaults, so these are the values in effect.
"""

from config import defaults

# Stricter health bar in production: endpoints below 95% success over the window are unhealthy.
defaults.HEALTH_THRESHOLD = 0.95
