"""Default settings for the ingestion service health checker."""

# Minimum success ratio over the window for an endpoint to count as healthy.
HEALTH_THRESHOLD = 0.80

# Alerts for unhealthy endpoints go to this channel.
ALERT_CHANNEL = "#ingest-alerts"

# Endpoints are checked in this region first.
PRIMARY_REGION = "eu-west-1"
