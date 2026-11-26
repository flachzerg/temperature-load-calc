"""Compatibility entry point for running the thermal-load workbench from source."""

from temperature_load.cli import main


if __name__ == "__main__":
    raise SystemExit(main())
