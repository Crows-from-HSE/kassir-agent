from __future__ import annotations

import argparse
import logging
import sys


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] in ("new-merchant", "check-merchant"):
        from kassir_agent.onboarding import cli

        raise SystemExit(cli(sys.argv[1:]))
    parser = argparse.ArgumentParser(prog="kassir-agent", description="ИИ-консьерж на MCP ЮKassa")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--reload", action="store_true")
    args = parser.parse_args()

    import uvicorn

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    uvicorn.run("kassir_agent.api.app:create_app", factory=True, host=args.host, port=args.port, reload=args.reload)


if __name__ == "__main__":
    main()
