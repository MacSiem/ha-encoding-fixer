"""Constants for HA Encoding Fixer."""

from __future__ import annotations

DOMAIN = "ha_encoding_fixer"
VERSION = "6.3.0"

DATA_FRONTEND_REGISTERED = "_frontend_registered"
DATA_PANEL_REGISTERED = "_panel_registered"
DATA_WS_REGISTERED = "_ws_registered"
DATA_WORKFLOW = "_workflow"
DATA_SERVICES_REGISTERED = "_services_registered"

SERVICE_SCAN = "scan"
EVENT_SCAN_COMPLETED = f"{DOMAIN}_scan_completed"
# File and entity locations returned by one scan service call.
MAX_SCAN_LOCATIONS = 100

CARD_FILENAME = "ha-encoding-fixer-card.js"
CARD_PACKAGE_DIR = "www"
CARD_URL_PATH = f"/{DOMAIN}/{CARD_FILENAME}"
CARD_URL = CARD_URL_PATH
CARD_ELEMENT = "ha-encoding-fixer-panel"
PANEL_URL_PATH = "ha-encoding-fixer"
PANEL_TITLE = "Encoding Fixer"
PANEL_ICON = "mdi:code-braces"

BACKUP_DIR_NAME = "ha_encoding_fixer_backups"
# Newest timestamped repair/restore backups kept after a successful operation.
BACKUP_RETENTION = 10
ENTITY_REGISTRY_STORAGE = ".storage/core.entity_registry"
